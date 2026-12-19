import { beforeEach, describe, expect, it } from "vitest";
import { admin, env, group, schema } from "./helpers.js";
import { ensureSchema, resetSchemaCache } from "../src/db/schema.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { collectWhatsApp, storeBatch } from "../src/comm/collect.js";
import { qrMatrix } from "../src/admin/qr.js";
import { adminPage } from "../src/admin/page.js";

beforeEach(schema);

export const msg = (o = {}) => ({
  channel: "whatsapp", source_id: "m" + Math.random().toString(36).slice(2), from_me: false, sent_at: "2026-12-18T10:00:00Z", text: "Bonjour",
  chat: { source_id: "g1@g.us", name: "Parents CM2", kind: "groupe", members: 20 }, author: { address: "100@s.whatsapp.net", name: "Paul" }, ...o,
});
const valid = (list) => list.map((m) => validateMessage(m).msg);
const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);

describe("migration v9 → v10", () => {
  it("crée les tables du module, rejouée deux fois sans erreur", async () => {
    for (const t of ["comm_usage", "comm_devices", "comm_alerts", "comm_messages_fts", "comm_messages", "comm_identities", "comm_chats", "comm_contacts", "comm_accounts"]) await env.DB.prepare(`DROP TABLE ${t}`).run();
    await env.DB.prepare("UPDATE schema_meta SET value = '9' WHERE key = 'version'").run();
    for (let i = 0; i < 2; i++) {
      resetSchemaCache();
      await ensureSchema(env.DB);
      if (i === 0) await env.DB.prepare("UPDATE schema_meta SET value = '9' WHERE key = 'version'").run();
    }
    expect((await q("SELECT value FROM schema_meta WHERE key = 'version'"))[0].value).toBe("10");
    expect((await q("SELECT channel, status FROM comm_accounts ORDER BY channel")).map((r) => r.channel)).toEqual(["call", "gmail", "notification", "outlook", "sms", "whatsapp"]);
  });
});

describe("message normalisé", () => {
  it("valide les champs, coupe le texte, met les adresses mail en minuscules", () => {
    expect(validateMessage(msg({ channel: "fax" })).error).toMatch(/canal/);
    expect(validateMessage(msg({ sent_at: "hier" })).error).toMatch(/sent_at/);
    expect(validateMessage(msg({ from_me: undefined })).error).toMatch(/from_me/);
    expect(validateMessage(msg({ chat: { source_id: "" } })).error).toMatch(/chat/);
    expect(validateMessage(msg({ kind: "gif" })).error).toMatch(/kind/);
    const v = validateMessage(msg({ channel: "gmail", text: "x".repeat(5000), author: { address: "Paul@Exemple.FR", name: "P" }, sent_at: "2026-12-18T10:00:00.123+01:00" })).msg;
    expect(v.text.length).toBe(4000);
    expect(v.author.address).toBe("paul@exemple.fr");
    expect(v.sent_at).toBe("2026-12-18T09:00:00Z");
  });
});

describe("stockage", () => {
  it("hors suivi : découverte seulement, aucun texte en base", async () => {
    const r = await ingest(env.DB, valid([msg({ text: "secret" })]));
    expect(r).toMatchObject({ accepted: 0, ignored: 1 });
    expect(await q("SELECT name, members, followed, last_message_at FROM comm_chats")).toEqual([{ name: "Parents CM2", members: 20, followed: 0, last_message_at: "2026-12-18T10:00:00Z" }]);
    expect(await q("SELECT name FROM comm_contacts")).toEqual([{ name: "Paul" }]);
    expect(await q("SELECT * FROM comm_messages")).toEqual([]);
    expect(await q("SELECT * FROM comm_messages_fts WHERE comm_messages_fts MATCH 'secret'")).toEqual([]);
  });

  it("conversation suivie : gardée, indexée, dédoublonnée", async () => {
    await ingest(env.DB, valid([msg()]));
    await env.DB.prepare("UPDATE comm_chats SET followed = 1").run();
    const m = valid([msg({ source_id: "a", text: "Réunion jeudi" }), msg({ source_id: "b", text: "ok", from_me: true })]);
    expect(await ingest(env.DB, m)).toMatchObject({ accepted: 2, duplicates: 0 });
    expect(await ingest(env.DB, m)).toMatchObject({ accepted: 0, duplicates: 2 });
    expect((await q("SELECT author_name FROM comm_messages ORDER BY id")).map((r) => r.author_name)).toEqual(["Paul", "moi"]);
    expect((await q("SELECT rowid FROM comm_messages_fts WHERE comm_messages_fts MATCH 'reunion'")).length).toBe(1);
  });

  it("contact suivi : ses messages partout ; mes réponses en privé gardées", async () => {
    await ingest(env.DB, valid([msg()]));
    await env.DB.prepare("UPDATE comm_contacts SET followed = 1").run();
    const priv = { source_id: "100@s.whatsapp.net", name: "Paul", kind: "prive" };
    const r = await ingest(env.DB, valid([
      msg({ text: "dans le groupe" }),
      msg({ text: "en privé", chat: priv }),
      msg({ text: "ma réponse", chat: priv, from_me: true, author: {} }),
      msg({ text: "autre auteur", author: { address: "200@s.whatsapp.net", name: "Zoé" } }),
      msg({ text: "moi dans le groupe", from_me: true, author: {} }),
    ]));
    expect(r).toMatchObject({ accepted: 3, ignored: 2 });
    expect((await q("SELECT text FROM comm_messages ORDER BY id")).map((x) => x.text)).toEqual(["dans le groupe", "en privé", "ma réponse"]);
  });

  it("une conversation découverte prend le groupe par défaut de son canal", async () => {
    const pro = await group("Pro");
    await env.DB.prepare("UPDATE comm_accounts SET group_id = ? WHERE channel = 'outlook'").bind(pro).run();
    await storeBatch(env.DB, "outlook", [msg({ chat: { source_id: "x", kind: "fil" } })]);
    await storeBatch(env.DB, "whatsapp", [msg()]);
    expect(await q("SELECT channel, group_id = ? AS pro FROM comm_chats ORDER BY channel", pro)).toEqual([{ channel: "outlook", pro: 1 }, { channel: "whatsapp", pro: 0 }]);
  });
});

