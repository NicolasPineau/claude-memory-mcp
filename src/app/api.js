import { signLink } from "../alerts/ntfy.js";
import { defaultRootGroupId } from "../db/groups.js";
import { TASK_SELECT, applyTaskUpdate, getSetting, parisNow, parseReports, reportTarget, shortDate, shortTime } from "../db/tasks.js";
import { deleteMemory } from "../db/memories.js";
import { ALERT_FROM, urgentSql } from "../comm/briefing.js";
import { SEND_PREFIX } from "../comm/approve.js";
import { deviceOf, json, refusal } from "../comm/ingest.js";
import { CHANNEL_LABEL, handleAlerts } from "../comm/notify.js";
import { DRAFT_MS } from "../comm/send.js";
import { now } from "../util.js";
import { markReceived, runCalls, testCall, waitingCalls } from "../calls/engine.js";
import { firebaseClient, ring } from "./push.js";
import { MAX_NOTE, saveNote } from "./note.js";
import { handleSend, popup, proposeKey } from "./send.js";

// ------------------------------------------------------------------ appli Coach : /app/* (clé d'appareil dans Authorization)
// La clé d'un appareil ne sait qu'envoyer des messages (/comm/ingest). Lire les tâches et agir dessus demande en plus le
// droit « Coach », donné appareil par appareil dans /admin › Canaux › Connexions (donc derrière l'empreinte).
// GET  /app/maintenant                                  l'écran d'accueil et les cartes de notification
// POST /app/tache/<id>/fait | vu | repousser | rouvrir  { choix } pour repousser (rang dans `reports`)
// POST /app/alerte/<id>/traite
// POST /app/note { cle, texte }                          note dictée ; `cle` : la même note envoyée deux fois n'est créée qu'une fois
// GET  /app/notes ; DELETE /app/note/<id>                dernières notes ; annuler retire ce que la note a créé
// GET  /app/push ; POST /app/jeton { jeton }             réglages Firebase de l'appli, puis jeton du téléphone
// GET  /app/appel/<id>                                  motif d'un appel qui sonne (jamais transmis par Google) ; preuve qu'il est reçu
// GET  /app/message/<id> ; POST /app/message/<id>/recu   notification à afficher, puis preuve qu'elle l'a été
// GET  /app/envoi/<id> ; POST /app/envoi/<id>/envoyer | annuler   message WhatsApp à valider par empreinte (send.js)
// POST /app/cle { cle }                                 clé de signature du téléphone, à autoriser dans /admin
// POST /app/essai                                       appel d'essai, 15 s plus tard
const err = (status, erreur) => json(status, { ok: false, erreur });

