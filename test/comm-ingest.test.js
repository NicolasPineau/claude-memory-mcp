import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, call as call_mcp, env, schema, usage } from "./helpers.js";
import { runComm } from "../src/comm/run.js";

beforeEach(schema);

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const post = (key, body, raw) => SELF.fetch("https://memory.test/comm/ingest", {
  method: "POST", headers: { "content-type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: raw ?? JSON.stringify(body),
});
const call_ = (name, args) => call_mcp(MASTER, name, args);
const recent = () => new Date(Date.now() - 3600_000).toISOString().slice(0, 19) + "Z";
const sms = (o = {}) => ({ channel: "sms", source_id: "sms:" + Math.random(), chat: { source_id: "+33600000001", name: "Paul", kind: "prive" }, author: { address: "+33600000001", name: "Paul" }, from_me: false, sent_at: recent(), text: "Tu peux me rappeler ?", ...o });
const call = (o = {}) => ({ channel: "call", source_id: "call:+33600000001:1", chat: { source_id: "+33600000001", name: "Paul", kind: "prive" }, author: { address: "+33600000001", name: "Paul" }, from_me: false, sent_at: recent(), text: "[appel manqué]", kind: "appel_manque", ...o });

async function device() {
  const r = await admin("POST", "comm-appareils", { nom: "Téléphone" });
  return r;
}

describe("POST /comm/ingest", () => {
  it("sans clé, clé inconnue, clé révoquée : 401", async () => {
    expect((await post(null, { messages: [] })).status).toBe(401);
    expect((await post("0".repeat(64), { messages: [] })).status).toBe(401);
    const d = await device();
    expect((await post(d.cle, { messages: [] })).status).toBe(200);
    expect((await admin("DELETE", `comm-appareils/${d.id}`)).ok).toBe(true);
    expect((await post(d.cle, { messages: [] })).status).toBe(401);
  });

  it("JSON invalide 400, corps trop gros ou plus de 100 messages 413, quota atteint 429", async () => {
    const { cle } = await device();
    expect((await post(cle, null, "{pas du json")).status).toBe(400);
    expect((await post(cle, { autre: 1 })).status).toBe(400);
    expect((await post(cle, { messages: [sms({ text: "x".repeat(300 * 1024) })] })).status).toBe(413);
    expect((await post(cle, { messages: Array.from({ length: 101 }, () => sms()) })).status).toBe(413);
    await usage({ requests_day: 10 ** 9 });
    expect((await post(cle, { messages: [sms()] })).status).toBe(429);
  });

  it("lot valide, renvoyé deux fois : stocké une fois ; fiche « jamais » : aucun texte ; canal interdit (Outlook retiré) : rejeté", async () => {
    const { cle } = await device();
    let r = await (await post(cle, { messages: [sms({ source_id: "s1" }), call()] })).json();
    expect(r).toMatchObject({ ok: true, accepted: 2, ignored: 0, rejected: 0 });
    expect(await q("SELECT name FROM comm_contacts")).toEqual([{ name: "+33600000001" }]);
    await env.DB.prepare("UPDATE comm_contacts SET mode = 'jamais'").run();
    r = await (await post(cle, { messages: [sms({ source_id: "s0" })] })).json();
    expect(r).toMatchObject({ accepted: 0, ignored: 1 });
    await env.DB.prepare("UPDATE comm_contacts SET mode = 'auto'").run();
    const outlook = { channel: "outlook", source_id: "o1", chat: { source_id: "jean", name: "Jean", kind: "prive" }, author: { address: "jean", name: "Jean" }, from_me: false, sent_at: recent(), text: "Devis" };
    const batch = { messages: [sms({ source_id: "s2" }), call({ source_id: "call:2" }), sms({ channel: "whatsapp", source_id: "w1" }), { channel: "sms" }, outlook] };
    r = await (await post(cle, batch)).json();
    expect(r).toMatchObject({ accepted: 2, duplicates: 0, rejected: 3 });
    r = await (await post(cle, batch)).json();
    expect(r).toMatchObject({ accepted: 0, duplicates: 2 });
    expect((await q("SELECT channel, kind FROM comm_messages ORDER BY id"))).toEqual([{ channel: "sms", kind: "texte" }, { channel: "call", kind: "appel_manque" }, { channel: "sms", kind: "texte" }, { channel: "call", kind: "appel_manque" }]);
    expect((await q("SELECT last_seen_at FROM comm_devices"))[0].last_seen_at).toBeTruthy();
    expect((await q("SELECT status FROM comm_accounts WHERE channel = 'sms'"))[0].status).toBe("connecte");
  });

  it("SMS envoyé : gardé comme « moi » dans la conversation du numéro ; la réponse n'est plus attendue", async () => {
    const { cle } = await device();
    const at = (min) => new Date(Date.now() - min * 60_000).toISOString().slice(0, 19) + "Z";
    await post(cle, { messages: [sms({ source_id: "s1", sent_at: at(30) })] });
    await env.DB.prepare("UPDATE comm_messages SET needs_reply = 1").run();
    expect(await call_("comm_pending_replies")).toMatch(/Tu peux me rappeler/);
    const r = await (await post(cle, { messages: [sms({ source_id: "sms-envoye:1", from_me: true, author: { address: "", name: "moi" }, text: "Je t'appelle", sent_at: at(10) })] })).json();
    expect(r).toMatchObject({ accepted: 1, rejected: 0 });
    expect(await q("SELECT author_name, from_me FROM comm_messages ORDER BY sent_at")).toEqual([{ author_name: "+33600000001", from_me: 0 }, { author_name: "moi", from_me: 1 }]);
    expect((await q("SELECT COUNT(*) n FROM comm_chats"))[0].n).toBe(1);
    expect(await call_("comm_pending_replies")).toBe("Aucune réponse en attente.");
  });

  it("canal Téléphone coupé : rien n'est gardé", async () => {
    const { cle } = await device();
    expect((await admin("PUT", "comm-reglages", { comm_canal_tel: false })).ok).toBe(true);
    expect(await (await post(cle, { messages: [sms(), call()] })).json()).toMatchObject({ accepted: 0, ignored: 2 });
  });
});

describe("appareils dans /admin", () => {
  it("clé affichée une fois (texte et QR), liste, appareil muet signalé une fois par jour", async () => {
    const d = await device();
    expect(d.cle).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.parse(d.qr)).toEqual({ url: "https://memory.test", key: d.cle });
    expect((await q("SELECT key_hash FROM comm_devices"))[0].key_hash).not.toBe(d.cle);
    await env.DB.prepare("UPDATE comm_devices SET created_at = '2026-12-01T00:00:00Z'").run();
    expect((await admin("GET", "comm-appareils")).appareils).toMatchObject([{ name: "Téléphone", muet: true }]);
    const sent = [];
    const send = async (_, m) => { sent.push(m); return true; };
    for (let i = 0; i < 2; i++) await runComm(env.DB, { ...env, NTFY_TOPIC: "t" }, { at: new Date("2026-12-18T10:00:00Z"), relay: null, adapters: {}, send });
    expect(sent.map((m) => m.message)).toEqual([expect.stringMatching(/« Téléphone » n'a rien envoyé depuis plus de 24 h/)]);
    expect((await admin("POST", "comm-appareils", { nom: "" })).status).toBe(400);
  });
});
