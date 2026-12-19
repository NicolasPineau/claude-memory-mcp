import { inWindow, sendNtfy, signLink, verifyLink } from "../alerts/ntfy.js";
import { escHtml } from "../admin/page.js";
import { parisNow } from "../db/tasks.js";
import { now } from "../util.js";
import { commSettings } from "./settings.js";
import { utcDay } from "./usage.js";

// ------------------------------------------------------------------ alertes ntfy des canaux (jamais par WhatsApp ni par mail)
// Critique : tout de suite, jour et nuit. Important et Normal : dans la plage comm_alerte_debut–comm_alerte_fin (heure de
// Paris), regroupées en un seul envoi quand il y en a plusieurs. Envoi en échec : sent_at reste vide, nouvel essai au
// passage suivant. 20 alertes au plus par passage.
export const LINK_PREFIX = "comm:";
const MAX_PER_RUN = 20;
const MAX_MSG = 3500; // ntfy refuse au-delà de 4 096 octets
const PRIO = { critique: 5, important: 4, normal: 3 };
const RANK = { critique: 0, important: 1, normal: 2 };
export const CHANNEL_LABEL = { whatsapp: "WhatsApp", gmail: "Gmail", outlook: "Outlook", sms: "SMS", call: "Appel", notification: "Notification", telegram: "Telegram", signal: "Signal", tel: "Téléphone" };

const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const fr = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const proposal = (a) => (a.event_date ? `Proposition : ${a.event_title || "événement"} le ${fr(a.event_date)}${a.event_time ? " à " + a.event_time.replace(":", "h") : ""}` : "");
export const alertTitle = (a) => `${CHANNEL_LABEL[a.channel] || a.channel} · ${a.chat_name || a.contact_name || "?"}`;

export function alertMessage(env, a, token) {
  const msg = {
    topic: env.NTFY_TOPIC,
    title: (a.priority === "critique" ? "!! " : "") + alertTitle(a),
    message: cut([a.summary, a.reason ? `Raison : ${a.reason}` : "", proposal(a)].filter(Boolean).join("\n"), MAX_MSG),
    priority: PRIO[a.priority] || 3,
    tags: ["speech_balloon"],
  };
  const base = String(env.PUBLIC_URL || "").replace(/\/+$/, "");
  if (base && token) {
    msg.click = `${base}/c/${token}`;
    msg.actions = [{ action: "http", label: "Traité", url: `${base}/c/${token}/traite`, method: "POST", clear: true }];
  }
  return msg;
}

export function groupedMessage(env, list) {
  const top = list.reduce((p, a) => Math.min(p, RANK[a.priority] ?? 2), 2);
  const msg = {
    topic: env.NTFY_TOPIC,
    title: `Canaux : ${list.length} alertes`,
    message: cut(list.map((a) => `• ${alertTitle(a)} : ${a.summary}${a.event_date ? ` (${proposal(a)})` : ""}`).join("\n"), MAX_MSG),
    priority: [5, 4, 3][top],
    tags: ["speech_balloon"],
  };
  // Pas de bouton « Traité » par alerte dans un envoi groupé : le clic ouvre la liste dans /admin (« Tout traiter »).
  const base = String(env.PUBLIC_URL || "").replace(/\/+$/, "");
  if (base) msg.click = `${base}/admin?vue=canaux`;
  return msg;
}

const ALERT_SELECT = `SELECT a.*, ch.channel, ch.name AS chat_name, co.name AS contact_name FROM comm_alerts a
  LEFT JOIN comm_chats ch ON ch.id = a.chat_id LEFT JOIN comm_messages x ON x.id = a.message_id LEFT JOIN comm_contacts co ON co.id = x.contact_id`;

export async function sendCommAlerts(db, env, { at = new Date(), send = sendNtfy } = {}) {
  if (!env.NTFY_TOPIC) return 0;
  const s = await commSettings(db);
  const open = inWindow(parisNow(at).time, s.comm_alerte_debut, s.comm_alerte_fin);
  const rows = (await db.prepare(`${ALERT_SELECT} WHERE a.level = 'alerte' AND a.sent_at IS NULL AND a.handled_at IS NULL
    ORDER BY CASE a.priority WHEN 'critique' THEN 0 WHEN 'important' THEN 1 ELSE 2 END, a.created_at, a.id LIMIT ?`).bind(MAX_PER_RUN).all()).results;
  const ts = new Date(at).toISOString().slice(0, 19) + "Z";
  const mark = (ids) => db.batch(ids.map((id) => db.prepare("UPDATE comm_alerts SET sent_at = ? WHERE id = ?").bind(ts, id)));
  const trySend = async (msg) => { try { return await send(env, msg); } catch { return false; } };
  let sent = 0;
  for (const a of rows.filter((r) => r.priority === "critique")) {
    if (await trySend(alertMessage(env, a, await signLink(env, LINK_PREFIX, a.id, at.getTime())))) { await mark([a.id]); sent++; }
  }
  const rest = open ? rows.filter((r) => r.priority !== "critique") : [];
  if (rest.length === 1) {
    if (await trySend(alertMessage(env, rest[0], await signLink(env, LINK_PREFIX, rest[0].id, at.getTime())))) { await mark([rest[0].id]); sent++; }
  } else if (rest.length > 1 && (await trySend(groupedMessage(env, rest)))) {
    await mark(rest.map((a) => a.id));
    sent += rest.length;
  }
  return sent;
}

