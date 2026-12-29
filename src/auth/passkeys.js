import { b64ToBytes, b64urlToBytes, bytesToB64, now, randomToken } from "../util.js";

// ------------------------------------------------------------------ clés d'accès (WebAuthn) : valider avec son empreinte
// Enregistrées dans /admin (derrière Cloudflare Access). La clé privée ne quitte jamais l'appareil : ici, seulement la clé
// publique. Chaque défi est aléatoire, lié à un usage et à un élément (`purpose`, `ref`), valable 5 min et une seule fois.
export const CHALLENGE_MS = 5 * 60_000;
export const MAX_PASSKEYS = 10;
export const ALGS = { "-7": "ES256", "-257": "RS256" };

const b64url = (bytes) => bytesToB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sha256 = async (data) => new Uint8Array(await crypto.subtle.digest("SHA-256", data));
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

export async function newChallenge(db, purpose, ref = 0, at = Date.now()) {
  const challenge = randomToken();
  await db.batch([
    db.prepare("DELETE FROM passkey_challenges WHERE expires_at < ?").bind(at),
    db.prepare("INSERT INTO passkey_challenges(challenge, purpose, ref, expires_at) VALUES (?,?,?,?)").bind(challenge, purpose, ref, at + CHALLENGE_MS),
  ]);
  return challenge;
}

export const takeChallenge = async (db, challenge, purpose, ref, at) =>
  !!(await db.prepare("DELETE FROM passkey_challenges WHERE challenge = ? AND purpose = ? AND ref = ? AND expires_at >= ? RETURNING challenge").bind(String(challenge), purpose, ref, at).first());

export const listPasskeys = async (db) => (await db.prepare("SELECT id, cred_id, name, created_at, last_used_at FROM passkeys WHERE revoked_at IS NULL ORDER BY id").all()).results;

// Données du navigateur : type, origine, défi ; puis en-tête de l'authentificateur : site, présence et vérification de la
// personne (empreinte, visage ou code de l'appareil). Renvoie { authData, clientData, count } ou { error }.
async function checkClient(db, r, { type, origin, purpose, ref, at }) {
  let clientData, authData, c;
  try {
    clientData = b64urlToBytes(r.clientDataJSON);
    authData = b64urlToBytes(r.authenticatorData);
    c = JSON.parse(new TextDecoder().decode(clientData));
  } catch { return { error: "réponse illisible" }; }
  if (c.type !== type || c.origin !== origin || c.crossOrigin === true) return { error: "réponse d'un autre site" };
  if (!(await takeChallenge(db, c.challenge, purpose, ref, at))) return { error: "demande expirée ou déjà utilisée, recommence" };
  if (authData.length < 37 || !same(authData.subarray(0, 32), await sha256(new TextEncoder().encode(new URL(origin).hostname)))) return { error: "clé d'un autre site" };
  if ((authData[32] & 5) !== 5) return { error: "empreinte non vérifiée par l'appareil" };
  return { authData, clientData, count: new DataView(authData.buffer, authData.byteOffset).getUint32(33) };
}

export const importKey = (alg, spki, use = ["verify"]) => crypto.subtle.importKey("spki", spki,
  alg === -7 ? { name: "ECDSA", namedCurve: "P-256" } : { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, use);

export async function registerPasskey(db, r, { origin, at = Date.now() }) {
  const chk = await checkClient(db, r || {}, { type: "webauthn.create", origin, purpose: "enregistrer", ref: 0, at });
  if (chk.error) return chk;
  const name = String(r.nom || "").trim().slice(0, 60);
  if (!name) return { error: "nom de l'appareil obligatoire" };
  if (!ALGS[r.alg] || !/^[\w-]{16,1400}$/.test(r.id || "")) return { error: "type de clé non pris en charge" };
  let spki;
  try { spki = b64urlToBytes(r.publicKey); await importKey(r.alg, spki); } catch { return { error: "clé publique invalide" }; }
  if ((await listPasskeys(db)).length >= MAX_PASSKEYS) return { error: `${MAX_PASSKEYS} appareils au plus` };
  const x = await db.prepare("INSERT OR IGNORE INTO passkeys(cred_id, name, alg, public_key, sign_count, created_at) VALUES (?,?,?,?,?,?)")
    .bind(r.id, name, r.alg, bytesToB64(spki), chk.count, now()).run();
  return x.meta.changes ? { id: x.meta.last_row_id, name } : { error: "appareil déjà enregistré" };
}

// Signature ECDSA : WebAuthn la donne en DER, WebCrypto attend r ‖ s (32 octets chacun).
export function derToRaw(der) {
  const out = new Uint8Array(64);
  if (der[0] !== 0x30 || der[1] !== der.length - 2) throw new Error("signature");
  let p = 2;
  for (const end of [32, 64]) {
    if (der[p] !== 2) throw new Error("signature");
    let v = der.subarray(p + 2, p + 2 + der[p + 1]);
    p += 2 + der[p + 1];
    while (v.length > 32 && v[0] === 0) v = v.subarray(1);
    if (!v.length || v.length > 32) throw new Error("signature");
    out.set(v, end - v.length);
  }
  if (p !== der.length) throw new Error("signature");
  return out;
}

// Vérifie une validation par empreinte. Renvoie { passkey } ou { error }.
export async function verifyPasskey(db, r, { origin, purpose, ref, at = Date.now() }) {
  const chk = await checkClient(db, r || {}, { type: "webauthn.get", origin, purpose, ref, at });
  if (chk.error) return chk;
  const k = await db.prepare("SELECT * FROM passkeys WHERE cred_id = ? AND revoked_at IS NULL").bind(String(r.id || "")).first();
  if (!k) return { error: "appareil inconnu ou retiré" };
  let ok = false;
  try {
    const signed = new Uint8Array([...chk.authData, ...(await sha256(chk.clientData))]), sig = b64urlToBytes(r.signature);
    ok = await crypto.subtle.verify(k.alg === -7 ? { name: "ECDSA", hash: "SHA-256" } : "RSASSA-PKCS1-v1_5", await importKey(k.alg, b64ToBytes(k.public_key)), k.alg === -7 ? derToRaw(sig) : sig, signed);
  } catch { ok = false; }
  if (!ok) return { error: "signature refusée" };
  // Compteur qui n'avance pas : clé copiée. Beaucoup d'appareils laissent 0 (pas de compteur).
  if ((chk.count || k.sign_count) && chk.count <= k.sign_count) return { error: "clé d'accès suspecte (compteur), retire-la dans /admin" };
  await db.prepare("UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE id = ?").bind(chk.count, now(), k.id).run();
  return { passkey: { id: k.id, name: k.name } };
}
