import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, apiKey, call, env, group, groupId, schema } from "./helpers.js";
import { ingest, validateMessage } from "../src/comm/store.js";

beforeEach(schema);

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
let n = 0;
const msg = (o = {}) => validateMessage({
  channel: "whatsapp", source_id: "m" + ++n, from_me: false, sent_at: new Date(Date.now() - 3 * 86400_000).toISOString(), text: "Le camp commence samedi à 9h",
  chat: { source_id: "g1@g.us", name: "Chefs scouts", kind: "groupe" }, author: { address: "100@s.whatsapp.net", name: "Paul" }, ...o,
}).msg;

// Deux conversations suivies : « Chefs scouts » (Perso) et « Équipe projet » (Pro) ; une clé qui ne voit que Perso.
async function setup() {
  const perso = await groupId("Perso"), pro = await group("Pro");
  const proChat = { source_id: "g2@g.us", name: "Équipe projet", kind: "groupe" };
  await ingest(env.DB, [msg(), msg({ chat: proChat, author: { address: "300@s.whatsapp.net", name: "Marc" } })]);
  await env.DB.prepare("UPDATE comm_chats SET mode = 'toujours', group_id = CASE WHEN source_id = 'g2@g.us' THEN ? ELSE ? END").bind(pro, perso).run();
  await env.DB.prepare("DELETE FROM comm_messages").run();
  await env.DB.prepare("DELETE FROM comm_messages_fts").run();
  await env.DB.prepare("UPDATE comm_contacts SET group_id = CASE WHEN name = 'Marc' THEN ? ELSE ? END").bind(pro, perso).run();
  await ingest(env.DB, [
    msg({ text: "Le camp commence samedi à 9h, Nicolas tu apportes les tentes ?" }),
    msg({ text: "Rappel : réunion des chefs jeudi", author: { address: "200@s.whatsapp.net", name: "Léa" } }),
    msg({ chat: proChat, text: "Le camp de base du projet est prêt, revue vendredi", author: { address: "300@s.whatsapp.net", name: "Marc" } }),
  ]);
  const ids = (await q("SELECT x.id, ch.name FROM comm_messages x JOIN comm_chats ch ON ch.id = x.chat_id ORDER BY x.id")).map((r) => r.id);
  await env.DB.prepare("UPDATE comm_messages SET needs_reply = 1 WHERE id IN (?, ?)").bind(ids[0], ids[2]).run();
  const ts = new Date().toISOString().slice(0, 19) + "Z";
  const day = new Date(Date.now() + 2 * 86400_000).toISOString().slice(0, 10);
  await env.DB.prepare(`INSERT INTO comm_alerts(message_id, chat_id, level, priority, summary, reason, event_date, event_time, event_title, created_at) VALUES
    (?, (SELECT chat_id FROM comm_messages WHERE id = ?), 'alerte', 'critique', 'Tentes à apporter samedi', 'Demande directe', ?, '09:00', 'Départ camp', ?),
    (?, (SELECT chat_id FROM comm_messages WHERE id = ?), 'alerte', 'important', 'Revue vendredi', 'Réunion projet', NULL, NULL, NULL, ?)`)
    .bind(ids[0], ids[0], day, ts, ids[2], ids[2], ts).run();
  await env.DB.prepare("UPDATE comm_messages SET analyzed = 1").run();
  const key = await apiKey("perso", perso, { [perso]: "rw" });
  return { ids, perso, pro, key };
}

