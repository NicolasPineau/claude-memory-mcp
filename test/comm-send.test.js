import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, apiKey, call, env, group, groupId, schema } from "./helpers.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { MAX_SENDS_DAY, getDraft, sendDraft } from "../src/comm/send.js";
import { setAccount } from "../src/comm/collect.js";
import { purgeOnce } from "../src/comm/guard.js";
import { RelayCore, putBlob } from "../src/comm/relay.js";
import { encryptText } from "../src/comm/crypto.js";

beforeEach(schema);

const LEA = "33600000002@s.whatsapp.net";
let n = 0;
const raw = (o = {}) => ({
  channel: "whatsapp", source_id: "m" + ++n, from_me: false, sent_at: new Date(Date.now() - 3600_000).toISOString(), text: "Tu viens ?",
  chat: { source_id: LEA, name: "Léa", kind: "prive" }, author: { address: LEA, name: "Léa" }, ...o,
});
let KEY;
const allow = (name) => env.DB.prepare("UPDATE api_keys SET can_send = 1 WHERE name = ?").bind(name).run();
const setup = async () => {
  const perso = await groupId("Perso");
  KEY = await apiKey("moi", perso, { [perso]: "rw" });
  await allow("moi");
  await env.DB.prepare("INSERT INTO passkeys(cred_id, name, alg, public_key, created_at) VALUES ('x', 'Téléphone', -7, '', '')").run();
  return ingest(env.DB, [raw(), raw({ chat: { source_id: "g1@g.us", name: "Chefs scouts", kind: "groupe" }, author: { address: "33600000001@s.whatsapp.net", name: "Paul" } })].map((m) => validateMessage(m).msg));
};
const draft = async (destinataire = "Léa", texte = "J'arrive à 19h") => {
  const out = await call(KEY, "comm_send", { destinataire, texte });
  return { out, d: await getDraft(env.DB, Number(/^Brouillon #(\d+)/.exec(out)?.[1])) };
};
// Relais simulé : les réponses de `steps`, dans l'ordre, puis la dernière.
function relay(...steps) {
  const r = { calls: [], acks: [], async sync(o) { r.calls.push(o); const s = steps[Math.min(r.calls.length, steps.length) - 1]; if (s instanceof Error) throw s; return { status: "ok", chats: [], messages: [], ...s(o) }; }, async ack(id) { r.acks.push(id); } };
  return r;
}
const sentOk = (o) => ({ batch_id: "b", sent: o.send.map((s) => ({ id: s.id, status: "ok", sent_at: "2026-12-28T18:00:00Z" })), messages: o.send.map((s) => raw({ source_id: `${s.to}/${s.id}`, from_me: true, text: s.text, sent_at: new Date().toISOString() })) });
const status = async (id) => (await getDraft(env.DB, id)).status;

describe("comm_send : brouillon", () => {
  it("crée un brouillon sans rien envoyer, avec le destinataire et le texte exacts", async () => {
    await setup();
    const { out, d } = await draft();
    expect(out).toMatch(/pas envoyé\. À : Léa \(\+33600000002\)\n« J'arrive à 19h »/);
    expect(d).toMatchObject({ address: LEA, status: "brouillon" });
    expect(d.wa_id).toMatch(/^3EB0[0-9A-F]{18}$/);
    expect((await draft("Chefs scouts")).d.address).toBe("g1@g.us");
    expect((await draft("06 00 00 00 02")).d.address).toBe(LEA);
  });

  it("refuse : destinataire inconnu, texte vide ou trop long, sans WhatsApp", async () => {
    await setup();
    await ingest(env.DB, [validateMessage(raw({ channel: "sms", chat: { source_id: "+33600000009", name: "", kind: "prive" }, author: { address: "+33600000009", name: "" } })).msg]);
    expect((await draft("Zoé")).out).toMatch(/^Erreur : aucune fiche/);
    expect((await draft("Léa", "  ")).out).toMatch(/texte vide/);
    expect((await draft("Léa", "x".repeat(4001))).out).toMatch(/trop long/);
    expect((await draft("+33600000009")).out).toMatch(/pas de conversation WhatsApp/);
    expect(await call(KEY, "comm_send", { etat: 999 })).toMatch(/introuvable/);
  });

  it("plusieurs numéros WhatsApp : demande lequel ; un numéro donné tranche", async () => {
    await setup();
    const lea = await env.DB.prepare("SELECT contact_id AS id FROM comm_identities WHERE address = ?").bind(LEA).first();
    await env.DB.prepare("INSERT INTO comm_identities(contact_id, channel, address, key, label) VALUES (?, 'whatsapp', '33600000003@s.whatsapp.net', '+33600000003', '')").bind(lea.id).run();
    expect((await draft("Léa")).out).toMatch(/plusieurs numéros.*\+33600000002, \+33600000003/);
    expect((await draft("+33600000003")).d.address).toBe("33600000003@s.whatsapp.net");
  });

  it("droits par groupe et réglage de coupure", async () => {
    await setup();
    const perso = await groupId("Perso"), pro = await group("Pro");
    const { d } = await draft();
    const ro = await apiKey("lecture", perso, { [perso]: "ro" }), other = await apiKey("pro", pro, { [pro]: "rw" });
    for (const k of [ro, other, MASTER]) expect(await call(k, "comm_send", { etat: d.id })).toMatch(/Outil inconnu/);
    await allow("lecture"); await allow("pro");
    expect(await call(ro, "comm_send", { destinataire: "Léa", texte: "x" })).toMatch(/lecture seule/);
    expect(await call(ro, "comm_send", { etat: d.id })).toMatch(/introuvable/);
    expect(await call(other, "comm_send", { destinataire: "Léa", texte: "x" })).toMatch(/aucune fiche/);
    expect(await call(MASTER, "comm_settings", { regler: { comm_envoi_whatsapp: false } })).toMatch(/^ok/);
    expect(await call(KEY, "comm_send", { destinataire: "Léa", texte: "x" })).toMatch(/désactivé/);
    expect(await status(d.id)).toBe("brouillon");
  });
});

describe("comm_send : correction et retrait", () => {
  it("une correction remplace l'ancien ; un doublon aussi ; deux messages différents restent, signalés", async () => {
    await setup();
    const a = (await draft()).d;
    const out = await call(KEY, "comm_send", { destinataire: "Léa", texte: "J'arrive à 20h", annuler: a.id });
    expect(out).toMatch(/^Brouillon/);
    expect(out).not.toMatch(/Attendent aussi/);
    expect(await getDraft(env.DB, a.id)).toMatchObject({ status: "echec", error: "remplacé par une correction" });
    const b = (await draft("Léa", "J'arrive à 20h")).d; // même texte refait
    expect((await env.DB.prepare("SELECT id FROM comm_outbox WHERE status = 'brouillon'").all()).results).toEqual([{ id: b.id }]);
    expect((await draft("Léa", "Prends du pain")).out).toMatch(new RegExp(`Attendent aussi .*#${b.id}`));
    expect(await status(b.id)).toBe("brouillon");
  });

  it("retrait seul ; déjà parti : ni retiré ni corrigé ; texte vide : l'ancien reste", async () => {
    await setup();
    const { d } = await draft();
    expect(await call(KEY, "comm_send", { destinataire: "Léa", texte: " ", annuler: d.id })).toMatch(/texte vide/);
    expect(await status(d.id)).toBe("brouillon");
    expect(await call(KEY, "comm_send", { annuler: d.id })).toMatch(/^ok/);
    expect(await status(d.id)).toBe("echec");
    const sent = (await draft()).d;
    await env.DB.prepare("UPDATE comm_outbox SET status = 'envoye' WHERE id = ?").bind(sent.id).run();
    expect(await call(KEY, "comm_send", { annuler: sent.id })).toMatch(/^Erreur/);
    expect(await call(KEY, "comm_send", { destinataire: "Léa", texte: "Corrigé", annuler: sent.id })).toMatch(/n'attend plus/);
    expect((await env.DB.prepare("SELECT COUNT(*) n FROM comm_outbox WHERE status = 'brouillon'").first()).n).toBe(0);
    expect(await call(KEY, "comm_send", { annuler: 999 })).toMatch(/introuvable/);
  });
});

describe("droit d'envoi d'une clé", () => {
  it("refusé par défaut, donné et retiré dans /admin", async () => {
    const perso = await groupId("Perso"), sees = async (k) => !/inconnu/.test(await call(k, "comm_send", {}));
    const r = await admin("POST", "cles", { nom: "neuve", groupe_defaut_id: perso, regles: { [perso]: "rw" } });
    expect(await sees(r.cle)).toBe(false);
    for (const envoyer of [true, false]) {
      expect((await admin("PATCH", `cles/${r.id}`, { envoyer })).ok).toBe(true);
      expect(await sees(r.cle)).toBe(envoyer);
    }
  });
});

describe("comm_send : envoi", () => {
  beforeEach(() => setAccount(env.DB, "whatsapp", { status: "connecte" }));

  it("envoie une seule fois, range le message envoyé", async () => {
    await setup();
    const { d } = await draft(), r = relay(sentOk);
    expect(await sendDraft(env.DB, env, d, { relay: r })).toMatchObject({ status: "envoye" });
    expect(r.calls[0].send).toEqual([{ id: d.wa_id, to: LEA, text: "J'arrive à 19h" }]);
    expect(await env.DB.prepare("SELECT from_me FROM comm_messages WHERE text = ?").bind("J'arrive à 19h").first()).toEqual({ from_me: 1 });
    // Même brouillon périmé en main (deux confirmations en même temps) : rien ne repart.
    expect(await sendDraft(env.DB, env, d, { relay: r })).toMatchObject({ status: "refuse" });
    expect(await sendDraft(env.DB, env, await getDraft(env.DB, d.id), { relay: r })).toMatchObject({ error: "déjà envoyé" });
    expect(r.calls).toHaveLength(1);
  });

  it("lot en attente : rangé d'abord, puis envoi", async () => {
    await setup();
    const { d } = await draft(), r = relay(() => ({ batch_id: "a", replay: true, messages: [raw()] }), sentOk);
    expect((await sendDraft(env.DB, env, d, { relay: r })).status).toBe("envoye");
    expect(r.acks).toEqual(["a", "b"]);
  });

  it("issues : refus sûr, incertain, relais coupé, ancienne image, non lié", async () => {
    await setup();
    for (const [step, want] of [
      [(o) => ({ sent: [{ id: o.send[0].id, status: "erreur", error: "refus" }] }), "echec"],
      [(o) => ({ sent: [{ id: o.send[0].id, status: "incertain", error: "délai" }] }), "incertain"],
      [(o) => ({ status: "error", error: "session", sent: [{ id: o.send[0].id, status: "ok" }] }), "envoye"],
      [new Error("coupé"), "incertain"],
      [() => ({}), "echec"],
      [() => ({ status: "error", error: "relais muet" }), "echec"],
      [() => ({ status: "logged_out" }), "echec"],
    ]) {
      await env.DB.prepare("DELETE FROM comm_outbox").run(); // hors plafond de 24 h
      const { d } = await draft(), r = relay(step);
      expect((await sendDraft(env.DB, env, d, { relay: r })).status).toBe(want);
      expect(await status(d.id)).toBe(want);
      expect(r.calls).toHaveLength(1);
    }
  });

  it("brouillon expiré, plafond de 24 h, purge", async () => {
    await setup();
    const { d } = await draft(), r = relay(sentOk);
    expect((await sendDraft(env.DB, env, d, { relay: r, at: new Date(Date.now() + 31 * 60_000) })).error).toMatch(/expiré/);
    await env.DB.batch(Array.from({ length: MAX_SENDS_DAY }, (_, i) => env.DB.prepare("INSERT INTO comm_outbox(wa_id, address, name, text, status, created_at) VALUES (?, 'x', 'x', 'x', 'envoye', ?)").bind("w" + i, d.created_at)));
    expect((await sendDraft(env.DB, env, d, { relay: r })).error).toMatch(/plafond/);
    expect(r.calls).toHaveLength(0);
    await purgeOnce(env.DB, new Date(Date.now() + 200 * 86400_000));
    expect((await env.DB.prepare("SELECT COUNT(*) n FROM comm_outbox").first()).n).toBe(0);
  });
});

describe("RelayCore : synchro avec envoi", () => {
  async function core(handler) {
    const m = new Map(), bodies = [];
    const storage = {
      async get(k) { return Array.isArray(k) ? new Map(k.filter((x) => m.has(x)).map((x) => [x, m.get(x)])) : m.get(k); },
      async put(k, v) { if (typeof k === "object") for (const [a, b] of Object.entries(k)) m.set(a, b); else m.set(k, v); },
      async delete(k) { for (const x of [].concat(k)) m.delete(x); },
    };
    const container = { running: false, start() { this.running = true; }, async destroy() { this.running = false; }, async setInactivityTimeout() {},
      getTcpPort: () => ({ async fetch(url, init) { if (url.endsWith("/health")) return new Response("ok"); const b = JSON.parse(init.body); bodies.push(b); return Response.json(await handler(b)); } }) };
    await putBlob(storage, "session", await encryptText(MASTER, "S1"));
    return { c: new RelayCore({ container, storage, secret: MASTER }), bodies };
  }
  const send = [{ id: "W", to: LEA, text: "ok" }];

  it("attend la synchro en cours, rend le lot en attente sans envoyer, puis envoie", async () => {
    const { c, bodies } = await core((b) => ({ status: "ok", session: "S2", messages: [], ...(b.send ? { sent: [{ id: "W", status: "ok" }] } : {}) }));
    const [plain, replay] = await Promise.all([c.sync(), c.sync({ send })]);
    expect(plain.sent).toBeUndefined();
    expect(replay).toMatchObject({ replay: true });
    expect(bodies.map((b) => !!b.send)).toEqual([false]);
    await c.ack();
    expect(await c.sync({ send })).toMatchObject({ status: "ok", sent: [{ id: "W", status: "ok" }] });
    expect(bodies[1].send).toEqual(send);
  });

  it("relais coupé après la demande : issue incertaine", async () => {
    const { c } = await core(() => { throw new Error("coupé"); });
    expect(await c.sync({ send })).toMatchObject({ status: "error", unsure: true });
    expect((await c.sync()).unsure).toBeUndefined();
  });
});
