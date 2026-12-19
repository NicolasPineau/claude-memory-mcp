import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, call, env, schema } from "./helpers.js";
import { bodyText, connectGmail, isNoise, parseFrom, syncGmail } from "../src/comm/gmail.js";
import { ingest, validateMessage } from "../src/comm/store.js";

beforeEach(schema);

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const ENV = { ...env, GOOGLE_CLIENT_ID: "client-test", GOOGLE_CLIENT_SECRET: "secret-test", NTFY_TOPIC: "t" };
const b64u = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const AT = new Date("2026-12-18T14:00:00Z");

// Faux Gmail : messages par id, réponses de history.list réglables, journal des appels.
function fakeGmail() {
  const g = { msgs: new Map(), history: null, historyStatus: 200, invalid: false, overloaded: false, calls: [] };
  g.add = (id, { from = "Paul Martin <Paul@Exemple.fr>", subject = "Camp", text = "Le camp commence samedi.", labels = ["INBOX"], thread = "t-" + id, unsub = false } = {}) => {
    const headers = [{ name: "From", value: from }, { name: "Subject", value: subject }];
    if (unsub) headers.push({ name: "List-Unsubscribe", value: "<mailto:x@exemple.fr>" });
    g.msgs.set(id, { id, threadId: thread, labelIds: labels, internalDate: String(Date.parse("2026-12-18T10:00:00Z")), payload: { mimeType: "multipart/alternative", headers, parts: [{ mimeType: "text/plain", body: { data: b64u(text) } }] } });
  };
  g.fetch = async (url, init = {}) => {
    const u = new URL(url);
    g.calls.push(u.pathname + u.search);
    const json = (o, status = 200, headers = {}) => new Response(JSON.stringify(o), { status, headers });
    if (u.hostname === "oauth2.googleapis.com") return g.invalid ? json({ error: "invalid_grant" }, 400) : json({ access_token: "acc", refresh_token: "ref" });
    if (g.overloaded) return json({}, 429, { "Retry-After": "120" });
    const p = u.pathname.replace("/gmail/v1/users/me", "");
    if (p === "/profile") return json({ emailAddress: "Moi@Exemple.fr", historyId: "100" });
    if (p === "/history" && g.pages) return json(g.pages[u.searchParams.get("pageToken") || ""]);
    if (p === "/history") return g.historyStatus === 200 ? json(g.history) : json({ error: { message: "not found" } }, g.historyStatus);
    if (p === "/messages") return json({ messages: [...g.msgs.keys()].map((id) => ({ id })) });
    const m = /^\/messages\/(.+)$/.exec(p);
    if (m && g.msgs.has(decodeURIComponent(m[1]))) return json(g.msgs.get(decodeURIComponent(m[1])));
    return json({ error: { message: "?" } }, 404);
  };
  return g;
}

const fulls = (g) => g.calls.filter((c) => c.includes("format=full")).length;

