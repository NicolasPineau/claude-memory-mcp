import { beforeEach, describe, expect, it } from "vitest";
import { admin, env, group, schema } from "./helpers.js";
import { ensureSchema, resetSchemaCache } from "../src/db/schema.js";
import { UNREADABLE, ingest, validateMessage } from "../src/comm/store.js";
import { healthLines } from "../src/comm/briefing.js";
import { collectWhatsApp, storeBatch } from "../src/comm/collect.js";
import { linkIdentity, splitIdentity } from "../src/comm/fiches.js";
import { listFiches, volumesSince } from "../src/comm/fiche-view.js";
import { qrMatrix } from "../src/admin/qr.js";
import { adminPage } from "../src/admin/page.js";

beforeEach(schema);

// Dates relatives : le suivi automatique ne garde rien de plus vieux que 30 jours.
const ago = (h) => new Date(Date.now() - h * 3600_000).toISOString().slice(0, 19) + "Z";
const H1 = ago(24);
export const msg = (o = {}) => ({
  channel: "whatsapp", source_id: "m" + Math.random().toString(36).slice(2), from_me: false, sent_at: H1, text: "Bonjour",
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
    expect((await q("SELECT value FROM schema_meta WHERE key = 'version'"))[0].value).toBe("28");
    expect((await q("SELECT channel, status FROM comm_accounts ORDER BY channel")).map((r) => r.channel)).toEqual(["call", "gmail", "notification", "sms", "whatsapp"]);
  });
});

