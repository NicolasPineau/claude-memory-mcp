import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, call, env, schema } from "./helpers.js";
import { runAlerts } from "../src/alerts/ntfy.js";
import { saveNote } from "../src/app/note.js";
import { defaultRootGroupId } from "../src/db/groups.js";
import { parisNow } from "../src/db/tasks.js";

beforeEach(schema);
const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const app = async (key, method, path, body) => { const r = await SELF.fetch("https://memory.test/app/" + path, { method, headers: { Authorization: `Bearer ${key}` }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, ...(await r.json()) }; };
const today = () => parisNow().date;
const day = (n) => new Date(Date.parse(today() + "T12:00:00Z") + n * 86400_000).toISOString().slice(0, 10);
async function coach() {
  const d = await admin("POST", "comm-appareils", { nom: "Téléphone" });
  await admin("PUT", `comm-appareils/${d.id}`, { coach: true });
  return d.cle;
}
const task = async (titre, echeance, criticite = "critique") => Number(/#(\d+)/.exec(await call(MASTER, "add_task", { titre, echeance, criticite }))[1]);

describe("appli Coach", () => {
  it("clé inconnue 401 ; clé sans droit Coach 403, et rien n'est lu ; droit retiré : 403", async () => {
    expect((await app("0".repeat(64), "GET", "maintenant")).status).toBe(401);
    const d = await admin("POST", "comm-appareils", { nom: "Téléphone" });
    const r = await app(d.cle, "GET", "maintenant");
    expect(r.status).toBe(403);
    expect(r.urgent).toBeUndefined();
    await admin("PUT", `comm-appareils/${d.id}`, { coach: true });
    expect((await app(d.cle, "GET", "maintenant")).status).toBe(200);
    await admin("PUT", `comm-appareils/${d.id}`, { coach: false });
    expect((await app(d.cle, "GET", "maintenant")).status).toBe(403);
  });

  it("maintenant : critique en retard dans l'urgent, une carte par tâche, le reste à sa place", async () => {
    const k = await coach();
    await task("Appeler le garage", day(-1));
    await task("Relire le cours", day(-2), "normale");
    await task("Acheter du pain", today(), "normale");
    await task("Dans trois jours", day(3));
    const r = await app(k, "GET", "maintenant");
    expect(r.urgent.map((c) => c.titre)).toEqual(["Appeler le garage"]);
    expect(r.urgent[0]).toMatchObject({ niveau: "critique", quand: expect.stringMatching(/^En retard de/) });
    expect(r.retard.map((c) => c.titre)).toEqual(["Relire le cours"]);
    expect(r.aujourdhui.map((c) => c.titre)).toEqual(["Acheter du pain"]);
    expect(r.reports.length).toBeGreaterThan(0);
  });

  it("fait, repousser, vu jusqu'au lendemain, réactiver", async () => {
    const k = await coach(), id = await task("Appeler le garage", day(-1));
    const E = { ...env, NTFY_TOPIC: "t" }, sent = [], send = async (_, m) => { sent.push(m.title); return true; };
    const noon = (n) => new Date(day(n) + "T12:00:00Z");
    await env.DB.prepare("UPDATE task_levels SET alert_from = '00:00', alert_to = '24:00', repeat_minutes = 60").run();
    expect((await app(k, "POST", `tache/${id}/vu`)).status).toBe(200);
    let c = (await app(k, "GET", "maintenant")).retard[0];
    expect(c).toMatchObject({ sourdine: true, relance: "En sourdine jusqu'à demain matin" });
    await env.DB.prepare("UPDATE tasks SET updated_at = ?").bind(day(0) + "T10:00:00Z").run();
    await runAlerts(env.DB, E, { at: noon(0), send });
    expect(sent.length).toBe(0);
    await runAlerts(env.DB, E, { at: noon(1), send });
    expect(sent.length).toBe(1);
    expect((await q("SELECT alert_count FROM tasks"))[0].alert_count).toBe(1);
    await app(k, "POST", `tache/${id}/rouvrir`);
    expect((await q("SELECT alert_ack FROM tasks"))[0].alert_ack).toBe(0);
    expect((await app(k, "POST", `tache/${id}/repousser`, { choix: 99 })).status).toBe(400);
    expect((await app(k, "POST", `tache/${id}/repousser`, { choix: 2 })).message).toMatch(/^Repoussée/);
    expect((await q("SELECT due_date FROM tasks"))[0].due_date).toBe(day(1));
    await app(k, "POST", `tache/${id}/fait`);
    expect((await q("SELECT status FROM tasks"))[0].status).toBe("fait");
    expect((await app(k, "POST", "tache/9999/fait")).status).toBe(404);
  });

  it("envoi WhatsApp à valider : la carte ouvre la demande d'empreinte, l'appli ne peut pas envoyer seule", async () => {
    const k = await coach();
    await env.DB.prepare("INSERT INTO comm_outbox(wa_id, address, name, text, created_at) VALUES ('X1', '33600000001@s.whatsapp.net', 'Paul', 'Bonjour', ?)").bind(new Date().toISOString().slice(0, 19) + "Z").run();
    const [e] = (await app(k, "GET", "maintenant")).envois;
    expect(e).toMatchObject({ nom: "Paul", texte: "Bonjour", lien: expect.stringMatching(/\/e\/[\w.-]+#a$/) });
    expect((await app(k, "POST", `envoi/${e.id}/envoyer`, {})).status).toBe(409);
  });
});

describe("note dictée", () => {
  const E = () => ({ ...env, ANTHROPIC_API_KEY: "cle-test" });
  const claude = (data) => { const f = async () => { f.n++; return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(data) }], usage: { input_tokens: 500, output_tokens: 50 } }); }; f.n = 0; return f; };
  const save = async (texte, fetchFn, cle = "cle-0001", e = E()) => saveNote(env.DB, e, { cle, texte }, { fetchFn, groupId: await defaultRootGroupId(env.DB) });

  it("tâche datée ; le même envoi répété ne crée rien de plus ; coût compté", async () => {
    const f = claude({ type: "tache", titre: "Appeler le notaire", detail: "", date: day(1), heure: "09:00", projet: null });
    const n = await save("Rappelle-moi d'appeler le notaire demain à neuf heures", f);
    expect(n.resultat).toMatch(/^Tâche créée : Appeler le notaire, .*9h/);
    await save("Rappelle-moi d'appeler le notaire demain à neuf heures", f);
    expect(f.n).toBe(1);
    expect(await q("SELECT due_date, due_time FROM tasks")).toEqual([{ due_date: day(1), due_time: "09:00" }]);
    expect((await q("SELECT content FROM memories WHERE kind = 'tache'"))[0].content).toMatch(/neuf heures/);
    expect((await q("SELECT SUM(value) v FROM comm_usage WHERE metric = 'cost_microusd'"))[0].v).toBeGreaterThan(0);
  });

  it("jamais perdue : sans clé, en panne, incomprise ou avec une date passée, elle est gardée à trier", async () => {
    const cases = [[claude({}), { ...env }], [async () => { throw new Error("panne"); }], [claude({ type: "incompris", titre: "", detail: "", date: null, heure: null, projet: null })], [claude({ type: "tache", titre: "Vieux", detail: "", date: day(-3), heure: null, projet: null })]];
    for (const [i, [f, e]] of cases.entries()) expect((await save(`texte ${i}`, f, `cle-000${i}`, e)).resultat).toMatch(/à trier/);
    expect((await q("SELECT m.title FROM memories m JOIN memory_tags mt ON mt.memory_id = m.id ORDER BY m.id")).map((r) => r.title)).toEqual(["texte 0", "texte 1", "texte 2", "texte 3"]);
  });

  it("annuler retire ce que la note a créé, et seulement cela", async () => {
    const k = await coach(), autre = await task("Autre tâche", day(1));
    const n = await save("Idée de titre", claude({ type: "souvenir", titre: "Idée de titre", detail: "", date: null, heure: null, projet: null }));
    expect((await app(k, "GET", "notes")).notes.map((x) => x.id)).toEqual([n.id]);
    expect((await app(k, "DELETE", `note/${n.id}`)).status).toBe(200);
    expect((await app(k, "GET", "notes")).notes).toEqual([]);
    expect((await q("SELECT id FROM memories")).map((r) => r.id)).toEqual([autre]);
    expect((await app(k, "POST", "note", { cle: "x", texte: "" })).status).toBe(400);
  });
});
