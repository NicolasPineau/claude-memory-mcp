// Appareil simulé : produit les mêmes réponses qu'un navigateur avec une clé d'accès (ES256 ou RS256).
import { bytesToB64 } from "../src/util.js";
export const b64u = (b) => bytesToB64(new Uint8Array(b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const te = new TextEncoder(), sha = async (b) => new Uint8Array(await crypto.subtle.digest("SHA-256", b));
const derInt = (v) => { let i = 0; while (i < 31 && !v[i]) i++; v = v.subarray(i); return [2, v.length + (v[0] >> 7), ...(v[0] >> 7 ? [0] : []), ...v]; };

export async function fakeDevice({ alg = -7 } = {}) {
  const keys = await crypto.subtle.generateKey(alg === -7 ? { name: "ECDSA", namedCurve: "P-256" } : { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const id = b64u(crypto.getRandomValues(new Uint8Array(32)));
  let count = 0;
  const parts = async (type, challenge, { origin = "https://memory.test", flags = 5, bump = 1 } = {}) => {
    const auth = new Uint8Array(37);
    auth.set(await sha(te.encode(new URL(origin).hostname)));
    auth[32] = flags;
    new DataView(auth.buffer).setUint32(33, (count += bump));
    return { client: te.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false })), auth };
  };
  return {
    id,
    async create(challenge, nom = "Téléphone", o) {
      const { client, auth } = await parts("webauthn.create", challenge, o);
      return { nom, id, alg, publicKey: b64u(await crypto.subtle.exportKey("spki", keys.publicKey)), clientDataJSON: b64u(client), authenticatorData: b64u(auth) };
    },
    async get(challenge, o) {
      const { client, auth } = await parts("webauthn.get", challenge, o), data = new Uint8Array([...auth, ...(await sha(client))]);
      let sig = new Uint8Array(await crypto.subtle.sign(alg === -7 ? { name: "ECDSA", hash: "SHA-256" } : "RSASSA-PKCS1-v1_5", keys.privateKey, data));
      if (alg === -7) { const body = [...derInt(sig.subarray(0, 32)), ...derInt(sig.subarray(32))]; sig = new Uint8Array([0x30, body.length, ...body]); }
      return { id, clientDataJSON: b64u(client), authenticatorData: b64u(auth), signature: b64u(sig) };
    },
  };
}
