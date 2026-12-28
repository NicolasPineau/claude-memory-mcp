import { decryptText, encryptText } from "../comm/crypto.js";
import { b64ToBytes, now } from "../util.js";

// ------------------------------------------------------------------ réveil du téléphone par Firebase (FCM, gratuit)
// Google transporte seulement « il y a un appel n° 12 » ou « un message n° 34 » : jamais un nom, un motif ni un texte. L'appli
// Coach vient ensuite lire le contenu ici, avec sa clé d'appareil.
// Deux fichiers viennent de la console Firebase, déposés dans /admin : google-services.json (réglages publics de l'appli) et
// la clé privée du compte de service, chiffrée en base.
export const PACKAGE = "fr.memoire.compagnon";
const CLIENT = "fcm_client", ACCOUNT = "fcm_compte";
const TOKEN_URL = "https://oauth2.googleapis.com/token", SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TIMEOUT_MS = 8000;

const read = async (db, k) => (await db.prepare("SELECT value FROM settings WHERE key = ?").bind(k).first())?.value;
const write = (db, k, v) => db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v).run();
export async function firebaseClient(db) { try { return JSON.parse(await read(db, CLIENT)); } catch { return null; } }

export async function firebaseState(db) {
  const c = await firebaseClient(db);
  return { appli: !!c, compte: !!(await read(db, ACCOUNT)), projet: c?.projectId || "", appareils: (await db.prepare("SELECT COUNT(*) n FROM comm_devices WHERE push_token IS NOT NULL AND coach = 1 AND revoked_at IS NULL").first()).n };
}

// Range un des deux fichiers, reconnu à son contenu. Renvoie { quoi } ou { error }.
export async function saveFirebase(db, env, text) {
  let j;
  try { j = JSON.parse(text); } catch { return { error: "ce n'est pas un fichier JSON" }; }
  if (j?.type === "service_account") {
    if (typeof j.private_key !== "string" || !/^[^@\s]+@[^@\s]+\.gserviceaccount\.com$/.test(j.client_email || "") || !j.project_id) return { error: "clé de compte de service incomplète" };
    const c = await firebaseClient(db);
    if (c && c.projectId !== j.project_id) return { error: `cette clé vient d'un autre projet Firebase (${j.project_id}) que l'appli (${c.projectId})` };
    try { await signingKey(j.private_key); } catch { return { error: "clé privée illisible" }; }
    await write(db, ACCOUNT, await encryptText(env.MEMORY_SECRET, JSON.stringify({ email: j.client_email, key: j.private_key, project: j.project_id })));
    return { quoi: "compte" };
  }
  if (j?.project_info && Array.isArray(j.client)) {
    const app = j.client.find((x) => x.client_info?.android_client_info?.package_name === PACKAGE);
    if (!app) return { error: `ce fichier n'est pas pour l'appli ${PACKAGE} : vérifie le nom du package dans Firebase` };
    const v = { projectId: j.project_info.project_id, senderId: j.project_info.project_number, appId: app.client_info.mobilesdk_app_id, apiKey: app.api_key?.[0]?.current_key };
    if (Object.values(v).some((x) => typeof x !== "string" || !x)) return { error: "fichier google-services.json incomplet" };
    const acc = await account(db, env);
    if (acc && acc.project !== v.projectId) return { error: `cette appli est dans un autre projet Firebase (${v.projectId}) que la clé (${acc.project})` };
    await write(db, CLIENT, JSON.stringify(v));
    // Les jetons d'un ancien projet ne valent plus rien.
    await db.prepare("UPDATE comm_devices SET push_token = NULL").run();
    return { quoi: "appli" };
  }
  return { error: "fichier non reconnu : il faut google-services.json ou la clé privée du compte de service" };
}
export const dropFirebase = (db) => db.batch([db.prepare("DELETE FROM settings WHERE key IN (?, ?)").bind(CLIENT, ACCOUNT), db.prepare("UPDATE comm_devices SET push_token = NULL")]);

async function account(db, env) {
  const enc = await read(db, ACCOUNT);
  if (!enc) return null;
  try { return JSON.parse(await decryptText(env.MEMORY_SECRET, enc)); } catch { return null; }
}

