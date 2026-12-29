import { sendCoach } from "../app/push.js";
import { TASK_SELECT, getSetting, parisNow, shortDate, shortTime } from "../db/tasks.js";

// ------------------------------------------------------------------ alertes ntfy (Cron du Worker, toutes les 15 min)
// Secrets et variables du Worker : NTFY_TOPIC (secret, topic ntfy privé), PUBLIC_URL (adresse du Worker, pour les liens),
// NTFY_URL (facultatif, défaut https://ntfy.sh), NTFY_TOKEN (facultatif, jeton d'accès ntfy).
export const LINK_TTL_S = 7 * 86400; // validité des liens des notifications : 7 jours
const MAX_PER_RUN = 20; // borne les sous-requêtes et le CPU d'une exécution du Cron

// ---- liens signés : « <id>.<expiration>.<signature> », limités à une tâche, sans connexion (HMAC du secret du Worker).
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmac(env, data, prefix = "taches:") {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(prefix + (env.MEMORY_SECRET || "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url((await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))).slice(0, 18));
}

// Lien signé générique : `prefix` sépare les usages (« taches: » pour les tâches, « comm: » pour les alertes des canaux).
export async function signLink(env, prefix, id, at = Date.now()) {
  const exp = Math.floor(at / 1000) + LINK_TTL_S;
  return `${id}.${exp}.${await hmac(env, `${id}.${exp}`, prefix)}`;
}

// Renvoie l'id, ou null si le lien est faux ou expiré.
export async function verifyLink(env, prefix, token, at = Date.now()) {
  const m = /^(\d+)\.(\d+)\.([\w-]+)$/.exec(token || "");
  if (!m || Number(m[2]) * 1000 < at) return null;
  const expected = await hmac(env, `${m[1]}.${m[2]}`, prefix);
  if (expected.length !== m[3].length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ m[3].charCodeAt(i);
  return diff === 0 ? Number(m[1]) : null;
}

export const signTaskLink = (env, id, at = Date.now()) => signLink(env, "taches:", id, at);

// Renvoie l'id de la tâche, ou null si le lien est faux ou expiré.
export const verifyTaskLink = (env, token, at = Date.now()) => verifyLink(env, "taches:", token, at);

// ---- plage d'alerte « HH:MM »–« HH:MM » (fin exclue, « 24:00 » = minuit ; une plage qui passe minuit est gérée).
export function inWindow(time, from, to) {
  if (from === to || (from === "00:00" && to === "24:00")) return true;
  return from < to ? time >= from && time < to : time >= from || time < to;
}

// Échéance de l'alerte : la date à l'heure prévue, sinon à l'heure « alerte_matin ».
const dueKey = (t, morning) => `${t.due_date} ${t.due_time || morning}`;

export function ntfyMessage(env, t, today, token) {
  const late = t.due_date < today;
  const when = (late ? "En retard : " : "Échéance : ") + (t.due_date === today ? "aujourd'hui" : shortDate(t.due_date, today)) + (t.due_time ? " " + shortTime(t.due_time) : "");
  const detail = t.content && t.content.trim() !== t.title.trim() ? "\n" + t.content.trim().slice(0, 300) : "";
  const msg = {
    topic: env.NTFY_TOPIC,
    title: (t.marker ? t.marker + " " : "") + t.title,
    message: when + detail,
    priority: t.alert === "alarme" ? 5 : 4,
    tags: [t.alert === "alarme" ? "rotating_light" : "bell"],
    cle: `tache-${t.memory_id}`, // une seule carte par tâche dans Coach
  };
  const base = String(env.PUBLIC_URL || "").replace(/\/+$/, "");
  if (base && token) {
    const link = `${base}/t/${token}`;
    msg.click = link;
    msg.actions = [
      { action: "http", label: "Fait", url: `${link}/fait`, method: "POST", clear: true },
      { action: "http", label: "Vu", url: `${link}/vu`, method: "POST", clear: true },
      { action: "view", label: "Repousser…", url: `${link}#repousser`, clear: true },
    ];
  }
  return msg;
}

// Coach d'abord (src/app/push.js) ; ntfy si le téléphone n'est pas relié à Firebase, ou s'il ne confirme pas l'affichage.
export async function sendNtfy(env, msg) {
  if (env.DB && (await sendCoach(env.DB, env, msg).catch(() => false))) return true;
  return sendNtfyOnly(env, msg);
}

export async function sendNtfyOnly(env, { cle, envoi, ...msg }) {
  const headers = { "Content-Type": "application/json" };
  if (env.NTFY_TOKEN) headers.Authorization = `Bearer ${env.NTFY_TOKEN}`;
  const res = await fetch(String(env.NTFY_URL || "https://ntfy.sh").replace(/\/+$/, "") + "/", { method: "POST", headers, body: JSON.stringify(msg) });
  if (!res.ok) console.log(`alertes : ntfy a répondu ${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}`);
  return res.ok;
}

// Minuit à Paris, en UTC : une tâche mise en sourdine un jour précédent (alert_ack = 2) alerte de nouveau.
function parisMidnight(at) {
  const p = parisNow(at), min = Number(p.time.slice(0, 2)) * 60 + Number(p.time.slice(3));
  return new Date(at.getTime() - min * 60_000).toISOString().slice(0, 16) + ":00Z";
}

// Envoie les alertes dues. Une tâche alerte quand son échéance est passée, dans la plage de son niveau, puis est relancée
// toutes les `repeat_minutes` (0 = jamais) tant qu'elle n'est ni « Vu », ni faite, ni repoussée. Renvoie le nombre envoyé.
export async function runAlerts(db, env, { at = new Date(), send = sendNtfy } = {}) {
  if (!env.NTFY_TOPIC) { console.log("alertes : secret NTFY_TOPIC absent, rien n'est envoyé"); return 0; }
  const p = parisNow(at), nowKey = `${p.date} ${p.time}`;
  const morning = await getSetting(db, "alerte_matin");
  const rows = (await db.prepare(`${TASK_SELECT} WHERE t.status = 'a_faire' AND l.alert != 'aucune' AND t.due_date IS NOT NULL
    AND t.due_date <= ? AND (t.alert_ack = 0 OR (t.alert_ack = 2 AND t.updated_at < ?)) AND (t.alert_last IS NULL OR l.repeat_minutes > 0)
    ORDER BY l.position, t.due_date, COALESCE(t.due_time, '')`).bind(p.date, parisMidnight(at)).all()).results;
  let sent = 0;
  // Journal (onglet Logs du Worker) : pas le nom du topic, seulement sa longueur et ses 7 premiers caractères.
  console.log(`alertes ${nowKey} (Paris) : ${rows.length} candidate(s), topic ${String(env.NTFY_TOPIC).slice(0, 7)}… (${String(env.NTFY_TOPIC).length} car.), liens ${env.PUBLIC_URL ? "oui" : "non"}`);
  for (const t of rows) {
    if (sent >= MAX_PER_RUN) break;
    if (dueKey(t, morning) > nowKey || !inWindow(p.time, t.alert_from, t.alert_to)) {
      console.log(`alertes : #${t.memory_id} pas encore (échéance ${dueKey(t, morning)}, plage ${t.alert_from}–${t.alert_to})`);
      continue;
    }
    // Tolérance d'une minute : le Cron ne tombe pas à la seconde près.
    if (t.alert_last && at.getTime() - Date.parse(t.alert_last) < t.repeat_minutes * 60_000 - 60_000) continue;
    let ok = false;
    try { ok = await send(env, ntfyMessage(env, t, p.date, await signTaskLink(env, t.memory_id, at.getTime()))); }
    catch (e) { console.log(`alertes : envoi de #${t.memory_id} en échec : ${e.message}`); ok = false; }
    console.log(`alertes : #${t.memory_id} ${ok ? "envoyée" : "non envoyée"}`);
    if (!ok) continue; // réessayé au prochain passage
    await db.prepare("UPDATE tasks SET alert_last = ?, alert_count = alert_count + 1 WHERE memory_id = ?").bind(new Date(at).toISOString().slice(0, 19) + "Z", t.memory_id).run();
    sent++;
  }
  return sent;
}

