import { sha256hex } from "../auth/keys.js";
import { pendingRepliesSql } from "../comm/analyze.js";
import { handleAlerts } from "../comm/notify.js";
import { MSG_GROUP } from "../comm/store.js";
import { TASK_SELECT, applyTaskUpdate, getSetting, parisNow, shortTime } from "../db/tasks.js";
import { blockedMessage, checkQuota } from "../quota/guard.js";
import { matches, quietNow } from "./store.js";

// ------------------------------------------------------------------ appels « Claude » : moteur (Cron chaque minute)
// Un appel naît d'une règle (call_rules) et suit : attente → (differe) → sonne → decroche | manque | refuse → clos.
// Un seul appel à la fois. Appel manqué ou refusé : une seule relance, 30 min plus tard, si le sujet est toujours ouvert.
// Le téléphone n'a pas reçu l'ordre de sonner (hors réseau, en veille) : ce n'est pas un appel manqué, on recommence chaque
// minute, LOST_MAX fois au plus, avant de compter la tentative. `delivered` : 0 rien n'est parti, 1 remis à Google, 2 le
// téléphone est venu lire l'appel (markReceived).
// Message déjà lu sur le téléphone et qui n'attend ni réponse ni action (READ_ENOUGH) : pas d'appel. Au moindre doute (attente
// inconnue, message pas encore analysé), il sonne.
// Sujet réglé entre-temps (alerte traitée, réponse envoyée, tâche faite, vue ou repoussée) : l'appel est clos sans sonner.
export const CALLS_CRON = "* * * * *";
export const RELANCE_MIN = 30;
export const MAX_ATTEMPTS = 2;
export const LOST_MAX = 15;
const RING_S = 55; // sans réponse au passage suivant : manqué
export const SPACING_MIN = 30; // deux sujets ordinaires : au moins 30 min entre deux sonneries (les autres sont dits pendant l'appel)
const TALK_MIN = 10; // pas d'autre appel pendant la conversation
export const ANSWERED_MIN = 30; // durée de vie de l'« appel en cours » lu par list_projects
const KEEP_DAYS = 180;

const iso = (t) => new Date(t).toISOString().slice(0, 19) + "Z";
const ago = (at, min) => iso(at.getTime() - min * 60_000);
const cut = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const hour = (t) => shortTime(parisNow(new Date(t)).time);
const parisKey = (t) => { const p = parisNow(new Date(t)); return `${p.date} ${p.time}`; };
const later = (a, b) => (a > b ? a : b);

// Conditions SQL « lu, et le lire suffisait », pour une alerte (a, message x) et pour un message (x).
const READ_ENOUGH = {
  alerte: "(x.read_at IS NOT NULL AND x.needs_reply = 0 AND a.expects = 'info')",
  message: "(x.read_at IS NOT NULL AND x.needs_reply = 0 AND x.analyzed = 1 AND NOT EXISTS (SELECT 1 FROM comm_alerts a WHERE a.message_id = x.id AND a.level = 'alerte' AND a.expects <> 'info'))",
};

