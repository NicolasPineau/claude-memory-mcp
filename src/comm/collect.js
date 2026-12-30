import { now } from "../util.js";
import { UNREADABLE, applyReads, ingest, validateMessage } from "./store.js";
import { addUsage } from "./usage.js";
import { SYNC_DEADLINE_MS } from "./relay.js";

// ------------------------------------------------------------------ collecte des canaux
export const getAccount = (db, channel) => db.prepare("SELECT * FROM comm_accounts WHERE channel = ?").bind(channel).first();

export async function setAccount(db, channel, fields) {
  const f = { ...fields, updated_at: now() }, cols = Object.keys(f);
  await db.prepare("INSERT OR IGNORE INTO comm_accounts(channel, updated_at) VALUES (?, ?)").bind(channel, f.updated_at).run();
  await db.prepare(`UPDATE comm_accounts SET ${cols.map((c) => c + " = ?").join(", ")} WHERE channel = ?`).bind(...Object.values(f), channel).run();
}

export const relayStub = (env) => env.COMM_RELAY?.getByName("whatsapp");

// Valide et stocke un lot venu d'un adaptateur ; les messages invalides sont comptés et écartés.
export async function storeBatch(db, channel, messages, chats = [], at = new Date()) {
  const ok = [];
  let invalid = 0;
  for (const m of messages) {
    const v = validateMessage({ ...m, channel });
    if (v.error) invalid++; else ok.push(v.msg);
  }
  const r = await ingest(db, ok, { chats: chats.filter((c) => c?.source_id).map((c) => ({ ...c, channel })), at });
  if (r.accepted) await addUsage(db, { messages: r.accepted });
  const unreadable = ok.filter((m) => m.text === UNREADABLE).length;
  return { ...r, invalid, ...(unreadable ? { unreadable } : {}) };
}

// Synchro WhatsApp : réveille le relais, stocke le lot, confirme (ack), met à jour l'état du compte.
// Renvoie { status: ok | expire | erreur | ignore, accepted, … }. Ne lève pas d'exception.
// `send` : messages à envoyer pendant cette synchro (src/comm/send.js) ; le résultat porte `sent`, `unsure` et `replay`.
export async function collectWhatsApp(db, env, { at = new Date(), relay = relayStub(env), send = null } = {}) {
  const acc = await getAccount(db, "whatsapp");
  if (!relay) return { status: "ignore", reason: "relais non configuré" };
  if (acc?.status === "expire" || acc?.status === "deconnecte") return { status: "ignore", reason: "WhatsApp non lié" };
  const ts = new Date(at).toISOString().slice(0, 19) + "Z";
  let r;
  try { r = await relay.sync({ since: acc?.cursor || null, ...(send ? { send, maxSeconds: 60 } : {}) }); }
  // Appel interrompu (DO redémarré, délai) : le container a pu tourner sans que sa durée revienne. Le compteur du jour
  // prend alors la durée maximale d'une synchro : le plafond ne doit jamais être sous-estimé.
  catch (e) { r = { status: "error", error: e.message, seconds: Math.round(SYNC_DEADLINE_MS / 1000), ...(send ? { unsure: true } : {}) }; }
  const sending = { ...(r.sent ? { sent: r.sent } : {}), ...(r.unsure ? { unsure: true } : {}), ...(r.replay ? { replay: true } : {}) };
  if (r.seconds) await addUsage(db, { container_seconds: r.seconds }, at);
  if (r.status === "logged_out") {
    await setAccount(db, "whatsapp", { status: "expire", last_attempt: ts, last_error: r.error || "session expirée" });
    return { status: "expire", error: r.error };
  }
  if (r.status !== "ok") {
    await setAccount(db, "whatsapp", { status: "erreur", last_attempt: ts, last_error: String(r.error || "erreur").slice(0, 300), fail_count: (acc?.fail_count || 0) + 1 });
    return { status: "erreur", error: r.error, fail_count: (acc?.fail_count || 0) + 1, ...sending };
  }
  const s = await storeBatch(db, "whatsapp", r.messages || [], r.chats || [], at);
  await applyReads(db, r.reads);
  await relay.ack(r.batch_id ?? null);
  const cursor = s.last && (!acc?.cursor || s.last > acc.cursor) ? s.last : acc?.cursor ?? null;
  await setAccount(db, "whatsapp", { status: "connecte", cursor, last_sync: ts, last_attempt: ts, last_error: null, fail_count: 0 });
  return { status: "ok", ...s, ...(r.dropped ? { dropped: r.dropped } : {}), ...sending };
}
