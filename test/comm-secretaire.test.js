import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, call, env, schema } from "./helpers.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { checkResolved, runAnalysis } from "../src/comm/analyze.js";
import { morningPoint } from "../src/comm/point.js";
import { purgeOnce } from "../src/comm/guard.js";
import { messageQuery, variants } from "../src/comm/words.js";

beforeEach(schema);
const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const ENV = { ...env, ANTHROPIC_API_KEY: "cle-test", NTFY_TOPIC: "topic-test", PUBLIC_URL: "https://memory.test" };
const iso = (h) => new Date(Date.now() + h * 3600_000).toISOString().slice(0, 19) + "Z";
let n = 0;
const sms = (text, sent_at, o = {}) => validateMessage({ channel: "sms", source_id: "s" + ++n, from_me: false, sent_at, text, chat: { source_id: "+33611111111", name: "", kind: "prive" }, author: { address: "+33611111111", name: "" }, ...o }).msg;
const wa = (text, sent_at, o = {}) => validateMessage({ channel: "whatsapp", source_id: "w" + ++n, from_me: false, sent_at, text, chat: { source_id: "g@g.us", name: "Veillée", kind: "groupe" }, author: { address: "33611111111@s.whatsapp.net", name: "Gonzague" }, ...o }).msg;
const api = (reply) => {
  const prompts = [];
  return { prompts, fetchFn: async (_, init) => {
    const user = JSON.parse(init.body).messages[0].content;
    prompts.push(user);
    const ids = [...user.matchAll(/^\[(\d+)\]/gm)].map((m) => Number(m[1]));
    return Response.json({ stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: "text", text: JSON.stringify({ items: [], resolved: [], state: "", ...reply(user, ids) }) }] });
  } };
};
const item = (id, o = {}) => ({ message_ids: [id], level: "alerte", addressed_to: "nicolas", summary: "Gonzague demande la tenue", reason: "À répondre", needs_reply: true, urgent: false, project: null, date: null, time: null, event_title: null, ...o });

// Alerte SMS ouverte, puis réponse de Nicolas dans le groupe WhatsApp : close par l'analyse du groupe.
async function gonzague(o = {}) {
  await ingest(env.DB, [sms("Il faut des déguisements pour la veillée ?", iso(-5))]);
  await runAnalysis(env.DB, ENV, { at: new Date(Date.now() - 4 * 3600_000), fetchFn: api((_, ids) => ({ items: [item(ids[0], o)], state: "Gonzague attend une réponse sur les déguisements." })).fetchFn });
  await ingest(env.DB, [wa("Répétition mardi", iso(-3)), wa("Pas de déguisement, tenue de fête", iso(-2), { from_me: true })]);
  const a = api((user, ids) => ({ resolved: [{ ref: user.match(/^(a\d+) /m)[1], message_id: ids.at(-1), reason: "Nicolas a répondu dans le groupe" }], state: "Répétition mardi. Tenue de fête, sans déguisement." }));
  await runAnalysis(env.DB, ENV, { at: new Date(), fetchFn: a.fetchFn });
  return a;
}

