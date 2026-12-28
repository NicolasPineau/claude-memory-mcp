import { matches, words } from "../calls/store.js";
import { deviceOf, json, refusal } from "./ingest.js";
import { commSettings, settingInt } from "./settings.js";
import { now } from "../util.js";

// ------------------------------------------------------------------ POST /comm/signal : le téléphone prévient qu'un WhatsApp est arrivé
// L'appli Android lit les notifications : elle dit « nouveau message de X » (le titre, jamais le texte), et le container du
// relais WhatsApp ne démarre qu'à ce moment-là, au lieu d'être réveillé toutes les 5 ou 30 min pour rien.
// Corps : { ecoute: true | false, titres: ["Nom", "Groupe: Nom"] }. `ecoute` : Android confirme que l'appli est branchée sur
// les notifications (envoyé toutes les 15 min environ, même sans message).
// Un silence n'est jamais pris pour une panne : on ne se fie qu'à des preuves.
//   - le téléphone a confirmé son écoute depuis moins de FRESH_MS ;
//   - aucun message lu par le relais n'a été manqué par le téléphone depuis DOUBT_MS (voir checkMissed).
// Sinon, retour aux vérifications régulières.
export const FRESH_MS = 2 * 3600_000;
export const DOUBT_MS = 2 * 3600_000;
export const CHECK_MS = 2 * 3600_000; // vérification du relais même sans signal : conversations en sourdine, réponses envoyées
const REPLY_MS = 6 * 3600_000;
const GAP_MS = 4 * 60_000; // conversation animée : au plus un réveil toutes les 4 min
const K = { ecoute: "comm_sig_ecoute", tout: "comm_sig_message", rapide: "comm_sig_rapide", lu: "comm_sig_lu", doute: "comm_sig_doute" };

const put = (db, k, v) => db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, String(v)).run();
export async function signalState(db) {
  const rows = (await db.prepare(`SELECT key, value FROM settings WHERE key IN (${Object.values(K).map(() => "?").join(", ")})`).bind(...Object.values(K)).all()).results;
  return Object.fromEntries(Object.entries(K).map(([n, k]) => [n, Number(rows.find((r) => r.key === k)?.value) || 0]));
}

// Le téléphone fait-il foi en ce moment ?
export const reliable = (g, at) => at.getTime() - g.ecoute < FRESH_MS && at.getTime() - g.doute >= DOUBT_MS;

// Noms des fiches WhatsApp : rapides (rythme sous 30 min) et autres.
async function names(db) {
  const s = await commSettings(db), f = ["maximale", "critique", "important", "normal"].map((p) => settingInt(s, "comm_freq_" + p));
  const freq = (t) => `COALESCE(${t}.freq_min, CASE WHEN ${t}.top = 1 THEN ? WHEN ${t}.priority = 'critique' THEN ? WHEN ${t}.priority = 'important' THEN ? ELSE ? END)`;
  const rows = (await db.prepare(`SELECT c.name, c.memory_name, c.google_name, c.seen_name, c.mode, ${freq("c")} AS freq FROM comm_contacts c WHERE EXISTS (SELECT 1 FROM comm_identities i WHERE i.contact_id = c.id AND i.channel = 'whatsapp')
    UNION ALL SELECT ch.name, NULL, NULL, NULL, ch.mode, ${freq("ch")} FROM comm_chats ch WHERE ch.channel = 'whatsapp' AND ch.kind = 'groupe'`).bind(...f, ...f).all()).results;
  const out = { rapides: [], autres: [] };
  for (const r of rows) out[r.mode !== "jamais" && r.freq % 30 !== 0 ? "rapides" : "autres"].push(...[r.name, r.memory_name, r.google_name, r.seen_name].filter((n) => words(n).length).map((n) => n.replaceAll(",", " ")));
  return out;
}

