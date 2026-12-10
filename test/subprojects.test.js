import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, apiKey, call, env, group, groupId, schema } from "./helpers.js";

// Perso › Scoutisme, Pro. Clé perso : Perso rw. Projet « Lumière » (Scoutisme) avec un souvenir.
let g, perso;
const pid = async (name) => (await env.DB.prepare("SELECT id, group_id, parent_id FROM projects WHERE name = ?").bind(name).first());

beforeEach(async () => {
  await schema();
  const root = await groupId("Perso");
  g = { perso: root, scout: await group("Scoutisme", root), pro: await group("Pro") };
  perso = await apiKey("perso", g.perso, { [g.perso]: "rw" });
  await call(MASTER, "remember", { titre: "Date retenue", contenu: "Veillée le 20 décembre.", projet: "Lumière", groupe: "Perso/Scoutisme", tags: ["ldb"] });
});

describe("sous-projets par MCP", () => {
  it("crée un sous-projet dans le groupe de son parent, sans préciser le groupe", async () => {
    expect(await call(perso, "set_project", { nom: "Chants", parent: "Lumière" })).toMatch(/groupe Perso › Scoutisme, sous-projet de « Lumière »/);
    const c = await pid("Chants");
    expect(c.group_id).toBe(g.scout);
    expect(c.parent_id).toBe((await pid("Lumière")).id);
    expect(await call(perso, "set_project", { nom: "Autre", parent: "Lumière", groupe: "Perso" })).toMatch(/groupe de son parent/);
  });

  it("limite à un seul niveau et refuse les cycles", async () => {
    await call(perso, "set_project", { nom: "Chants", parent: "Lumière" });
    expect(await call(perso, "set_project", { nom: "Solo", parent: "Chants" })).toMatch(/déjà un sous-projet/);
    expect(await call(perso, "set_project", { nom: "Lumière", parent: "Chants" })).toMatch(/déjà un sous-projet/);
    await call(perso, "set_project", { nom: "Camp", groupe: "Perso" });
    expect(await call(perso, "set_project", { nom: "Lumière", parent: "Camp" })).toMatch(/a des sous-projets/);
    expect(await call(perso, "set_project", { nom: "Camp", parent: "Camp" })).toMatch(/son propre sous-projet/);
    expect(await call(perso, "set_project", { nom: "Camp", parent: "Inconnu" })).toMatch(/parent « Inconnu » introuvable/);
  });

  it("rattache un projet existant (il rejoint le groupe du parent, avec ses souvenirs) et le détache", async () => {
    await call(perso, "remember", { titre: "Liste", contenu: "Bougies et pots.", projet: "Matériel", groupe: "Perso" });
    expect(await call(perso, "set_project", { nom: "Matériel", parent: "Lumière" })).toMatch(/déplacé/);
    expect((await pid("Matériel")).group_id).toBe(g.scout);
    expect((await env.DB.prepare("SELECT group_id FROM memories WHERE title = 'Liste'").first()).group_id).toBe(g.scout);
    // Un sous-projet ne change pas de groupe seul.
    expect(await call(perso, "set_project", { nom: "Matériel", groupe: "Perso" })).toMatch(/sous-projet de « Lumière » et suit son groupe/);
    expect(await call(perso, "set_project", { nom: "Matériel", parent: "" })).toMatch(/enregistré \(groupe Perso › Scoutisme\)/);
    expect((await pid("Matériel")).parent_id).toBeNull();
  });

  it("déplace les sous-projets avec leur parent", async () => {
    await call(MASTER, "remember", { titre: "Ré majeur", contenu: "Tonalité.", projet: "Chants", groupe: "Perso/Scoutisme" });
    await call(MASTER, "set_project", { nom: "Chants", parent: "Lumière" });
    expect(await call(MASTER, "set_project", { nom: "Lumière", groupe: "Pro" })).toMatch(/déplacé/);
    expect((await pid("Chants")).group_id).toBe(g.pro);
    expect((await env.DB.prepare("SELECT group_id FROM memories WHERE title = 'Ré majeur'").first()).group_id).toBe(g.pro);
  });

  it("affiche les sous-projets dans les listes, le contexte et la recherche", async () => {
    await call(perso, "remember", { titre: "Répétition", contenu: "Samedi 14h.", projet: "Chants", groupe: "Perso/Scoutisme", tags: ["chants"] });
    await call(perso, "set_project", { nom: "Chants", parent: "Lumière" });
    expect(await call(perso, "list_projects", { noms_seulement: true })).toMatch(/Perso › Scoutisme : Lumière \(Chants\)/);
    expect(await call(perso, "list_projects")).toMatch(/• Lumière › Chants \[actif\]/);
    const ctx = await call(perso, "project_context", { nom: "Lumière" });
    expect(ctx).toMatch(/Sous-projets : Chants \[actif, 1\]/);
    expect(ctx).toMatch(/Répétition {2}\[.*projet: Chants/);
    expect(ctx).toMatch(/Date retenue/);
    expect(ctx).toMatch(/Tags : .*chants \(1\)/);
    expect(await call(perso, "project_context", { nom: "Chants" })).toMatch(/Sous-projet de : Lumière/);
    expect(await call(perso, "recall", { projet: "Lumière" })).toMatch(/Répétition[\s\S]*Date retenue|Date retenue[\s\S]*Répétition/);
    expect(await call(perso, "recall", { projet: "Chants" })).not.toMatch(/Date retenue/);
  });
});

describe("sous-projets dans /admin", () => {
  it("crée, rattache, refuse un déplacement seul et détache à la suppression du parent", async () => {
    const lum = (await pid("Lumière")).id;
    const r = await admin("POST", "projets", { nom: "Chants", groupe_id: g.pro, parent_id: lum });
    expect((await pid("Chants")).group_id).toBe(g.scout); // groupe du parent
    expect((await admin("PATCH", `projets/${r.id}`, { groupe_id: g.pro })).erreur).toMatch(/suit le groupe de son parent/);
    const camp = (await admin("POST", "projets", { nom: "Camp", groupe_id: g.pro })).id;
    expect((await admin("PATCH", `projets/${camp}`, { parent_id: r.id })).erreur).toMatch(/déjà un sous-projet/);
    expect((await admin("PATCH", `projets/${camp}`, { parent_id: lum })).ok).toBe(true);
    expect((await pid("Camp")).group_id).toBe(g.scout);
    expect((await admin("PATCH", `projets/${camp}`, { parent_id: null, groupe_id: g.pro })).ok).toBe(true);
    expect(await pid("Camp")).toMatchObject({ parent_id: null, group_id: g.pro });
    expect((await admin("DELETE", `projets/${lum}`)).ok).toBe(true);
    expect((await pid("Chants")).parent_id).toBeNull();
  });
});

describe("recherche rapide de /admin", () => {
  it("renvoie l'index des souvenirs (titre, début du texte, projet, groupe)", async () => {
    await call(MASTER, "remember", { titre: "Long", contenu: "x".repeat(5000), groupe: "Pro" });
    const r = await admin("GET", "souvenirs-index");
    const by = Object.fromEntries(r.souvenirs.map((s) => [s.title, s]));
    expect(Object.keys(by).sort()).toEqual(["Date retenue", "Long"]);
    expect(by.Long).toMatchObject({ project_id: null, group_id: g.pro });
    expect(by.Long.content.length).toBe(2000);
    expect(by["Date retenue"]).toMatchObject({ content: "Veillée le 20 décembre.", project_id: (await pid("Lumière")).id });
  });
});
