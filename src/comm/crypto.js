import { b64ToBytes, bytesToB64 } from "../util.js";

// ------------------------------------------------------------------ chiffrement des secrets des canaux
// Jetons OAuth (comm_accounts.secret_enc) et session WhatsApp (stockage du Durable Object CommRelay).
// AES-GCM 256 bits, clé dérivée de MEMORY_SECRET par HKDF-SHA-256 (info « comm:secrets »), vecteur aléatoire de 12 octets
// par écriture. Format : base64(iv ‖ texte chiffré). Changer MEMORY_SECRET oblige à relier les canaux.
const INFO = "comm:secrets";
const keys = new Map(); // cache par secret (une dérivation par instance)

async function secretKey(secret) {
  if (!secret) throw new Error("MEMORY_SECRET manquant : chiffrement impossible.");
  if (!keys.has(secret)) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
    keys.set(secret, await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: new TextEncoder().encode(INFO) },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
  }
  return keys.get(secret);
}

export async function encryptText(secret, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await secretKey(secret), new TextEncoder().encode(text)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return bytesToB64(out);
}

// Renvoie le texte, ou lève « Secret illisible » (mauvaise clé, donnée abîmée).
export async function decryptText(secret, b64) {
  try {
    const all = b64ToBytes(b64);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.subarray(0, 12) }, await secretKey(secret), all.subarray(12));
    return new TextDecoder().decode(pt);
  } catch {
    throw new Error("Secret illisible (MEMORY_SECRET changé ?) : relie le canal dans /admin.");
  }
}
