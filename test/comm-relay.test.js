import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { CHUNK, RelayCore, getBlob, putBlob } from "../src/comm/relay.js";
import { decryptText, encryptText } from "../src/comm/crypto.js";

const SECRET = "test-secret-0123456789abcdef";

// Stockage du DO simulé (API get/put/delete de ctx.storage).
function fakeStorage() {
  const m = new Map();
  return {
    m,
    async get(k) { return Array.isArray(k) ? new Map(k.filter((x) => m.has(x)).map((x) => [x, m.get(x)])) : m.get(k); },
    async put(k, v) { if (typeof k === "object") for (const [a, b] of Object.entries(k)) m.set(a, b); else m.set(k, v); },
    async delete(k) { for (const x of [].concat(k)) m.delete(x); },
  };
}

// Container simulé : `handler(path, body)` répond à la place du relais.
function fakeContainer(handler, { healthy = true } = {}) {
  const c = {
    running: false, starts: 0, destroys: 0, images: { relay: "img" }, opts: null,
    start(o) { c.running = true; c.starts++; c.opts = o; },
    async destroy() { c.running = false; c.destroys++; },
    async setInactivityTimeout() {},
    getTcpPort() {
      return {
        async fetch(url, init = {}) {
          const path = new URL(url).pathname;
          if (path === "/health") { if (!healthy) throw new Error("connexion refusée"); return new Response("ok"); }
          const r = await handler(path, init.body ? JSON.parse(init.body) : null);
          return Response.json(r);
        },
      };
    },
  };
  return c;
}

function core(handler, opts = {}) {
  let t = 1_000_000;
  const storage = opts.storage || fakeStorage(), container = fakeContainer(handler, opts);
  const c = new RelayCore({ container, storage, secret: SECRET, sleep: async (ms) => { t += ms; }, clock: () => (t += 10) });
  return { c, storage, container };
}

const MSG = { channel: "whatsapp", source_id: "m1", chat: { source_id: "g1@g.us", name: "Groupe", kind: "groupe" }, author: { address: "1@s.whatsapp.net", name: "A" }, from_me: false, sent_at: "2026-12-18T10:00:00Z", text: "salut" };

describe("chiffrement des secrets", () => {
  it("aller-retour, vecteur aléatoire, échec propre avec une mauvaise clé", async () => {
    const a = await encryptText(SECRET, "jeton-é"), b = await encryptText(SECRET, "jeton-é");
    expect(a).not.toBe(b);
    expect(await decryptText(SECRET, a)).toBe("jeton-é");
    await expect(decryptText("autre-secret-0123456789abcdef", a)).rejects.toThrow(/Secret illisible/);
    await expect(decryptText(SECRET, "pas du base64 !")).rejects.toThrow(/Secret illisible/);
  });
});

describe("stockage en morceaux", () => {
  it("découpe, relit et nettoie les morceaux en trop", async () => {
    const s = fakeStorage();
    const big = "x".repeat(CHUNK * 2 + 5);
    await putBlob(s, "session", big);
    expect(s.m.get("session:n")).toBe(3);
    expect(await getBlob(s, "session")).toBe(big);
    await putBlob(s, "session", "court");
    expect(s.m.has("session:2")).toBe(false);
    expect(await getBlob(s, "session")).toBe("court");
  });
});