// Sujets d'une règle, encore ouverts et assez vieux : { key, kind, id, group, reason }.
async function candidates(db, r, at) {
  const limit = ago(at, r.delay_min);
  const known = `NOT EXISTS (SELECT 1 FROM calls c WHERE c.ref_key = %K AND (c.override = 1 OR ${r.override ? 0 : 1}))`;
  if (r.type === "alerte") {
    // Urgente : action attendue sous 24 h d'après l'analyse du message, échéance pas encore passée. La priorité de la fiche ne
    // compte pas : sinon tout ce qu'écrit une personne « critique » ferait sonner.
    const urgent = r.urgent ? `AND a.urgent = 1 AND NOT (a.event_date IS NOT NULL AND a.event_date || ' ' || COALESCE(a.event_time, '23:59') < '${parisKey(at)}')` : "";
    const rows = (await db.prepare(`SELECT a.id, a.message_id, a.summary, a.reason, ch.name AS chat, co.name AS contact, x.author_name AS author, ${MSG_GROUP} AS gid
      FROM comm_alerts a JOIN comm_chats ch ON ch.id = a.chat_id LEFT JOIN comm_messages x ON x.id = a.message_id LEFT JOIN comm_contacts co ON co.id = x.contact_id
      WHERE a.level = 'alerte' AND a.handled_at IS NULL AND a.created_at >= ? AND a.created_at <= ? ${urgent} AND NOT COALESCE(${READ_ENOUGH.alerte}, 0)
      AND ${known.replace("%K", "CASE WHEN a.message_id IS NULL THEN 'alerte:' || a.id ELSE 'message:' || a.message_id END")} ORDER BY a.created_at LIMIT 500`)
      .bind(later(r.since, ago(at, 7 * 1440)), limit).all()).results;
    return rows.filter((a) => matches(r.target, a.chat, a.contact, a.author, a.summary) && matches(r.words, a.summary, a.reason))
      .map((a) => ({ key: a.message_id ? `message:${a.message_id}` : `alerte:${a.id}`, kind: "alerte", id: a.id, group: a.gid, reason: `${a.chat || a.contact || "Alerte"} : ${a.summary}` }));
  }
  if (r.type === "sans_reponse" || r.type === "message") {
    const since = later(r.since, ago(at, (r.type === "message" ? 1440 : 7 * 1440) + r.delay_min));
    const sql = r.type === "sans_reponse"
      ? pendingRepliesSql(`x.sent_at >= ? AND ${known.replace("%K", "'message:' || x.id")}`).replace("SELECT x.*,", `SELECT x.*, co.name AS contact, ${MSG_GROUP} AS gid,`)
      : `SELECT x.*, ch.name AS chat_name, co.name AS contact, ${MSG_GROUP} AS gid FROM comm_messages x JOIN comm_chats ch ON ch.id = x.chat_id LEFT JOIN comm_contacts co ON co.id = x.contact_id
         WHERE x.from_me = 0 AND x.sent_at <= ? AND x.sent_at >= ? AND NOT ${READ_ENOUGH.message} AND ${known.replace("%K", "'message:' || x.id")}
         AND NOT EXISTS (SELECT 1 FROM comm_messages y WHERE y.chat_id = x.chat_id AND y.from_me = 1 AND y.sent_at > x.sent_at) ORDER BY x.sent_at`;
    const rows = (await db.prepare(sql + " LIMIT 500").bind(limit, since).all()).results;
    return rows.filter((m) => matches(r.target, m.contact, m.author_name, m.chat_name) && matches(r.words, m.text))
      .map((m) => ({ key: `message:${m.id}`, kind: "message", id: m.id, group: m.gid, reason: `Message de ${m.contact || m.author_name || m.chat_name || "?"}, ${hour(m.sent_at)}` }));
  }
  // tache_retard : niveau choisi, sinon le plus critique. Sans heure : l'heure des alertes du matin.
  const morning = await getSetting(db, "alerte_matin");
  const due = "t.due_date || ' ' || COALESCE(t.due_time, ?1)";
  const rows = (await db.prepare(`${TASK_SELECT} WHERE t.status = 'a_faire' AND t.alert_ack = 0 AND t.due_date IS NOT NULL AND ${due} <= ?2 AND ${due} >= ?3
    AND t.level_id = COALESCE(?4, (SELECT id FROM task_levels ORDER BY position, id LIMIT 1))
    AND ${known.replace("%K", `'tache:' || t.memory_id || ':' || ${due}`)} ORDER BY 1 LIMIT 500`)
    .bind(morning, parisKey(limit), parisKey(Date.parse(r.since) - r.delay_min * 60_000), r.level_id).all()).results;
  return rows.filter((t) => matches(r.target, t.title, t.project) && matches(r.words, t.title, t.content))
    .map((t) => ({ key: `tache:${t.memory_id}:${t.due_date} ${t.due_time || morning}`, kind: "tache", id: t.memory_id, group: t.group_id, reason: `Tâche en retard : ${t.title}` }));
}

// Le sujet d'un appel est-il encore ouvert ?
async function stillOpen(db, c, at) {
  if (c.ref_kind === "test") return true;
  if (c.ref_kind === "alerte") return !!(await db.prepare("SELECT 1 FROM comm_alerts WHERE id = ? AND handled_at IS NULL").bind(c.ref_id).first());
  if (c.ref_kind === "message") return !!(await db.prepare(`SELECT 1 FROM comm_messages x WHERE x.id = ? AND (? = 0 OR x.needs_reply = 1)
    AND NOT EXISTS (SELECT 1 FROM comm_messages y WHERE y.chat_id = x.chat_id AND y.from_me = 1 AND y.sent_at > x.sent_at)`).bind(c.ref_id, c.rule_type === "sans_reponse" ? 1 : 0).first());
  const t = await db.prepare("SELECT due_date, due_time FROM tasks WHERE memory_id = ? AND status = 'a_faire' AND alert_ack = 0").bind(c.ref_id).first();
  return !!t?.due_date && `${t.due_date} ${t.due_time || (await getSetting(db, "alerte_matin"))}` <= parisKey(at);
}

