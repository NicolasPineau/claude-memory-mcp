import { beforeEach, describe, expect, it } from "vitest";
import { admin, env, schema } from "./helpers.js";
import { GMAIL_SCOPE, connectGmail } from "../src/comm/gmail.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { healthLines } from "../src/comm/briefing.js";
import { fakeGoogle } from "./fake-google.js";
import { addFicheToGoogle, linkWithGoogle, splitWithGoogle, syncContacts } from "../src/google/people.js";

beforeEach(schema);

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const ENV = { ...env, GOOGLE_CLIENT_ID: "client-test", GOOGLE_CLIENT_SECRET: "secret-test" };
const recent = () => new Date(Date.now() - 3600_000).toISOString();

const wa = (num, name, o = {}) => validateMessage({ channel: "whatsapp", source_id: "w" + Math.random(), from_me: false, sent_at: recent(), text: "salut", chat: { source_id: `${num}@s.whatsapp.net`, name, kind: "prive" }, author: { address: `${num}@s.whatsapp.net`, name }, ...o }).msg;
const mail = (addr, name) => validateMessage({ channel: "gmail", source_id: "g" + Math.random(), from_me: false, sent_at: recent(), text: "Objet : x", chat: { source_id: "t" + Math.random(), name: "x", kind: "fil" }, author: { address: addr, name } }).msg;

describe("contacts Google (API People)", () => {
  it("connexion avec le droit sur les contacts ; nom du carnet par numéro ; fiches d'un même contact fusionnées ; nom donné dans Memory prioritaire", async () => {
    const g = fakeGoogle();
    g.person("1", "Paul Martin", ["06 12 34 56 78"], ["paul@exemple.fr"]);
    g.person("2", "Léa", ["+33 7 00 00 00 01"]);
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    await ingest(env.DB, [wa("33612345678", "Paulo"), mail("paul@exemple.fr", "P. Martin"), wa("33699999999", "Inconnu")]);
    expect((await q("SELECT COUNT(*) n FROM comm_contacts"))[0].n).toBe(3);
    expect(await syncContacts(env.DB, ENV, { fetchFn: g.fetch })).toMatchObject({ status: "ok", contacts: 2, merged: 1 });
    expect((await q("SELECT name, google_id FROM comm_contacts ORDER BY name")).map((r) => `${r.name} ${r.google_id}`)).toEqual(["Inconnu null", "Paul Martin people/1"]);
    expect((await q("SELECT COUNT(*) n FROM comm_identities WHERE contact_id = (SELECT id FROM comm_contacts WHERE google_id = 'people/1')"))[0].n).toBe(2);
    await env.DB.prepare("UPDATE comm_contacts SET memory_name = 'Paulo le chef' WHERE google_id = 'people/1'").run();
    await syncContacts(env.DB, ENV, { fetchFn: g.fetch, force: true });
    expect((await q("SELECT name FROM comm_contacts WHERE google_id = 'people/1'"))[0].name).toBe("Paulo le chef");
    // Une heure entre deux synchros, sauf demande.
    expect(await syncContacts(env.DB, ENV, { fetchFn: g.fetch })).toEqual({ status: "attente" });
    expect((await admin("GET", "comm")).contacts_google).toMatchObject({ droit: true, contacts: 2, erreur: null });
    expect((await admin("POST", "comm-synchro/contacts")).status).toBe(409); // env de test sans client OAuth
  });

  it("synchro incrémentale (jeton) : contact renommé, contact supprimé ; jeton expiré : synchro complète", async () => {
    const g = fakeGoogle();
    g.person("1", "Paul", ["+33612345678"]);
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    await ingest(env.DB, [wa("33612345678", "Paulo")]);
    await syncContacts(env.DB, ENV, { fetchFn: g.fetch });
    g.person("1", "Paul Martin", ["+33612345678"]);
    await syncContacts(env.DB, ENV, { fetchFn: g.fetch, force: true });
    expect(g.calls.filter((c) => c.includes("syncToken=s1")).length).toBe(1);
    expect((await q("SELECT name FROM comm_contacts"))[0].name).toBe("Paul Martin");
    g.people.delete("people/1"); g.version++; g.deletedSince.push({ r: "people/1", v: g.version });
    await syncContacts(env.DB, ENV, { fetchFn: g.fetch, force: true });
    expect(await q("SELECT name, google_id FROM comm_contacts")).toEqual([{ name: "Paulo", google_id: null }]);
    g.expired = true;
    expect(await syncContacts(env.DB, ENV, { fetchFn: g.fetch, force: true })).toEqual({ status: "resynchro" });
    g.expired = false;
    expect(await syncContacts(env.DB, ENV, { fetchFn: g.fetch, force: true })).toMatchObject({ status: "ok", complete: true });
  });

  it("lier ajoute le numéro au contact Google ; séparer l'en retire d'abord ; ajout d'une fiche absente de Google", async () => {
    const g = fakeGoogle();
    g.person("1", "Paul Martin", [], ["paul@exemple.fr"]);
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    await ingest(env.DB, [mail("paul@exemple.fr", "Paul"), wa("33612345678", "Paulo")]);
    await syncContacts(env.DB, ENV, { fetchFn: g.fetch });
    const paul = (await q("SELECT id FROM comm_contacts WHERE google_id = 'people/1'"))[0].id;
    const waId = (await q("SELECT id FROM comm_identities WHERE channel = 'whatsapp'"))[0].id;
    expect(await linkWithGoogle(env.DB, ENV, paul, waId, { fetchFn: g.fetch })).toMatchObject({ ok: true, merged: true, google: "ajouté au contact Google" });
    expect(g.people.get("people/1").phoneNumbers).toEqual([{ value: "+33612345678" }]);
    expect(await splitWithGoogle(env.DB, ENV, waId, { fetchFn: g.fetch })).toMatchObject({ ok: true });
    expect(g.people.get("people/1").phoneNumbers).toEqual([]);
    expect((await q("SELECT COUNT(*) n FROM comm_contacts"))[0].n).toBe(2);
    // La fiche séparée (numéro seul) est ajoutée à Google.
    const other = (await q("SELECT contact_id FROM comm_identities WHERE id = ?", waId))[0].contact_id;
    expect(await addFicheToGoogle(env.DB, ENV, other, { fetchFn: g.fetch })).toMatchObject({ existing: false, resource: "people/new1" });
    expect(g.people.get("people/new1")).toMatchObject({ names: [{ displayName: "Paulo" }], phoneNumbers: [{ value: "+33612345678" }] });
    expect((await q("SELECT google_id FROM comm_contacts WHERE id = ?", other))[0].google_id).toBe("people/new1");
  });

  it("droit manquant (connexion d'avant la V2) ou API People désactivée : signalé dans les pannes, aucun appel au carnet", async () => {
    const g = fakeGoogle({ scope: GMAIL_SCOPE });
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    expect(await syncContacts(env.DB, ENV, { fetchFn: g.fetch })).toMatchObject({ status: "ignore" });
    expect(g.calls.some((c) => c.includes("people"))).toBe(false);
    expect(await healthLines(env.DB, ENV)).toContain("Contacts Google : reconnecte Google pour donner le droit sur les contacts (/admin › Canaux)");
    const g2 = fakeGoogle();
    g2.disabled = true;
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g2.fetch);
    expect(await syncContacts(env.DB, ENV, { fetchFn: g2.fetch, force: true })).toMatchObject({ status: "erreur", error: expect.stringMatching(/API People désactivée/) });
    expect((await healthLines(env.DB, ENV)).join("\n")).toMatch(/Contacts Google : API People désactivée/);
  });
});
