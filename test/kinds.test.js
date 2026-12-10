import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, call, env, rpc, schema } from "./helpers.js";

beforeEach(async () => {
  await schema();
});

const kindOf = async (title) => (await env.DB.prepare("SELECT kind FROM memories WHERE title = ?").bind(title).first()).kind;

describe("types de souvenir", () => {
  it("refuse un type inconnu et accepte un type créé dans /admin (casse indifférente)", async () => {
    expect(await call(MASTER, "remember", { titre: "Tarte", contenu: "Pommes.", groupe: "Perso", type: "recette" })).toMatch(/^Erreur : type « recette » inconnu\. Types : note \| decision/);
    expect((await admin("POST", "types-souvenirs", { nom: "recette", description: "Recette de cuisine" })).ok).toBe(true);
    expect(await call(MASTER, "remember", { titre: "Tarte", contenu: "Pommes.", groupe: "Perso", type: "Recette" })).toMatch(/enregistré/);
    expect(await kindOf("Tarte")).toBe("recette");
    expect(await call(MASTER, "remember", { titre: "Sans type", contenu: "x", groupe: "Perso" })).toMatch(/enregistré/);
    expect(await kindOf("Sans type")).toBe("note");
    const id = (await env.DB.prepare("SELECT id FROM memories WHERE title = 'Tarte'").first()).id;
    expect(await call(MASTER, "update_memory", { id, type: "inconnu" })).toMatch(/type « inconnu » inconnu/);
    expect(await call(MASTER, "update_memory", { id, titre: "Tarte aux pommes" })).toMatch(/mis à jour|#/);
    expect(await kindOf("Tarte aux pommes")).toBe("recette");
  });

  it("montre les types et leurs descriptions à Claude", async () => {
    await admin("POST", "types-souvenirs", { nom: "recette", description: "Recette de cuisine" });
    const tools = (await rpc(MASTER, "tools/list")).result.tools;
    const desc = tools.find((t) => t.name === "remember").description;
    expect(desc).toContain("Types : note (Note libre) | decision");
    expect(desc).toContain("| recette (Recette de cuisine).");
    expect(tools.find((t) => t.name === "update_memory").description).toContain("recette (Recette de cuisine)");
  });

  it("renomme un type avec ses souvenirs, et le supprime en les reclassant", async () => {
    await admin("POST", "types-souvenirs", { nom: "recette" });
    await call(MASTER, "remember", { titre: "Tarte", contenu: "Pommes.", groupe: "Perso", type: "recette" });
    expect((await admin("POST", "types-souvenirs", { nom: "Recette" })).erreur).toMatch(/existe déjà/);
    expect((await admin("POST", "types-souvenirs", { nom: "a b" })).erreur).toMatch(/invalide/);
    expect((await admin("PATCH", "types-souvenirs/recette", { nom: "cuisine", description: "Plats" })).ok).toBe(true);
    expect(await kindOf("Tarte")).toBe("cuisine");
    expect((await admin("PATCH", "types-souvenirs/cuisine", { nom: "note" })).erreur).toMatch(/existe déjà/);
    const list = (await admin("GET", "types-souvenirs")).types;
    expect(list.find((t) => t.name === "cuisine")).toMatchObject({ description: "Plats", n_souvenirs: 1, fixe: false });
    expect((await admin("DELETE", "types-souvenirs/cuisine?vers=cuisine")).erreur).toMatch(/autre type/);
    expect((await admin("DELETE", "types-souvenirs/cuisine?vers=idee")).deplaces).toBe(1);
    expect(await kindOf("Tarte")).toBe("idee");
    expect((await admin("GET", "types-souvenirs")).types.map((t) => t.name)).not.toContain("cuisine");
  });

  it("protège le type « tache »", async () => {
    expect((await admin("PATCH", "types-souvenirs/tache", { nom: "todo" })).erreur).toMatch(/ne peut pas être renommé/);
    expect((await admin("PATCH", "types-souvenirs/tache", { description: "À faire" })).ok).toBe(true);
    expect((await admin("DELETE", "types-souvenirs/tache")).erreur).toMatch(/ne peut pas être supprimé/);
    expect((await admin("GET", "types-souvenirs")).types.find((t) => t.name === "tache")).toMatchObject({ fixe: true, description: "À faire" });
  });

  it("valide le type des souvenirs créés dans /admin", async () => {
    expect((await admin("POST", "souvenirs", { titre: "t", contenu: "c", groupe_id: (await env.DB.prepare("SELECT id FROM groups WHERE name = 'Perso'").first()).id, type: "zzz" })).erreur).toMatch(/inconnu/);
  });
});
