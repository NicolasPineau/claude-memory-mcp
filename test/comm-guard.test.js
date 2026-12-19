import { beforeEach, describe, expect, it } from "vitest";
import { admin, env, schema } from "./helpers.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { runComm } from "../src/comm/run.js";
import { purgeOnce } from "../src/comm/guard.js";
import { addUsage, usageOf } from "../src/comm/usage.js";
import { collectWhatsApp } from "../src/comm/collect.js";
import { commApi } from "../src/admin/comm-api.js";

// POST /admin/api/comm-lien/whatsapp avec un relais simulé : renvoie le message d'erreur, ou "".
async function collectLink(E) {
  try { await commApi(new Request("https://memory.test/admin/api/comm-lien/whatsapp", { method: "POST" }), env.DB, ["comm-lien", "whatsapp"], new URL("https://memory.test/admin/api/comm-lien/whatsapp"), E); return ""; }
  catch (e) { return e.message; }
}

beforeEach(schema);

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
let n = 0;
const msg = (o = {}) => validateMessage({
  channel: "whatsapp", source_id: "m" + ++n, from_me: false, sent_at: "2026-12-18T13:00:00Z", text: "ancien message",
  chat: { source_id: "g1@g.us", name: "Groupe", kind: "groupe" }, author: { address: "100@s.whatsapp.net", name: "Paul" }, ...o,
}).msg;
const AT = new Date("2026-12-18T14:00:00Z");
const sent = () => { const list = []; return { list, send: async (_, m) => { list.push(m); return true; } }; };

describe("plafond de container", () => {
  it("atteint : plus de réveil du relais jusqu'à minuit UTC, une seule alerte ; synchro manuelle refusée", async () => {
    await env.DB.prepare("UPDATE comm_accounts SET status = 'connecte' WHERE channel = 'whatsapp'").run();
    await addUsage(env.DB, { container_seconds: 150 * 60 }, AT);
    const relay = { calls: 0, async sync() { this.calls++; return { status: "ok", messages: [], chats: [] }; }, async ack() {} };
    const s = sent(), E = { ...env, NTFY_TOPIC: "t" };
    for (let i = 0; i < 2; i++) expect((await runComm(env.DB, E, { at: AT, relay, send: s.send })).whatsapp).toEqual({ status: "plafond" });
    expect(relay.calls).toBe(0);
    expect(s.list.map((m) => m.message)).toEqual([expect.stringMatching(/Plafond de minutes de container/)]);
    expect((await runComm(env.DB, E, { at: new Date("2026-12-19T00:30:00Z"), relay, send: s.send })).whatsapp.status).toBe("ok");
    await addUsage(env.DB, { container_seconds: 150 * 60 });
    expect((await admin("POST", "comm-synchro/whatsapp")).status).toBe(429);
    // La liaison par QR code démarre aussi le container : même plafond (sinon elle le contournerait).
    const link = await collectLink({ ...env, COMM_RELAY: { getByName: () => ({ linkStart: async () => { throw new Error("ne doit pas démarrer"); } }) } });
    expect(link).toMatch(/Plafond de minutes de container/);
  });

  it("appel au relais interrompu : la durée maximale d'une synchro est comptée, pas zéro", async () => {
    await env.DB.prepare("UPDATE comm_accounts SET status = 'connecte' WHERE channel = 'whatsapp'").run();
    const relay = { async sync() { throw new Error("Durable Object réinitialisé"); }, async ack() {} };
    expect((await collectWhatsApp(env.DB, env, { at: AT, relay })).status).toBe("erreur");
    expect((await usageOf(env.DB, AT)).container_seconds).toBe(150);
  });

  it("lot confirmé avec son identifiant ; `dropped` remonte dans le résultat", async () => {
    await env.DB.prepare("UPDATE comm_accounts SET status = 'connecte' WHERE channel = 'whatsapp'").run();
    const acks = [];
    const relay = { async sync() { return { status: "ok", batch_id: "lot-1", messages: [], chats: [], dropped: 3, seconds: 12 }; }, async ack(id) { acks.push(id); } };
    expect(await collectWhatsApp(env.DB, env, { at: AT, relay })).toMatchObject({ status: "ok", dropped: 3 });
    expect(acks).toEqual(["lot-1"]);
  });
});

