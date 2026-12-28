import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, call, env, schema, usage } from "./helpers.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { runFast } from "../src/comm/fast.js";
import { afterSync, fastDue, isFast, regularDue, reliable, signalState } from "../src/comm/signal.js";

beforeEach(schema);
let n = 0;
const add = (who, name, min = 0, o = {}) => ingest(env.DB, [validateMessage({ channel: "whatsapp", source_id: "s" + ++n, from_me: false, sent_at: new Date(Date.now() + min * 60_000).toISOString(), text: "SOS", chat: { source_id: who + "@s.whatsapp.net", name, kind: "prive" }, author: { address: who + "@s.whatsapp.net", name }, ...o }).msg]);
const send = (key, body) => SELF.fetch("https://memory.test/comm/signal", { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
const key = async () => (await admin("POST", "comm-appareils", { nom: "Téléphone" })).cle;
const later = (min) => new Date(Date.now() + min * 60_000);
const fast = () => call(MASTER, "comm_follow", { fiche: "+33600000001", priorite: "maximale" });
const set = (k, v) => env.DB.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)").bind(k, String(v)).run();

describe("signal WhatsApp du téléphone", () => {
  it("accès : clé, forme, quota", async () => {
    const k = await key();
    expect((await send("0".repeat(64), { ecoute: true })).status).toBe(401);
    expect((await send(k, { titres: ["Paul"] })).status).toBe(400);
    expect((await send(k, { ecoute: true })).status).toBe(200);
    await usage({ requests_day: 10 ** 9 });
    expect((await send(k, { ecoute: true })).status).toBe(429);
  });

  it("noms : rapide, connu mais lent, inconnu (surnom) traité comme rapide", () => {
    const names = { rapides: ["Zoé Martin"], autres: ["Paul Durand", "Club photo"] };
    expect(["Zoé", "ZOE MARTIN", "Famille: Zoé Martin", "Surnom"].map((t) => isFast(t, names))).toEqual([true, true, true, true]);
    expect(["Paul Durand", "Club photo: Paul"].map((t) => isFast(t, names))).toEqual([false, false]);
    expect(isFast("Surnom", { rapides: [], autres: [] })).toBe(false);
  });

  it("message signalé : relais réveillé une fois ; quatre heures de silence : jamais une panne", async () => {
    const k = await key();
    await add("33600000001", "Zoé Martin"); await add("33600000002", "Paul Durand"); await fast();
    expect(await fastDue(env.DB, later(0))).toBeNull(); // téléphone jamais entendu : rythme de 5 min
    await afterSync(env.DB, later(-10));
    await send(k, { ecoute: true, titres: ["Paul Durand"] });
    expect(await fastDue(env.DB, later(1))).toBe(false);
    await send(k, { ecoute: true, titres: ["Zoé Martin"] });
    expect(await fastDue(env.DB, later(1))).toBe(true);
    await afterSync(env.DB, later(1));
    expect(await fastDue(env.DB, later(10))).toBe(false);
    await set("comm_sig_ecoute", later(230).getTime()); // toujours à l'écoute 4 h plus tard, sans aucun message
    expect(await fastDue(env.DB, later(240))).toBe(false);
  });

  it("écoute coupée ou téléphone muet : retour aux vérifications régulières", async () => {
    const k = await key();
    await send(k, { ecoute: true });
    expect(reliable(await signalState(env.DB), later(1))).toBe(true);
    expect(reliable(await signalState(env.DB), later(121))).toBe(false);
    await send(k, { ecoute: false });
    expect(await fastDue(env.DB, later(1))).toBeNull();
    expect(await regularDue(env.DB, later(1))).toBe(true);
  });

  it("message lu par le relais mais jamais signalé : le téléphone ne fait plus foi", async () => {
    const k = await key();
    await add("33600000001", "Zoé Martin", -60); await fast();
    await send(k, { ecoute: true });
    await afterSync(env.DB, later(-30));
    await add("33600000001", "Zoé Martin", -20);
    await afterSync(env.DB, later(0));
    expect(await fastDue(env.DB, later(5))).toBeNull();
    await set("comm_sig_ecoute", later(125).getTime());
    expect(await fastDue(env.DB, later(126))).toBe(false);
  });

  it("passage normal : rien à faire sans signal, sauf fiche rapide ou contrôle toutes les 2 h", async () => {
    const k = await key();
    await add("33600000002", "Paul Durand");
    await env.DB.prepare("UPDATE comm_messages SET needs_reply = 0").run();
    await send(k, { ecoute: true });
    await afterSync(env.DB, later(0));
    expect(await regularDue(env.DB, later(30))).toBe(false);
    expect(await regularDue(env.DB, later(120))).toBe(true);
    await env.DB.prepare("UPDATE comm_messages SET needs_reply = 1").run();
    expect(await regularDue(env.DB, later(30))).toBe(true);
    await env.DB.prepare("UPDATE comm_messages SET needs_reply = 0").run();
    await call(MASTER, "comm_follow", { fiche: "+33600000002", priorite: "maximale" });
    expect(await regularDue(env.DB, later(30))).toBe(true);
  });

  it("passage de chaque minute : relevé dès le signal, hors des multiples de 5", async () => {
    const k = await key(), seen = [];
    await add("33600000001", "Zoé Martin"); await fast();
    await env.DB.prepare("UPDATE comm_messages SET analyzed = 1").run();
    const run = (at) => runFast(env.DB, env, { at, relay: {}, gmail: null, send: async () => true, fetchFn: async () => { throw new Error("IA appelée"); }, whatsapp: async (db, e, t) => { seen.push(1); await afterSync(db, t); return { status: "ok" }; } });
    const base = new Date(); base.setUTCMinutes(11, 0, 0);
    await set("comm_sig_ecoute", base.getTime());
    await set("comm_sig_lu", base.getTime() - 600_000);
    expect(await run(base)).toBeNull();
    await set("comm_sig_rapide", base.getTime());
    await set("comm_sig_message", base.getTime());
    await set("comm_sig_lu", base.getTime() - 600_000);
    expect((await run(base)).whatsapp).toEqual({ status: "ok" });
    expect(await run(new Date(base.getTime() + 4 * 60_000))).toBeNull();
    expect(seen.length).toBe(1);
    expect(k).toBeTruthy();
  });
});
