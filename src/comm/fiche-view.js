import { probablesOf } from "./probable.js";
import { pendingRepliesSql, replyCutoff } from "./analyze.js";
import { MODES, PRIORITIES, SWITCHES, parseOff, switchOf, syncChatGroups } from "./fiches.js";
import { e164, refreshNames } from "./identity.js";
import { FREQS, commSettings } from "./settings.js";
import { priorityFields, prioritySql } from "./store.js";
import { now } from "../util.js";

// ------------------------------------------------------------------ fiches vues par /admin et par les outils MCP
// Référence d'une fiche : « p12 » (personne, comm_contacts) ou « g5 » (groupe WhatsApp, comm_chats). `scope(col)` : filtre SQL
// des droits (acl.sqlIn pour les outils, « 1 » pour /admin) appliqué au groupe Memory de la fiche.
export const LIST_DAYS = 30;
export const TOP = 30;
const all = () => "1";

export function parseRef(ref) {
  const m = /^([pg])(\d+)$/.exec(String(ref || "").trim());
  return m ? { type: m[1], id: Number(m[2]) } : null;
}

const like = (q) => `%${String(q).trim().replace(/[\\%_]/g, (c) => "\\" + c)}%`;

// Fiches les plus actives sur 30 jours (messages gardés ou non), triées par volume ; recherche et filtre par canal.
// Renvoie { fiches, total }. Une fiche : { ref, type, id, name, mode, priority, channels (identités), off, volume, last, google }.
// Début des volumes affichés : il y a 30 jours, ou le début du comptage s'il est plus récent (null : 30 jours pleins).
export async function volumesSince(db, at = new Date()) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'comm_volumes_since'").first();
  const cutoff = new Date(at.getTime() - LIST_DAYS * 86400_000).toISOString();
  return r && r.value > cutoff ? r.value : null;
}

export async function listFiches(db, { q = "", canal = "", offset = 0, limit = TOP, scope = all, at = new Date() } = {}) {
  const since = new Date(at.getTime() - LIST_DAYS * 86400_000).toISOString().slice(0, 10);
  const where = [], params = [since, since];
  if (q && String(q).trim()) {
    const phone = e164(q);
    where.push(`(f.name LIKE ? ESCAPE '\\' OR f.search LIKE ? ESCAPE '\\'${phone ? " OR f.search LIKE ?" : ""})`);
    params.push(like(q), like(q), ...(phone ? [`%${phone}%`] : []));
  }
  if (canal) {
    if (!SWITCHES.includes(switchOf(canal))) return { error: `Canal : ${SWITCHES.join(", ")}.` };
    where.push("(',' || f.channels || ',') LIKE ?");
    params.push(`%,${switchOf(canal)},%`);
  }
  where.push(scope("f.group_id"));
  const sql = `FROM (
      SELECT 'p' AS type, c.id, c.name, c.mode, ${prioritySql("c")} AS priority, c.channels_off AS off, c.group_id, c.google_id AS google, c.last_activity_at AS last,
        (SELECT GROUP_CONCAT(DISTINCT CASE WHEN i.channel IN ('tel', 'notification') THEN 'tel' ELSE i.channel END) FROM comm_identities i WHERE i.contact_id = c.id) AS channels,
        (SELECT GROUP_CONCAT(i.address || ' ' || COALESCE(i.key, '') || ' ' || i.label, ' ') FROM comm_identities i WHERE i.contact_id = c.id) || ' ' || c.memory_name || ' ' || c.google_name || ' ' || c.seen_name AS search,
        (SELECT COALESCE(SUM(a.n), 0) FROM comm_activity a WHERE a.kind = 'contact' AND a.ref_id = c.id AND a.day >= ?) AS volume
      FROM comm_contacts c
      -- Une fiche qui ne vient que de notifications est une appli (com.google…), pas une personne : hors de la liste,
      -- sauf si Nicolas l'a réglée (toujours / jamais).
      WHERE c.mode <> 'auto' OR EXISTS (SELECT 1 FROM comm_identities i WHERE i.contact_id = c.id AND i.channel <> 'notification')
      UNION ALL
      SELECT 'g', ch.id, ch.name, ch.mode, ${prioritySql("ch")}, '', ch.group_id, NULL, ch.last_message_at, ch.channel, ch.source_id,
        (SELECT COALESCE(SUM(a.n), 0) FROM comm_activity a WHERE a.kind = 'chat' AND a.ref_id = ch.id AND a.day >= ?)
      FROM comm_chats ch WHERE ch.kind IN ('groupe', 'salon')
    ) f WHERE ${where.join(" AND ")}`;
  const total = (await db.prepare(`SELECT COUNT(*) n ${sql}`).bind(...params).first()).n;
  const rows = (await db.prepare(`SELECT f.type, f.id, f.name, f.mode, f.priority, f.off, f.group_id, f.google, f.last, f.channels, f.volume ${sql}
    ORDER BY f.volume DESC, COALESCE(f.last, '') DESC, f.id DESC LIMIT ? OFFSET ?`).bind(...params, limit, offset).all()).results;
  return { total, fiches: rows.map((r) => ({ ...r, ref: r.type + r.id, channels: (r.channels || "").split(",").filter(Boolean).map(switchOf).filter((c, i, a) => a.indexOf(c) === i), off: parseOff(r.off) })) };
}

