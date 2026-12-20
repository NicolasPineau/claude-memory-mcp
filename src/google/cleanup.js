import { normName } from "../comm/identity.js";
import { createPerson, deletePerson, matchFiches, updatePerson } from "./people.js";
import { now } from "../util.js";

// ------------------------------------------------------------------ ménage du carnet Google de Nicolas
// Sur la copie locale (google_contacts) : indicateurs, doublons (sûrs : même numéro ou adresse ET même nom, fusionnés d'un
// bouton ; douteux : même numéro ou adresse avec des noms différents, ou même nom sans numéro commun, décidés un par un),
// contacts sans activité depuis 2 ans sur aucun canal (suppression vers la corbeille Google, mention « à garder »),
// contacts sans nom (nom vu sur WhatsApp proposé). Chaque écriture garde une copie avant modification dans
// google_history : « Annuler » recrée ou restaure le contact (un contact recréé reçoit un nouvel identifiant Google).
// L'activité n'est connue que par les canaux suivis, depuis la mise en route du module : l'écran et l'outil le disent.
export const INACTIVE_YEARS = 2;
const LATER_DAYS = 7;

const parse = (r) => ({ resource: r.resource, name: r.name, phones: JSON.parse(r.phones || "[]"), emails: JSON.parse(r.emails || "[]"), keep: r.keep });
const keysOf = (c) => [...new Set([...c.phones, ...c.emails].map((x) => x.key).filter(Boolean))];
const pairKey = (a, b) => (a < b ? [a, b] : [b, a]);

async function allContacts(db) {
  return (await db.prepare("SELECT * FROM google_contacts").all()).results.map(parse);
}

// Paires de doublons, hors paires déjà déclarées distinctes ou repoussées (« Plus tard », 7 jours).
export async function duplicatePairs(db, at = new Date()) {
  const list = await allContacts(db), by = new Map(list.map((c) => [c.resource, c]));
  const decided = new Map((await db.prepare("SELECT a, b, decision, at FROM google_pairs").all()).results.map((r) => [r.a + "|" + r.b, r]));
  const later = new Date(at.getTime() - LATER_DAYS * 86400_000).toISOString();
  const skip = (a, b) => {
    const d = decided.get(pairKey(a, b).join("|"));
    return d && (d.decision === "distinct" || (d.decision === "plus_tard" && d.at > later));
  };
  const pairs = new Map();
  const add = (a, b, shared) => {
    if (a === b || skip(a, b)) return;
    const [x, y] = pairKey(a, b), k = x + "|" + y;
    const p = pairs.get(k) || { a: by.get(x), b: by.get(y), shared: new Set() };
    if (shared) p.shared.add(shared);
    pairs.set(k, p);
  };
  const byKey = new Map(), byName = new Map();
  for (const c of list) {
    for (const k of keysOf(c)) byKey.set(k, [...(byKey.get(k) || []), c.resource]);
    const n = normName(c.name);
    if (n) byName.set(n, [...(byName.get(n) || []), c.resource]);
  }
  for (const [k, rs] of byKey) for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) add(rs[i], rs[j], k);
  for (const rs of byName.values()) if (rs.length <= 6) for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) add(rs[i], rs[j], null);
  const sure = [], doubtful = [];
  for (const p of pairs.values()) {
    const sameName = normName(p.a.name) && normName(p.a.name) === normName(p.b.name);
    (sameName && p.shared.size ? sure : doubtful).push({ ...p, shared: [...p.shared] });
  }
  return { sure, doubtful };
}

// Date à partir de laquelle la liste des contacts sans activité est fiable : l'activité n'est connue que par les canaux,
// depuis la première fiche vue ; il faut donc INACTIVE_YEARS d'historique. null : aucun historique.
export async function inactiveReadyAt(db) {
  const since = await activitySince(db);
  if (!since) return null;
  const d = new Date(since);
  d.setUTCFullYear(d.getUTCFullYear() + INACTIVE_YEARS);
  return d.toISOString();
}

// Contacts sans activité depuis 2 ans : aucune fiche rattachée n'a écrit ni reçu de message sur un canal depuis.
// Vide tant que l'historique ne couvre pas 2 ans (sinon tout le carnet serait proposé à la suppression).
export async function inactiveContacts(db, at = new Date()) {
  const ready = await inactiveReadyAt(db);
  if (!ready || ready > at.toISOString()) return [];
  const limit = new Date(at.getTime() - INACTIVE_YEARS * 365.25 * 86400_000).toISOString();
  return (await db.prepare(`SELECT g.* FROM google_contacts g WHERE g.keep = 0 AND NOT EXISTS (
      SELECT 1 FROM google_contact_keys k JOIN comm_identities i ON i.key = k.key JOIN comm_contacts c ON c.id = i.contact_id
      WHERE k.resource = g.resource AND c.last_activity_at >= ?) ORDER BY g.name COLLATE NOCASE`).bind(limit).all()).results.map(parse);
}

