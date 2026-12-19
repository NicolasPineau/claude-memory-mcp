import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { admin, env, schema, usage } from "./helpers.js";
import { runComm } from "../src/comm/run.js";

beforeEach(schema);

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const post = (key, body, raw) => SELF.fetch("https://memory.test/comm/ingest", {
  method: "POST", headers: { "content-type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: raw ?? JSON.stringify(body),
});
const sms = (o = {}) => ({ channel: "sms", source_id: "sms:" + Math.random(), chat: { source_id: "+33600000001", name: "Paul", kind: "prive" }, author: { address: "+33600000001", name: "Paul" }, from_me: false, sent_at: "2026-12-18T10:00:00Z", text: "Tu peux me rappeler ?", ...o });
const call = () => ({ channel: "call", source_id: "call:+33600000001:1", chat: { source_id: "+33600000001", name: "Paul", kind: "prive" }, author: { address: "+33600000001", name: "Paul" }, from_me: false, sent_at: "2026-12-18T10:05:00Z", text: "[appel manqué]", kind: "appel_manque" });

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

  it("lot valide, renvoyé deux fois : stocké une fois ; hors suivi : aucun texte ; canal interdit : rejeté", async () => {
    const { cle } = await device();
    let r = await (await post(cle, { messages: [sms({ source_id: "s1" }), call()] })).json();
    expect(r).toMatchObject({ ok: true, accepted: 0, ignored: 2, rejected: 0 });
    expect(await q("SELECT * FROM comm_messages")).toEqual([]);
    expect(await q("SELECT name FROM comm_contacts")).toEqual([{ name: "Paul" }]);
    await env.DB.prepare("UPDATE comm_contacts SET followed = 1").run();
    const batch = { messages: [sms({ source_id: "s2" }), call(), sms({ channel: "whatsapp", source_id: "w1" }), { channel: "sms" }] };
    r = await (await post(cle, batch)).json();
    expect(r).toMatchObject({ accepted: 2, duplicates: 0, rejected: 2 });
    r = await (await post(cle, batch)).json();
    expect(r).toMatchObject({ accepted: 0, duplicates: 2 });
    expect((await q("SELECT channel, kind FROM comm_messages ORDER BY id"))).toEqual([{ channel: "sms", kind: "texte" }, { channel: "call", kind: "appel_manque" }]);
    expect((await q("SELECT last_seen_at FROM comm_devices"))[0].last_seen_at).toBeTruthy();
    expect((await q("SELECT status FROM comm_accounts WHERE channel = 'sms'"))[0].status).toBe("connecte");
  });

  it("notifications Outlook : seuls les expéditeurs suivis sont gardés", async () => {
    const { cle } = await device();
    const outlook = (sender, id) => ({ channel: "outlook", source_id: id, chat: { source_id: sender.toLowerCase(), name: sender, kind: "prive" }, author: { address: sender, name: sender }, from_me: false, sent_at: "2026-12-18T10:00:00Z", text: "Devis\n\nAperçu" });
    await admin("PUT", "comm-reglages", {});
    const { call: c } = await import("./helpers.js");
    await c((await import("./helpers.js")).MASTER, "comm_follow", { action: "suivre", cible: "Jean Dupont", canal: "outlook" });
    const r = await (await post(cle, { messages: [outlook("Jean Dupont", "o1"), outlook("Autre Personne", "o2")] })).json();
    expect(r).toMatchObject({ accepted: 1, ignored: 1 });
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
