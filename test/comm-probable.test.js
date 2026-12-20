import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, call, env, schema } from "./helpers.js";
import { connectGmail } from "../src/comm/gmail.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { syncContacts } from "../src/google/people.js";
import { attachProbable, nameTokens, probableList, probablesOf, resolveCandidate } from "../src/comm/probable.js";
import { fakeGoogle } from "./fake-google.js";

beforeEach(schema);

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const ENV = { ...env, GOOGLE_CLIENT_ID: "client-test", GOOGLE_CLIENT_SECRET: "secret-test" };
const recent = () => new Date(Date.now() - 3600_000).toISOString();
const wa = (num, name) => validateMessage({ channel: "whatsapp", source_id: "w" + Math.random(), from_me: false, sent_at: recent(), text: "salut", chat: { source_id: `${num}@s.whatsapp.net`, name, kind: "prive" }, author: { address: `${num}@s.whatsapp.net`, name } }).msg;
const mail = (addr, name = addr) => validateMessage({ channel: "gmail", source_id: "g" + Math.random(), from_me: false, sent_at: recent(), text: "Objet : x", chat: { source_id: "t" + Math.random(), name: "x", kind: "fil" }, author: { address: addr, name } }).msg;
const ficheOf = async (addr) => (await q("SELECT contact_id FROM comm_identities WHERE address = ?", addr))[0].contact_id;

async function setup() {
  const g = fakeGoogle();
  g.person("1", "Patricia Bastoul", ["+33600000001"]);
  g.person("2", "Bastoul", ["+33300000002"]);
  g.person("3", "Paul Martin", ["+33600000003"]);
  await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
  await ingest(env.DB, [wa("33600000001", "Patou"), mail("patricia_alain_bastoul@exemple.fr"), wa("33600000009", "Patricia")]);
  await syncContacts(env.DB, ENV, { fetchFn: g.fetch, force: true });
  return g;
}

describe("contacts probables", () => {
  it("mots d'un nom ou d'une adresse", () => {
    expect(nameTokens("patricia_alain_bastoul@exemple.fr")).toEqual(["patricia", "alain", "bastoul"]);
    expect(nameTokens("Hélène DE LA FONTAINE-Noël")).toEqual(["helene", "fontaine", "noel"]);
    expect(nameTokens("contact@ab.fr")).toEqual([]);
  });

  it("propose le contact Google qui partage le plus de mots ; « pas lui » le retire ; valider ajoute l'adresse au contact et fusionne", async () => {
    const g = await setup();
    const id = await ficheOf("patricia_alain_bastoul@exemple.fr");
    const p = await probablesOf(env.DB, id);
    expect(p.map((x) => `${x.name} ${x.type} ${x.score}`)).toEqual(["Patricia Bastoul google 2", "Bastoul google 1", "Patricia fiche 1"]);
    expect((await probableList(env.DB)).map((f) => f.name)).toContain("patricia_alain_bastoul@exemple.fr");
    // Outil : la fiche montre le contact probable ; « pas lui » sur le fixe.
    expect(await call(MASTER, "comm_contacts", { fiche: "p" + id })).toMatch(/Contact probable : Patricia Bastoul \(Google people\/1\) ; Bastoul/);
    expect(await call(MASTER, "comm_follow", { fiche: "p" + id, pas_lui: "people/2" })).toMatch(/people\/2 ne sera plus proposé/);
    expect((await probablesOf(env.DB, id)).map((x) => x.ref)).not.toContain("people/2");
    // Valider (par le nom, comme à la voix) : l'adresse va dans le contact Google, la fiche rejoint celle de Patricia.
    const c = await resolveCandidate(env.DB, id, "patricia bastoul");
    expect(c).toEqual({ ref: "people/1", type: "google" });
    const r = await attachProbable(env.DB, ENV, id, c, { fetchFn: g.fetch });
    expect(g.people.get("people/1").emailAddresses.map((e) => e.value)).toContain("patricia_alain_bastoul@exemple.fr");
    const final = Number(r.ref.slice(1));
    expect((await q("SELECT name, google_id FROM comm_contacts WHERE id = ?", final))).toEqual([{ name: "Patricia Bastoul", google_id: "people/1" }]);
    expect((await q("SELECT channel FROM comm_identities WHERE contact_id = ? ORDER BY channel", final)).map((x) => x.channel)).toEqual(["gmail", "whatsapp"]);
    expect(await probablesOf(env.DB, final)).toEqual([]);
  });

  it("rattacher à une fiche (sans contact Google) : fusion ; erreurs lisibles ; /admin liste et refus", async () => {
    await setup();
    await ingest(env.DB, [mail("jb.lemoine@exemple.fr", "Jean-Baptiste Lemoine"), wa("33600000077", "JB Lemoine")]);
    const m = await ficheOf("jb.lemoine@exemple.fr"), w = await ficheOf("33600000077@s.whatsapp.net");
    expect(await call(MASTER, "comm_follow", { fiche: "p" + m, rattacher: "p" + w })).toBe(`ok p${w} · fusionnée`);
    expect((await q("SELECT COUNT(*) n FROM comm_identities WHERE contact_id = ?", w))[0].n).toBe(2);
    expect(await call(MASTER, "comm_follow", { fiche: "p" + w, rattacher: "Personne Inconnue" })).toMatch(/^Erreur : Aucun contact ni fiche/);
    const id = await ficheOf("patricia_alain_bastoul@exemple.fr");
    expect((await admin("GET", "comm-probables")).fiches.find((f) => f.id === id).probables[0]).toMatchObject({ ref: "people/1", common: ["patricia", "bastoul"] });
    expect((await admin("POST", `comm-pas-lui/${id}`, { candidat: "people/1" })).ok).toBe(true);
    expect((await probablesOf(env.DB, id))[0].ref).toBe("people/2");
  });

  it("un seul prénom courant partagé par beaucoup : rien n'est proposé", async () => {
    const g = fakeGoogle();
    for (let i = 1; i <= 5; i++) g.person(String(i), `Marie N${"x".repeat(i)}om`, [`+3361000000${i}`]);
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    await ingest(env.DB, [mail("marie@exemple.fr")]);
    await syncContacts(env.DB, ENV, { fetchFn: g.fetch, force: true });
    expect(await probablesOf(env.DB, await ficheOf("marie@exemple.fr"))).toEqual([]);
  });
});