// Contacts sans nom, avec le nom vu sur WhatsApp (ou dans un mail) pour leur numéro ou leur adresse.
export async function namelessContacts(db) {
  const rows = (await db.prepare(`SELECT g.*, (SELECT COALESCE(NULLIF(i.label, ''), NULLIF(c.seen_name, '')) FROM google_contact_keys k JOIN comm_identities i ON i.key = k.key
      JOIN comm_contacts c ON c.id = i.contact_id WHERE k.resource = g.resource AND (i.label <> '' OR c.seen_name <> '') ORDER BY i.channel = 'whatsapp' DESC LIMIT 1) AS proposition
    FROM google_contacts g WHERE g.name = '' ORDER BY g.resource`).all()).results;
  return rows.map((r) => ({ ...parse(r), proposition: r.proposition || null }));
}

// Date de début de l'historique d'activité (première fiche vue) : avant, l'activité est inconnue.
export async function activitySince(db) {
  return (await db.prepare("SELECT MIN(created_at) AS d FROM comm_contacts").first()).d || null;
}

export async function indicators(db, at = new Date()) {
  const { sure, doubtful } = await duplicatePairs(db, at);
  return {
    contacts: (await db.prepare("SELECT COUNT(*) n FROM google_contacts").first()).n,
    doublons_surs: sure.length, doublons_douteux: doubtful.length,
    sans_activite: (await inactiveReadyAt(db)) > at.toISOString() ? null : (await inactiveContacts(db, at)).length,
    inactifs_fiables_le: await inactiveReadyAt(db),
    sans_nom: (await db.prepare("SELECT COUNT(*) n FROM google_contacts WHERE name = ''").first()).n,
    a_garder: (await db.prepare("SELECT COUNT(*) n FROM google_contacts WHERE keep = 1").first()).n,
    activite_connue_depuis: await activitySince(db),
  };
}