describe("rétention", () => {
  it("supprime les messages trop vieux (index et lien des alertes compris), une fois par jour ; les souvenirs restent", async () => {
    // Suivi « toujours » (le suivi automatique ne garde rien de plus de 30 jours) ; dates relatives à AT.
    await ingest(env.DB, [msg()], { at: AT });
    await env.DB.prepare("UPDATE comm_chats SET mode = 'toujours'").run();
    await env.DB.prepare("UPDATE comm_contacts SET mode = 'toujours'").run();
    await env.DB.prepare("DELETE FROM comm_messages").run();
    await ingest(env.DB, [msg({ sent_at: "2026-08-01T10:00:00Z" }), msg({ text: "récent", sent_at: "2026-12-10T10:00:00Z" })], { at: AT });
    const [old] = await q("SELECT id FROM comm_messages WHERE text = 'ancien message'");
    await env.DB.prepare("INSERT INTO comm_alerts(message_id, chat_id, level, summary, created_at) VALUES (?, (SELECT id FROM comm_chats), 'alerte', 'x', '2026-08-01T10:00:00Z')").bind(old.id).run();
    expect(await purgeOnce(env.DB, AT)).toBe(1);
    expect(await purgeOnce(env.DB, AT)).toBeNull();
    expect((await q("SELECT text FROM comm_messages")).map((r) => r.text)).toEqual(["récent"]);
    expect(await q("SELECT rowid FROM comm_messages_fts WHERE comm_messages_fts MATCH 'ancien'")).toEqual([]);
    expect(await q("SELECT message_id FROM comm_alerts")).toEqual([{ message_id: null }]);
  });
});

describe("/admin : coût et compteurs", () => {
  it("coût du mois, budget, estimation de fin de mois, compteurs du jour", async () => {
    await addUsage(env.DB, { cost_microusd: 450_000, tokens_in: 1000, tokens_out: 200, container_seconds: 600 });
    await admin("PUT", "comm-reglages", { comm_taux_repli: "0.9" });
    const r = await admin("GET", "comm");
    expect(r.budget).toMatchObject({ spent_usd: 0.45, budget: 3 });
    expect(r.budget.spent).toBeCloseTo(0.405);
    expect(r.budget.estimate).toBeGreaterThanOrEqual(0.405);
    // Plafond de tokens (300 000) entièrement consommé au tarif de Haiku 5.5 : 0,042 $ par jour.
    expect(r.cout_plafond.jour).toBeCloseTo(0.042 * 0.9);
    expect(r.cout_plafond.mois).toBeCloseTo(0.042 * 0.9 * 30);
    expect(r.meta.find((m) => m.key === "comm_modele").choices).toContain("claude-sonnet-5-5");
    // Choisir un modèle remplit ses tarifs ; un modèle hors liste est refusé.
    expect((await admin("PUT", "comm-reglages", { comm_modele: "claude-sonnet-5-5" })).ok).toBe(true);
    expect((await admin("GET", "comm")).reglages).toMatchObject({ comm_modele: "claude-sonnet-5-5", comm_prix_entree: "2", comm_prix_sortie: "10" });
    expect((await admin("PUT", "comm-reglages", { comm_modele: "gpt" })).status).toBe(400);
    expect(r.compteurs).toMatchObject({ tokens_in: 1000, tokens_out: 200, container_seconds: 600 });
    expect((await admin("PUT", "comm-reglages", { comm_budget_eur: "1,5" })).ok).toBe(true);
    expect((await admin("GET", "comm")).budget.budget).toBe(1.5);
    expect((await admin("PUT", "comm-reglages", { comm_budget_eur: -1 })).status).toBe(400);
  });
});

describe("taux de change (BCE)", () => {
  it("lit le taux du jour, une fois par jour ; échec : le taux précédent reste", async () => {
    const { parseEcb, refreshRate, usdToEur } = await import("../src/comm/money.js");
    const { setSetting } = await import("../src/comm/settings.js");
    const xml = "<gesmes:Envelope><Cube><Cube time='2026-12-18'><Cube currency='USD' rate='1.0870'/><Cube currency='JPY' rate='160'/></Cube></Cube></gesmes:Envelope>";
    expect(parseEcb(xml)).toEqual({ rate: 0.919963, date: "2026-12-18" });
    expect(parseEcb("<rien/>")).toBeNull();
    let calls = 0;
    const fetchFn = async () => { calls++; return new Response(xml); };
    const at = new Date("2026-12-19T10:00:00Z");
    const s = { comm_taux_maj: "" };
    expect(await refreshRate(env.DB, s, { at, fetchFn, set: setSetting })).toMatchObject({ status: "ok", rate: 0.919963 });
    const { commSettings } = await import("../src/comm/settings.js");
    const after = await commSettings(env.DB);
    expect(usdToEur(after, at)).toBe(0.919963);
    expect(await refreshRate(env.DB, after, { at, fetchFn, set: setSetting })).toEqual({ status: "attente" });
    expect(calls).toBe(1);
    expect(await refreshRate(env.DB, { comm_taux_maj: "" }, { at, fetchFn: async () => { throw new Error("hors ligne"); }, set: setSetting })).toMatchObject({ status: "erreur" });
    expect((await commSettings(env.DB)).comm_taux_usd_eur).toBe("0.919963");
    // Taux de plus de 7 jours : repli.
    expect(usdToEur(after, new Date("2027-01-10T00:00:00Z"))).toBe(0.92);
  });
});