// État de suivi affiché (pastille et badge) : coupé (gris) pour « jamais », sinon la couleur de la priorité.
export const status = (f) => (f.mode === "jamais" ? "coupe" : f.priority);

// Détail d'une fiche (blocs dans l'ordre de l'écran). null si elle n'existe pas ou n'est pas visible.
export async function ficheDetail(db, ref, { scope = all, at = new Date(), messages = 10 } = {}) {
  const r = parseRef(ref);
  if (!r) return null;
  const s = await commSettings(db);
  const since = new Date(at.getTime() - LIST_DAYS * 86400_000).toISOString().slice(0, 10);
  if (r.type === "p") {
    const c = await db.prepare(`SELECT c.*, p.name AS project, g.name AS google_contact FROM comm_contacts c LEFT JOIN projects p ON p.id = c.project_id
      LEFT JOIN google_contacts g ON g.resource = c.google_id WHERE c.id = ? AND ${scope("c.group_id")}`).bind(r.id).first();
    if (!c) return null;
    const identities = (await db.prepare(`SELECT i.id, i.channel, i.address, i.key, i.label, EXISTS (SELECT 1 FROM google_contact_keys k WHERE k.key = i.key AND k.resource = ?) AS in_google
      FROM comm_identities i WHERE i.contact_id = ? ORDER BY i.channel, i.id`).bind(c.google_id || "", r.id).all()).results;
    const chats = "(SELECT id FROM comm_chats WHERE contact_id = ?)";
    const recent = (await db.prepare(`SELECT x.id, x.channel, x.from_me, x.author_name, x.sent_at, substr(x.text, 1, 300) AS text, ch.name AS chat_name FROM comm_messages x JOIN comm_chats ch ON ch.id = x.chat_id
      WHERE x.contact_id = ? OR x.chat_id IN ${chats} ORDER BY x.sent_at DESC LIMIT ?`).bind(r.id, r.id, messages).all()).results;
    const replies = (await db.prepare(pendingRepliesSql(`(x.contact_id = ? OR x.chat_id IN ${chats})`) + " LIMIT 10").bind(replyCutoff(s, at), r.id, r.id).all()).results;
    const volume = (await db.prepare("SELECT channel, SUM(n) n FROM comm_activity WHERE kind = 'contact' AND ref_id = ? AND day >= ? GROUP BY channel").bind(r.id, since).all()).results;
    return { ref: "p" + c.id, type: "p", id: c.id, name: c.name, memory_name: c.memory_name, google_name: c.google_name, seen_name: c.seen_name, mode: c.mode, priority: c.top ? "maximale" : c.priority, freq: c.freq_min,
      instruction: c.instruction, project_id: c.project_id, project: c.project, group_id: c.group_id, off: parseOff(c.channels_off), google: c.google_id ? { resource: c.google_id, name: c.google_contact || "" } : null,
      last: c.last_activity_at, identities, volume, replies: replies.map(lite), recent: recent.map(lite), probables: c.google_id ? [] : await probablesOf(db, c.id) };
  }
  const g = await db.prepare(`SELECT ch.*, p.name AS project FROM comm_chats ch LEFT JOIN projects p ON p.id = ch.project_id WHERE ch.id = ? AND ch.kind IN ('groupe', 'salon') AND ${scope("ch.group_id")}`).bind(r.id).first();
  if (!g) return null;
  const recent = (await db.prepare("SELECT x.id, x.channel, x.from_me, x.author_name, x.sent_at, substr(x.text, 1, 300) AS text, ? AS chat_name FROM comm_messages x WHERE x.chat_id = ? ORDER BY x.sent_at DESC LIMIT ?").bind(g.name, r.id, messages).all()).results;
  const replies = (await db.prepare(pendingRepliesSql("x.chat_id = ?") + " LIMIT 10").bind(replyCutoff(s, at), r.id).all()).results;
  const volume = (await db.prepare("SELECT channel, SUM(n) n FROM comm_activity WHERE kind = 'chat' AND ref_id = ? AND day >= ? GROUP BY channel").bind(r.id, since).all()).results;
  return { ref: "g" + g.id, type: "g", id: g.id, name: g.name, channel: g.channel, members: g.members, mode: g.mode, priority: g.top ? "maximale" : g.priority, freq: g.freq_min, instruction: g.instruction,
    project_id: g.project_id, project: g.project, group_id: g.group_id, last: g.last_message_at, volume, replies: replies.map(lite), recent: recent.map(lite) };
}
const lite = (m) => ({ id: m.id, channel: m.channel || m.chat_channel, from_me: m.from_me, author: m.from_me ? "moi" : m.author_name, sent_at: m.sent_at, text: String(m.text || "").slice(0, 300), chat: m.chat_name });