// Relais simulé (même interface RPC que le Durable Object).
const fakeRelay = (reply) => ({ acks: 0, calls: [], async sync(o) { this.calls.push(o); return typeof reply === "function" ? reply() : reply; }, async ack() { this.acks++; } });

describe("synchro WhatsApp", () => {
  it("ok : stocke, confirme le lot, avance le repère ; ignorée tant que WhatsApp n'est pas lié", async () => {
    const relay = fakeRelay({ status: "ok", seconds: 42, chats: [{ source_id: "g2@g.us", name: "Foot", kind: "groupe" }], messages: [msg({ sent_at: "2026-12-18T11:00:00Z" })] });
    expect(await collectWhatsApp(env.DB, env, { relay })).toMatchObject({ status: "ignore" });
    await env.DB.prepare("UPDATE comm_accounts SET status = 'connecte' WHERE channel = 'whatsapp'").run();
    expect(await collectWhatsApp(env.DB, env, { relay })).toMatchObject({ status: "ok", ignored: 1 });
    expect(relay.acks).toBe(1);
    const acc = (await q("SELECT * FROM comm_accounts WHERE channel = 'whatsapp'"))[0];
    expect(acc).toMatchObject({ status: "connecte", cursor: "2026-12-18T11:00:00Z", fail_count: 0 });
    await collectWhatsApp(env.DB, env, { relay });
    expect(relay.calls[1]).toEqual({ since: "2026-12-18T11:00:00Z" });
    expect((await q("SELECT value FROM comm_usage WHERE metric = 'container_seconds'"))[0].value).toBe(84);
    expect((await q("SELECT name FROM comm_chats ORDER BY name")).map((r) => r.name)).toEqual(["Foot", "Parents CM2"]);
  });

  it("logged_out : session expirée, plus de réveil ; erreur : fail_count + 1", async () => {
    await env.DB.prepare("UPDATE comm_accounts SET status = 'connecte' WHERE channel = 'whatsapp'").run();
    const err = fakeRelay({ status: "error", error: "délai dépassé", seconds: 150 });
    expect(await collectWhatsApp(env.DB, env, { relay: err })).toMatchObject({ status: "erreur", fail_count: 1 });
    expect(await collectWhatsApp(env.DB, env, { relay: err })).toMatchObject({ fail_count: 2 });
    const out = fakeRelay({ status: "logged_out", seconds: 5 });
    expect(await collectWhatsApp(env.DB, env, { relay: out })).toMatchObject({ status: "expire" });
    expect((await q("SELECT status FROM comm_accounts WHERE channel = 'whatsapp'"))[0].status).toBe("expire");
    expect(await collectWhatsApp(env.DB, env, { relay: out })).toMatchObject({ status: "ignore" });
    expect(out.calls.length).toBe(1);
  });
});