describe("synchro du relais", () => {
  it("sans session : logged_out, sans démarrer le container", async () => {
    const { c, container } = core(() => ({}));
    expect(await c.sync()).toMatchObject({ status: "logged_out", seconds: 0 });
    expect(container.starts).toBe(0);
  });

  it("ok : envoie la session, garde la nouvelle chiffrée, arrête le container, garde le lot jusqu'à ack", async () => {
    const seen = [];
    const { c, storage, container } = core((path, body) => { seen.push([path, body]); return { status: "ok", session: "S2", chats: [{ source_id: "g1@g.us", name: "Groupe" }], messages: [MSG] }; });
    await putBlob(storage, "session", await encryptText(SECRET, "S1"));
    const r = await c.sync({ since: "2026-12-18T00:00:00Z" });
    expect(r).toMatchObject({ status: "ok", messages: [MSG] });
    expect(seen[0]).toEqual(["/sync", { session: "S1", since: "2026-12-18T00:00:00Z", max_seconds: 120 }]);
    expect(container.opts).toEqual({ image: "img", instance: "lite", enableInternet: true });
    expect(container.destroys).toBe(1);
    expect(await decryptText(SECRET, await getBlob(storage, "session"))).toBe("S2");
    expect(await getBlob(storage, "session")).not.toContain("S2");
    // Lot non confirmé : rendu de nouveau sans redémarrer le container.
    expect(await c.sync()).toMatchObject({ status: "ok", messages: [MSG], replay: true });
    expect(container.starts).toBe(1);
    await c.ack();
    await c.sync();
    expect(container.starts).toBe(2);
  });

  it("logged_out : session effacée", async () => {
    const { c, storage } = core(() => ({ status: "logged_out" }));
    await putBlob(storage, "session", await encryptText(SECRET, "S1"));
    expect(await c.sync()).toMatchObject({ status: "logged_out" });
    expect(await c.linked()).toBe(false);
  });

  it("erreur ou relais muet : session précédente gardée, container arrêté", async () => {
    for (const opts of [{ handler: () => ({ status: "error", error: "boum" }) }, { handler: () => ({}), healthy: false }]) {
      const { c, storage, container } = core(opts.handler, { healthy: opts.healthy ?? true });
      await putBlob(storage, "session", await encryptText(SECRET, "S1"));
      const r = await c.sync();
      expect(r.status).toBe("error");
      expect(r.error).toBeTruthy();
      expect(container.running).toBe(false);
      expect(await decryptText(SECRET, await getBlob(storage, "session"))).toBe("S1");
      expect(await getBlob(storage, "pending")).toBeNull();
    }
  });

  it("deux synchros en même temps : un seul démarrage", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const { c, storage, container } = core(async () => { await gate; return { status: "ok", session: "S2", messages: [] }; });
    await putBlob(storage, "session", await encryptText(SECRET, "S1"));
    const a = c.sync(), b = c.sync();
    release();
    expect(await a).toEqual(await b);
    expect(container.starts).toBe(1);
  });
});

describe("liaison par QR code", () => {
  it("rend le QR code, puis enregistre la session et arrête le container", async () => {
    let n = 0;
    const { c, storage, container } = core(() => (++n < 3 ? { status: "qr", qr: "2@abc", expires_in: 20 } : { status: "linked", session: "S1" }));
    expect(await c.linkStart()).toMatchObject({ status: "qr", qr: "2@abc" });
    expect(await c.linkPoll()).toMatchObject({ status: "qr" });
    expect(await c.linkPoll()).toMatchObject({ status: "linked" });
    expect(container.running).toBe(false);
    expect(await decryptText(SECRET, await getBlob(storage, "session"))).toBe("S1");
    expect(await c.linkPoll()).toEqual({ status: "linked" });
  });

  it("abandonne après 2 minutes", async () => {
    const { c } = core(() => ({ status: "qr", qr: "2@abc" }));
    await c.linkStart();
    c.clock = () => Date.now() + 10 ** 12;
    expect(await c.linkPoll()).toMatchObject({ status: "expired" });
  });
});

describe("Durable Object CommRelay", () => {
  it("répond en RPC ; sans container (tests, dev local) la synchro ne démarre rien", async () => {
    const stub = env.COMM_RELAY.getByName("test");
    expect(await stub.state()).toEqual({ linked: false, pending: false, link_started_at: null });
    expect(await stub.sync()).toMatchObject({ status: "logged_out" });
    expect(await stub.linkStart()).toMatchObject({ status: "error" });
  });
});