const url64 = (b) => btoa(typeof b === "string" ? b : String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const signingKey = (pem) => crypto.subtle.importKey("pkcs8", b64ToBytes(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);

let cached = null; // jeton d'accès Google, gardé en mémoire seulement
async function accessToken(acc, at, fetcher) {
  if (cached && cached.email === acc.email && cached.until > at.getTime()) return cached.token;
  const t = Math.floor(at.getTime() / 1000);
  const data = `${url64('{"alg":"RS256","typ":"JWT"}')}.${url64(JSON.stringify({ iss: acc.email, scope: SCOPE, aud: TOKEN_URL, iat: t, exp: t + 3600 }))}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey(acc.key), new TextEncoder().encode(data));
  const r = await fetcher(TOKEN_URL, { method: "POST", body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${data}.${url64(sig)}` }), signal: AbortSignal.timeout(TIMEOUT_MS) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Google refuse la clé Firebase (${r.status} ${j.error || ""})`);
  cached = { email: acc.email, token: j.access_token, until: at.getTime() + 50 * 60_000 };
  return cached.token;
}
export const forgetToken = () => { cached = null; };

// Envoie `data` (chaînes) aux téléphones autorisés. Renvoie le nombre accepté par Google (pas la preuve que ça a sonné).
export async function pushAll(db, env, data, { at = new Date(), ttl = 3600, fetcher = fetch } = {}) {
  const devices = (await db.prepare("SELECT id, push_token FROM comm_devices WHERE push_token IS NOT NULL AND coach = 1 AND revoked_at IS NULL").all()).results;
  if (!devices.length) return 0;
  const acc = await account(db, env);
  if (!acc) return 0;
  let n = 0;
  for (const d of devices) {
    try {
      const r = await fetcher(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(acc.project)}/messages:send`, {
        method: "POST", headers: { Authorization: `Bearer ${await accessToken(acc, at, fetcher)}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS),
        body: JSON.stringify({ message: { token: d.push_token, data, android: { priority: "HIGH", ttl: `${ttl}s` } } }),
      });
      if (r.ok) { n++; continue; }
      const text = await r.text().catch(() => "");
      console.log(`firebase : ${r.status} ${text.replace(/\s+/g, " ").slice(0, 200)}`);
      if (r.status === 401) forgetToken();
      // Appli désinstallée ou jeton changé : on l'oublie, l'appli en donnera un autre.
      if (/UNREGISTERED/.test(text)) await db.prepare("UPDATE comm_devices SET push_token = NULL WHERE id = ? AND push_token = ?").bind(d.id, d.push_token).run();
    } catch (e) { console.log(`firebase : ${e.message}`); }
  }
  return n;
}

// Fait sonner un appel « Claude » (src/calls/engine.js). Périmé après 50 s : un appel ne sonne pas en retard.
export const ring = async (env, call, o = {}) => (await pushAll(env.DB, env, { type: "appel", id: String(call.id) }, { ttl: 50, ...o })) > 0;

// ------------------------------------------------------------------ notifications dans Coach, ntfy en secours
// Le message est gardé ici, le téléphone est prévenu, puis il confirme l'avoir affiché. Sans confirmation au bout de
// FALLBACK_MS, le message part par ntfy : une alerte n'est jamais perdue parce que Coach dort.
export const FALLBACK_MS = 3 * 60_000;
export async function sendCoach(db, env, msg, o = {}) {
  if (!(await db.prepare("SELECT 1 FROM comm_devices WHERE push_token IS NOT NULL AND coach = 1 AND revoked_at IS NULL LIMIT 1").first())) return false;
  const r = await db.prepare("INSERT INTO app_messages(payload, created_at) VALUES (?, ?)").bind(JSON.stringify(msg), now()).run();
  if (await pushAll(db, env, { type: "message", id: String(r.meta.last_row_id) }, o)) return true;
  await db.prepare("DELETE FROM app_messages WHERE id = ?").bind(r.meta.last_row_id).run();
  return false;
}

export async function fallback(db, env, send, at = new Date()) {
  const stamp = (ms) => new Date(ms).toISOString().slice(0, 19) + "Z";
  const rows = (await db.prepare("SELECT id, payload FROM app_messages WHERE shown_at IS NULL AND created_at <= ? ORDER BY id LIMIT 10").bind(stamp(at.getTime() - FALLBACK_MS)).all()).results;
  let n = 0;
  for (const m of rows) if (await send(env, JSON.parse(m.payload)).catch(() => false)) { n++; await db.prepare("UPDATE app_messages SET shown_at = 'ntfy' WHERE id = ?").bind(m.id).run(); }
  if (at.getUTCMinutes() === 7) await db.prepare("DELETE FROM app_messages WHERE created_at < ?").bind(stamp(at.getTime() - 2 * 86400_000)).run();
  return n;
}