// Appel pas encore passé (ou manqué, avant sa relance) dont le message a été lu depuis. Un rappel demandé sonne toujours.
async function readSince(db, c) {
  if (c.asked || !["attente", "differe", "manque", "refuse"].includes(c.status)) return false;
  if (c.ref_kind === "alerte") return !!(await db.prepare(`SELECT 1 FROM comm_alerts a JOIN comm_messages x ON x.id = a.message_id WHERE a.id = ? AND ${READ_ENOUGH.alerte}`).bind(c.ref_id).first());
  if (c.ref_kind === "message") return !!(await db.prepare(`SELECT 1 FROM comm_messages x WHERE x.id = ? AND ${READ_ENOUGH.message}`).bind(c.ref_id).first());
  return false;
}

const close = (db, id, at, reason) =>
  db.prepare("UPDATE calls SET status = 'clos', next_at = NULL, closed_at = ?, closed_reason = ? WHERE id = ? AND closed_at IS NULL").bind(iso(at), reason, id).run();

// Manqué ou refusé : relance unique, sinon l'appel en reste là.
const miss = (db, c, status, at) =>
  db.prepare("UPDATE calls SET status = ?, next_at = ?, closed_at = ? WHERE id = ? AND status = 'sonne'")
    .bind(status, c.attempts < MAX_ATTEMPTS ? iso(at.getTime() + RELANCE_MIN * 60_000) : null, c.attempts < MAX_ATTEMPTS ? null : iso(at), c.id).run();

// Le téléphone vient de lire l'appel qui sonne : l'ordre de sonner est bien arrivé.
export const markReceived = (db, id) => db.prepare("UPDATE calls SET delivered = 2 WHERE id = ? AND status = 'sonne'").bind(id).run();

// Sonnerie jamais reçue : retour en attente, sans compter la tentative ni bloquer les autres appels (rang_at vidé).
const requeue = (db, c, at) =>
  db.prepare("UPDATE calls SET status = 'attente', attempts = attempts - 1, lost = lost + 1, rang_at = NULL, next_at = ? WHERE id = ? AND status = 'sonne' AND delivered < 2").bind(iso(at), c.id).run();

