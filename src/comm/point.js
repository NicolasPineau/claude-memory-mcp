import { sendNtfy } from "../alerts/ntfy.js";
import { TASK_SELECT, parisNow, shortTime } from "../db/tasks.js";
import { pendingRepliesSql, replyCutoff } from "./analyze.js";
import { ALERT_FROM, excerpt, urgentSql } from "./briefing.js";
import { CHANNEL_LABEL } from "./notify.js";
import { commSettings } from "./settings.js";

// ------------------------------------------------------------------ point du matin : un seul envoi ntfy par jour
// Au premier passage après comm_point_heure (Paris), pendant 3 h au plus (un déploiement ou une panne ne l'envoie pas le
// soir). Tout vient de la base, sans appel à l'IA. Rien à dire : pas d'envoi. Envoi en échec : nouvel essai au passage suivant.
const WINDOW_MIN = 180;
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const MARK = "point";

export async function morningPoint(db, env, { at = new Date(), send = sendNtfy } = {}) {
  if (!env.NTFY_TOPIC) return "sans ntfy";
  const s = await commSettings(db), p = parisNow(at), late = mins(p.time) - mins(s.comm_point_heure);
  if (late < 0 || late >= WINDOW_MIN) return "hors horaire";
  if (await db.prepare("SELECT 1 FROM comm_usage WHERE day = ? AND metric = ?").bind(p.date, MARK).first()) return "déjà fait";
  const all = async (sql, ...b) => (await db.prepare(sql).bind(...b).all()).results;
  const src = (x) => `${CHANNEL_LABEL[x.channel] || x.channel} · ${x.chat_name || "?"}`;
  const open = `SELECT a.*, ch.channel, ch.name AS chat_name ${ALERT_FROM} WHERE a.level = 'alerte' AND a.handled_at IS NULL`;
  const urgent = await all(`${open} AND ${urgentSql(at)} ORDER BY a.created_at DESC`);
  const others = await all(`${open} AND NOT ${urgentSql(at)} ORDER BY a.created_at DESC`);
  const today = [
    ...(await all(`SELECT a.event_time AS t, COALESCE(a.event_title, a.summary) AS title ${ALERT_FROM} WHERE a.event_date = ? AND a.level IN ('alerte', 'a_ranger') AND a.closed_by IS NULL`, p.date)),
    ...(await all(`${TASK_SELECT} WHERE t.status = 'a_faire' AND t.due_date = ?`, p.date)).map((x) => ({ t: x.due_time, title: x.title })),
  ].sort((a, b) => (a.t || "").localeCompare(b.t || ""));
  const late_ = (await db.prepare("SELECT COUNT(*) n FROM tasks WHERE status = 'a_faire' AND due_date < ?").bind(p.date).first()).n;
  const replies = await all(pendingRepliesSql("1"), replyCutoff(s, at));
  const closed = await all(`SELECT a.summary, a.closed_reason ${ALERT_FROM} WHERE a.closed_by IS NOT NULL AND a.handled_at >= ? ORDER BY a.handled_at DESC`, new Date(at.getTime() - 86400_000).toISOString().slice(0, 19) + "Z");
  const sec = (title, lines, n = 5) => (lines.length ? `${title}\n${lines.slice(0, n).map((l) => "• " + l).join("\n")}${lines.length > n ? `\n+ ${lines.length - n} autres` : ""}` : "");
  const parts = [
    sec("Urgent", urgent.map((a) => `${src(a)} : ${excerpt(a.summary, 140)}`)),
    sec("Aujourd'hui", today.map((x) => `${x.t ? shortTime(x.t) + " " : ""}${excerpt(x.title, 100)}`)),
    late_ ? `${late_} tâche${late_ > 1 ? "s" : ""} en retard` : "",
    sec("À voir", others.map((a) => `${src(a)} : ${excerpt(a.summary, 120)}`), 4),
    sec("On attend ta réponse", replies.map((m) => `${m.author_name} (${CHANNEL_LABEL[m.channel] || m.channel}) : ${excerpt(m.text, 80)}`), 4),
    sec("Réglé sans toi", closed.map((a) => `${excerpt(a.summary, 80)} (${excerpt(a.closed_reason, 80)})`), 4),
  ].filter(Boolean);
  if (parts.length) {
    const base = String(env.PUBLIC_URL || "").replace(/\/+$/, "");
    // ntfy refuse au-delà de 4 096 octets : le texte est borné en octets, pas en caractères.
    let message = parts.join("\n\n");
    while (new TextEncoder().encode(message).length > 3500) message = message.slice(0, Math.floor(message.length * 0.9)) + "…";
    let ok = false;
    try { ok = await send(env, { topic: env.NTFY_TOPIC, title: "Point du matin", message, priority: urgent.length ? 4 : 3, tags: ["sunrise"], ...(base ? { click: `${base}/admin?vue=canaux` } : {}) }); } catch { ok = false; }
    if (!ok) return "échec";
  }
  await db.prepare("INSERT OR IGNORE INTO comm_usage(day, metric, value) VALUES (?, ?, 1)").bind(p.date, MARK).run();
  return parts.length ? "envoyé" : "rien à dire";
}