describe("Gmail", () => {
  it("utilitaires : expéditeur, texte sans citations ni signature, HTML", () => {
    expect(parseFrom('"Paul Martin" <Paul@Exemple.fr>')).toEqual({ name: "Paul Martin", address: "paul@exemple.fr" });
    expect(parseFrom("x@y.fr")).toEqual({ name: "x@y.fr", address: "x@y.fr" });
    expect(bodyText({ mimeType: "text/plain", body: { data: b64u("Bonjour\n\nLe 12 à 18h.\n> ancien\n-- \nPaul") } })).toBe("Bonjour\n\nLe 12 à 18h.");
    expect(bodyText({ mimeType: "text/html", body: { data: b64u("<p>Salut&nbsp;toi</p><style>x{}</style>") } })).toBe("Salut toi");
  });

  it("connexion : jeton chiffré ; suivi auto : onglet Principale lu en entier, autres onglets et newsletters sans texte ; fiche « jamais » écartée", async () => {
    const g = fakeGmail();
    g.add("a1"); g.add("a2", { from: "Promo <promo@shop.fr>", labels: ["CATEGORY_PROMOTIONS"] }); g.add("a3", { from: "News <news@x.fr>", unsub: true });
    g.add("a4", { from: "Forum <forum@x.fr>", labels: ["CATEGORY_FORUMS"] }); g.add("a5", { from: "Agenda <calendar-notification@google.com>" });
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    const acc = (await q("SELECT * FROM comm_accounts WHERE channel = 'gmail'"))[0];
    expect(acc).toMatchObject({ status: "connecte", cursor: "discover:100" });
    expect(acc.secret_enc).not.toMatch(/ref/);
    expect(await syncGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "ok", mode: "decouverte", accepted: 1, ignored: 3 });
    expect(fulls(g)).toBe(1);
    expect((await q("SELECT name FROM comm_contacts ORDER BY name")).map((r) => r.name)).toEqual(["Forum", "News", "Paul Martin", "Promo"]);
    expect(await q("SELECT author_name FROM comm_messages")).toEqual([{ author_name: "Paul Martin" }]);
    // Expéditeurs notés pour les désinscriptions (rappels d'agenda exclus).
    expect(await q("SELECT address, unsubscribe, other_tab FROM comm_senders ORDER BY address")).toEqual([
      { address: "forum@x.fr", unsubscribe: "", other_tab: 1 }, { address: "news@x.fr", unsubscribe: "<mailto:x@exemple.fr>", other_tab: 1 },
      { address: "paul@exemple.fr", unsubscribe: "", other_tab: 0 }, { address: "promo@shop.fr", unsubscribe: "", other_tab: 1 }]);
    expect((await q("SELECT cursor FROM comm_accounts WHERE channel = 'gmail'"))[0].cursor).toBe("100");
    // Zoé réglée sur « jamais » : aucun texte ; Paul : lu en entier et trouvé par comm_search.
    g.add("z0", { from: "Zoé <zoe@exemple.fr>", text: "bonjour" });
    g.history = { history: [{ id: "105", messagesAdded: [{ message: { id: "z0" } }] }], historyId: "106" };
    await syncGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch });
    await env.DB.prepare("UPDATE comm_contacts SET mode = 'jamais' WHERE name = 'Zoé'").run();
    await env.DB.prepare("DELETE FROM comm_messages").run();
    g.add("b1", { text: "Réunion des parents jeudi 18h" }); g.add("b2", { from: "Zoé <zoe@exemple.fr>", text: "secret" });
    g.history = { history: [{ id: "110", messagesAdded: [{ message: { id: "b1" } }, { message: { id: "b2" } }] }], historyId: "120" };
    const before = fulls(g);
    expect(await syncGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "ok", mode: "incremental", accepted: 1, ignored: 1 });
    expect(fulls(g) - before).toBe(1);
    expect(g.calls.some((c) => c.includes("startHistoryId=106"))).toBe(true);
    expect((await q("SELECT cursor FROM comm_accounts WHERE channel = 'gmail'"))[0].cursor).toBe("120");
    expect(await q("SELECT text, author_name FROM comm_messages")).toEqual([{ text: "Objet : Camp\nRéunion des parents jeudi 18h", author_name: "Paul Martin" }]);
    expect(await call(MASTER, "comm_search", { requete: "réunion parents" })).toMatch(/^#\d+ Gmail · Camp · Paul Martin/);
    expect(await q("SELECT * FROM comm_messages_fts WHERE comm_messages_fts MATCH 'secret'")).toEqual([]);
  });

  it("page d'historique vide avec nextPageToken : la page suivante est lue, le curseur avance", async () => {
    const g = fakeGmail();
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    await env.DB.prepare("UPDATE comm_accounts SET cursor = '100' WHERE channel = 'gmail'").run();
    g.add("m1");
    g.pages = { "": { history: [], nextPageToken: "p2", historyId: "150" }, p2: { history: [{ id: "120", messagesAdded: [{ message: { id: "m1" } }] }], historyId: "150" } };
    expect(await syncGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "ok" });
    expect(g.calls.filter((c) => c.startsWith("/gmail/v1/users/me/history"))).toHaveLength(2);
    expect(g.calls.some((c) => c.includes("/messages/m1"))).toBe(true);
    expect((await q("SELECT cursor FROM comm_accounts WHERE channel = 'gmail'"))[0].cursor).toBe("150");
  });

  it("historyId trop ancien (404) : resynchro des 7 derniers jours", async () => {
    const g = fakeGmail();
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    await env.DB.prepare("UPDATE comm_accounts SET cursor = '5' WHERE channel = 'gmail'").run();
    g.historyStatus = 404; g.add("c1");
    expect(await syncGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "ok", mode: "resynchro" });
    expect(g.calls.some((c) => c.includes("newer_than%3A7d"))).toBe(true);
    expect((await q("SELECT cursor FROM comm_accounts WHERE channel = 'gmail'"))[0].cursor).toBe("100");
  });

  it("invalid_grant : session expirée, une alerte, plus de synchro ; 429 : Retry-After respecté", async () => {
    const g = fakeGmail(), sent = [];
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    g.overloaded = true;
    expect(await syncGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "erreur" });
    expect((await q("SELECT retry_after FROM comm_accounts WHERE channel = 'gmail'"))[0].retry_after).toBe("2026-12-18T14:02:00Z");
    expect(await syncGmail(env.DB, ENV, { at: new Date("2026-12-18T14:01:00Z"), fetchFn: g.fetch })).toEqual({ status: "attente" });
    g.overloaded = false; g.invalid = true;
    const send = async (_, m) => { sent.push(m); return true; };
    expect(await syncGmail(env.DB, ENV, { at: new Date("2026-12-18T14:03:00Z"), fetchFn: g.fetch, send })).toMatchObject({ status: "expire" });
    expect(await syncGmail(env.DB, ENV, { at: new Date("2026-12-18T14:30:00Z"), fetchFn: g.fetch, send })).toMatchObject({ status: "ignore" });
    expect(sent.map((m) => m.message)).toEqual([expect.stringMatching(/reconnecte Gmail/)]);
  });

  it("/admin : déconnexion ; Gmail non configuré", async () => {
    const g = fakeGmail();
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    expect((await admin("DELETE", "comm-lien/gmail")).ok).toBe(true);
    expect((await q("SELECT status, secret_enc FROM comm_accounts WHERE channel = 'gmail'"))[0]).toEqual({ status: "deconnecte", secret_enc: null });
    expect((await admin("POST", "comm-synchro/gmail")).status).toBe(503);
    expect((await admin("GET", "comm")).gmail_configure).toBe(false);
  });
});

