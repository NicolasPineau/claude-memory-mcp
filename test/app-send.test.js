import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { admin, env, schema } from "./helpers.js";
import { handleSend, signedText } from "../src/app/send.js";
import { notifyDraft } from "../src/comm/approve.js";
import { setAccount } from "../src/comm/collect.js";
import { bytesToB64 } from "../src/util.js";

beforeEach(schema);
const app = async (key, method, path, body) => { const r = await SELF.fetch("https://memory.test/app/" + path, { method, headers: { Authorization: `Bearer ${key}` }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, ...(await r.json()) }; };
const derInt = (v) => { let i = 0; while (i < 31 && !v[i]) i++; v = v.subarray(i); return [2, v.length + (v[0] >> 7), ...(v[0] >> 7 ? [0] : []), ...v]; };
async function phoneKey() {
  const k = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return {
    cle: bytesToB64(new Uint8Array(await crypto.subtle.exportKey("spki", k.publicKey))),
    // Signature au format d'Android (DER).
    async sign(id, defi) { const s = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, k.privateKey, new TextEncoder().encode(signedText(id, defi)))), b = [...derInt(s.subarray(0, 32)), ...derInt(s.subarray(32))]; return { defi, signature: bytesToB64(new Uint8Array([0x30, b.length, ...b])) }; },
  };
}
async function phone() {
  const d = await admin("POST", "comm-appareils", { nom: "Téléphone" });
  await admin("PUT", `comm-appareils/${d.id}`, { coach: true });
  return { id: d.id, key: d.cle, ...(await phoneKey()) };
}
let n = 0;
const draft = async (ago = 0) => (await env.DB.prepare("INSERT INTO comm_outbox(wa_id, address, name, text, created_at) VALUES (?, '33600000001@s.whatsapp.net', 'Paul', 'Bonjour', ?) RETURNING id").bind("X" + ++n, new Date(Date.now() - ago).toISOString().slice(0, 19) + "Z").first()).id;
const status = async (id) => (await env.DB.prepare("SELECT status FROM comm_outbox WHERE id = ?").bind(id).first()).status;
const relay = () => { const r = { calls: 0, async sync(o) { r.calls++; return { status: "ok", chats: [], messages: [], batch_id: "b", sent: o.send.map((s) => ({ id: s.id, status: "ok" })) }; }, async ack() {} }; return r; };
const device = (id) => env.DB.prepare("SELECT id, coach, sign_key FROM comm_devices WHERE id = ?").bind(id).first();
const post = async (p, id, body, r) => { const x = await handleSend(env.DB, env, await device(p.id), "POST", id, "envoyer", body, { origin: "https://memory.test", relay: r }); return { status: x.status, ...(await x.json()) }; };

describe("envoi validé dans Coach", () => {
  it("clé proposée : sans effet avant l'accord de /admin ; clé invalide refusée", async () => {
    const p = await phone(), id = await draft();
    expect((await admin("PUT", `comm-appareils/${p.id}`, { envoi: true })).erreur || "refus").toBeTruthy();
    expect((await device(p.id)).sign_key).toBe(null);
    expect((await app(p.key, "POST", "cle", { cle: "abc" })).status).toBe(400);
    expect(await app(p.key, "POST", "cle", { cle: p.cle })).toMatchObject({ status: 200, autorisee: false });
    expect(await app(p.key, "GET", `envoi/${id}`)).toMatchObject({ nom: "Paul", texte: "Bonjour", ferme: "", natif: false, defi: "", lien: expect.stringMatching(/\/e\/.+#a$/) });
    expect((await app(p.key, "POST", `envoi/${id}/envoyer`, await p.sign(id, "x"))).status).toBe(409);
    await admin("PUT", `comm-appareils/${p.id}`, { envoi: true });
    expect(await app(p.key, "POST", "cle", { cle: p.cle })).toMatchObject({ autorisee: true });
    expect((await app(p.key, "GET", `envoi/${id}`)).natif).toBe(true);
    // Une autre clé proposée ensuite ne remplace pas celle qui est autorisée.
    const other = await phoneKey();
    expect((await app(p.key, "POST", "cle", { cle: other.cle })).autorisee).toBe(false);
    expect((await device(p.id)).sign_key).toBe(p.cle);
    await admin("PUT", `comm-appareils/${p.id}`, { envoi: false });
    expect((await device(p.id)).sign_key).toBe(null);
  });

  it("envoie une fois ; défi rejoué, défi d'un autre message ou autre clé : rien ne part", async () => {
    await setAccount(env.DB, "whatsapp", { status: "connecte" });
    const p = await phone(), id = await draft(), other = await draft(), r = relay();
    await app(p.key, "POST", "cle", { cle: p.cle });
    await admin("PUT", `comm-appareils/${p.id}`, { envoi: true });
    const defi = async (x) => (await app(p.key, "GET", `envoi/${x}`)).defi;
    expect((await post(p, id, await p.sign(id, await defi(other)), r)).erreur).toMatch(/expirée/);
    expect((await post(p, id, await (await phoneKey()).sign(id, await defi(id)), r)).erreur).toMatch(/refusée/);
    expect((await post(p, id, {}, r)).status).toBe(409);
    expect(r.calls).toBe(0);
    const ok = await p.sign(id, await defi(id));
    expect(await post(p, id, ok, r)).toMatchObject({ status: 200, envoye: true, message: "Envoyé à Paul." });
    expect(await status(id)).toBe("envoye");
    expect((await post(p, id, ok, r)).status).toBe(409);
    expect(await app(p.key, "GET", `envoi/${id}`)).toMatchObject({ ferme: "Déjà envoyé.", defi: "" });
    expect(r.calls).toBe(1);
    expect((await app(p.key, "POST", `envoi/${other}/annuler`)).message).toMatch(/rien n'est parti/);
    expect(await status(other)).toBe("echec");
  });

  it("la demande s'ouvre seule pour un brouillon récent, plus pour un ancien", async () => {
    const p = await phone(), seen = [];
    for (const [ago, want] of [[0, true], [5 * 60_000, false]]) {
      const id = await draft(ago);
      await notifyDraft({ NTFY_TOPIC: "t" }, "https://memory.test/e/x", id, async (_, m) => { seen.push(m); return true; });
      const row = await env.DB.prepare("INSERT INTO app_messages(payload, created_at) VALUES (?, '2026-12-29T16:00:00Z') RETURNING id").bind(JSON.stringify(seen.at(-1))).first();
      expect(await app(p.key, "GET", `message/${row.id}`)).toMatchObject({ envoi: id, ouvrir: want });
    }
    expect(JSON.stringify(seen)).not.toMatch(/Paul|Bonjour/);
  });
});
