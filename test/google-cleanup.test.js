import { beforeEach, describe, expect, it } from "vitest";
import { admin, env, schema } from "./helpers.js";
import { fakeGoogle } from "./fake-google.js";
import { connectGmail } from "../src/comm/gmail.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { syncContacts } from "../src/google/people.js";
import { decidePair, deleteContacts, indicators, inactiveContacts, markKeep, mergeSure, nameContact, namelessContacts, nextDoubtful, undo } from "../src/google/cleanup.js";
import { flooders, parseListUnsubscribe, recordSenders, unsubscribe } from "../src/comm/unsubscribe.js";

beforeEach(schema);
const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const ENV = { ...env, GOOGLE_CLIENT_ID: "client-test", GOOGLE_CLIENT_SECRET: "secret-test" };
const recent = () => new Date(Date.now() - 3600_000).toISOString();

async function setup() {
  const g = fakeGoogle();
  g.person("1", "Paul Martin", ["06 12 34 56 78"]);
  g.person("2", "paul martin", ["+33612345678"], ["paul@exemple.fr"]); // doublon sûr de 1
  g.person("3", "Léa", ["+33700000001"]);
  g.person("4", "Léa Dupont", ["+33700000001"]); // doublon douteux de 3 (même numéro, autre nom)
  g.person("5", "", ["+33600000009"]); // sans nom
  g.person("6", "Vieux contact", ["+33600000010"]);
  await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
  await ingest(env.DB, [validateMessage({ channel: "whatsapp", source_id: "w1", from_me: false, sent_at: recent(), text: "salut", chat: { source_id: "33600000009@s.whatsapp.net", name: "Zoé", kind: "prive" }, author: { address: "33600000009@s.whatsapp.net", name: "Zoé" } }).msg]);
  await syncContacts(env.DB, ENV, { fetchFn: g.fetch });
  return g;
}

describe("ménage du carnet Google", () => {
  it("indicateurs ; doublons sûrs fusionnés d'un coup ; annuler recrée le contact", async () => {
    const g = await setup();
    expect(await indicators(env.DB)).toMatchObject({ contacts: 6, doublons_surs: 1, doublons_douteux: 1, sans_nom: 1, sans_activite: null });
    await env.DB.prepare("UPDATE comm_contacts SET created_at = '2023-01-01T00:00:00Z'").run();
    expect((await indicators(env.DB)).sans_activite).toBe(5);
    const r = await mergeSure(env.DB, ENV, { fetchFn: g.fetch });
    expect(r.merged).toBe(1);
    expect(g.people.has("people/1") !== g.people.has("people/2")).toBe(true);
    const kept = g.people.get("people/2");
    expect(kept.phoneNumbers.length).toBe(1);
    expect(kept.emailAddresses).toEqual([{ value: "paul@exemple.fr" }]);
    expect((await indicators(env.DB)).doublons_surs).toBe(0);
    await undo(env.DB, ENV, r.history[0], { fetchFn: g.fetch });
    expect([...g.people.values()].filter((p) => /paul martin/i.test(p.names[0]?.displayName || "")).length).toBe(2);
    expect((await q("SELECT undone_at FROM google_history"))[0].undone_at).toBeTruthy();
    await expect(undo(env.DB, ENV, r.history[0], { fetchFn: g.fetch })).rejects.toThrow(/déjà annulée/);
  });

  it("doublons douteux un par un : côte à côte avec un nom proposé ; Pas la même personne, Plus tard, Fusionner", async () => {
    const g = await setup();
    let d = await nextDoubtful(env.DB);
    expect(d).toMatchObject({ reste: 1, a: { name: "Léa" }, b: { name: "Léa Dupont" }, communs: ["+33700000001"], proposition: "Léa Dupont" });
    await decidePair(env.DB, ENV, d.a.resource, d.b.resource, "plus_tard");
    expect((await nextDoubtful(env.DB)).reste).toBe(0);
    expect((await nextDoubtful(env.DB, new Date(Date.now() + 8 * 86400_000))).reste).toBe(1);
    await decidePair(env.DB, ENV, d.a.resource, d.b.resource, "distinct");
    expect((await nextDoubtful(env.DB, new Date(Date.now() + 8 * 86400_000))).reste).toBe(0);
    await env.DB.prepare("DELETE FROM google_pairs").run();
    d = await nextDoubtful(env.DB);
    await decidePair(env.DB, ENV, d.a.resource, d.b.resource, "fusionner", "Léa Dupont", { fetchFn: g.fetch });
    expect(g.people.get("people/3").names[0].displayName).toBe("Léa Dupont");
    expect(g.people.has("people/4")).toBe(false);
  });

  it("sans activité : rien tant que l'historique couvre moins de 2 ans", async () => {
    await setup();
    await env.DB.prepare("UPDATE comm_contacts SET created_at = ?").bind(new Date().toISOString()).run();
    expect(await inactiveContacts(env.DB)).toEqual([]);
    const k = await indicators(env.DB);
    expect(k.sans_activite).toBeNull();
    expect(k.inactifs_fiables_le > new Date().toISOString()).toBe(true);
  });

  it("sans activité depuis 2 ans : liste, « à garder », suppression ; sans nom : nom vu sur WhatsApp proposé et appliqué", async () => {
    const g = await setup();
    await env.DB.prepare("UPDATE comm_contacts SET created_at = '2023-01-01T00:00:00Z'").run();
    expect(await inactiveContacts(env.DB)).not.toEqual([]);
    const inactive = (await inactiveContacts(env.DB)).map((c) => c.resource);
    expect(inactive).not.toContain("people/5"); // Zoé a écrit sur WhatsApp
    await markKeep(env.DB, ["people/6"]);
    expect((await inactiveContacts(env.DB)).map((c) => c.resource)).not.toContain("people/6");
    await expect(deleteContacts(env.DB, ENV, ["people/6"], { fetchFn: g.fetch })).rejects.toThrow(/à garder/);
    expect(await deleteContacts(env.DB, ENV, ["people/3"], { fetchFn: g.fetch })).toMatchObject({ deleted: 1 });
    expect(g.people.has("people/3")).toBe(false);
    expect(await namelessContacts(env.DB)).toMatchObject([{ resource: "people/5", proposition: "Zoé" }]);
    await nameContact(env.DB, ENV, "people/5", "Zoé", { fetchFn: g.fetch });
    expect(g.people.get("people/5").names[0].displayName).toBe("Zoé");
    expect((await q("SELECT name FROM comm_contacts WHERE google_id = 'people/5'"))[0].name).toBe("Zoé");
    const r = await admin("GET", "comm-menage");
    expect(r.indicateurs).toMatchObject({ sans_nom: 0, a_garder: 1 });
    expect(r.indicateurs.activite_connue_depuis).toBeTruthy();
    expect(r.historique.map((h) => h.action)).toEqual(["nom", "suppression"]);
    // Sans connexion Google (env de test sans client OAuth) : refus propre.
    expect((await admin("POST", "comm-menage/surs")).status).toBe(502);
  });
});