// Passage du Cron. `deliver(env, appel)` fait sonner le téléphone et renvoie true si le signal est parti ; sans lui (appli pas
// encore reliée), l'appel est seulement inscrit au journal (delivered = 0).
export async function runCalls(db, env, { at = new Date(), deliver = null } = {}) {
  const out = { nouveaux: 0, clos: 0, sonne: null };
  const rules = (await db.prepare("SELECT * FROM call_rules WHERE active = 1 ORDER BY override DESC, id").all()).results;

  for (const c of (await db.prepare("SELECT * FROM calls WHERE closed_at IS NULL").all()).results) {
    if (!(await stillOpen(db, c, at))) { await close(db, c.id, at, "réglé entre-temps"); out.clos++; }
    else if (await readSince(db, c)) { await close(db, c.id, at, "déjà lu"); out.clos++; }
    else if (c.status === "sonne" && c.rang_at <= iso(at.getTime() - RING_S * 1000)) {
      // Lu par le téléphone juste à cet instant : requeue ne change rien, le passage suivant le comptera comme manqué.
      if (deliver && c.delivered < 2 && c.lost < LOST_MAX * c.attempts) await requeue(db, c, at);
      else await miss(db, c, "manque", at);
    }
    else if (c.status === "decroche" && c.answered_at <= ago(at, ANSWERED_MIN)) await close(db, c.id, at, "conversation terminée");
  }

  for (const r of rules) {
    for (const s of await candidates(db, r, at)) {
      // Même sujet déjà en attente par une règle ordinaire : une règle prioritaire le reprend.
      const x = await db.prepare(`INSERT INTO calls(rule_id, rule_name, rule_type, ref_kind, ref_id, ref_key, group_id, reason, override, status, next_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,'attente',?,?)
        ON CONFLICT(ref_key) DO UPDATE SET rule_id = excluded.rule_id, rule_name = excluded.rule_name, rule_type = excluded.rule_type, ref_kind = excluded.ref_kind, ref_id = excluded.ref_id, reason = excluded.reason, override = 1
        WHERE calls.override = 0 AND excluded.override = 1 AND calls.status IN ('attente', 'differe')`)
        .bind(r.id, r.name, r.type, s.kind, s.id, s.key, s.group ?? null, cut(s.reason, 200), r.override, iso(at), iso(at)).run();
      if (x.meta.changes) out.nouveaux++;
    }
  }

  // Un seul téléphone qui sonne à la fois. Pendant une conversation, seuls passent un sujet prioritaire (Lucie, SOS) et un essai.
  const ringing = await db.prepare("SELECT 1 FROM calls WHERE status = 'sonne'").first();
  const talking = await db.prepare("SELECT 1 FROM calls WHERE status = 'decroche' AND closed_at IS NULL AND answered_at > ? AND ref_kind <> 'test'").bind(ago(at, TALK_MIN)).first();
  const due = ringing ? [] : (await db.prepare("SELECT * FROM calls WHERE closed_at IS NULL AND next_at IS NOT NULL AND next_at <= ? ORDER BY override DESC, next_at, id").bind(iso(at)).all()).results;
  const quiet = due.some((c) => !c.override) ? await quietNow(db, at) : null;
  if (quiet) {
    const wait = due.filter((c) => !c.override && c.status === "attente");
    if (wait.length) await db.batch(wait.map((c) => db.prepare("UPDATE calls SET status = 'differe' WHERE id = ? AND status = 'attente'").bind(c.id)));
  }
  // Une règle prioritaire (Lucie, SOS) sonne toujours. Une relance est déjà espacée.
  const recent = await db.prepare("SELECT 1 FROM calls WHERE rang_at > ? AND ref_kind <> 'test' LIMIT 1").bind(ago(at, SPACING_MIN)).first();
  const c = due.find((x) => x.override || (!quiet && !recent && !talking));
  if (c) {
    const ring = await db.prepare("UPDATE calls SET status = 'sonne', attempts = attempts + 1, rang_at = ?, next_at = NULL, delivered = 0 WHERE id = ? AND status = ?").bind(iso(at), c.id, c.status).run();
    if (ring.meta.changes) {
      out.sonne = c.id;
      let sent = false;
      if (deliver) try { sent = !!(await deliver(env, { ...c, attempts: c.attempts + 1 })); } catch (e) { console.log(`appels : #${c.id} non envoyé : ${e.message}`); }
      if (sent) await db.prepare("UPDATE calls SET delivered = MAX(delivered, 1) WHERE id = ?").bind(c.id).run();
    }
  }
  if (at.getUTCHours() === 3 && at.getUTCMinutes() === 0) await db.prepare("DELETE FROM calls WHERE closed_at < ?").bind(ago(at, KEEP_DAYS * 1440)).run();
  return out;
}

// État renvoyé par le téléphone (ou simulé dans /admin). Renvoie false si l'appel ne peut pas changer d'état.
export async function setCallState(db, id, etat, at = new Date()) {
  const c = await db.prepare("SELECT * FROM calls WHERE id = ?").bind(id).first();
  if (!c) return false;
  if (etat === "decroche") {
    // Décroché juste après la minute de sonnerie : l'appel vient de passer à « manqué », il compte quand même.
    const r = await db.prepare("UPDATE calls SET status = 'decroche', answered_at = ?, next_at = NULL, closed_at = NULL WHERE id = ? AND (status = 'sonne' OR (status = 'manque' AND rang_at > ?))").bind(iso(at), id, ago(at, 3)).run();
    return r.meta.changes > 0;
  }
  if (etat !== "refuse" && etat !== "manque") return false;
  return (await miss(db, c, etat, at)).meta.changes > 0;
}

// Appel décroché dont Claude doit parler en premier (tête de list_projects), ou null.
export const currentCall = (db, acl, scope = acl.readable, at = new Date()) =>
  db.prepare(`SELECT * FROM calls WHERE status = 'decroche' AND closed_at IS NULL AND answered_at > ? AND (ref_kind = 'test' OR ${acl.sqlIn("group_id", scope)}) ORDER BY answered_at DESC LIMIT 1`).bind(ago(at, ANSWERED_MIN)).first();

// Autres sujets qui attendent leur tour : Claude les dit dans le même appel.
export const waitingCalls = async (db, id, where = "1") =>
  (await db.prepare(`SELECT id, reason FROM calls WHERE closed_at IS NULL AND id <> ? AND status IN ('attente', 'differe', 'manque', 'refuse') AND ${where} ORDER BY override DESC, id LIMIT 5`).bind(id).all()).results;