const asUtc = (date, time) => Date.parse(`${date}T${time || "23:59"}:00Z`);
function delay(ms) {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 1440)} j`;
}

// Carte d'une tâche : toujours dire quand elle sonnera de nouveau, ou pourquoi elle se tait.
export function taskCard(t, at = new Date()) {
  const p = parisNow(at), late = asUtc(p.date, p.time) - asUtc(t.due_date, t.due_time);
  const due = t.due_date === p.date ? (t.due_time ? shortTime(t.due_time) : "Aujourd'hui") : shortDate(t.due_date, p.date) + (t.due_time ? " " + shortTime(t.due_time) : "");
  let next = "";
  if (t.alert_ack) next = t.alert_ack === 2 ? "En sourdine jusqu'à demain matin" : "En sourdine";
  else if (t.alert !== "aucune" && t.alert_last && t.repeat_minutes > 0) {
    const n = parisNow(new Date(Math.max(Date.parse(t.alert_last) + t.repeat_minutes * 60_000, at.getTime())));
    next = "Prochaine relance " + (n.date === p.date ? "à " : shortDate(n.date, p.date) + " à ") + shortTime(n.time);
  }
  return {
    cle: `tache-${t.memory_id}`, type: "tache", id: t.memory_id, titre: t.title, projet: t.project || "",
    detail: t.content.trim() === t.title.trim() ? "" : t.content.trim().slice(0, 1000),
    niveau: t.alert === "alarme" ? "critique" : /important/i.test(t.level) ? "important" : "normal", libelle: t.level,
    quand: late > 0 ? `En retard de ${delay(late)}` : due, relance: next, relances: t.alert_count || 0, sourdine: !!t.alert_ack,
  };
}

export async function nowScreen(db, env, origin, at = new Date()) {
  const p = parisNow(at);
  const tasks = (await db.prepare(`${TASK_SELECT} WHERE t.status = 'a_faire' AND t.due_date IS NOT NULL AND t.due_date <= ?
    ORDER BY l.position, t.due_date, COALESCE(t.due_time, '') LIMIT 200`).bind(p.date).all()).results;
  const alerts = (await db.prepare(`SELECT a.id, a.summary, a.reason, a.priority, a.created_at, ch.channel, COALESCE(co.name, ch.name) AS who ${ALERT_FROM}
    WHERE a.level = 'alerte' AND a.handled_at IS NULL AND ${urgentSql(at)} ORDER BY a.created_at DESC LIMIT 20`).all()).results;
  const drafts = (await db.prepare("SELECT id, name, text FROM comm_outbox WHERE status = 'brouillon' AND created_at > ? ORDER BY id DESC LIMIT 5")
    .bind(new Date(at.getTime() - DRAFT_MS).toISOString().slice(0, 19) + "Z").all()).results;
  const out = { date: p.date, urgent: [], aujourdhui: [], retard: [], envois: [] };
  for (const a of alerts) out.urgent.push({ cle: `alerte-${a.id}`, type: "alerte", id: a.id, titre: a.summary, projet: "", detail: a.reason, niveau: a.priority, libelle: a.priority, quand: `${CHANNEL_LABEL[a.channel] || a.channel}, ${a.who || "?"}`, relance: "", relances: 0, sourdine: false });
  for (const t of tasks) {
    const c = taskCard(t, at), passed = asUtc(p.date, p.time) > asUtc(t.due_date, t.due_time);
    if (c.niveau === "critique" && (passed || t.due_date < p.date) && !c.sourdine) out.urgent.push(c);
    else (t.due_date < p.date ? out.retard : out.aujourdhui).push(c);
  }
  for (const d of drafts) out.envois.push({ id: d.id, nom: d.name, texte: d.text, lien: `${String(env.PUBLIC_URL || origin).replace(/\/+$/, "")}/e/${await signLink(env, SEND_PREFIX, d.id, at.getTime())}#a` });
  out.reports = (parseReports(await getSetting(db, "reports")).list || []).map((r) => r.label);
  return out;
}

async function taskAction(db, id, action, body, at) {
  const t = await db.prepare(`${TASK_SELECT} WHERE t.memory_id = ?`).bind(id).first();
  if (!t) return err(404, "Tâche introuvable.");
  let a;
  if (action === "fait") a = { statut: "fait" };
  else if (action === "vu") a = { vu: "demain" };
  else if (action === "rouvrir") a = { statut: "a_faire", reveiller: true };
  else if (action === "repousser") {
    const c = parseReports(await getSetting(db, "reports")).list?.[body?.choix];
    if (!c) return err(400, "Choix de report inconnu.");
    const d = reportTarget(c.rule, t, at);
    a = { echeance: d.time ? `${d.date} ${d.time}` : d.date, statut: "a_faire" };
  } else return err(404, "Action inconnue.");
  // Une tâche déjà faite (deuxième appui, réseau lent) ne recrée pas d'occurrence suivante : applyTaskUpdate le garantit.
  const r = await applyTaskUpdate(db, t, a);
  return r.error ? err(400, r.error.replace(/^Erreur : /, "")) : json(200, { ok: true, message: action === "repousser" ? `Repoussée : ${shortDate(a.echeance.slice(0, 10), parisNow(at).date)}${a.echeance.length > 10 ? " " + shortTime(a.echeance.slice(11)) : ""}` : "" });
}

// Appel d'essai : 15 s, le temps de verrouiller le téléphone. Si l'attente est coupée, le Cron de la minute suivante le fait sonner.
export const TRIAL_S = 15;
export async function trialCall(env, { wait = (ms) => new Promise((r) => setTimeout(r, ms)), deliver = ring } = {}) {
  await wait((TRIAL_S + 1) * 1000);
  return runCalls(env.DB, env, { deliver });
}