// ------------------------------------------------------------------ écritures, avec historique
const snap = (c) => ({ resource: c.resource, name: c.name, phones: c.phones.map(({ value, type }) => ({ value, type })), emails: c.emails.map(({ value, type }) => ({ value, type })) });
async function history(db, action, summary, data) {
  const r = await db.prepare("INSERT INTO google_history(action, summary, data, created_at) VALUES (?, ?, ?, ?)").bind(action, summary, JSON.stringify(data), now()).run();
  return r.meta.last_row_id;
}
const local = async (db, resource) => {
  const r = await db.prepare("SELECT * FROM google_contacts WHERE resource = ?").bind(resource).first();
  return r ? parse(r) : null;
};
const union = (a, b) => {
  const seen = new Set(), out = [];
  for (const x of [...a, ...b]) {
    const k = x.key || x.value.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
};

// Fusionne `drop` dans `keep` (numéros et adresses réunis, nom choisi), supprime `drop`. Renvoie l'id d'historique.
export async function mergeGoogle(db, env, keepRes, dropRes, name = null, opts) {
  const keep = await local(db, keepRes), drop = await local(db, dropRes);
  if (!keep || !drop || keepRes === dropRes) throw new Error("Contacts introuvables.");
  const finalName = (name ?? "").trim() || keep.name || drop.name;
  await updatePerson(db, env, keepRes, (p) => ({ phones: union(p.phones, drop.phones), emails: union(p.emails, drop.emails), ...(finalName !== p.name ? { name: finalName } : {}) }), opts);
  await deletePerson(db, env, dropRes, opts);
  const id = await history(db, "fusion", `Fusion : « ${drop.name || dropRes} » dans « ${finalName || keepRes} »`, { keep: snap(keep), drop: snap(drop) });
  await matchFiches(db);
  return id;
}

// Fusionne tous les doublons sûrs (groupes reliés : le contact le plus complet est gardé). Renvoie { merged, history }.
export async function mergeSure(db, env, opts) {
  const { sure } = await duplicatePairs(db);
  const parent = new Map(), find = (x) => (parent.get(x) && parent.get(x) !== x ? find(parent.get(x)) : x);
  const all = new Map();
  for (const p of sure) {
    all.set(p.a.resource, p.a); all.set(p.b.resource, p.b);
    const ra = find(p.a.resource), rb = find(p.b.resource);
    if (ra !== rb) parent.set(rb, ra);
  }
  const groups = new Map();
  for (const r of all.keys()) groups.set(find(r), [...(groups.get(find(r)) || []), all.get(r)]);
  const ids = [];
  for (const g of groups.values()) {
    g.sort((x, y) => keysOf(y).length - keysOf(x).length || x.resource.localeCompare(y.resource));
    for (const other of g.slice(1)) ids.push(await mergeGoogle(db, env, g[0].resource, other.resource, null, opts));
  }
  return { merged: ids.length, history: ids };
}

// Doublon douteux suivant (côte à côte), avec un nom proposé (le plus complet).
export async function nextDoubtful(db, at = new Date()) {
  const { doubtful } = await duplicatePairs(db, at);
  const p = doubtful.sort((x, y) => y.shared.length - x.shared.length || x.a.resource.localeCompare(y.a.resource))[0];
  if (!p) return { reste: 0 };
  const proposition = [p.a.name, p.b.name].sort((x, y) => y.length - x.length)[0] || "";
  return { reste: doubtful.length, a: p.a, b: p.b, communs: p.shared, proposition };
}

// Décision sur un doublon douteux : fusionner (avec le nom à garder), distinct (pas la même personne), plus_tard.
export async function decidePair(db, env, a, b, decision, name = null, opts) {
  const [x, y] = pairKey(a, b);
  if (decision === "fusionner") return { history: await mergeGoogle(db, env, a, b, name, opts) };
  if (!["distinct", "plus_tard"].includes(decision)) throw new Error("Décision : fusionner, distinct ou plus_tard.");
  await db.prepare("INSERT INTO google_pairs(a, b, decision, at) VALUES (?, ?, ?, ?) ON CONFLICT(a, b) DO UPDATE SET decision = excluded.decision, at = excluded.at").bind(x, y, decision, new Date().toISOString()).run();
  return { ok: true };
}

// Supprime des contacts (corbeille de Google Contacts) ; refuse un contact marqué « à garder ».
export async function deleteContacts(db, env, resources, opts) {
  const ids = [];
  for (const r of resources) {
    const c = await local(db, r);
    if (!c) continue;
    if (c.keep) throw new Error(`« ${c.name || r} » est marqué à garder.`);
    await deletePerson(db, env, r, opts);
    ids.push(await history(db, "suppression", `Suppression : « ${c.name || keysOf(c)[0] || r} »`, { contact: snap(c) }));
  }
  await matchFiches(db);
  return { deleted: ids.length, history: ids };
}

export async function markKeep(db, resources, keep = true) {
  if (!resources.length) return 0;
  const r = await db.prepare(`UPDATE google_contacts SET keep = ? WHERE resource IN (${resources.map(() => "?").join(",")})`).bind(keep ? 1 : 0, ...resources).run();
  return r.meta.changes;
}

// Donne un nom à un contact sans nom (par défaut, le nom vu sur WhatsApp).
export async function nameContact(db, env, resource, name, opts) {
  const c = await local(db, resource);
  if (!c) throw new Error("Contact introuvable.");
  const n = String(name || "").trim();
  if (!n) throw new Error("Nom vide.");
  await updatePerson(db, env, resource, () => ({ name: n }), opts);
  const id = await history(db, "nom", `Nom : « ${n} » pour ${keysOf(c)[0] || resource}`, { resource, before: c.name });
  await matchFiches(db);
  return id;
}

// Annule une action de l'historique : recrée les contacts supprimés, restaure le contact gardé ou l'ancien nom.
export async function undo(db, env, historyId, opts) {
  const h = await db.prepare("SELECT * FROM google_history WHERE id = ?").bind(historyId).first();
  if (!h) throw new Error("Action introuvable.");
  if (h.undone_at) throw new Error("Action déjà annulée.");
  const d = JSON.parse(h.data);
  const recreate = (c) => createPerson(db, env, { name: c.name, phones: c.phones.map((x) => x.value), emails: c.emails.map((x) => x.value) }, opts);
  if (h.action === "fusion") {
    await updatePerson(db, env, d.keep.resource, () => ({ name: d.keep.name, phones: d.keep.phones, emails: d.keep.emails }), opts);
    await recreate(d.drop);
  } else if (h.action === "suppression") await recreate(d.contact);
  else if (h.action === "nom") await updatePerson(db, env, d.resource, () => ({ name: d.before }), opts);
  await db.prepare("UPDATE google_history SET undone_at = ? WHERE id = ?").bind(now(), historyId).run();
  await matchFiches(db);
  return { ok: true };
}

export async function historyList(db, limit = 30) {
  return (await db.prepare("SELECT id, action, summary, created_at, undone_at FROM google_history ORDER BY id DESC LIMIT ?").bind(limit).all()).results;
}
