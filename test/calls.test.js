import { INSTRUCTIONS } from "../src/config.js";
import { beforeEach, describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { MASTER, admin, apiKey, call, env, group, groupId, schema } from "./helpers.js";
import { applyReads, ingest, validateMessage } from "../src/comm/store.js";
import { LOST_MAX, markReceived, runCalls, setCallState } from "../src/calls/engine.js";
import { matches, parseDays, parseTime, quietNow } from "../src/calls/store.js";
import { sha256hex } from "../src/auth/keys.js";
import { adminPage } from "../src/admin/page.js";
import { parisNow } from "../src/db/tasks.js";
import { ensureSchema, resetSchemaCache } from "../src/db/schema.js";
import worker from "../src/index.js";

const db = env.DB;
const q = (sql, ...p) => db.prepare(sql).bind(...p).all().then((r) => r.results);
const run = (sql, ...p) => db.prepare(sql).bind(...p).run();
// Hier à 12 h (Paris) : un message futur ou trop vieux serait écarté. Les règles sont datées d'avant.
const DAY = parisNow(new Date(Date.now() - 86400_000)).date;
const T0 = [10, 11].map((h) => Date.parse(`${DAY}T${h}:00:00Z`)).find((t) => parisNow(new Date(t)).time === "12:00");
const at = (min) => new Date(T0 + min * 60_000);
const iso = (min) => at(min).toISOString().slice(0, 19) + "Z";
const tick = (min, o = {}) => runCalls(db, env, { at: at(min), ...o });
let n = 0;
const wa = (text, min, o = {}) => validateMessage({ channel: "whatsapp", source_id: "c" + ++n, from_me: false, sent_at: iso(min), text, chat: { source_id: "33611111111@s.whatsapp.net", name: "Zoé Martin", kind: "prive" }, author: { address: "33611111111@s.whatsapp.net", name: "Zoé Martin" }, ...o }).msg;
async function message(text, min, o = {}) {
  await ingest(db, [wa(text, min, o)]);
  const m = (await q("SELECT id, chat_id FROM comm_messages ORDER BY id DESC LIMIT 1"))[0];
  if (!o.from_me) await run("UPDATE comm_messages SET needs_reply = 1 WHERE id = ?", m.id);
  return m;
}
async function rule(o) {
  const r = await call(MASTER, "call_rules", { action: "ajouter", ...o });
  expect(r).toMatch(/^ok #/);
  await run("UPDATE call_rules SET since = ?", iso(-1440));
}
const alert = (m, min, summary) => run("INSERT INTO comm_alerts(message_id, chat_id, level, priority, summary, created_at) VALUES (?,?,'alerte','normal',?,?)", m.id, m.chat_id, summary, iso(min));
const calls = () => q("SELECT * FROM calls ORDER BY id");

beforeEach(async () => { await schema(); await run("DELETE FROM call_rules"); await run("DELETE FROM call_quiet"); });

describe("réglages", () => {
  it("départ : une règle de tâche, silence la nuit et pendant les cours", async () => {
    await schema();
    expect(await call(MASTER, "call_rules")).toMatch(/^#\d+ Tâche critique en retard — tache_retard · niveau le plus critique · après 30 min$/);
    expect(await call(MASTER, "call_quiet")).toMatch(/Nuit — tous les jours 22:00–07:00\n#\d+ Cours — rendez-vous « cours », 120 min$/);
  });
  it("heures, jours et comparaison des noms", () => {
    expect([parseTime("9h20"), parseTime("22h"), parseTime("24:00"), parseTime("25:00")]).toEqual(["09:20", "22:00", "24:00", null]);
    expect([parseDays(""), parseDays("dimanche"), parseDays("lun,1,mer"), parseDays("xyz")]).toEqual(["1234567", "7", "13", null]);
    expect(matches("zoe", "Zoé Martin")).toBe(true);
    expect(matches("Marc", "Marcel")).toBe(false);
    expect(matches("devoirs, clé", "Le devoir est prêt")).toBe(true);
    expect(matches("", "tout")).toBe(true);
    expect(matches("!!", "tout")).toBe(false);
  });
  it("outils : ajouter, modifier, supprimer, erreurs", async () => {
    const id = Number((await call(MASTER, "call_rules", { action: "ajouter", type: "message", cible: "Zoé", mots: "clé" })).match(/#(\d+)/)[1]);
    expect(await call(MASTER, "call_rules", { action: "modifier", id, delai_min: 5, outrepasse: true })).toContain("après 5 min · même en silence");
    expect(await call(MASTER, "call_rules", { action: "modifier", id, active: false })).toContain("coupée");
    expect(await call(MASTER, "call_rules", { action: "supprimer", id })).toMatch(/^ok/);
    expect(await call(MASTER, "call_rules", { action: "ajouter", type: "sans_reponse" })).toMatch(/^Erreur : il faut une cible/);
    expect(await call(MASTER, "call_rules", { action: "ajouter", type: "constructor" })).toMatch(/^Erreur : type invalide/);
    expect(await call(MASTER, "call_quiet", { action: "ajouter", debut: "9h20" })).toMatch(/^Erreur : debut et fin/);
    expect(await call(MASTER, "call_quiet", { action: "ajouter", jours: "dim", debut: "9h20", fin: "10h40", nom: "Dimanche" })).toContain("dim 09:20–10:40");
  });
  it("une clé limitée à un groupe ne règle rien et ne voit pas les appels des autres groupes", async () => {
    const perso = await groupId("Perso"), pro = await group("Pro");
    const key = await apiKey("pro", pro, { [perso]: "none", [pro]: "rw" });
    await rule({ type: "message", cible: "Zoé" });
    await message("Coucou", 0);
    await tick(0);
    expect(await call(key, "call_rules")).toMatch(/^Erreur : réglage global/);
    expect(await call(key, "call_rules", { action: "ajouter", type: "alerte" })).toMatch(/^Erreur : réglage global/);
    expect(await call(key, "call_log")).toBe("Aucun appel.");
    expect(await call(key, "call_close", { action: "terminer", id: (await calls())[0].id })).toMatch(/introuvable/);
    expect(await call(MASTER, "call_log")).toContain("Message de Zoé Martin, 12h");
  });
});

describe("déclencheurs", () => {
  it("message sans réponse : après le délai seulement, et pas si Nicolas a répondu", async () => {
    await rule({ type: "sans_reponse", cible: "Zoé", delai_min: 120 });
    await message("Tu viens ?", 0);
    expect((await tick(119)).nouveaux).toBe(0);
    expect(await tick(120)).toMatchObject({ nouveaux: 1, sonne: expect.any(Number) });
    await schema(); await run("DELETE FROM call_quiet");
    await rule({ type: "sans_reponse", cible: "Zoé", delai_min: 120 });
    await message("Tu viens ?", 0);
    await message("Oui", 10, { from_me: true });
    expect((await tick(130)).nouveaux).toBe(0);
  });
  it("message d'une personne pour un sujet : les deux conditions", async () => {
    await rule({ type: "message", cible: "Zoé", mots: "clé" });
    await message("Bonjour", 0);
    expect((await tick(1)).nouveaux).toBe(0);
    await message("Tu as les clés ?", 2);
    expect((await tick(3)).nouveaux).toBe(1);
  });
  it("alerte : par le sujet du résumé ; un message et son alerte ne donnent qu'un appel", async () => {
    await rule({ type: "message", cible: "Zoé" });
    await rule({ type: "alerte", cible: "Léa", outrepasse: true });
    const m = await message("Léa est malade", 0);
    await run("INSERT INTO call_quiet(name, kind, from_time, to_time, created_at, updated_at) VALUES ('midi', 'horaire', '11:00', '14:00', '', '')");
    expect((await tick(0)).sonne).toBe(null);
    expect((await calls())[0].status).toBe("differe");
    await alert(m, 1, "Léa est malade, à aller chercher");
    expect((await tick(1)).sonne).toBeTruthy(); // la règle prioritaire reprend l'appel différé
    expect(await calls()).toHaveLength(1);
  });
  it("alertes urgentes seulement : pas les ordinaires, ni celles d'une fiche critique, ni une échéance passée", async () => {
    await rule({ type: "alerte", urgentes: true });
    const add = async (summary, o = {}) => {
      await alert(await message(summary, 0), 0, summary);
      await run("UPDATE comm_alerts SET urgent = ?, priority = ?, event_date = ?, event_time = ? WHERE summary = ?", o.urgent ?? 0, o.priority ?? "normal", o.date ?? null, o.time ?? null, summary);
    };
    await add("Ordinaire"); await add("Fiche critique", { priority: "critique" }); await add("Passée", { urgent: 1, date: DAY, time: "11:00" });
    expect((await tick(1)).nouveaux).toBe(0);
    await add("Urgente", { urgent: 1, date: DAY, time: "18:00" });
    expect((await tick(1)).nouveaux).toBe(1);
    expect((await calls())[0].reason).toContain("Urgente");
  });
  it("un critère qui ne s'applique pas au type est refusé, jamais ignoré ; la v19 reprend ceux déjà posés", async () => {
    expect(await call(MASTER, "call_rules", { action: "ajouter", type: "alerte", criticite: "critique" })).toMatch(/^Erreur : criticite ne vaut que/);
    expect(await call(MASTER, "call_rules", { action: "ajouter", type: "message", cible: "Zoé", urgentes: true })).toMatch(/^Erreur : urgentes ne vaut que/);
    await run("INSERT INTO call_rules(name, type, level_id, active, since, created_at, updated_at) SELECT 'r', 'alerte', id, 0, '', '', '' FROM task_levels LIMIT 1");
    await run("UPDATE schema_meta SET value = '18' WHERE key = 'version'");
    resetSchemaCache(); await ensureSchema(db);
    expect(await q("SELECT urgent, level_id, active FROM call_rules")).toEqual([{ urgent: 1, level_id: null, active: 0 }]);
  });
  it("tâche critique en retard de 30 min ; repoussée puis de nouveau en retard, elle rappelle", async () => {
    await rule({ type: "tache_retard", delai_min: 30 });
    const add = (criticite) => call(MASTER, "add_task", { titre: "Appeler le garage", echeance: DAY + " 12:00", criticite });
    await add("normale");
    const id = Number((await add("critique")).slice(4));
    expect((await tick(29)).nouveaux).toBe(0);
    expect((await tick(30)).nouveaux).toBe(1);
    expect((await calls())[0].reason).toBe("Tâche en retard : Appeler le garage");
    await call(MASTER, "update_task", { id, echeance: DAY + " 15:00" });
    expect((await tick(31)).clos).toBe(1);
    expect((await tick(211)).nouveaux).toBe(1);
  });
  it("le passé ne sonne pas : règle créée ou réactivée après", async () => {
    await message("Vieux", 0);
    await run("INSERT INTO call_rules(name, type, target, since, created_at, updated_at) VALUES ('r', 'message', 'Zoé', ?, '', '')", iso(5));
    expect((await tick(6)).nouveaux).toBe(0);
  });
});

describe("message déjà lu", () => {
  const read = (m, min) => run("UPDATE comm_messages SET read_at = ? WHERE id = ?", iso(min), m.id);
  // Message sans réponse attendue, avec une alerte qui attend `expects`.
  async function info(summary, expects = "info") {
    const m = await message(summary, 0);
    await run("UPDATE comm_messages SET needs_reply = 0, analyzed = 1 WHERE id = ?", m.id);
    await alert(m, 0, summary);
    await run("UPDATE comm_alerts SET expects = ? WHERE message_id = ?", expects, m.id);
    return m;
  }
  it("simple info lue : pas d'appel, même par une règle prioritaire ; non lue : sonne", async () => {
    await rule({ type: "alerte", cible: "Léa", outrepasse: true });
    await read(await info("Léa peut appeler demain"), 1);
    expect(await tick(2)).toMatchObject({ nouveaux: 0, sonne: null });
    await info("Léa est arrivée");
    expect((await tick(3)).sonne).toBeTruthy();
  });
  it("lue, mais une action, une réponse ou une attente inconnue : sonne", async () => {
    await rule({ type: "alerte", outrepasse: true });
    await read(await info("À aller chercher", "action"), 1);
    await read(await info("Ancienne alerte", ""), 1);
    const m = await info("Tu viens ?");
    await run("UPDATE comm_messages SET needs_reply = 1 WHERE id = ?", m.id);
    await read(m, 1);
    expect((await tick(2)).nouveaux).toBe(3);
  });
  it("lue pendant une plage silencieuse ou avant la relance : appel clos « déjà lu »", async () => {
    await rule({ type: "alerte" });
    const m = await info("C'est bon");
    await tick(0); await tick(1);
    expect((await calls())[0].status).toBe("manque");
    await read(m, 5);
    expect((await tick(6)).clos).toBe(1);
    expect((await calls())[0]).toMatchObject({ status: "clos", closed_reason: "déjà lu" });
    expect((await tick(40)).sonne).toBe(null);
  });
  it("« rappelle-moi » sonne même si le message est lu", async () => {
    await rule({ type: "alerte" });
    const m = await info("C'est bon");
    const id = (await tick(0)).sonne;
    await setCallState(db, id, "decroche");
    await read(m, 1);
    expect((await tick(2)).clos).toBe(0);
    await call(MASTER, "call_close", { action: "reporter", dans_min: 60 });
    await run("UPDATE calls SET next_at = ?", iso(60));
    expect((await tick(60)).sonne).toBe(id);
  });
  it("règle « message reçu » : lu et analysé, pas d'appel ; pas encore analysé, sonne", async () => {
    await rule({ type: "message", cible: "Zoé" });
    const m = await message("Ok", 0);
    await run("UPDATE comm_messages SET needs_reply = 0, analyzed = 1 WHERE id = ?", m.id);
    await read(m, 1);
    expect((await tick(2)).nouveaux).toBe(0);
    await run("UPDATE comm_messages SET analyzed = 0");
    expect((await tick(3)).nouveaux).toBe(1);
  });
  it("accusés du relais : le message et les précédents de la conversation, première heure gardée", async () => {
    await message("Un", 0); await message("Moi", 1, { from_me: true }); const b = await message("Deux", 2); await message("Trois", 3);
    const src = (await q("SELECT source_id FROM comm_messages WHERE id = ?", b.id))[0].source_id;
    await applyReads(db, [{ source_ids: [src, "inconnu"], read_at: iso(9) }, { source_ids: [src], read_at: iso(5) }, { source_ids: "x" }, null]);
    expect((await q("SELECT read_at FROM comm_messages ORDER BY id")).map((r) => r.read_at)).toEqual([iso(5), null, iso(5), null]);
    await applyReads(db, undefined);
  });
});

describe("déroulé d'un appel", () => {
  beforeEach(() => rule({ type: "message", cible: "Zoé" }));
  it("sans l'appli, l'appel est noté comme non transmis ; avec, comme transmis", async () => {
    await message("Un", 0);
    await tick(0);
    expect((await calls())[0]).toMatchObject({ status: "sonne", delivered: 0, attempts: 1 });
    await tick(1);
    const sent = [];
    await tick(31, { deliver: async (_, c) => sent.push(c.id) });
    expect(sent).toHaveLength(1);
    expect((await calls())[0]).toMatchObject({ status: "sonne", delivered: 1, attempts: 2 });
  });
  it("manqué : une relance 30 min plus tard, puis plus rien", async () => {
    await message("Un", 0);
    const rang = [];
    for (let i = 0; i <= 120; i++) if ((await tick(i)).sonne) rang.push(i);
    expect(rang).toEqual([0, 31]);
    expect((await calls())[0]).toMatchObject({ status: "manque", attempts: 2, next_at: null });
  });
  it("téléphone injoignable : un essai par minute, sonne dès son retour, sans perdre la relance", async () => {
    await message("Un", 0);
    const o = { deliver: async () => true }, rang = [];
    for (let i = 0; i <= 3; i++) if ((await tick(i, o)).sonne) rang.push(i);
    expect(rang).toEqual([0, 1, 2, 3]);
    expect((await calls())[0]).toMatchObject({ status: "sonne", delivered: 1, attempts: 1, lost: 3 });
    await markReceived(db, (await calls())[0].id); // le téléphone est revenu
    await tick(4, o);
    expect((await calls())[0]).toMatchObject({ status: "manque", delivered: 2, attempts: 1, next_at: iso(34) });
    expect((await tick(5, o)).sonne).toBe(null);
  });
  it("téléphone injoignable longtemps : les essais s'arrêtent, puis la relance unique", async () => {
    await message("Un", 0);
    const rang = [];
    for (let i = 0; i <= 150; i++) if ((await tick(i, { deliver: async () => true })).sonne) rang.push(i);
    expect(rang).toHaveLength(2 * (LOST_MAX + 1));
    expect([rang[LOST_MAX], rang[LOST_MAX + 1]]).toEqual([LOST_MAX, LOST_MAX + 31]);
    expect((await calls())[0]).toMatchObject({ status: "manque", attempts: 2, next_at: null });
  });
  it("sujet réglé pendant que le téléphone est injoignable : plus d'essai", async () => {
    await message("Un", 0);
    const o = { deliver: async () => true };
    await tick(0, o); await tick(1, o);
    await message("Voilà", 1, { from_me: true });
    expect((await tick(2, o)).sonne).toBe(null);
    expect((await calls())[0].status).toBe("clos");
  });
  it("pas de relance si la réponse est partie entre-temps", async () => {
    await message("Un", 0);
    await tick(0); await tick(1);
    await message("Voilà", 10, { from_me: true });
    await tick(11);
    expect((await calls())[0]).toMatchObject({ status: "clos", closed_reason: "réglé entre-temps" });
    expect((await tick(40)).sonne).toBe(null);
  });
  it("un seul appel à la fois", async () => {
    await message("Un", 0); await message("Deux", 0, { chat: { source_id: "33622222222@s.whatsapp.net", name: "Zoé Bis", kind: "prive" }, author: { address: "33622222222@s.whatsapp.net", name: "Zoé Bis" } });
    const a = (await tick(0)).sonne;
    await setCallState(db, a, "decroche", at(0.5));
    expect((await tick(1)).sonne).toBe(null);
    expect((await tick(11)).sonne).not.toBe(a);
  });
  it("décroché : motif en tête de list_projects, puis réglé avec le sujet", async () => {
    await message("Un", 0);
    const id = (await tick(0)).sonne;
    expect(await call(MASTER, "list_projects", { noms_seulement: true })).not.toContain("APPEL EN COURS");
    expect(await setCallState(db, id, "decroche")).toBe(true);
    expect(await call(MASTER, "list_projects", { noms_seulement: true })).toMatch(new RegExp(`^APPEL EN COURS #${id} : .*« Message de Zoé Martin, 12h »`));
    expect(await call(MASTER, "call_close", { action: "regle" })).toBe(`ok #${id} réglé`);
    expect(await q("SELECT needs_reply FROM comm_messages")).toEqual([{ needs_reply: 0 }]);
    expect(await call(MASTER, "list_projects", { noms_seulement: true })).not.toContain("APPEL EN COURS");
    expect(await call(MASTER, "call_close", { action: "terminer" })).toBe("Erreur : aucun appel en cours.");
  });
  it("consigne « Allô » en tête : les applis coupent la fin des consignes du connecteur", () => {
    const i = INSTRUCTIONS.indexOf("« Allô »");
    expect(i).toBeGreaterThan(-1);
    expect(INSTRUCTIONS.indexOf("APPEL EN COURS")).toBeLessThan(900);
    expect(i).toBeLessThan(900);
  });
  it("« rappelle-moi dans une heure » : sonne à l'heure dite, même en silence", async () => {
    await message("Un", 0);
    const id = (await tick(0)).sonne;
    await setCallState(db, id, "decroche");
    expect(await call(MASTER, "call_close", { action: "reporter", dans_min: 60 })).toMatch(/^ok #\d+ rappel/);
    await run("UPDATE calls SET next_at = ?", iso(60));
    await run("INSERT INTO call_quiet(name, kind, from_time, to_time, created_at, updated_at) VALUES ('midi', 'horaire', '11:00', '14:00', '', '')");
    expect((await tick(59)).sonne).toBe(null);
    expect((await tick(60)).sonne).toBe(id);
  });
  it("tâche réglée au téléphone : passe à « fait »", async () => {
    await rule({ type: "tache_retard" });
    await call(MASTER, "add_task", { titre: "Garage", echeance: DAY + " 12:00", criticite: "critique" });
    const id = (await tick(0)).sonne;
    await setCallState(db, id, "decroche");
    await call(MASTER, "call_close", { action: "regle" });
    expect(await q("SELECT status FROM tasks")).toEqual([{ status: "fait" }]);
  });
});

describe("plages silencieuses", () => {
  const plage = (o) => call(MASTER, "call_quiet", { action: "ajouter", ...o });
  const silence = async (d) => (await quietNow(db, new Date(d)))?.name ?? null;
  it("nuit qui passe minuit, rattachée au jour où elle commence", async () => {
    await plage({ nom: "Nuit", debut: "22h", fin: "7h", jours: "mer" });
    expect(await silence("2027-01-06T21:30:00Z")).toBe("Nuit"); // mercredi 22h30
    expect(await silence("2027-01-07T05:59:00Z")).toBe("Nuit"); // jeudi 6h59
    expect(await silence("2027-01-07T06:00:00Z")).toBe(null);
    expect(await silence("2027-01-06T05:00:00Z")).toBe(null); // mercredi matin : nuit de mardi
  });
  it("heure de Paris, été comme hiver", async () => {
    await plage({ nom: "Dimanche", debut: "9h20", fin: "10h40", jours: "dim" });
    expect(await silence("2027-01-10T08:30:00Z")).toBe("Dimanche");
    expect(await silence("2027-07-11T07:30:00Z")).toBe("Dimanche");
    expect(await silence("2027-07-11T08:40:00Z")).toBe(null);
  });
  it("pendant un rendez-vous dont le titre convient", async () => {
    await plage({ type: "agenda", mots: "cours", duree_min: 90 });
    await call(MASTER, "add_task", { titre: "Cours SQL", echeance: "2027-01-06 14:00", type: "Rendez-vous" });
    await call(MASTER, "add_task", { titre: "Dentiste", echeance: "2027-01-06 17:00", type: "Rendez-vous" });
    expect(await silence("2027-01-06T13:00:00Z")).toBe("cours");
    expect(await silence("2027-01-06T14:29:00Z")).toBe("cours");
    expect(await silence("2027-01-06T14:30:00Z")).toBe(null);
    expect(await silence("2027-01-06T16:10:00Z")).toBe(null);
  });
  it("l'appel différé sonne à la fin de la plage", async () => {
    await rule({ type: "message", cible: "Zoé" });
    await plage({ debut: "12:00", fin: "13:00" });
    await message("Un", 0);
    expect((await tick(0)).sonne).toBe(null);
    expect((await tick(59)).sonne).toBe(null);
    expect((await tick(60)).sonne).toBeTruthy();
  });
});

describe("téléphone, /admin et Cron", () => {
  it("POST /appel/etat : clé d'appareil obligatoire, état valide", async () => {
    const key = "ab".repeat(32);
    await run("INSERT INTO comm_devices(name, key_hash, created_at) VALUES ('tel', ?, '')", await sha256hex(key));
    await admin("POST", "appels-test");
    const id = (await runCalls(db, env, {})).sonne;
    const post = (body, k = key) => SELF.fetch("https://memory.test/appel/etat", { method: "POST", headers: { Authorization: "Bearer " + k }, body: JSON.stringify(body) }).then((r) => r.status);
    expect(await post({ id, etat: "decroche" }, "cd".repeat(32))).toBe(401);
    expect(await post({ id, etat: "clos" })).toBe(400);
    expect(await post({ id: id + 1, etat: "decroche" })).toBe(409);
    expect(await post({ id, etat: "decroche" })).toBe(200);
    expect((await calls())[0].status).toBe("decroche");
  });
  it("/admin : règles, plages, simulation", async () => {
    const r = await admin("POST", "appels-regles", { type: "alerte", cible: "Léa", outrepasse: true });
    expect(r.status).toBe(200);
    expect((await admin("PATCH", "appels-regles/" + r.id, { active: false })).status).toBe(200);
    expect((await admin("POST", "appels-plages", { type: "horaire" })).status).toBe(400);
    expect((await admin("POST", "appels-plages", { type: "horaire", debut: "22:00", fin: "07:00", jours: "1,2" })).status).toBe(200);
    await admin("POST", "appels-test");
    const id = (await runCalls(db, env, {})).sonne;
    expect((await admin("POST", "appels-etat/" + id, { etat: "refuse" })).status).toBe(200);
    const j = await admin("GET", "appels");
    expect(j.regles[0]).toMatchObject({ target: "Léa", active: 0 });
    expect(j.plages[0].days).toBe("12");
    expect(j.journal[0].status).toBe("refuse");
    expect((await admin("DELETE", "appels-regles/" + r.id)).status).toBe(200);
    expect((await admin("DELETE", "appels-regles/9999")).status).toBe(404);
  });
  it("la page charge l'écran Appels", () => {
    const h = adminPage("test@exemple.fr");
    for (const t of ['id="nappels"', "window.appelsPage = appelsPage", "Plages silencieuses"]) expect(h).toContain(t);
  });
  it("le Cron de chaque minute ne fait que les appels", async () => {
    await admin("POST", "appels-test");
    const jobs = [];
    await worker.scheduled({ cron: "* * * * *", scheduledTime: Date.now() }, env, { waitUntil: (p) => jobs.push(p) });
    await Promise.all(jobs);
    expect((await calls())[0].status).toBe("sonne");
  });
});