// Marque des alertes traitées. Leur message ne compte plus comme « réponse en attente » (le canal ne voit pas toujours la
// réponse : SMS envoyés, Outlook, appels rappelés) ; dans une conversation privée, les messages plus anciens non plus.
export async function handleAlerts(db, ids, ts = now()) {
  const list = ids.map(Number).filter(Number.isInteger);
  if (!list.length) return;
  await db.batch([
    db.prepare(`UPDATE comm_messages SET needs_reply = 0 WHERE needs_reply = 1 AND id IN (SELECT y.id FROM comm_alerts a JOIN comm_messages x ON x.id = a.message_id
      JOIN comm_chats ch ON ch.id = x.chat_id JOIN comm_messages y ON y.chat_id = x.chat_id AND (y.id = x.id OR (ch.kind = 'prive' AND y.sent_at <= x.sent_at)) WHERE a.id IN (${list.join(",")}))`),
    db.prepare(`UPDATE comm_alerts SET handled_at = COALESCE(handled_at, ?) WHERE id IN (${list.join(",")})`).bind(ts),
  ]);
}

// Alerte « système » du module (relais en panne, budget, clé API…), envoyée une seule fois par `period` (jour ou mois UTC)
// pour une même `key`. Renvoie true si elle est partie (ou déjà partie).
export async function systemAlert(db, env, key, text, { at = new Date(), period = "day", send = sendNtfy, priority = 4 } = {}) {
  const p = period === "month" ? utcDay(at).slice(0, 7) : period === "once" ? "-" : utcDay(at);
  if (await db.prepare("SELECT 1 FROM comm_usage WHERE day = ? AND metric = ?").bind(p, "alert:" + key).first()) return true;
  if (!env.NTFY_TOPIC) return false;
  let ok = false;
  try { ok = await send(env, { topic: env.NTFY_TOPIC, title: "Memory · Canaux", message: text, priority, tags: ["warning"] }); } catch { ok = false; }
  if (ok) await db.prepare("INSERT OR IGNORE INTO comm_usage(day, metric, value) VALUES (?, ?, 1)").bind(p, "alert:" + key).run();
  return ok;
}

// Oublie qu'une alerte système a été envoyée (ex. WhatsApp relié : la prochaine expiration alertera de nouveau).
export const resetSystemAlert = (db, key) => db.prepare("DELETE FROM comm_usage WHERE metric = ?").bind("alert:" + key).run();

// ------------------------------------------------------------------ liens des notifications : /c/<jeton>[/traite]
const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'" };
const text = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...HEADERS } });

export async function handleCommLink(request, env, parts) {
  const db = env.DB;
  const id = await verifyLink(env, LINK_PREFIX, parts[1]);
  if (!id) return text("Lien invalide ou expiré.", 404);
  const a = await db.prepare(`${ALERT_SELECT} WHERE a.id = ?`).bind(id).first();
  if (!a) return text("Alerte introuvable.", 404);
  if (parts[2] === "traite") {
    if (request.method !== "POST") return text("Méthode non autorisée.", 405);
    await handleAlerts(db, [id]);
    return text("Traité.");
  }
  if (parts[2]) return text("Action inconnue.", 404);
  if (request.method !== "GET") return text("Méthode non autorisée.", 405);
  return new Response(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escHtml(alertTitle(a))}</title>
<style>:root{color-scheme:light dark}body{margin:0;padding:16px;font:16px/1.45 system-ui,sans-serif}section{max-width:520px;margin:auto}button{font:inherit;padding:12px;width:100%;border-radius:10px}</style></head><body><section>
<h1 style="font-size:1.2rem">${escHtml(alertTitle(a))}</h1><p>${escHtml(a.summary)}</p><p style="opacity:.7">${escHtml(a.reason)}</p>${a.event_date ? `<p>${escHtml(proposal(a))}</p>` : ""}
<p>${a.handled_at ? "Déjà traité." : '<button id="b">Traité</button>'}</p></section>
<script>const b=document.getElementById("b");if(b)b.onclick=async()=>{const r=await fetch(location.pathname.replace(/\\/$/,"")+"/traite",{method:"POST"});b.outerHTML=await r.text()}</script></body></html>`,
  { headers: { "Content-Type": "text/html; charset=utf-8", ...HEADERS } });
}
