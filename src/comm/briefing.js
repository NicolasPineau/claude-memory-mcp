import { parisNow, shortDate, shortTime } from "../db/tasks.js";
import { pendingRepliesSql, replyCutoff } from "./analyze.js";
import { budgetState } from "./claude.js";
import { CHANNEL_LABEL } from "./notify.js";
import { commSettings } from "./settings.js";
import { MSG_GROUP, UNREADABLE } from "./store.js";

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

// Urgent : fiche Critique, action demandée sous 24 h d'après le message, ou échéance dans les 24 h. Une alerte dont
// l'échéance est passée n'est plus urgente. Dates en heure de Paris, calculées ici : la condition ne contient aucun texte externe.
export function urgentSql(at = new Date()) {
  const a = parisNow(at), b = parisNow(new Date(at.getTime() + 86400_000));
  const passed = `(a.event_date IS NOT NULL AND a.event_date || ' ' || COALESCE(a.event_time, '23:59') < '${a.date} ${a.time}')`;
  const soon = `(a.event_date IS NOT NULL AND a.event_date || ' ' || COALESCE(a.event_time, '00:00') <= '${b.date} ${b.time}')`;
  return `(a.priority = 'critique' OR ((a.urgent = 1 OR ${soon}) AND NOT ${passed}))`;
}

export async function urgentAlerts(db, acl, scope, at = new Date()) {
  return (await db.prepare(`SELECT a.id, a.summary, ch.channel, ch.name AS chat_name ${ALERT_FROM} WHERE a.level = 'alerte' AND a.handled_at IS NULL AND ${urgentSql(at)} AND ${acl.sqlIn(MSG_GROUP, scope)} ORDER BY a.created_at DESC`).all()).results;
}

export async function openAlertCount(db, acl, scope, extra = "1") {
  return (await db.prepare(`SELECT COUNT(*) n ${ALERT_FROM} WHERE a.level = 'alerte' AND a.handled_at IS NULL AND ${acl.sqlIn(MSG_GROUP, scope)} AND ${extra}`).first()).n;
}

export async function pendingReplies(db, acl, scope, { at = new Date(), hours = null, extra = "1", params = [], limit = 1000 } = {}) {
  const s = await commSettings(db);
  return (await db.prepare(pendingRepliesSql(`${acl.sqlIn(MSG_GROUP, scope)} AND ${extra}`) + " LIMIT ?").bind(replyCutoff(s, at, hours), ...params, limit).all()).results;
}

// Pannes qui empêchent le module de tout voir (session expirée, relais en échec, appli muette, analyse arrêtée).
// Une ligne courte chacune ; [] si tout va bien. Pas de contenu de message : visible quel que soit le groupe.
export async function healthLines(db, env = {}, at = new Date()) {
  const out = [];
  const accs = (await db.prepare("SELECT channel, status FROM comm_accounts WHERE status = 'expire' OR (status = 'erreur' AND fail_count >= 3) ORDER BY channel").all()).results;
  for (const a of accs) out.push(`${CHANNEL_LABEL[a.channel] || a.channel} : ${a.status === "expire" ? "session expirée, à reconnecter" : "en échec répété"} (/admin › Canaux)`);
  // Contacts Google : connexion antérieure à la V2 (droit manquant) ou erreur de l'API People (API à activer…).
  const gmail = await db.prepare("SELECT status FROM comm_accounts WHERE channel = 'gmail' AND secret_enc IS NOT NULL").first();
  if (gmail && gmail.status !== "deconnecte" && gmail.status !== "expire") {
    const gc = Object.fromEntries((await db.prepare("SELECT key, value FROM settings WHERE key IN ('gc_scope', 'gc_error')").all()).results.map((r) => [r.key, r.value]));
    if (gc.gc_scope !== "1") out.push("Contacts Google : reconnecte Google pour donner le droit sur les contacts (/admin › Canaux)");
    else if (gc.gc_error) out.push(`Contacts Google : ${gc.gc_error}`);
  }
  // Messages WhatsApp non déchiffrés depuis 48 h : nombre seul (la conversation se lit avec comm_search « illisible »).
  const unread = (await db.prepare("SELECT COUNT(*) n FROM comm_messages WHERE channel = 'whatsapp' AND text = ? AND sent_at >= ?").bind(UNREADABLE, new Date(at.getTime() - 2 * 86400_000).toISOString().slice(0, 19) + "Z").first()).n;
  if (unread) out.push(`WhatsApp : ${unread} message${unread > 1 ? "s" : ""} illisible${unread > 1 ? "s" : ""} depuis 48 h, à lire sur le téléphone (comm_search « illisible »)`);
  const limit = new Date(at.getTime() - 86400_000).toISOString().slice(0, 19) + "Z";
  const silent = (await db.prepare("SELECT name FROM comm_devices WHERE revoked_at IS NULL AND COALESCE(last_seen_at, created_at) < ? ORDER BY name").bind(limit).all()).results;
  for (const d of silent) out.push(`Appli Android « ${d.name} » muette depuis plus de 24 h`);
  const waiting = await db.prepare("SELECT 1 FROM comm_messages WHERE analyzed = 0 LIMIT 1").first();
  if (waiting) {
    const s = await commSettings(db);
    if (!env.ANTHROPIC_API_KEY) out.push("Analyse inactive : secret ANTHROPIC_API_KEY absent (aucune alerte)");
    else if (s.comm_api_suspendue === "1") out.push("Analyse suspendue : clé API refusée (/admin › Canaux)");
    else if ((await budgetState(db, s, at)).ratio >= 1) out.push("Analyse arrêtée : budget API du mois atteint (/admin › Canaux)");
  }
  return out;
}

// Lignes ajoutées aux rappels de list_projects (noms_seulement) : « Urgent » (à dire dans toute conversation), puis
// « Canaux » (compteurs, pour le mode coach) ; "" si tout est à zéro.
export async function channelsLine(db, acl, scope, env = {}) {
  const alerts = await openAlertCount(db, acl, scope);
  const replies = (await pendingReplies(db, acl, scope)).length;
  const issues = acl.readable.size ? (await healthLines(db, env)).length : 0;
  if (!alerts && !replies && !issues) return "";
  const urgent = alerts ? await urgentAlerts(db, acl, scope) : [];
  const head = urgent.length ? `Urgent : ${urgent.slice(0, 3).map((a) => `#${a.id} ${CHANNEL_LABEL[a.channel] || a.channel} · ${a.chat_name} : ${excerpt(a.summary, 140)}`).join(" | ")}${urgent.length > 3 ? ` | + ${urgent.length - 3} autres` : ""}\n` : "";
  const parts = [];
  if (alerts) parts.push(`${alerts} alerte${alerts > 1 ? "s" : ""}`);
  if (replies) parts.push(`${replies} réponse${replies > 1 ? "s" : ""} en attente`);
  if (issues) parts.push(`${issues} panne${issues > 1 ? "s" : ""}`);
  return `${head}Canaux : ${parts.join(", ")} (comm_briefing)`;
}
