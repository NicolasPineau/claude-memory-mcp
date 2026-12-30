import { beforeEach, expect, it } from "vitest";
import { MASTER, admin, call, env, schema } from "./helpers.js";

beforeEach(schema);

// D1 refuse plus de 100 paramètres par requête : un projet de plus de 100 souvenirs doit quand même s'ouvrir.
it("ouvre un projet de plus de 100 souvenirs, avec leurs tags et leurs tâches", async () => {
  await call(MASTER, "remember", { titre: "Modèle", contenu: "Texte.", projet: "Gros", groupe: "Perso", tags: ["zoé", "alpha"] });
  const p = await env.DB.prepare("SELECT id, group_id FROM projects WHERE name = 'Gros'").first();
  const suite = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 205)";
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO memories(title, content, kind, project_id, group_id, created_at, updated_at) ${suite} SELECT 'T' || i, 'x', 'tache', ?, ?, '2026-12-30', '2026-12-30' FROM n`).bind(p.id, p.group_id),
    env.DB.prepare("INSERT INTO memory_tags(memory_id, tag_id) SELECT m.id, t.id FROM memories m, tags t WHERE m.title LIKE 'T%' AND m.kind = 'tache'"),
    env.DB.prepare("INSERT INTO tasks(memory_id, created_at, updated_at, level_id, type_id) SELECT m.id, m.created_at, m.updated_at, (SELECT MIN(id) FROM task_levels), (SELECT MIN(id) FROM task_types) FROM memories m WHERE m.kind = 'tache'"),
  ]);
  const r = await admin("GET", `projets/${p.id}`);
  expect(r.erreur).toBeUndefined();
  expect(r.souvenirs).toHaveLength(206);
  expect(r.souvenirs.every((s) => s.tags.join() === "alpha,zoé")).toBe(true);
  expect(r.souvenirs.filter((s) => s.tache)).toHaveLength(205);
});