// Une conversation rapide est-elle concernée ? Un nom inconnu compte comme rapide : le carnet du téléphone peut porter un
// surnom, et mieux vaut un réveil pour rien qu'un message urgent en retard.
export function isFast(title, n) {
  const t = String(title).replaceAll(",", " ");
  const same = (x) => matches(x, t) || matches(t, x);
  return n.rapides.length > 0 && (n.rapides.some(same) || !n.autres.some(same));
}

export async function handleSignal(request, env) {
  const db = env.DB, device = await deviceOf(request, db), no = await refusal(request, env, device);
  if (no) return no;
  let b;
  try { b = await request.json(); } catch { b = null; }
  if (typeof b?.ecoute !== "boolean" || !Array.isArray(b.titres ?? [])) return json(400, { ok: false, erreur: "Attendu : { ecoute: true | false, titres: [...] }." });
  const t = Date.now(), titles = (b.titres ?? []).filter((x) => typeof x === "string" && words(x).length).slice(0, 50).map((x) => x.slice(0, 200));
  await put(db, K.ecoute, b.ecoute ? t : 0);
  if (titles.length) {
    await put(db, K.tout, t);
    const n = await names(db);
    if (titles.some((x) => isFast(x, n))) await put(db, K.rapide, t);
  }
  await db.prepare("UPDATE comm_devices SET last_seen_at = ? WHERE id = ?").bind(now(), device.id).run();
  return json(200, { ok: true });
}

// Passage normal (minutes 00 et 30) : faut-il réveiller le relais ?
export async function regularDue(db, at) {
  const g = await signalState(db);
  if (!reliable(g, at) || g.tout > g.lu || at.getTime() - g.lu >= CHECK_MS - 60_000) return true;
  // Une fiche rapide existe : contrôle toutes les 30 min quoi qu'il arrive, au cas où WhatsApp serait arrêté sur le téléphone.
  if ((await names(db)).rapides.length) return true;
  // Réponse attendue récente : Nicolas a peut-être déjà répondu, et ses propres messages n'affichent aucune notification.
  return !!(await db.prepare("SELECT 1 FROM comm_messages m JOIN comm_chats c ON c.id = m.chat_id WHERE m.needs_reply = 1 AND c.channel = 'whatsapp' AND m.sent_at > ? LIMIT 1")
    .bind(new Date(at.getTime() - REPLY_MS).toISOString().slice(0, 19) + "Z").first());
}

// Passage de chaque minute : null si le téléphone ne fait pas foi (retour au rythme de 5 min), sinon réveiller ou non.
export async function fastDue(db, at) {
  const g = await signalState(db);
  return reliable(g, at) ? g.rapide > g.lu && at.getTime() - g.lu >= GAP_MS : null;
}

// Après une synchro réussie, commencée à `at`. Un message rapide reçu alors que le téléphone était censé écouter, mais
// sans aucun signal depuis : le téléphone a manqué quelque chose, on ne s'y fie plus pendant DOUBT_MS.
export async function afterSync(db, at) {
  const g = await signalState(db), t = at.getTime();
  if (g.lu && reliable(g, at)) {
    const s = await commSettings(db), f = ["maximale", "critique", "important", "normal"].map((p) => settingInt(s, "comm_freq_" + p));
    const m = await db.prepare(`SELECT MAX(m.sent_at) AS last FROM comm_messages m JOIN comm_chats ch ON ch.id = m.chat_id JOIN comm_contacts c ON c.id = m.contact_id
      WHERE ch.channel = 'whatsapp' AND ch.kind = 'prive' AND m.from_me = 0 AND m.sent_at > ? AND m.sent_at < ? AND c.mode <> 'jamais'
        AND COALESCE(c.freq_min, CASE WHEN c.top = 1 THEN ? WHEN c.priority = 'critique' THEN ? WHEN c.priority = 'important' THEN ? ELSE ? END) % 30 <> 0`)
      .bind(iso(g.lu), iso(t - 3 * 60_000), ...f).first();
    if (m?.last && g.tout < Date.parse(m.last) - 60_000) await put(db, K.doute, t);
  }
  await put(db, K.lu, t);
}
const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + "Z";