describe("recherche", () => {
  it("singuliers, pluriels et suites de mots", () => {
    expect(variants("déguisements")).toEqual(["déguisement"]);
    expect(variants("chevaux")).toEqual(expect.arrayContaining(["cheval"]));
    expect(messageQuery("les déguisements")).toBe('"déguisement"*');
    expect(messageQuery('a" OR b')).not.toMatch(/a""/);
  });
  it("comm_search : « déguisement » trouve « déguisements » et l'inverse ; sinon une partie des mots", async () => {
    await ingest(env.DB, [wa("On prend les déguisements", iso(-2)), wa("Un cheval sur scène", iso(-1))]);
    expect(await call(MASTER, "comm_search", { requete: "déguisement" })).toMatch(/les déguisements/);
    expect(await call(MASTER, "comm_search", { requete: "Déguisements" })).toMatch(/les déguisements/);
    expect(await call(MASTER, "comm_search", { requete: "chevaux" })).toMatch(/Un cheval/);
    expect(await call(MASTER, "comm_search", { requete: "déguisement introuvable" })).toMatch(/^Aucun message avec tous les mots ; avec une partie :\n#/);
  });
});

describe("clôture entre canaux et état des conversations", () => {
  it("une réponse dans le groupe WhatsApp clôt l'alerte SMS, et le briefing le dit", async () => {
    const a = await gonzague();
    expect(a.prompts[0]).toMatch(/Points ouverts :\na\d+ .*sms .*Gonzague demande la tenue/);
    expect(a.prompts[0]).toMatch(/Échanges récents ailleurs :\n- sms/);
    expect(await q("SELECT closed_reason, handled_at IS NOT NULL AS h FROM comm_alerts")).toEqual([{ closed_reason: "Nicolas a répondu dans le groupe", h: 1 }]);
    expect((await q("SELECT COUNT(*) n FROM comm_messages WHERE needs_reply = 1"))[0].n).toBe(0);
    const b = await call(MASTER, "comm_briefing");
    expect(b).toMatch(/Réglées sans lui.*\n.*Gonzague demande la tenue → Nicolas a répondu dans le groupe/);
    expect(b).toMatch(/Où en sont les conversations :\nWhatsApp · Veillée .*Tenue de fête/);
    expect(await call(MASTER, "comm_ask", { question: "quel déguisement ?" })).toMatch(/^État · /);
  });
  it("rouvrir une alerte close à tort", async () => {
    await gonzague();
    const id = (await q("SELECT id FROM comm_alerts"))[0].id;
    expect(await call(MASTER, "comm_alerts", { rouvrir: [id] })).toBe("ok 1 rouverte(s)");
    expect(await call(MASTER, "comm_alerts")).toMatch(/Gonzague demande la tenue/);
  });
  it("ne clôt que des points de la liste, sur la foi d'un message du lot", () => {
    const points = [{ ref: "a1", id: 1, kind: "alerte", at: "2026-01-01T00:00:00Z" }, { ref: "m9", id: 9, kind: "reponse", at: "2026-01-02T00:00:00Z" }];
    const batch = [{ id: 5, sent_at: "2026-01-01T12:00:00Z" }];
    expect(checkResolved({ resolved: [{ ref: "a2", message_id: 5 }, { ref: "a1", message_id: 77 }, { ref: "m9", message_id: 5 }] }, points, batch)).toEqual([]);
    expect(checkResolved({ resolved: [{ ref: "a1", message_id: 5, reason: "ok" }] }, points, batch)).toMatchObject([{ id: 1, by: 5 }]);
    expect(checkResolved({}, points, batch)).toEqual([]);
  });
  it("l'état disparaît avec le dernier message (rétention)", async () => {
    await gonzague();
    await purgeOnce(env.DB, new Date(Date.now() + 100 * 86400_000));
    expect(await q("SELECT 1 FROM comm_chats WHERE state <> ''")).toEqual([]);
  });
});

describe("urgent", () => {
  const start = async (o) => {
    await ingest(env.DB, [sms("Tu peux ?", iso(-5))]);
    await runAnalysis(env.DB, ENV, { at: new Date(), fetchFn: api((_, ids) => ({ items: [item(ids[0], o)] })).fetchFn });
    return call(MASTER, "list_projects", { noms_seulement: true });
  };
  it("à faire sous 24 h, contact Normal : ligne Urgent en début de conversation", async () => {
    expect(await start({ urgent: true })).toMatch(/^Urgent : #\d+ SMS · .*Gonzague demande la tenue\nCanaux : 1 alerte/);
  });
  it("ce que l'alerte attend : une réponse attendue l'emporte ; valeur absente ou inconnue : vide", async () => {
    const attend = async (o) => { await schema(); await start(o); return (await q("SELECT expects FROM comm_alerts"))[0].expects; };
    expect(await attend({ needs_reply: false, expects: "info" })).toBe("info");
    expect(await attend({ needs_reply: true, expects: "info" })).toBe("reponse");
    expect(await attend({ needs_reply: false, expects: "autre" })).toBe("");
    expect(await attend({ needs_reply: false })).toBe("");
  });
  it("pas urgent : compteurs seulement ; échéance passée : plus urgent", async () => {
    expect(await start({})).toMatch(/^Canaux : 1 alerte/);
    await schema();
    expect(await start({ urgent: true, date: "2020-01-01" })).toMatch(/^Canaux : 1 alerte/);
  });
});

describe("point du matin", () => {
  // 21/12/2026 07:30 à Paris = 06:30 UTC.
  const AT = new Date("2026-12-21T06:30:00Z");
  const out = () => { const list = []; return { list, send: async (_, m) => { list.push(m); return true; } }; };
  it("une fois par jour, à l'heure, jamais le soir", async () => {
    await gonzague();
    await env.DB.prepare("UPDATE comm_alerts SET handled_at = '2026-12-20T20:00:00Z'").run();
    const s = out();
    expect(await morningPoint(env.DB, ENV, { at: new Date("2026-12-21T06:00:00Z"), send: s.send })).toBe("hors horaire");
    expect(await morningPoint(env.DB, ENV, { at: new Date("2026-12-21T21:00:00Z"), send: s.send })).toBe("hors horaire");
    expect(await morningPoint(env.DB, ENV, { at: AT, send: async () => false })).toBe("échec");
    expect(await morningPoint(env.DB, ENV, { at: AT, send: s.send })).toBe("envoyé");
    expect(await morningPoint(env.DB, ENV, { at: new Date("2026-12-21T07:00:00Z"), send: s.send })).toBe("déjà fait");
    expect(s.list.length).toBe(1);
    expect(s.list[0]).toMatchObject({ title: "Point du matin", message: expect.stringMatching(/Réglé sans toi\n• Gonzague demande la tenue/) });
  });
  it("rien à dire : aucun envoi", async () => {
    const s = out();
    expect(await morningPoint(env.DB, ENV, { at: AT, send: s.send })).toBe("rien à dire");
    expect(s.list).toEqual([]);
  });
});
