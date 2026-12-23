import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { ensureSchema, resetSchemaCache } from "../src/db/schema.js";

// Base au format v2 (avant les groupes), avec des données.
const V2 = [
  "CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'actif', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  "CREATE TABLE memories (id INTEGER PRIMARY KEY, title TEXT NOT NULL, content TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'note', project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, source TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  "CREATE TABLE files (id TEXT PRIMARY KEY, filename TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, description TEXT NOT NULL DEFAULT '', memory_id INTEGER REFERENCES memories(id) ON DELETE SET NULL, project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL, created_at TEXT NOT NULL)",
  "INSERT INTO projects VALUES (1, 'Travaux', '', 'actif', '2026-01-01', '2026-01-01')",
  "INSERT INTO memories VALUES (1, 'Peinture', 'Blanc mat', 'note', 1, '', '2026-01-01', '2026-01-01')",
  "INSERT INTO memories VALUES (2, 'Idée', 'Sans projet', 'recette', NULL, '', '2026-01-01', '2026-01-01')",
  "INSERT INTO files VALUES ('abc123def456', 'plan.pdf', 'application/pdf', 10, '', NULL, 1, '2026-01-01')",
];

describe("migration v2 → v12", () => {
  it("rattache tout à Perso sans perte, et un second passage ne change rien", async () => {
    for (const q of V2) await env.DB.prepare(q).run();
    resetSchemaCache();
    await ensureSchema(env.DB);

    const perso = await env.DB.prepare("SELECT id FROM groups WHERE name = 'Perso' AND parent_id IS NULL").first();
    const snapshot = async () => ({
      groups: (await env.DB.prepare("SELECT id, name FROM groups").all()).results,
      projects: (await env.DB.prepare("SELECT id, name, group_id FROM projects").all()).results,
      memories: (await env.DB.prepare("SELECT id, title, project_id, group_id FROM memories ORDER BY id").all()).results,
      files: (await env.DB.prepare("SELECT id, group_id, storage FROM files").all()).results,
      kinds: (await env.DB.prepare("SELECT name FROM memory_kinds ORDER BY position, name").all()).results.map((k) => k.name),
      version: (await env.DB.prepare("SELECT value FROM schema_meta WHERE key = 'version'").first()).value,
    });
    const first = await snapshot();
    expect(first).toEqual({
      groups: [{ id: perso.id, name: "Perso" }],
      projects: [{ id: 1, name: "Travaux", group_id: perso.id }],
      memories: [
        { id: 1, title: "Peinture", project_id: 1, group_id: perso.id },
        { id: 2, title: "Idée", project_id: null, group_id: perso.id },
      ],
      files: [{ id: "abc123def456", group_id: perso.id, storage: "d1" }], // contenu encore dans D1, à migrer vers R2
      kinds: ["note", "decision", "fait", "idee", "resume", "tache", "evenement", "recette"], // types par défaut + ceux déjà utilisés
      version: "19",
    });

    resetSchemaCache();
    await ensureSchema(env.DB);
    await env.DB.prepare("DELETE FROM schema_meta").run(); // force la migration à repasser entièrement
    resetSchemaCache();
    await ensureSchema(env.DB);
    expect(await snapshot()).toEqual(first);
  });

  it("v11 : retire les conversations WhatsApp en @lid inutilisées, garde celles qui servent", async () => {
    resetSchemaCache();
    await ensureSchema(env.DB);
    const add = (src, followed) => env.DB.prepare("INSERT INTO comm_chats(channel, source_id, name, kind, followed, created_at, updated_at) VALUES ('whatsapp', ?, 'Amélie', 'prive', ?, 'x', 'x')").bind(src, followed).run();
    await add("33600000000@s.whatsapp.net", 1);
    await add("111@lid", 0);
    await add("222@lid", 1);
    await env.DB.prepare("UPDATE schema_meta SET value = '10' WHERE key = 'version'").run();
    resetSchemaCache();
    await ensureSchema(env.DB);
    const rows = (await env.DB.prepare("SELECT source_id FROM comm_chats ORDER BY source_id").all()).results.map((r) => r.source_id);
    expect(rows).toEqual(["222@lid", "33600000000@s.whatsapp.net"]);
  });

  it("v14 : retire les fiches de robots Gmail sans réglage, garde les personnes et les fiches réglées", async () => {
    resetSchemaCache();
    await ensureSchema(env.DB);
    const fiche = async (name, address, { mode = "auto", channel = "gmail", robot = true } = {}) => {
      const id = (await env.DB.prepare("INSERT INTO comm_contacts(name, mode, created_at, updated_at) VALUES (?, ?, 'x', 'x')").bind(name, mode).run()).meta.last_row_id;
      await env.DB.prepare("INSERT INTO comm_identities(contact_id, channel, address) VALUES (?, ?, ?)").bind(id, channel, address).run();
      if (channel === "gmail") await env.DB.prepare("INSERT INTO comm_senders(address, other_tab) VALUES (?, ?)").bind(address, robot ? 1 : 0).run();
      await env.DB.prepare("INSERT INTO comm_activity(kind, ref_id, channel, day, n) VALUES ('contact', ?, ?, '2026-12-19', 1)").bind(id, channel).run();
      return id;
    };
    const gh = await fiche("GitHub", "notifications@github.com");
    await fiche("Paul", "paul@exemple.fr", { robot: false });
    await fiche("Newsletter suivie", "news@x.fr", { mode: "toujours" });
    await fiche("Zoé", "33600000000@s.whatsapp.net", { channel: "whatsapp" });
    await env.DB.prepare("UPDATE schema_meta SET value = '13' WHERE key = 'version'").run();
    resetSchemaCache();
    await ensureSchema(env.DB);
    const names = (await env.DB.prepare("SELECT name FROM comm_contacts ORDER BY name").all()).results.map((r) => r.name);
    expect(names).toEqual(["Newsletter suivie", "Paul", "Zoé"]);
    expect((await env.DB.prepare("SELECT COUNT(*) n FROM comm_activity WHERE ref_id = ?").bind(gh).first()).n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) n FROM comm_identities WHERE address = 'notifications@github.com'").first()).n).toBe(0);
  });
});