describe("fusion de contacts", () => {
  it("rattache identités et messages au contact gardé, garde le suivi le plus large", async () => {
    const m = (channel, address, name) => validateMessage({ channel, source_id: channel + address, from_me: false, sent_at: new Date(Date.now() - 3600_000).toISOString(), text: "x", chat: { source_id: "c" + channel, name: "C", kind: "prive" }, author: { address, name } }).msg;
    await ingest(env.DB, [m("whatsapp", "100@s.whatsapp.net", "Paul"), m("gmail", "paul@exemple.fr", "Paul Martin")]);
    const [wa, gm] = await q("SELECT id FROM comm_contacts ORDER BY id");
    await env.DB.prepare("UPDATE comm_contacts SET mode = 'toujours', priority = 'critique', instruction = 'tout' WHERE id = ?").bind(gm.id).run();
    expect((await admin("POST", "comm-fusion", { garder: wa.id, absorber: wa.id })).status).toBe(400);
    expect((await admin("POST", "comm-fusion", { garder: wa.id, absorber: 999 })).status).toBe(404);
    expect((await admin("POST", "comm-fusion", { garder: wa.id, absorber: gm.id })).ok).toBe(true);
    expect(await q("SELECT id, name, mode, priority, instruction FROM comm_contacts")).toEqual([{ id: wa.id, name: "Paul", mode: "toujours", priority: "critique", instruction: "tout" }]);
    expect((await q("SELECT channel FROM comm_identities WHERE contact_id = ? ORDER BY channel", wa.id)).map((r) => r.channel)).toEqual(["gmail", "whatsapp"]);
    // Suivi partout : un nouveau mail de Paul est gardé.
    expect((await ingest(env.DB, [{ ...m("gmail", "paul@exemple.fr", "Paul Martin"), source_id: "nouveau" }])).accepted).toBe(1);
  });
});

describe("filtre amont", () => {
  it("écarte les rappels de Google Agenda, garde un mail ordinaire", () => {
    const m = (from) => ({ labelIds: ["INBOX"], payload: { headers: [{ name: "From", value: from }] } });
    expect(isNoise(m("Google Agenda <calendar-notification@google.com>"))).toBe(true);
    expect(isNoise(m("Paul Martin <paul@exemple.fr>"))).toBe(false);
  });
});