describe("outils MCP des canaux", () => {
  it("comm_search : plein texte, filtres, droits par groupe", async () => {
    const { key } = await setup();
    let out = await call(MASTER, "comm_search", { requete: "camp" });
    expect(out.split("\n")).toHaveLength(2);
    expect(out).toMatch(/^#\d+ WhatsApp · Chefs scouts · Paul · \d\d\/\d\d \d+h(\d\d)? : « Le camp commence samedi à 9h, Nicolas tu apportes les tentes \? »/m);
    expect(await call(MASTER, "comm_search", { requete: "camp", conversation: "projet" })).toMatch(/Équipe projet · Marc/);
    expect(await call(MASTER, "comm_search", { requete: "camp", personne: "Léa" })).toBe("Aucun message.");
    expect(await call(MASTER, "comm_search", { requete: "camp", jusqua: "2000-01-01" })).toBe("Aucun message.");
    expect(await call(MASTER, "comm_search", { requete: "camp", canal: "fax" })).toMatch(/^Erreur : canal inconnu/);
    expect(await call(MASTER, "comm_search", { requete: "camp", depuis: "hier" })).toMatch(/^Erreur : depuis/);
    out = await call(key, "comm_search", { requete: "camp" });
    expect(out).not.toMatch(/Équipe projet/);
    expect(out.split("\n")).toHaveLength(1);
  });

  it("comm_ask : messages bruts avec leurs sources, sans appel d'API", async () => {
    const { key } = await setup();
    const out = await call(MASTER, "comm_ask", { question: "Qu'a dit Paul sur le camp ?" });
    expect(out).toMatch(/« Le camp commence samedi/);
    expect(out).toMatch(/\nSources : #\d+(, #\d+)*$/);
    expect(await call(key, "comm_ask", { question: "revue du projet" })).toBe("Aucun message trouvé.");
  });

  it("comm_digest : conversation ou personne sur une période ; plusieurs correspondances : la liste", async () => {
    const { key } = await setup();
    const out = await call(MASTER, "comm_digest", { cible: "Chefs scouts" });
    expect(out.split("\n")[0]).toBe("Conversation Chefs scouts :");
    expect(out.split("\n")).toHaveLength(3);
    expect(await call(MASTER, "comm_digest", { cible: "Léa" })).toMatch(/^Personne Léa :\n.*réunion des chefs/);
    await env.DB.prepare("UPDATE comm_contacts SET name = 'Chefs scouts' WHERE name = 'Léa'").run();
    expect(await call(MASTER, "comm_digest", { cible: "Chefs scouts" })).toMatch(/^Plusieurs correspondances/);
    expect(await call(key, "comm_digest", { cible: "Équipe projet" })).toMatch(/^Erreur : aucune conversation/);
    expect(await call(MASTER, "comm_digest", { cible: "Chefs scouts", canal: "whatsapp", depuis: "2099-01-01" })).toMatch(/Plusieurs|Aucun message/);
  });

  it("comm_alerts : liste, traiter, droits", async () => {
    const { key } = await setup();
    let out = await call(MASTER, "comm_alerts");
    expect(out.split("\n")).toHaveLength(2);
    expect(out).toMatch(/^#\d+ !! WhatsApp · Chefs scouts · \d\d\/\d\d : Tentes à apporter samedi \(Demande directe\) — RDV proposé : Départ camp \d\d\/\d\d 9h$/m);
    out = await call(key, "comm_alerts");
    expect(out.split("\n")).toHaveLength(1);
    const [proAlert] = await q("SELECT id FROM comm_alerts WHERE summary = 'Revue vendredi'");
    expect(await call(key, "comm_alerts", { traiter: [proAlert.id] })).toBe("ok 0 traitée(s)");
    expect(await call(MASTER, "comm_alerts", { traiter: [proAlert.id] })).toBe("ok 1 traitée(s)");
    expect(await call(MASTER, "comm_alerts", { statut: "traitees" })).toMatch(/Revue vendredi.*· traitée$/);
    expect(await call(MASTER, "comm_alerts", { statut: "x" })).toMatch(/^Erreur/);
  });

  it("comm_pending_replies : sans réponse de Nicolas depuis le délai ; une réponse plus récente efface", async () => {
    const { key } = await setup();
    expect((await call(MASTER, "comm_pending_replies")).split("\n")).toHaveLength(2);
    expect(await call(MASTER, "comm_pending_replies")).toMatch(/· Paul · depuis 3 j : « Le camp/);
    expect(await call(MASTER, "comm_pending_replies", { delai_h: 24 * 5 })).toBe("Aucune réponse en attente.");
    expect((await call(key, "comm_pending_replies")).split("\n")).toHaveLength(1);
    await ingest(env.DB, [msg({ from_me: true, author: {}, text: "oui", sent_at: new Date().toISOString() })]);
    expect((await call(MASTER, "comm_pending_replies")).split("\n")).toHaveLength(1);
  });

  it("comm_briefing : alertes, réponses, dates, liens avec les tâches ; sections vides omises", async () => {
    const { perso } = await setup();
    const p = await call(MASTER, "set_project", { nom: "Camp d'hiver", groupe: "Perso" });
    expect(p).toMatch(/enregistré|^ok/);
    const pid = (await q("SELECT id FROM projects"))[0].id;
    await env.DB.prepare("UPDATE comm_alerts SET project_id = ? WHERE summary LIKE 'Tentes%'").bind(pid).run();
    await call(MASTER, "add_task", { titre: "Acheter des piquets", projet: "Camp d'hiver" });
    const out = await call(MASTER, "comm_briefing");
    expect(out).toMatch(/^Alertes :\n#\d+ !! WhatsApp · Chefs scouts : Tentes/);
    expect(out).toMatch(/\nRéponses en attente :\n/);
    expect(out).toMatch(/\nDates :\n\d\d\/\d\d 9h Départ camp \(WhatsApp · Chefs scouts, alerte #\d+\)/);
    expect(out).toMatch(/\nLiens :\n#\d+ ↔ Camp d'hiver \(1 tâche\(s\) ouverte\(s\)\)$/);
    await env.DB.prepare("UPDATE comm_alerts SET handled_at = '2026-01-01T00:00:00Z', event_date = NULL").run();
    await env.DB.prepare("UPDATE comm_messages SET needs_reply = 0").run();
    expect(await call(MASTER, "comm_briefing")).toBe("Rien de neuf sur les canaux.");
    expect(perso).toBeTruthy();
  });

  it("comm_contacts : liste des fiches actives, recherche, fiche complète ; droits par groupe", async () => {
    const { key } = await setup();
    let out = await call(MASTER, "comm_contacts");
    expect(out).toMatch(/^g\d+ Chefs scouts \(groupe\) · WhatsApp · \d+ msg\/30 j · toujours$/m);
    expect(out).toMatch(/^p\d+ Léa · WhatsApp · 0 msg\/30 j · auto$/m);
    expect(await call(key, "comm_contacts")).not.toMatch(/Équipe projet|Marc/);
    out = await call(MASTER, "comm_contacts", { fiche: "Chefs scouts" });
    expect(out).toMatch(/^g\d+ Chefs scouts \(groupe WhatsApp\) · suivi toujours · priorité normal\nProjet : auto\nRéponses attendues :/);
    expect(await call(MASTER, "comm_contacts", { fiche: "personne@exemple.fr" })).toMatch(/Erreur : aucune fiche/);
    expect(await call(MASTER, "comm_contacts", { fiche: "Paul" })).toMatch(/^p\d+ Paul · suivi auto[\s\S]*Identités : whatsapp 100@s.whatsapp.net/);
    expect(await call(MASTER, "comm_contacts", { canal: "fax" })).toMatch(/^Erreur/);
  });

  it("comm_follow : suivi, priorité, consigne, projet, canaux coupés, nom ; numéro inconnu : nouvelle fiche ; lier, séparer ; droits", async () => {
    const { key, pro } = await setup();
    expect(await call(MASTER, "comm_follow", { fiche: "Léa", suivi: "toujours", priorite: "important", consigne: "dates seulement", canaux_coupes: ["tel"], nom: "Léa B." })).toMatch(/^ok p\d+$/);
    expect(await q("SELECT name, mode, priority, instruction, channels_off FROM comm_contacts WHERE memory_name = 'Léa B.'")).toEqual([{ name: "Léa B.", mode: "toujours", priority: "important", instruction: "dates seulement", channels_off: "tel" }]);
    expect(await call(MASTER, "comm_follow", { fiche: "Léa B.", suivi: "parfois" })).toMatch(/^Erreur : Suivi/);
    expect(await call(MASTER, "comm_follow", { fiche: "06 12 34 56 78", suivi: "toujours", groupe: "Pro" })).toMatch(/^ok p\d+ \(nouvelle fiche\)$/);
    expect(await q("SELECT c.mode, c.group_id, i.channel, i.key FROM comm_contacts c JOIN comm_identities i ON i.contact_id = c.id WHERE i.key = '+33612345678'")).toEqual([{ mode: "toujours", group_id: pro, channel: "tel", key: "+33612345678" }]);
    // Lier ce numéro à Léa, puis le séparer.
    expect(await call(key, "comm_follow", { fiche: "Léa B.", lier: "+33612345678" })).toMatch(/aucune identité|lecture seule/);
    expect(await call(MASTER, "comm_follow", { fiche: "Léa B.", lier: "+33612345678" })).toMatch(/^ok p\d+ · lié$/);
    expect(await call(MASTER, "comm_follow", { fiche: "Léa B.", separer: "06 12 34 56 78" })).toMatch(/^ok p\d+ · séparé dans p\d+$/);
    expect(await call(MASTER, "comm_follow", { fiche: "Chefs scouts", projet: "auto", suivi: "jamais" })).toMatch(/^ok g\d+$/);
    expect(await call(key, "comm_follow", { fiche: "Équipe projet", suivi: "jamais" })).toMatch(/^Erreur : aucune fiche/);
    expect(await call(MASTER, "comm_follow", { fiche: "inconnu", suivi: "auto" })).toMatch(/^Erreur : aucune/);
  });

  it("comm_follow : lier un projet demande le droit d'écriture sur son groupe ; consigne bornée ; délai invalide ignoré", async () => {
    const { pro } = await setup();
    const perso = await groupId("Perso");
    await call(MASTER, "set_project", { nom: "Projet client", groupe: "Pro" });
    // Écriture sur Perso, lecture seule sur Pro : la clé ne peut pas faire ranger des infos dans un projet de Pro.
    const mixed = await apiKey("mixte", perso, { [perso]: "rw", [pro]: "ro" });
    expect(await call(mixed, "comm_follow", { fiche: "Léa", projet: "Projet client" })).toMatch(/lecture seule/i);
    expect((await q("SELECT project_id FROM comm_contacts WHERE name = 'Léa'"))[0].project_id).toBeNull();
    expect(await call(MASTER, "comm_follow", { fiche: "Léa", consigne: "x".repeat(5000) })).toMatch(/^ok p/);
    expect((await q("SELECT length(instruction) n FROM comm_contacts WHERE name = 'Léa'"))[0].n).toBe(2000);
    expect(await call(MASTER, "comm_pending_replies", { delai_h: "abc" })).not.toMatch(/Erreur|RangeError|Invalid/);
  });

  it("comm_settings, comm_unsubscribe, comm_google_cleanup : réglages globaux réservés au compte entier", async () => {
    const { key } = await setup();
    const out = await call(MASTER, "comm_settings");
    expect(out).toMatch(/^Coût du mois : 0,00 € sur 3,00 €/);
    expect(out).toMatch(/^comm_consigne_defaut = Les rendez-vous et leurs changements/m);
    expect(out).toMatch(/^comm_modele = Claude Haiku 5.5/m);
    expect(await call(MASTER, "comm_settings", { regler: { comm_canal_gmail: false, comm_consigne_defaut: "Seulement les dates." } })).toBe("ok comm_canal_gmail, comm_consigne_defaut");
    expect(await call(MASTER, "comm_settings")).toMatch(/^comm_canal_gmail = non$/m);
    expect(await call(MASTER, "comm_settings", { regler: { comm_budget_eur: -2 } })).toMatch(/^Erreur/);
    expect(await call(key, "comm_settings", { regler: { comm_canal_gmail: true } })).toMatch(/réservé/);
    expect(await call(key, "comm_unsubscribe")).toMatch(/réservé/);
    expect(await call(MASTER, "comm_unsubscribe")).toBe("Aucun expéditeur noté.");
    expect(await call(MASTER, "comm_google_cleanup", { action: "indicateurs" })).toMatch(/^0 contacts · 0 doublons sûrs/);
    expect(await call(MASTER, "comm_google_cleanup", { action: "fusionner_surs" })).toBe("ok 0 fusion(s) (annulables : historique)");
    expect(await call(MASTER, "comm_google_cleanup", { action: "supprimer", contacts: ["people/x"] })).toBe("ok 0 supprimé(s) (corbeille Google, annulable)");
    expect(await call(MASTER, "comm_google_cleanup", { action: "nommer", contact: "people/x", nom: "A" })).toMatch(/^Erreur : Contact introuvable/);
  });

  it("une clé sans droit sur le groupe ne voit rien", async () => {
    await setup();
    const pro = await groupId("Pro");
    const k = await apiKey("pro-ro", pro, { [pro]: "ro" });
    const none = await apiKey("rien", await groupId("Perso"), { [await groupId("Perso")]: "none", [pro]: "none" });
    expect(await call(none, "comm_search", { requete: "camp" })).toBe("Aucun message.");
    expect(await call(none, "comm_alerts")).toBe("Aucune alerte.");
    expect(await call(none, "comm_briefing")).toBe("Rien de neuf sur les canaux.");
    const [a] = await q("SELECT id FROM comm_alerts WHERE summary = 'Revue vendredi'");
    expect(await call(k, "comm_alerts", { traiter: [a.id] })).toMatch(/lecture seule/);
  });
});

describe("ligne « Canaux » de list_projects", () => {
  it("présente avec les rappels, absente si tout est à zéro ou si la clé n'affiche pas les rappels", async () => {
    const { key } = await setup();
    expect(await call(MASTER, "list_projects", { noms_seulement: true })).toMatch(/^Urgent : #\d+ WhatsApp · Chefs scouts : Tentes à apporter samedi\nCanaux : 2 alertes, 2 réponses en attente \(comm_briefing\)\n/);
    expect(await call(key, "list_projects", { noms_seulement: true })).toMatch(/^Urgent : #\d+ WhatsApp · Chefs scouts : Tentes à apporter samedi\nCanaux : 1 alerte, 1 réponse en attente/);
    await env.DB.prepare("UPDATE api_keys SET show_reminders = 0").run();
    expect(await call(key, "list_projects", { noms_seulement: true })).not.toMatch(/Canaux/);
    await env.DB.prepare("UPDATE comm_alerts SET handled_at = '2026-01-01T00:00:00Z'").run();
    await env.DB.prepare("UPDATE comm_messages SET needs_reply = 0").run();
    expect(await call(MASTER, "list_projects", { noms_seulement: true })).not.toMatch(/Canaux/);
  });
});