describe("migration v11 → v12", () => {
  it("suivi → mode, réglages d'une conversation privée suivie passés à la fiche, clés, fiches de même numéro fusionnées, Outlook retiré", async () => {
    const ts = "2026-12-01T10:00:00Z", run = (sql, ...p) => env.DB.prepare(sql).bind(...p).run();
    await run("INSERT INTO comm_accounts(channel, status) VALUES ('outlook', 'connecte')");
    await run("INSERT INTO comm_contacts(id, name, followed, priority, created_at, updated_at) VALUES (1, 'Paul', 0, 'normal', ?1, ?1), (2, 'Paulo SMS', 0, 'normal', ?1, ?1), (3, 'Léa', 1, 'important', ?1, ?1)", ts);
    await run("INSERT INTO comm_identities(contact_id, channel, address) VALUES (1, 'whatsapp', '33611111111@s.whatsapp.net'), (2, 'tel', '+33611111111'), (3, 'gmail', 'lea@exemple.fr')");
    await run("INSERT INTO comm_chats(channel, source_id, name, kind, followed, priority, instruction, created_at, updated_at) VALUES ('whatsapp', '33611111111@s.whatsapp.net', 'Paul', 'prive', 1, 'critique', 'tout', ?1, ?1), ('whatsapp', 'g@g.us', 'Foot', 'groupe', 1, 'normal', '', ?1, ?1)", ts);
    await run("UPDATE schema_meta SET value = '11' WHERE key = 'version'");
    for (let i = 0; i < 2; i++) { resetSchemaCache(); await ensureSchema(env.DB); if (!i) await run("UPDATE schema_meta SET value = '11' WHERE key = 'version'"); }
    expect(await q("SELECT id, name, mode, priority, instruction FROM comm_contacts ORDER BY id")).toEqual([
      { id: 1, name: "Paul", mode: "toujours", priority: "critique", instruction: "tout" },
      { id: 3, name: "Léa", mode: "toujours", priority: "important", instruction: "" },
    ]);
    expect((await q("SELECT contact_id, key FROM comm_identities ORDER BY key")).map((r) => `${r.contact_id} ${r.key}`)).toEqual(["1 +33611111111", "1 +33611111111", "3 lea@exemple.fr"]);
    expect(await q("SELECT kind, mode, contact_id FROM comm_chats ORDER BY kind")).toEqual([{ kind: "groupe", mode: "toujours", contact_id: null }, { kind: "prive", mode: "auto", contact_id: 1 }]);
    expect(await q("SELECT 1 FROM comm_accounts WHERE channel = 'outlook'")).toEqual([]);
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

describe("stockage et suivi automatique", () => {
  const priv = (addr = "100@s.whatsapp.net", name = "Paul") => ({ source_id: addr, name, kind: "prive" });
  const setting = (k, v) => env.DB.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v).run();

  it("sans réglage : WhatsApp privé et groupes gardés, indexés, dédoublonnés ; fiche créée pour chaque personne", async () => {
    const m = valid([msg({ source_id: "a", text: "Réunion jeudi" }), msg({ source_id: "b", text: "ok", from_me: true, author: {} }), msg({ source_id: "c", chat: priv(), text: "Tu viens ?" })]);
    expect(await ingest(env.DB, m)).toMatchObject({ accepted: 3, duplicates: 0, ignored: 0 });
    expect(await ingest(env.DB, m)).toMatchObject({ accepted: 0, duplicates: 3 });
    expect((await q("SELECT author_name FROM comm_messages ORDER BY id")).map((r) => r.author_name)).toEqual(["Paul", "moi", "Paul"]);
    expect((await q("SELECT rowid FROM comm_messages_fts WHERE comm_messages_fts MATCH 'reunion'")).length).toBe(1);
    expect(await q("SELECT name, mode, seen_name FROM comm_contacts")).toEqual([{ name: "Paul", mode: "auto", seen_name: "Paul" }]);
    const [c] = await q("SELECT id FROM comm_contacts");
    expect(await q("SELECT kind, contact_id FROM comm_chats ORDER BY kind")).toEqual([{ kind: "groupe", contact_id: null }, { kind: "prive", contact_id: c.id }]);
  });

  it("rien de plus vieux que 30 jours ; canal coupé : rien de gardé, mais le volume est compté", async () => {
    expect(await ingest(env.DB, valid([msg({ sent_at: ago(31 * 24), text: "vieux" })]))).toMatchObject({ accepted: 0, ignored: 1 });
    await setting("comm_canal_whatsapp", "0");
    expect(await ingest(env.DB, valid([msg({ text: "coupé" })]))).toMatchObject({ accepted: 0, ignored: 1 });
    await setting("comm_canal_whatsapp", "1");
    expect(await ingest(env.DB, valid([msg({ text: "actif", sent_at: ago(1) })]))).toMatchObject({ accepted: 1 });
    expect(await q("SELECT text FROM comm_messages")).toEqual([{ text: "actif" }]);
    expect((await q("SELECT SUM(n) n FROM comm_activity WHERE kind = 'chat'"))[0].n).toBe(3);
  });

  it("fiche « jamais », canal coupé sur la fiche, groupe « jamais » sauf auteur « toujours », notifications", async () => {
    await ingest(env.DB, valid([msg({ chat: priv(), text: "1" })]));
    await env.DB.prepare("UPDATE comm_contacts SET mode = 'jamais'").run();
    expect(await ingest(env.DB, valid([msg({ chat: priv(), text: "2" })]))).toMatchObject({ accepted: 0, ignored: 1 });
    await env.DB.prepare("UPDATE comm_contacts SET mode = 'auto', channels_off = 'whatsapp'").run();
    expect(await ingest(env.DB, valid([msg({ chat: priv(), text: "3" })]))).toMatchObject({ accepted: 0 });
    await env.DB.prepare("UPDATE comm_contacts SET channels_off = '', mode = 'toujours'").run();
    await ingest(env.DB, valid([msg({ text: "groupe" })]));
    await env.DB.prepare("UPDATE comm_chats SET mode = 'jamais' WHERE kind = 'groupe'").run();
    const r = await ingest(env.DB, valid([msg({ text: "Paul dans le groupe" }), msg({ text: "Zoé dans le groupe", author: { address: "200@s.whatsapp.net", name: "Zoé" } })]));
    expect(r).toMatchObject({ accepted: 1, ignored: 1 });
    const notif = (o = {}) => validateMessage({ channel: "notification", source_id: "n" + Math.random(), from_me: false, sent_at: H1, text: "Nouveau like", chat: { source_id: "com.linkedin/LinkedIn", name: "LinkedIn", kind: "prive" }, author: { address: "com.linkedin", name: "LinkedIn" }, ...o }).msg;
    expect(await ingest(env.DB, [notif()])).toMatchObject({ accepted: 0, ignored: 1 });
    const names = async () => (await listFiches(env.DB, { at: new Date(H1) })).fiches.map((f) => f.name);
    expect(await names()).not.toContain("com.linkedin"); // une appli n'est pas une personne : hors de la liste
    await env.DB.prepare("UPDATE comm_contacts SET mode = 'toujours' WHERE id IN (SELECT contact_id FROM comm_identities WHERE channel = 'notification')").run();
    expect(await ingest(env.DB, [notif()])).toMatchObject({ accepted: 1 });
    expect(await names()).toContain("com.linkedin"); // réglée par Nicolas : elle revient dans la liste
  });

  it("même numéro sur WhatsApp et par SMS : une seule fiche ; nom vu sur WhatsApp, jamais celui du carnet du téléphone", async () => {
    const sms = validateMessage({ channel: "sms", source_id: "s1", from_me: false, sent_at: H1, text: "Rappelle-moi", chat: { source_id: "+33612345678", name: "Paulo (carnet scouts)", kind: "prive" }, author: { address: "+33612345678", name: "Paulo (carnet scouts)" } }).msg;
    await ingest(env.DB, [sms]);
    expect(await q("SELECT name FROM comm_contacts")).toEqual([{ name: "+33612345678" }]);
    await ingest(env.DB, valid([msg({ chat: priv("33612345678@s.whatsapp.net", "Paul M"), author: { address: "33612345678@s.whatsapp.net", name: "Paul M" } })]));
    expect(await q("SELECT name, seen_name FROM comm_contacts")).toEqual([{ name: "Paul M", seen_name: "Paul M" }]);
    expect((await q("SELECT channel, key FROM comm_identities ORDER BY channel")).map((r) => r.channel + " " + r.key)).toEqual(["tel +33612345678", "whatsapp +33612345678"]);
    await env.DB.prepare("UPDATE comm_contacts SET memory_name = 'Paul Martin'").run();
    await ingest(env.DB, valid([msg({ chat: priv("33612345678@s.whatsapp.net", "P."), author: { address: "33612345678@s.whatsapp.net", name: "P." } })]));
    expect(await q("SELECT name, seen_name FROM comm_contacts")).toEqual([{ name: "Paul Martin", seen_name: "P." }]);
  });

  it("volumes : une fois par message, même renvoyé ; un groupe compte pour sa fiche, le privé pour la personne", async () => {
    const T23 = ago(23);
    const list = valid([msg({ source_id: "g1" }), msg({ source_id: "g2", sent_at: T23 }), msg({ source_id: "p1", chat: priv() }), msg({ source_id: "p2", chat: priv(), from_me: true, author: {}, sent_at: T23 })]);
    await ingest(env.DB, list);
    await ingest(env.DB, list);
    expect(await q("SELECT kind, channel, SUM(n) AS n FROM comm_activity GROUP BY kind ORDER BY kind")).toEqual([{ kind: "chat", channel: "whatsapp", n: 2 }, { kind: "contact", channel: "whatsapp", n: 2 }]);
    expect((await q("SELECT last_activity_at FROM comm_contacts"))[0].last_activity_at).toBe(T23);
  });

  it("message illisible : gardé et signalé, puis remplacé par le vrai texte (index et analyse compris), jamais l'inverse", async () => {
    const bad = msg({ source_id: "u1", text: UNREADABLE, sent_at: ago(2) }), good = { ...bad, text: "Désolée, absente jeudi" };
    expect(await storeBatch(env.DB, "whatsapp", [bad])).toMatchObject({ accepted: 1, unreadable: 1 });
    expect((await healthLines(env.DB)).join("\n")).toMatch(/WhatsApp : 1 message illisible/);
    await env.DB.prepare("UPDATE comm_messages SET analyzed = 1").run();
    const r = await storeBatch(env.DB, "whatsapp", [good]);
    expect(r).toMatchObject({ accepted: 1, duplicates: 0 });
    expect(r.unreadable).toBeUndefined();
    expect(await q("SELECT text, analyzed FROM comm_messages")).toEqual([{ text: good.text, analyzed: 0 }]);
    expect((await q("SELECT rowid FROM comm_messages_fts WHERE comm_messages_fts MATCH 'desolee'")).length).toBe(1);
    expect((await q("SELECT rowid FROM comm_messages_fts WHERE comm_messages_fts MATCH 'illisible'")).length).toBe(0);
    expect(await storeBatch(env.DB, "whatsapp", [bad])).toMatchObject({ accepted: 0, duplicates: 1 });
    expect(await storeBatch(env.DB, "whatsapp", [{ ...good, text: "autre" }])).toMatchObject({ accepted: 0 });
    expect((await q("SELECT text FROM comm_messages"))[0].text).toBe(good.text);
    expect((await healthLines(env.DB)).join("\n")).not.toMatch(/illisible/);
  });

  it("mentions et réponses à mes messages gardées (flags)", async () => {
    await ingest(env.DB, valid([msg({ source_id: "x", mentions_me: true }), msg({ source_id: "y", reply_to_me: true }), msg({ source_id: "z" })]));
    expect((await q("SELECT source_id, flags FROM comm_messages ORDER BY source_id")).map((r) => r.flags)).toEqual([1, 2, 0]);
  });

  it("une conversation découverte prend le groupe par défaut de son canal ; une conversation privée, celui de sa fiche", async () => {
    const pro = await group("Pro");
    await env.DB.prepare("UPDATE comm_accounts SET group_id = ? WHERE channel = 'gmail'").bind(pro).run();
    await storeBatch(env.DB, "gmail", [msg({ chat: { source_id: "x", kind: "fil" }, author: { address: "a@b.fr", name: "A" } })]);
    await storeBatch(env.DB, "whatsapp", [msg()]);
    expect(await q("SELECT channel, group_id = ? AS pro FROM comm_chats ORDER BY channel", pro)).toEqual([{ channel: "gmail", pro: 1 }, { channel: "whatsapp", pro: 0 }]);
    await ingest(env.DB, valid([msg({ chat: priv() })]));
    await env.DB.prepare("UPDATE comm_contacts SET group_id = ? WHERE name = 'Paul'").bind(pro).run();
    await ingest(env.DB, valid([msg({ chat: priv() })]));
    expect((await q("SELECT group_id FROM comm_chats WHERE kind = 'prive'"))[0].group_id).toBe(pro);
  });
});

describe("fiches : lier, séparer, fusionner", () => {
  it("lier une identité d'une autre fiche, puis la séparer ; une fiche vidée est fusionnée", async () => {
    const priv = (a, n) => ({ source_id: a, name: n, kind: "prive" });
    await ingest(env.DB, valid([
      msg({ source_id: "1", chat: priv("100@s.whatsapp.net", "Paul"), author: { address: "100@s.whatsapp.net", name: "Paul" } }),
      msg({ source_id: "2", channel: "gmail", chat: { source_id: "t1", name: "Devis", kind: "fil" }, author: { address: "paul@exemple.fr", name: "Paul Martin" } }),
    ]));
    const [wa, gm] = await q("SELECT c.id, i.id AS iid FROM comm_contacts c JOIN comm_identities i ON i.contact_id = c.id ORDER BY i.channel DESC");
    await env.DB.prepare("UPDATE comm_contacts SET mode = 'toujours', priority = 'important' WHERE id = ?").bind(gm.id).run();
    expect(await linkIdentity(env.DB, wa.id, gm.iid)).toMatchObject({ ok: true, merged: true });
    expect(await q("SELECT mode, priority FROM comm_contacts")).toEqual([{ mode: "toujours", priority: "important" }]);
    expect((await q("SELECT DISTINCT contact_id FROM comm_messages")).map((r) => r.contact_id)).toEqual([wa.id]);
    const r = await splitIdentity(env.DB, gm.iid, "Paul Martin");
    expect(r).toMatchObject({ ok: true });
    expect((await q("SELECT contact_id FROM comm_messages WHERE channel = 'gmail'"))[0].contact_id).toBe(r.contactId);
    expect((await q("SELECT contact_id FROM comm_messages WHERE channel = 'whatsapp'"))[0].contact_id).toBe(wa.id);
    expect((await splitIdentity(env.DB, gm.iid)).error).toMatch(/seule identité/);
  });
});

// Relais simulé (même interface RPC que le Durable Object).
const fakeRelay = (reply) => ({ acks: 0, calls: [], async sync(o) { this.calls.push(o); return typeof reply === "function" ? reply() : reply; }, async ack() { this.acks++; } });

describe("synchro WhatsApp", () => {
  it("ok : stocke, confirme le lot, avance le repère ; ignorée tant que WhatsApp n'est pas lié", async () => {
    const T = ago(2);
    const relay = fakeRelay({ status: "ok", seconds: 42, chats: [{ source_id: "g2@g.us", name: "Foot", kind: "groupe" }], messages: [msg({ source_id: "g1@g.us/L", sent_at: T, text: "Match samedi" })], reads: [{ source_ids: ["g1@g.us/L"], read_at: ago(1) }] });
    expect(await collectWhatsApp(env.DB, env, { relay })).toMatchObject({ status: "ignore" });
    await env.DB.prepare("UPDATE comm_accounts SET status = 'connecte' WHERE channel = 'whatsapp'").run();
    expect(await collectWhatsApp(env.DB, env, { relay })).toMatchObject({ status: "ok", accepted: 1, ignored: 0 });
    expect(relay.acks).toBe(1);
    expect(await q("SELECT read_at IS NOT NULL AS lu FROM comm_messages")).toEqual([{ lu: 1 }]);
    const acc = (await q("SELECT * FROM comm_accounts WHERE channel = 'whatsapp'"))[0];
    expect(acc).toMatchObject({ status: "connecte", cursor: T, fail_count: 0 });
    await collectWhatsApp(env.DB, env, { relay });
    expect(relay.calls[1]).toEqual({ since: T });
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
  it("réglages validés, état des canaux, alertes à traiter, groupe par défaut d'un canal", async () => {
    expect((await admin("PUT", "comm-reglages", { comm_point_heure: "25:00" })).status).toBe(400);
    expect((await admin("PUT", "comm-reglages", { comm_inconnu: 1 })).status).toBe(400);
    expect((await admin("PUT", "comm-reglages", { comm_point_heure: "07:30", comm_tokens_jour: 1000, comm_canal_gmail: false })).ok).toBe(true);
    let r = await admin("GET", "comm");
    expect(r.reglages).toMatchObject({ comm_point_heure: "07:30", comm_tokens_jour: "1000", comm_canal_gmail: "0", comm_freq_critique: "30" });
    expect(r.canaux.find((c) => c.channel === "whatsapp")).toMatchObject({ status: "deconnecte" });
    const pro = await group("Pro");
    expect((await admin("PUT", "comm-canaux/gmail", { groupe_id: pro })).ok).toBe(true);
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

  it("volumes : affichés depuis le début du comptage tant qu'il a moins de 30 jours", async () => {
    const start = await volumesSince(env.DB);
    expect(start).toBeTruthy(); // posé par la migration
    expect(await volumesSince(env.DB, new Date(Date.parse(start) + 31 * 86400_000))).toBeNull();
  });
});

describe("groupes WhatsApp sans sujet", () => {
  it("nommés par leurs membres (fiche, puis carnet Google, puis numéro) ; un sujet donné ensuite l'emporte", async () => {
    const { ingest: ing, validateMessage: vm } = await import("../src/comm/store.js");
    const DB = (await import("cloudflare:test")).env.DB;
    const msg = vm({ channel: "whatsapp", source_id: "w1", from_me: false, sent_at: new Date().toISOString(), text: "salut", chat: { source_id: "33600000001@s.whatsapp.net", name: "Sophie", kind: "prive" }, author: { address: "33600000001@s.whatsapp.net", name: "Sophie" } }).msg;
    await ing(DB, [msg]);
    await DB.batch([DB.prepare("INSERT INTO google_contacts(resource, name) VALUES ('people/9', 'Amélie Durand')"), DB.prepare("INSERT INTO google_contact_keys(key, resource) VALUES ('+33600000002', 'people/9')")]);
    const grp = (name, participants) => ({ channel: "whatsapp", source_id: "777@g.us", name, kind: "groupe", members: 4, participants });
    await ing(DB, [], { chats: [grp("", ["33600000001@s.whatsapp.net", "33600000002@s.whatsapp.net", "33600000003@s.whatsapp.net", "bidon"])] });
    expect((await DB.prepare("SELECT name FROM comm_chats WHERE source_id = '777@g.us'").first()).name).toBe("Sophie, Amélie Durand, +33600000003");
    await ing(DB, [], { chats: [grp("Cousinade", undefined)] });
    expect((await DB.prepare("SELECT name FROM comm_chats WHERE source_id = '777@g.us'").first()).name).toBe("Cousinade");
  });
});