export async function currentCallLine(db, acl, scope) {
  const c = await currentCall(db, acl, scope);
  if (!c) return "";
  const ref = c.ref_kind === "test" ? "" : ` (${c.ref_kind === "tache" ? "tâche" : c.ref_kind} #${c.ref_id})`;
  const others = await waitingCalls(db, c.id, acl.sqlIn("group_id", scope));
  return `APPEL EN COURS #${c.id} : c'est toi qui appelles l'utilisateur, il vient de décrocher. Motif${ref} : « ${c.reason} ». Ta première phrase est ce motif, sans salutation ; ensuite call_close (regle, reporter ou terminer).${others.length ? ` Dis ensuite les autres sujets en attente : ${others.map((o) => `#${o.id} « ${o.reason} »`).join(" ; ")}.` : ""}`;
}

// « C'est réglé » : ferme aussi le sujet (alerte traitée, réponse plus attendue, tâche faite). Renvoie un texte d'erreur ou "".
export async function settleCall(db, c, at = new Date()) {
  if (c.ref_kind === "alerte") await handleAlerts(db, [c.ref_id]);
  if (c.ref_kind === "message") {
    await db.prepare("UPDATE comm_messages SET needs_reply = 0 WHERE id = ?").bind(c.ref_id).run();
    await handleAlerts(db, (await db.prepare("SELECT id FROM comm_alerts WHERE message_id = ? AND handled_at IS NULL").bind(c.ref_id).all()).results.map((a) => a.id));
  }
  if (c.ref_kind === "tache") {
    const t = await db.prepare(`${TASK_SELECT} WHERE t.memory_id = ?`).bind(c.ref_id).first();
    if (t && t.status !== "fait") { const r = await applyTaskUpdate(db, t, { statut: "fait" }); if (r.error) return r.error; }
  }
  await close(db, c.id, at, "réglé");
  return "";
}

export const endCall = (db, c, at = new Date()) => close(db, c.id, at, "conversation terminée");

// « Rappelle-moi dans une heure » : demande explicite, donc à l'heure dite même pendant une plage silencieuse.
export const snoozeCall = (db, c, min, at = new Date()) =>
  db.prepare("UPDATE calls SET status = 'attente', attempts = 0, lost = 0, override = 1, asked = 1, next_at = ?, answered_at = NULL, closed_at = NULL, closed_reason = '' WHERE id = ?").bind(iso(at.getTime() + min * 60_000), c.id).run();

// Un nouvel essai remplace les précédents, sonnés, décrochés ou encore en attente.
export async function testCall(db, at = new Date(), delayS = 0) {
  await db.prepare("UPDATE calls SET status = 'clos', next_at = NULL, closed_at = ?, closed_reason = 'nouvel essai' WHERE ref_kind = 'test' AND closed_at IS NULL").bind(iso(at)).run();
  const r = await db.prepare("INSERT INTO calls(rule_name, rule_type, ref_kind, ref_key, reason, override, status, next_at, created_at) VALUES ('Test', 'test', 'test', ?, 'Appel de test', 1, 'attente', ?, ?)")
    .bind(`test:${crypto.randomUUID()}`, iso(at.getTime() + delayS * 1000), iso(at)).run();
  return r.meta.last_row_id;
}

export const listCalls = async (db, where = "1", limit = 50) =>
  (await db.prepare(`SELECT * FROM calls WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(limit).all()).results;

// ------------------------------------------------------------------ POST /appel/etat : le téléphone dit ce qu'est devenu l'appel
// En-tête Authorization: Bearer <clé d'appareil> (la même que /comm/ingest). Corps : { id, etat: decroche | refuse | manque }.
const json = (status, body) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function handleCallState(request, env) {
  const db = env.DB;
  if (request.method !== "POST") return json(405, { ok: false, erreur: "Méthode non autorisée." });
  const m = /^Bearer\s+([0-9a-f]{64})$/i.exec(request.headers.get("Authorization") || "");
  const device = m && await db.prepare("SELECT id FROM comm_devices WHERE key_hash = ? AND revoked_at IS NULL").bind(await sha256hex(m[1].toLowerCase())).first();
  if (!device) return json(401, { ok: false, erreur: "Clé d'appareil inconnue ou révoquée." });
  const q = await checkQuota(db, env);
  if (q.blocked.length) return json(429, { ok: false, erreur: blockedMessage(q) });
  let b;
  try { b = await request.json(); } catch { b = null; }
  if (!Number.isInteger(b?.id) || !["decroche", "refuse", "manque"].includes(b.etat)) return json(400, { ok: false, erreur: "Attendu : { id, etat: decroche | refuse | manque }." });
  return (await setCallState(db, b.id, b.etat)) ? json(200, { ok: true }) : json(409, { ok: false, erreur: "Appel inconnu ou déjà terminé." });
}
