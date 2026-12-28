import { decryptText, encryptText } from "../comm/crypto.js";
import { b64urlToBytes, bytesToB64, now } from "../util.js";

// ------------------------------------------------------------------ notifications directes (Web Push), sans service tiers à quota
// Le serveur chiffre la notification pour le navigateur du téléphone (RFC 8291, aes128gcm) et la signe (VAPID, RFC 8292).
// Le service de push du navigateur (Google pour Chrome) la transporte sans pouvoir la lire. Abonnement : /admin › Clés.
export const PUSH_TIMEOUT_MS = 8000;
export const MAX_PUSH_DEVICES = 10;
const HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*notify\.windows\.com)$/;
const te = new TextEncoder();
const b64url = (bytes) => bytesToB64(new Uint8Array(bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const join = (...a) => { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { out.set(x, p); p += x.length; } return out; };
const ECDH = { name: "ECDH", namedCurve: "P-256" };

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

export async function encryptPush(text, { p256dh, auth }) {
  const client = b64urlToBytes(p256dh), pair = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
  const server = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)), salt = crypto.getRandomValues(new Uint8Array(16));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", client, ECDH, false, []) }, pair.privateKey, 256));
  const ikm = await hkdf(b64urlToBytes(auth), shared, join(te.encode("WebPush: info\0"), client, server), 32);
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, join(te.encode(text), new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, server.length]), server, body); // taille d'enregistrement : 4096
}

// Clé du serveur (VAPID), créée une fois ; la partie privée est chiffrée dans les réglages.
export async function vapid(db, env) {
  const read = async () => (await db.prepare("SELECT value FROM settings WHERE key = 'push_vapid'").first())?.value;
  let v = await read();
  if (!v) {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    v = JSON.stringify({ pub: b64url(await crypto.subtle.exportKey("raw", pair.publicKey)), key: await encryptText(env.MEMORY_SECRET, JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey))) });
    await db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('push_vapid', ?)").bind(v).run();
    v = await read();
  }
  return JSON.parse(v);
}

export async function vapidHeader(env, v, endpoint, at = Date.now()) {
  const key = await crypto.subtle.importKey("jwk", JSON.parse(await decryptText(env.MEMORY_SECRET, v.key)), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const part = (o) => b64url(te.encode(JSON.stringify(o)));
  const data = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(at / 1000) + 12 * 3600, sub: env.PUBLIC_URL || "https://github.com/NicolasPineau/claude-memory-mcp" })}`;
  return `vapid t=${data}.${b64url(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, te.encode(data)))}, k=${v.pub}`;
}

export const listPush = async (db) => (await db.prepare("SELECT id, name, created_at, last_ok_at FROM push_devices ORDER BY id").all()).results;

export async function addPush(db, b) {
  let u;
  try { u = new URL(b?.endpoint); } catch { return { error: "abonnement illisible" }; }
  const name = String(b.nom || "").trim().slice(0, 60);
  let ok = false;
  try { ok = b64urlToBytes(b.p256dh).length === 65 && b64urlToBytes(b.auth).length === 16; } catch { /* refusé */ }
  if (u.protocol !== "https:" || u.port || !HOSTS.test(u.hostname) || !ok || !name) return { error: "abonnement refusé" };
  if ((await listPush(db)).length >= MAX_PUSH_DEVICES) return { error: `${MAX_PUSH_DEVICES} appareils au plus` };
  const r = await db.prepare("INSERT INTO push_devices(endpoint, p256dh, auth, name, created_at) VALUES (?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, name = excluded.name RETURNING id")
    .bind(u.href, b.p256dh, b.auth, name, now()).first();
  return { id: r.id };
}

// Envoie à tous les appareils abonnés (ou à `only`). Renvoie le nombre d'envois acceptés. Ne lève pas d'exception.
export async function sendPush(db, env, { title, message, click, tag }, { only = null, fetcher = fetch } = {}) {
  try {
    const list = (await db.prepare("SELECT * FROM push_devices WHERE ? IS NULL OR id = ?").bind(only, only).all()).results;
    if (!list.length) return 0;
    const v = await vapid(db, env), text = JSON.stringify({ title: String(title).slice(0, 200), body: String(message || "").slice(0, 900), url: click || "", tag: tag || "" });
    const sent = await Promise.all(list.map(async (d) => {
      try {
        const res = await fetcher(d.endpoint, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(PUSH_TIMEOUT_MS), body: await encryptPush(text, d),
          headers: { Authorization: await vapidHeader(env, v, d.endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "1800", Urgency: "high" } });
        // 404 ou 410 : le navigateur a retiré l'abonnement.
        if (res.status === 404 || res.status === 410) await db.prepare("DELETE FROM push_devices WHERE id = ?").bind(d.id).run();
        if (!res.ok) { console.log(`notifications : appareil ${d.id}, réponse ${res.status}`); return 0; }
        await db.prepare("UPDATE push_devices SET last_ok_at = ? WHERE id = ?").bind(now(), d.id).run();
        return 1;
      } catch (e) { console.log(`notifications : appareil ${d.id}, ${e.message}`); return 0; }
    }));
    return sent.reduce((a, b) => a + b, 0);
  } catch (e) { console.log(`notifications : ${e.message}`); return 0; }
}

// Service worker, servi à la racine. Aucun secret : il affiche ce que le serveur a chiffré, et n'ouvre que ce site.
export const SERVICE_WORKER = `self.addEventListener("install",()=>self.skipWaiting());self.addEventListener("activate",(e)=>e.waitUntil(self.clients.claim()));
self.addEventListener("push",(e)=>{let d={};try{d=e.data.json()}catch(_){}e.waitUntil(self.registration.showNotification(d.title||"Memory",{body:d.body||"",tag:d.tag||undefined,renotify:!!d.tag,requireInteraction:true,vibrate:[200,100,200],data:{url:d.url||""}}))});
self.addEventListener("notificationclick",(e)=>{e.notification.close();let u;try{u=new URL(e.notification.data.url||"/admin",self.location.origin)}catch(_){return}if(u.origin!==self.location.origin)u=new URL("/admin",self.location.origin);e.waitUntil(self.clients.openWindow(u.href))});`;
