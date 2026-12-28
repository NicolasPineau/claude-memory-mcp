import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { admin, env, schema } from "./helpers.js";
import { SERVICE_WORKER, addPush, encryptPush, listPush, sendPush, vapid, vapidHeader } from "../src/alerts/push.js";
import { sendNtfy } from "../src/alerts/ntfy.js";
import { notifyDraft } from "../src/comm/approve.js";
import { b64u } from "./fake-passkey.js";
import { b64urlToBytes } from "../src/util.js";

beforeEach(schema);
const te = new TextEncoder(), EC = { name: "ECDH", namedCurve: "P-256" };
async function browser(n = 1) {
  const k = await crypto.subtle.generateKey(EC, true, ["deriveBits"]), auth = crypto.getRandomValues(new Uint8Array(16)), pub = new Uint8Array(await crypto.subtle.exportKey("raw", k.publicKey));
  const bits = async (salt, ikm, info, len) => new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]), len * 8));
  return {
    sub: { nom: "Téléphone", endpoint: "https://fcm.googleapis.com/fcm/send/abc" + n, p256dh: b64u(pub), auth: b64u(auth) },
    async open(body) {
      const salt = body.slice(0, 16), srv = body.slice(21, 21 + body[20]);
      const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", srv, EC, false, []) }, k.privateKey, 256));
      const ikm = await bits(auth, shared, new Uint8Array([...te.encode("WebPush: info\0"), ...pub, ...srv]), 32);
      const key = await crypto.subtle.importKey("raw", await bits(salt, ikm, te.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["decrypt"]);
      const out = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: await bits(salt, ikm, te.encode("Content-Encoding: nonce\0"), 12) }, key, body.slice(21 + body[20])));
      expect(out.at(-1)).toBe(2);
      return JSON.parse(new TextDecoder().decode(out.slice(0, -1)));
    },
  };
}

describe("notifications directes", () => {
  it("chiffre pour l'appareil, signe pour le service de push", async () => {
    const b = await browser(), calls = [];
    expect((await addPush(env.DB, b.sub)).id).toBeTruthy();
    expect(await sendPush(env.DB, env, { title: "Été", message: "é".repeat(2000), click: "https://memory.test/e/1#a" }, { fetcher: async (u, o) => { calls.push([u, o]); return new Response(null, { status: 201 }); } })).toBe(1);
    const [url, o] = calls[0];
    expect(url).toBe(b.sub.endpoint);
    expect(o.body.length).toBeLessThan(4096);
    expect(await b.open(o.body)).toMatchObject({ title: "Été", url: "https://memory.test/e/1#a" });
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(o.headers.Authorization), [h, p, s] = jwt.split(".");
    expect(JSON.parse(new TextDecoder().decode(b64urlToBytes(p))).aud).toBe("https://fcm.googleapis.com");
    const pub = await crypto.subtle.importKey("raw", b64urlToBytes(k), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, b64urlToBytes(s), te.encode(`${h}.${p}`))).toBe(true);
    expect((await vapid(env.DB, env)).pub).toBe(k); // stable
    expect((await env.DB.prepare("SELECT value FROM settings WHERE key = 'push_vapid'").first()).value).not.toMatch(/"d":/);
  });

  it("refuse une adresse étrangère ou des clés invalides, retire un abonnement mort", async () => {
    const b = await browser();
    for (const x of [{ endpoint: "https://pirate.test/x" }, { endpoint: "http://fcm.googleapis.com/x" }, { endpoint: "https://fcm.googleapis.com.pirate.test/x" }, { endpoint: "https://fcm.googleapis.com:8443/x" }, { p256dh: "AAAA" }, { auth: "" }, { nom: "" }])
      expect((await addPush(env.DB, { ...b.sub, ...x })).error).toBeTruthy();
    await addPush(env.DB, b.sub);
    await addPush(env.DB, b.sub);
    expect(await listPush(env.DB)).toHaveLength(1);
    expect(await sendPush(env.DB, env, { title: "x" }, { fetcher: async () => { throw new Error("coupé"); } })).toBe(0);
    expect(await listPush(env.DB)).toHaveLength(1);
    expect(await sendPush(env.DB, env, { title: "x" }, { fetcher: async () => new Response(null, { status: 410 }) })).toBe(0);
    expect(await listPush(env.DB)).toHaveLength(0);
  });

  it("ntfy refuse ou tombe : la notification part directement", async () => {
    await addPush(env.DB, (await browser()).sub);
    for (const bad of [async () => new Response("quota", { status: 429 }), async () => { throw new Error("délai"); }]) {
      const seen = [];
      vi.stubGlobal("fetch", async (u) => { seen.push(new URL(u).hostname); return seen.length === 1 ? bad() : new Response(null, { status: 201 }); });
      try { expect(await sendNtfy({ ...env, NTFY_TOPIC: "t" }, { topic: "t", title: "Rappel", message: "Flo" })).toBe(true); } finally { vi.unstubAllGlobals(); }
      expect(seen).toEqual(["ntfy.sh", "fcm.googleapis.com"]);
    }
  });

  it("brouillon WhatsApp : direct avec le texte, sinon ntfy sans nom ni texte", async () => {
    const d = { name: "Sophie", text: "Secret" }, seen = [];
    expect(await notifyDraft(env, "https://x/e/1", d, { push: async (_, __, m) => { seen.push(m); return 1; }, send: async () => { throw new Error("inutile"); } })).toBe(true);
    expect(seen[0]).toMatchObject({ title: "WhatsApp à Sophie", click: "https://x/e/1#a" });
    let m;
    expect(await notifyDraft({ ...env, NTFY_TOPIC: "t" }, "https://x/e/1", d, { push: async () => 0, send: async (_, x) => { m = x; return true; } })).toBe(true);
    expect(JSON.stringify(m)).not.toMatch(/Sophie|Secret/);
  });

  it("/admin : clé publique, retrait ; service worker public et valide", async () => {
    const r = await admin("GET", "notifications");
    expect(b64urlToBytes(r.cle)).toHaveLength(65);
    const { id } = await addPush(env.DB, (await browser()).sub);
    expect((await admin("DELETE", `notifications/${id}`)).ok).toBe(true);
    const sw = await SELF.fetch("https://memory.test/sw.js");
    expect(sw.headers.get("Content-Type")).toMatch(/javascript/);
    expect(await sw.text()).toBe(SERVICE_WORKER);
  });
});