describe("/admin : page Canaux", () => {
  it("liste, cherche, coche, règle une conversation et un contact", async () => {
    const pro = await group("Pro");
    await ingest(env.DB, valid([msg(), msg({ chat: { source_id: "g2@g.us", name: "Foot U11", kind: "groupe" } })]));
    let r = await admin("GET", "comm-chats?q=foot");
    expect(r.chats.map((c) => c.name)).toEqual(["Foot U11"]);
    const id = r.chats[0].id;
    expect((await admin("PUT", `comm-chats/${id}`, { suivi: true, consigne: "dates des matchs", priorite: "important", groupe_id: pro })).ok).toBe(true);
    expect((await admin("PUT", `comm-chats/${id}`, { priorite: "urgente" })).status).toBe(400);
    expect((await admin("PUT", "comm-chats/9999", { suivi: true })).status).toBe(404);
    r = await admin("GET", "comm-chats?suivi=1");
    expect(r.chats).toMatchObject([{ name: "Foot U11", followed: 1, instruction: "dates des matchs", priority: "important", group_id: pro }]);
    r = await admin("GET", "comm-contacts?q=100@");
    expect(r.contacts).toMatchObject([{ name: "Paul", identites: [{ channel: "whatsapp", address: "100@s.whatsapp.net" }] }]);
    expect((await admin("PUT", `comm-contacts/${r.contacts[0].id}`, { suivi: true, nom: "Paul Martin" })).ok).toBe(true);
    expect((await admin("GET", "comm-contacts?suivi=1")).contacts[0].name).toBe("Paul Martin");
  });

  it("réglages validés, état des canaux, alertes à traiter, groupe par défaut d'un canal", async () => {
    expect((await admin("PUT", "comm-reglages", { comm_heure_normal: "25:00" })).status).toBe(400);
    expect((await admin("PUT", "comm-reglages", { comm_inconnu: 1 })).status).toBe(400);
    expect((await admin("PUT", "comm-reglages", { comm_heure_normal: "07:30", comm_tokens_jour: 1000, comm_outlook_apercu: true })).ok).toBe(true);
    let r = await admin("GET", "comm");
    expect(r.reglages).toMatchObject({ comm_heure_normal: "07:30", comm_tokens_jour: "1000", comm_outlook_apercu: "1", comm_freq_critique: "30" });
    expect(r.canaux.find((c) => c.channel === "whatsapp")).toMatchObject({ status: "deconnecte" });
    const pro = await group("Pro");
    expect((await admin("PUT", "comm-canaux/outlook", { groupe_id: pro })).ok).toBe(true);
    expect((await admin("PUT", "comm-canaux/fax", { groupe_id: pro })).status).toBe(404);
    await ingest(env.DB, valid([msg()]));
    await env.DB.prepare("INSERT INTO comm_alerts(chat_id, level, priority, summary, reason, created_at) VALUES ((SELECT id FROM comm_chats), 'alerte', 'critique', 'Réunion', 'Te concerne', '2026-12-18T10:00:00Z')").run();
    r = await admin("GET", "comm-alertes");
    expect(r.alertes).toMatchObject([{ summary: "Réunion", conversation: "Parents CM2" }]);
    expect((await admin("PUT", `comm-alertes/${r.alertes[0].id}`, { traitee: true })).ok).toBe(true);
    expect((await admin("GET", "comm-alertes")).alertes).toEqual([]);
    expect((await admin("GET", "comm-alertes?statut=traitees")).alertes.length).toBe(1);
  });

  it("liaison WhatsApp sans container (local) : erreur propre", async () => {
    const r = await admin("POST", "comm-lien/whatsapp");
    expect(r).toMatchObject({ ok: true, status: "error" });
  });

  it("la page propose « Canaux » et un générateur de QR code", () => {
    const h = adminPage("test@exemple.fr");
    expect(h).toContain('id="ncanaux"');
    expect(h).toContain("canauxPage");
    expect(h).toContain("0x11d");
  });
});

describe("QR code", () => {
  // Référence : bibliothèque Python « qrcode » (correction M, masque 2).
  const REF = "11111110000101110111001111111|10000010010001111100101000001|10111010110101010000101011101|10111010111100110100001011101|10111010111110011011101011101|10000010101010000010001000001|11111110101010101010101111111|00000000100000101000100000000|10111110000000001101001111100|10111100011011110011101110001|11110010100001111000010100000|10000100101111010010011101010|11111110110010110100100001100|11110100001110011111101110001|10000010101100000000111111100|00010101111100101000100100010|00001110101100001101010001100|11110001101001110111111110101|10100010110101111010101110100|10110001011111010000011110010|10100110110110110100111110111|00000000100010011110100011111|11111110010100000101101011100|10000010101110101011100010010|10111010101110001010111110101|10111010110110110110000001100|10111010101010111100111111110|10000010001001010111100111010|11111110100101010001000100100";
  it("identique à la référence, et taille selon la longueur", () => {
    expect(qrMatrix("https://memory.example/admin", 2).map((r) => r.map((c) => (c ? 1 : 0)).join("")).join("|")).toBe(REF);
    expect(qrMatrix("x").length).toBe(21);
    expect(qrMatrix("2@" + "a".repeat(240)).length).toBeGreaterThan(57);
  });
});