export async function handleApp(request, env, url, parts, { at = new Date(), fetchFn = fetch, ctx = null } = {}) {
  const db = env.DB, m = request.method, device = await deviceOf(request, db), no = await refusal(request, env, device, ["GET", "POST", "DELETE"]);
  if (no) return no;
  if (!device.coach) return err(403, "Cet appareil n'a pas le droit Coach : /admin › Canaux › Connexions › Appareils.");
  const [, res, rawId, action] = parts, id = Number(rawId);
  let body = null;
  if (m === "POST" && (res === "note" || res === "jeton" || res === "cle" || action === "repousser" || action === "envoyer")) { try { body = await request.json(); } catch { return err(400, "JSON invalide."); } }

  if (m === "GET" && res === "maintenant") return json(200, { ok: true, ...(await nowScreen(db, env, url.origin, at)) });
  if (m === "POST" && res === "tache" && Number.isInteger(id)) return taskAction(db, id, action, body, at);
  if (m === "POST" && res === "alerte" && Number.isInteger(id) && action === "traite") { await handleAlerts(db, [id]); return json(200, { ok: true }); }
  if (m === "POST" && res === "note" && !rawId) {
    const texte = String(body?.texte ?? "").trim(), cle = String(body?.cle ?? "");
    if (!texte || texte.length > MAX_NOTE || !/^[\w-]{8,64}$/.test(cle)) return err(400, `Attendu : { cle, texte } (${MAX_NOTE} caractères au plus).`);
    return json(200, { ok: true, note: await saveNote(db, env, { cle, texte }, { at, fetchFn, groupId: await defaultRootGroupId(db) }) });
  }
  if (m === "GET" && res === "notes") return json(200, { ok: true, notes: (await db.prepare("SELECT id, text AS texte, result AS resultat, created_at AS date FROM app_notes WHERE cancelled = 0 ORDER BY id DESC LIMIT 30").all()).results });
  if (m === "DELETE" && res === "note" && Number.isInteger(id)) {
    const n = await db.prepare("SELECT * FROM app_notes WHERE id = ? AND cancelled = 0").bind(id).first();
    if (!n) return err(404, "Note introuvable.");
    if (n.memory_id) await deleteMemory(db, n.memory_id);
    await db.prepare("UPDATE app_notes SET cancelled = 1, memory_id = NULL, text = '' WHERE id = ?").bind(id).run();
    return json(200, { ok: true });
  }
  if (m === "GET" && res === "push") return json(200, { ok: true, firebase: await firebaseClient(db) });
  if (m === "POST" && res === "jeton") {
    const t = String(body?.jeton ?? "");
    if (!/^[\w:.-]{20,4096}$/.test(t)) return err(400, "Jeton invalide.");
    await db.batch([db.prepare("UPDATE comm_devices SET push_token = NULL WHERE push_token = ? AND id <> ?").bind(t, device.id), db.prepare("UPDATE comm_devices SET push_token = ? WHERE id = ?").bind(t, device.id)]);
    return json(200, { ok: true });
  }
  if (m === "POST" && res === "cle") { const r = await proposeKey(db, device, body?.cle); return r.error ? err(400, r.error) : json(200, { ok: true, ...r }); }
  if (res === "envoi" && Number.isInteger(id)) return handleSend(db, env, device, m, id, action, body, { origin: url.origin, at, ctx });
  if (m === "GET" && res === "appel" && Number.isInteger(id)) {
    const c = await db.prepare("SELECT id, reason, status FROM calls WHERE id = ?").bind(id).first();
    if (c?.status === "sonne") await markReceived(db, id);
    return c ? json(200, { ok: true, motif: c.reason, sonne: c.status === "sonne", autres: (await waitingCalls(db, id)).length }) : err(404, "Appel inconnu.");
  }
  if (res === "message" && Number.isInteger(id)) {
    if (m === "GET") {
      const r = await db.prepare("SELECT payload, shown_at FROM app_messages WHERE id = ?").bind(id).first();
      if (!r) return err(404, "Message inconnu.");
      const p = JSON.parse(r.payload);
      return json(200, { ok: true, deja: !!r.shown_at, titre: p.title || "Coach", texte: p.message || "", priorite: p.priority || 3, cle: p.cle || "", lien: p.click || "", envoi: p.envoi || 0, ouvrir: await popup(db, p.envoi, at) });
    }
    if (action === "recu") { await db.prepare("UPDATE app_messages SET shown_at = COALESCE(shown_at, ?) WHERE id = ?").bind(now(), id).run(); return json(200, { ok: true }); }
  }
  if (m === "POST" && res === "essai") {
    if (!device.push_token) return err(409, "Ce téléphone n'est pas encore relié à Firebase.");
    const essai = await testCall(db, at, TRIAL_S);
    ctx?.waitUntil(trialCall(env).catch((e) => console.log(`appel d'essai : ${e.message}`)));
    return json(200, { ok: true, id: essai });
  }
  return err(404, "Adresse inconnue.");
}
