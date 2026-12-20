import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, call, env, schema } from "./helpers.js";
import { connectGmail, syncGmail } from "../src/comm/gmail.js";
import { pendingChats } from "../src/comm/analyze.js";
import { addWatch, matches, normTarget, untilDate } from "../src/comm/watch.js";

beforeEach(schema);

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const ENV = { ...env, GOOGLE_CLIENT_ID: "client-test", GOOGLE_CLIENT_SECRET: "secret-test" };
const AT = new Date("2026-12-20T10:00:00Z");
const b64u = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function fakeGmail() {
  const g = { msgs: new Map(), history: null, calls: [] };
  g.add = (id, { from, text = "Votre commande a été annulée.", labels = ["INBOX", "CATEGORY_UPDATES"], thread = "t-" + id } = {}) => {
    const headers = [{ name: "From", value: from }, { name: "Subject", value: "Commande " + id }];
    g.msgs.set(id, { id, threadId: thread, labelIds: labels, internalDate: String(Date.parse("2026-12-20T09:00:00Z")), payload: { mimeType: "text/plain", headers, body: { data: b64u(text) } } });
  };
  g.fetch = async (url) => {
    const u = new URL(url);
    g.calls.push(u.pathname + u.search);
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.hostname === "oauth2.googleapis.com") return json({ access_token: "acc", refresh_token: "ref" });
    const p = u.pathname.replace("/gmail/v1/users/me", "");
    if (p === "/profile") return json({ emailAddress: "moi@exemple.fr", historyId: "100" });
    if (p === "/history") return json(g.history);
    if (p === "/messages") return json({ messages: [] });
    const m = /^\/messages\/(.+)$/.exec(p);
    if (m && g.msgs.has(decodeURIComponent(m[1]))) return json(g.msgs.get(decodeURIComponent(m[1])));
    return json({}, 404);
  };
  return g;
}

describe("suivis temporaires", () => {
  it("cible et échéance", () => {
    expect(normTarget("https://www.Amazon.fr/commandes")).toBe("amazon.fr");
    expect(normTarget("@amazon.fr")).toBe("amazon.fr");
    expect(normTarget("Ship@Amazon.fr")).toBe("ship@amazon.fr");
    expect(normTarget("amazon")).toBeNull();
    expect(matches("amazon.fr", "order-update@amazon.fr")).toBe(true);
    expect(matches("amazon.fr", "x@marketplace.amazon.fr")).toBe(true);
    expect(matches("amazon.fr", "x@notamazon.fr")).toBe(false);
    expect(matches("ship@amazon.fr", "order@amazon.fr")).toBe(false);
    expect(untilDate({}, AT)).toEqual({ until: "2027-01-04" });
    expect(untilDate({ jours: 500 }, AT)).toEqual({ until: "2027-03-20" });
    expect(untilDate({ jusqu_au: "2026-12-01" }, AT).error).toMatch(/passé/);
  });

  it("un mail de robot du domaine suivi est gardé, son fil prend la consigne, la priorité et le projet ; échu : plus rien", async () => {
    const g = fakeGmail();
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    await env.DB.prepare("UPDATE comm_accounts SET cursor = '100' WHERE channel = 'gmail'").run();
    await call(MASTER, "set_project", { nom: "Cadeaux", groupe: "Perso" });
    expect(await call(MASTER, "comm_watch", { action: "ajouter", cible: "amazon.fr", jours: 10, consigne: "alerte si annulation ou retard", projet: "Cadeaux" }))
      .toMatch(/^ok #\d+ amazon\.fr jusqu'au \d{4}-\d{2}-\d{2}$/);
    g.add("a1", { from: "Amazon.fr <order-update@amazon.fr>" });
    g.add("n1", { from: "News <news@shop.fr>" });
    g.history = { history: [{ id: "101", messagesAdded: [{ message: { id: "a1" } }, { message: { id: "n1" } }] }], historyId: "102" };
    expect(await syncGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "ok", accepted: 1, ignored: 1 });
    expect(await q("SELECT text FROM comm_messages")).toEqual([{ text: "Objet : Commande a1\nVotre commande a été annulée." }]);
    expect(await q("SELECT c.contact_id, c.mode, c.priority, c.instruction, p.name AS projet FROM comm_chats c JOIN projects p ON p.id = c.project_id WHERE c.source_id = 't-a1'"))
      .toEqual([{ contact_id: null, mode: "toujours", priority: "important", instruction: "alerte si annulation ou retard", projet: "Cadeaux" }]);
    expect(await q("SELECT id FROM comm_contacts")).toEqual([]); // robot : toujours pas de fiche
    const [p] = await pendingChats(env.DB);
    expect(p).toMatchObject({ effective: "important", auto: false, instruction: "alerte si annulation ou retard" });
    expect(p.project_id).not.toBeNull();
    // Liste, puis arrêt : le mail suivant n'est plus gardé.
    expect(await call(MASTER, "comm_watch", { action: "liste" })).toMatch(/^#\d+ amazon\.fr jusqu'au .* · important · alerte si annulation ou retard$/);
    const id = Number(/#(\d+)/.exec(await call(MASTER, "comm_watch", { action: "liste" }))[1]);
    expect(await call(MASTER, "comm_watch", { action: "arreter", id })).toBe("ok");
    expect(await call(MASTER, "comm_watch", { action: "liste" })).toBe("Aucun suivi temporaire.");
    g.add("a2", { from: "Amazon.fr <shipment-tracking@amazon.fr>" });
    g.history = { history: [{ id: "103", messagesAdded: [{ message: { id: "a2" } }] }], historyId: "104" };
    expect(await syncGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ accepted: 0, ignored: 1 });
  });

  it("même cible : le suivi actif est prolongé, pas doublé ; erreurs lisibles", async () => {
    const a = await addWatch(env.DB, { cible: "amazon.fr", jours: 5 }, AT);
    const b = await addWatch(env.DB, { cible: "www.amazon.fr", jours: 20 }, AT);
    expect(b).toMatchObject({ id: a.id, updated: true, until: "2027-01-09" });
    expect(await call(MASTER, "comm_watch", { action: "ajouter", cible: "pas un domaine" })).toMatch(/^Erreur : cible/);
    expect(await call(MASTER, "comm_watch", { action: "ajouter", cible: "x.fr", projet: "Inconnu" })).toMatch(/introuvable/);
  });

  it("synchro forcée par l'outil : canal inconnu, Gmail non configuré", async () => {
    expect(await call(MASTER, "comm_settings", { synchroniser: "telegram" })).toMatch(/^Erreur : synchroniser/);
    expect(await call(MASTER, "comm_settings", { synchroniser: "gmail" })).toMatch(/^Erreur : synchro impossible/);
  });

  it("/admin : liste et arrêt des suivis", async () => {
    const w = await addWatch(env.DB, { cible: "sncf-connect.com", consigne: "retard ou annulation" });
    expect((await admin("GET", "comm-suivis")).suivis).toMatchObject([{ id: w.id, target: "sncf-connect.com", instruction: "retard ou annulation" }]);
    expect((await admin("DELETE", `comm-suivis/${w.id}`)).ok).toBe(true);
    expect((await admin("GET", "comm-suivis")).suivis).toEqual([]);
  });
});
