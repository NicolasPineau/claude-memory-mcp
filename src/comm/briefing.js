import { parisNow, shortDate, shortTime } from "../db/tasks.js";
import { pendingRepliesSql, replyCutoff } from "./analyze.js";
import { commSettings } from "./settings.js";
import { MSG_GROUP } from "./store.js";

// ------------------------------------------------------------------ vues communes aux outils MCP du module Communications
// Toutes les requêtes passent par MSG_GROUP (groupe de la conversation suivie, sinon du contact) et acl.sqlIn().
export const ALERT_FROM = `FROM comm_alerts a JOIN comm_chats ch ON ch.id = a.chat_id LEFT JOIN comm_messages x ON x.id = a.message_id LEFT JOIN comm_contacts co ON co.id = x.contact_id`;

// « 18/12 14h30 » (heure de Paris).
export function when(iso, today = parisNow().date) {
  const p = parisNow(new Date(iso));
  return `${shortDate(p.date, today)} ${shortTime(p.time)}`;
}

export function age(iso, at = new Date()) {
  const min = Math.max(0, Math.round((at.getTime() - Date.parse(iso)) / 60_000));
  return min < 60 ? `${min} min` : min < 48 * 60 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} j`;
}

export const excerpt = (t, n = 160) => {
  const s = String(t ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
};

export async function openAlertCount(db, acl, scope, extra = "1") {
  return (await db.prepare(`SELECT COUNT(*) n ${ALERT_FROM} WHERE a.level = 'alerte' AND a.handled_at IS NULL AND ${acl.sqlIn(MSG_GROUP, scope)} AND ${extra}`).first()).n;
}

export async function pendingReplies(db, acl, scope, { at = new Date(), hours = null, extra = "1", params = [], limit = 1000 } = {}) {
  const s = await commSettings(db);
  return (await db.prepare(pendingRepliesSql(`${acl.sqlIn(MSG_GROUP, scope)} AND ${extra}`) + " LIMIT ?").bind(replyCutoff(s, at, hours), ...params, limit).all()).results;
}

// Ligne « Canaux » ajoutée aux rappels de list_projects (noms_seulement) ; "" si tout est à zéro.
export async function channelsLine(db, acl, scope) {
  const alerts = await openAlertCount(db, acl, scope);
  const replies = (await pendingReplies(db, acl, scope)).length;
  if (!alerts && !replies) return "";
  const parts = [];
  if (alerts) parts.push(`${alerts} alerte${alerts > 1 ? "s" : ""}`);
  if (replies) parts.push(`${replies} réponse${replies > 1 ? "s" : ""} en attente`);
  return `Canaux : ${parts.join(", ")} (comm_briefing)`;
}
