import { day, now } from "../util.js";

export const STOP = new Set("le la les un une des de du et ou a à au aux en on nous notre nos tu te toi je me moi se que qui quoi est sur pour par avec dans ce cet cette ces il elle ils elles the of and souviens rappelles rappelle".split(" "));

export function ftsQuery(text) {
  const words = (text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) || []);
  let terms = words.filter((w) => !STOP.has(w) && w.length > 1);
  if (!terms.length) terms = words;
  return terms.slice(0, 20).map((w) => `"${w}"*`).join(" OR ");
}

export async function findProject(db, name) {
  if (!name || !String(name).trim()) return null;
  return db.prepare("SELECT * FROM projects WHERE name = ?").bind(String(name).trim()).first();
}

export async function createProject(db, name, groupId, { description = "", status = "actif" } = {}) {
  const ts = now();
  const r = await db.prepare("INSERT INTO projects(name, description, status, group_id, created_at, updated_at) VALUES (?,?,?,?,?,?)")
    .bind(String(name).trim(), description, status, groupId, ts, ts).run();
  return r.meta.last_row_id;
}

// Déplace un projet et ses sous-projets, avec leurs souvenirs et leurs fichiers (ceux des projets et ceux joints à leurs souvenirs), vers un groupe.
export async function moveProject(db, pid, groupId) {
  const ids = "(SELECT id FROM projects WHERE id = ?1 OR parent_id = ?1)";
  await db.batch([
    db.prepare(`UPDATE memories SET group_id = ?2 WHERE project_id IN ${ids}`).bind(pid, groupId),
    db.prepare(`UPDATE files SET group_id = ?2 WHERE project_id IN ${ids} OR memory_id IN (SELECT id FROM memories WHERE project_id IN ${ids})`).bind(pid, groupId),
    db.prepare("UPDATE projects SET group_id = ?2, updated_at = ?3 WHERE id = ?1 OR parent_id = ?1").bind(pid, groupId, now()),
  ]);
}

// Sous-projets : un seul niveau, toujours dans le groupe du parent.
// Vérifie qu'un projet `p` peut devenir sous-projet de `parent` ; renvoie un message d'erreur ou null.
export async function parentError(db, p, parent) {
  if (parent.id === p.id) return "un projet ne peut pas être son propre sous-projet.";
  if (parent.parent_id) return `« ${parent.name} » est déjà un sous-projet : un seul niveau de sous-projets.`;
  if (await db.prepare("SELECT 1 FROM projects WHERE parent_id = ?").bind(p.id).first()) return `« ${p.name} » a des sous-projets : il ne peut pas devenir sous-projet à son tour.`;
  return null;
}

// Rattache `p` à `parent` (ou le détache si `parent` est null) ; le sous-projet rejoint le groupe du parent.
export async function setParent(db, p, parent) {
  await db.prepare("UPDATE projects SET parent_id = ?, updated_at = ? WHERE id = ?").bind(parent ? parent.id : null, now(), p.id).run();
  if (parent && parent.group_id !== p.group_id) await moveProject(db, p.id, parent.group_id);
}

// Aligne les fichiers joints à un souvenir sur le groupe du souvenir.
export const syncMemoryFiles = (db, mid, groupId) =>
  db.prepare("UPDATE files SET group_id = ? WHERE memory_id = ?").bind(groupId, mid).run();

export async function memoryTags(db, id) {
  const { results } = await db.prepare(
    "SELECT t.name FROM tags t JOIN memory_tags mt ON mt.tag_id = t.id WHERE mt.memory_id = ? ORDER BY t.name"
  ).bind(id).all();
  return results.map((r) => r.name);
}

export async function setTags(db, id, tags) {
  const stmts = [db.prepare("DELETE FROM memory_tags WHERE memory_id = ?").bind(id)];
  for (const t of tags) {
    stmts.push(db.prepare("INSERT OR IGNORE INTO tags(name) VALUES (?)").bind(t));
    stmts.push(db.prepare("INSERT OR IGNORE INTO memory_tags SELECT ?, id FROM tags WHERE name = ?").bind(id, t));
  }
  await db.batch(stmts);
}

export async function reindex(db, id) {
  const m = await db.prepare(
    "SELECT m.title, m.content, p.name AS project FROM memories m LEFT JOIN projects p ON p.id = m.project_id WHERE m.id = ?"
  ).bind(id).first();
  const stmts = [db.prepare("DELETE FROM memories_fts WHERE rowid = ?").bind(id)];
  if (m) {
    const tags = (await memoryTags(db, id)).join(" ");
    stmts.push(db.prepare("INSERT INTO memories_fts(rowid, title, content, tags, project) VALUES (?,?,?,?,?)")
      .bind(id, m.title, m.content, tags, m.project || ""));
  }
  await db.batch(stmts);
}

export async function reindexProject(db, pid) {
  const ids = (await db.prepare("SELECT id FROM memories WHERE project_id = ?").bind(pid).all()).results;
  for (const { id } of ids) await reindex(db, id);
}

export const touchProject = (db, pid) =>
  pid ? db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").bind(now(), pid).run() : null;

export async function deleteMemory(db, id) {
  const [, del] = await db.batch([
    // Un rendez-vous déjà envoyé à Google Agenda : son événement sera supprimé à la prochaine synchro.
    db.prepare("INSERT OR IGNORE INTO gcal_trash(event_id, calendar_id, created_at) SELECT t.gcal_event_id, g.calendar_id, ? FROM tasks t, google_sync g WHERE t.memory_id = ? AND t.gcal_event_id IS NOT NULL AND g.id = 1").bind(now(), id),
    db.prepare("DELETE FROM memories WHERE id = ?").bind(id),
    db.prepare("DELETE FROM memory_tags WHERE memory_id = ?").bind(id),
    db.prepare("DELETE FROM tasks WHERE memory_id = ?").bind(id),
    db.prepare("UPDATE files SET memory_id = NULL WHERE memory_id = ?").bind(id),
    db.prepare("DELETE FROM memories_fts WHERE rowid = ?").bind(id),
  ]);
  return del.meta.changes > 0;
}

export async function summary(db, r, max = 280, acl = null) {
  const tags = await memoryTags(db, r.id);
  let c = String(r.content).trim().replace(/\n/g, " ");
  if (c.length > max) c = c.slice(0, max).trimEnd() + "…";
  const meta = [`#${r.id}`, day(r.updated_at), r.kind];
  if (r.project) meta.push(`projet: ${r.project}`);
  if (acl && r.group_id) meta.push(`groupe: ${acl.label(r.group_id)}`);
  if (tags.length) meta.push("tags: " + tags.join(", "));
  return `• ${r.title}  [${meta.join(" | ")}]\n  ${c}`;
}
