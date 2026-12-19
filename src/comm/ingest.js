import { sha256hex } from "../auth/keys.js";
import { blockedMessage, checkQuota } from "../quota/guard.js";
import { now } from "../util.js";
import { setAccount } from "./collect.js";
import { ingest, validateMessage } from "./store.js";
import { addUsage } from "./usage.js";

// ------------------------------------------------------------------ POST /comm/ingest : envoi de l'appli Android compagnon
// En-tête Authorization: Bearer <clé d'appareil> (jamais dans l'URL). La clé ne donne qu'un droit : écrire des messages des
// canaux sms, call, notification et outlook (notifications de l'appli Outlook, décision du 19/12). Aucune lecture.
// Réponses : 200 { ok, accepted, duplicates, rejected } ; 400 JSON invalide ; 401 clé inconnue ou révoquée ; 413 corps trop
// gros (256 Ko, 100 messages) ; 429 seuil de quota atteint. Un message invalide ou d'un canal interdit est compté dans
// `rejected` (l'appli le retire de sa file : il ne passerait jamais).
export const DEVICE_CHANNELS = ["sms", "call", "notification", "outlook"];
export const MAX_BODY = 256 * 1024;
export const MAX_MESSAGES = 100;
const json = (status, body) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function handleIngest(request, env) {
  const db = env.DB;
  if (request.method !== "POST") return json(405, { ok: false, erreur: "Méthode non autorisée." });
  const m = /^Bearer\s+([0-9a-f]{64})$/i.exec(request.headers.get("Authorization") || "");
  const device = m && await db.prepare("SELECT id FROM comm_devices WHERE key_hash = ? AND revoked_at IS NULL").bind(await sha256hex(m[1].toLowerCase())).first();
  if (!device) return json(401, { ok: false, erreur: "Clé d'appareil inconnue ou révoquée." });
  const q = await checkQuota(db, env);
  if (q.blocked.length) return json(429, { ok: false, erreur: blockedMessage(q) });
  if (Number(request.headers.get("Content-Length") || 0) > MAX_BODY) return json(413, { ok: false, erreur: "Corps trop gros (256 Ko au plus)." });
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > MAX_BODY) return json(413, { ok: false, erreur: "Corps trop gros (256 Ko au plus)." });
  let body;
  try { body = JSON.parse(raw); } catch { return json(400, { ok: false, erreur: "JSON invalide." }); }
  if (!body || !Array.isArray(body.messages)) return json(400, { ok: false, erreur: "JSON invalide : { messages: [...] } attendu." });
  if (body.messages.length > MAX_MESSAGES) return json(413, { ok: false, erreur: `${MAX_MESSAGES} messages au plus par envoi.` });
  const ok = [];
  for (const msg of body.messages) {
    const v = validateMessage(msg, DEVICE_CHANNELS);
    if (v.msg) ok.push(v.msg);
  }
  const r = await ingest(db, ok);
  const ts = now();
  await db.prepare("UPDATE comm_devices SET last_seen_at = ? WHERE id = ?").bind(ts, device.id).run();
  for (const c of new Set(ok.map((x) => x.channel))) await setAccount(db, c, { status: "connecte", last_sync: ts, last_error: null });
  if (r.accepted) await addUsage(db, { messages: r.accepted });
  return json(200, { ok: true, accepted: r.accepted, duplicates: r.duplicates, ignored: r.ignored, rejected: body.messages.length - ok.length });
}