describe("désinscriptions", () => {
  it("expéditeurs qui inondent ; un clic (RFC 8058) fait par le serveur, sinon le lien est rendu", async () => {
    expect(parseListUnsubscribe("<mailto:u@x.fr?subject=stop>, <https://x.fr/u?id=1>")).toEqual({ https: "https://x.fr/u?id=1", mailto: "mailto:u@x.fr?subject=stop" });
    const t = new Date().toISOString();
    await recordSenders(env.DB, [
      ...Array.from({ length: 5 }, () => ({ address: "promo@shop.fr", name: "Shop", unsubscribe: "<https://shop.fr/u>", post: "List-Unsubscribe=One-Click", other: true, sent_at: t })),
      ...Array.from({ length: 2 }, () => ({ address: "news@x.fr", name: "News", unsubscribe: "<mailto:stop@x.fr>", post: "", other: true, sent_at: t })),
      { address: "paul@exemple.fr", name: "Paul", unsubscribe: "", post: "", other: false, sent_at: t },
    ]);
    expect((await flooders(env.DB)).map((f) => `${f.address} ${f.n} ${f.moyen}`)).toEqual(["promo@shop.fr 5 un_clic", "news@x.fr 2 lien", "paul@exemple.fr 1 aucun"]);
    const calls = [];
    const fetchFn = async (url, init) => { calls.push({ url, init }); return new Response("", { status: 200 }); };
    expect(await unsubscribe(env.DB, "promo@shop.fr", { fetchFn })).toMatchObject({ status: "fait" });
    expect(calls[0]).toMatchObject({ url: "https://shop.fr/u", init: { method: "POST", body: "List-Unsubscribe=One-Click", redirect: "manual" } });
    expect(await unsubscribe(env.DB, "news@x.fr", { fetchFn })).toEqual({ status: "lien", address: "news@x.fr", lien: "mailto:stop@x.fr" });
    expect(await unsubscribe(env.DB, "paul@exemple.fr", { fetchFn })).toMatchObject({ status: "aucun" });
    expect(calls.length).toBe(1);
    expect((await admin("GET", "comm-expediteurs")).expediteurs[0].unsubscribed_at).toBeTruthy();
  });
});