// Réglages d'une fiche. `b` : { mode, priorite, consigne, projet_id (null ou "auto" : l'IA choisit), groupe_id,
// canaux_coupes: [whatsapp|gmail|tel], nom (personne : nom donné dans Memory, vide pour revenir au carnet Google) }.
// `check(fields, current)` : contrôle des droits (outils MCP). Renvoie { ok } ou { error, status }.
export async function updateFiche(db, ref, b, { scope = all, check = null } = {}) {
  const r = parseRef(ref);
  if (!r) return { error: "Fiche invalide.", status: 400 };
  const table = r.type === "p" ? "comm_contacts" : "comm_chats";
  const cur = await db.prepare(`SELECT * FROM ${table} WHERE id = ? AND ${scope("group_id")}${r.type === "g" ? " AND kind IN ('groupe', 'salon')" : ""}`).bind(r.id).first();
  if (!cur) return { error: "Fiche introuvable.", status: 404 };
  const f = {};
  if (b.mode != null) {
    if (!MODES.includes(b.mode)) return { error: `Suivi : ${MODES.join(", ")}.`, status: 400 };
    f.mode = b.mode;
  }
  if (b.priorite != null) {
    if (!PRIORITIES.includes(b.priorite)) return { error: `Priorité : ${PRIORITIES.join(", ")}.`, status: 400 };
    Object.assign(f, priorityFields(b.priorite));
  }
  // Rythme propre à la fiche, en minutes (vide ou 0 : celui de sa priorité).
  if (b.frequence !== undefined) {
    const v = String(b.frequence ?? "").trim();
    if (v && v !== "0" && !FREQS.includes(v)) return { error: `Rythme, en minutes : ${FREQS.join(", ")} (0 : selon la priorité).`, status: 400 };
    f.freq_min = v && v !== "0" ? Number(v) : null;
  }
  if (b.consigne != null) f.instruction = String(b.consigne).trim().slice(0, 2000);
  if (b.projet_id !== undefined) {
    if (b.projet_id === null || b.projet_id === "" || b.projet_id === "auto") f.project_id = null;
    else {
      const p = await db.prepare("SELECT id, group_id FROM projects WHERE id = ?").bind(Number(b.projet_id)).first();
      if (!p) return { error: "Projet introuvable.", status: 404 };
      f.project_id = p.id;
      if (b.groupe_id == null) f.group_id = p.group_id; // la fiche rejoint le groupe de son projet
    }
  }
  if (b.groupe_id != null && b.groupe_id !== "") {
    const g = await db.prepare("SELECT id FROM groups WHERE id = ?").bind(Number(b.groupe_id)).first();
    if (!g) return { error: "Groupe introuvable.", status: 404 };
    f.group_id = g.id;
  }
  if (b.canaux_coupes != null && r.type === "p") {
    const list = (Array.isArray(b.canaux_coupes) ? b.canaux_coupes : String(b.canaux_coupes).split(",")).map((x) => switchOf(String(x).trim())).filter(Boolean);
    const bad = list.find((x) => !SWITCHES.includes(x));
    if (bad) return { error: `Canal : ${SWITCHES.join(", ")}.`, status: 400 };
    f.channels_off = [...new Set(list)].join(",");
  }
  if (b.nom != null && r.type === "p") f.memory_name = String(b.nom).trim().slice(0, 200);
  if (check) { const e = check(f, cur); if (e) return e; }
  if (!Object.keys(f).length) return { ok: true };
  f.updated_at = now();
  await db.prepare(`UPDATE ${table} SET ${Object.keys(f).map((k) => k + " = ?").join(", ")} WHERE id = ?`).bind(...Object.values(f), r.id).run();
  if (r.type === "p") {
    await syncChatGroups(db, [r.id]);
    if ("memory_name" in f) await refreshNames(db, [r.id]);
  }
  return { ok: true };
}

// Identités à lier (sélecteur) : recherche par nom de fiche, adresse ou numéro.
export async function searchIdentities(db, q, { scope = all, exclude = 0 } = {}) {
  const phone = e164(q);
  return (await db.prepare(`SELECT i.id, i.channel, i.address, i.key, i.label, c.id AS contact_id, c.name FROM comm_identities i JOIN comm_contacts c ON c.id = i.contact_id
    WHERE c.id <> ?2 AND (c.name LIKE ?1 ESCAPE '\\' OR i.address LIKE ?1 ESCAPE '\\' OR i.label LIKE ?1 ESCAPE '\\'${phone ? " OR i.key = ?3" : ""}) AND ${scope("c.group_id")}
    ORDER BY c.last_activity_at DESC LIMIT 20`).bind(like(q), exclude, ...(phone ? [phone] : [])).all()).results;
}
