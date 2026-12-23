import { createProject, findProject, moveProject, parentError, reindexProject, setParent, summary } from "../../db/memories.js";
import { reminders } from "../../db/tasks.js";
import { channelsLine } from "../../comm/briefing.js";
import { currentCallLine } from "../../calls/engine.js";
import { readOnlyError } from "../placement.js";
import { RO, WR, groupeArg, int, str } from "../tool-helpers.js";
import { day, now } from "../../util.js";

export const PROJECTS_TOOLS = {
  list_projects: {
    description: "Liste les projets (nom, statut, description, nombre de souvenirs, dernière activité). Avec `noms_seulement: true`, renvoie seulement les noms des projets actifs, rangés par groupe, des tags et les rappels de tâches (réponse très courte, à utiliser en début de conversation). `groupe` limite à un groupe et ses sous-groupes.",
    annotations: RO,
    inputSchema: { type: "object", properties: { noms_seulement: { type: "boolean", description: "Ne renvoyer que les noms des projets et des tags" }, inclure_archives: { type: "boolean", description: "Inclure les projets archivés" }, groupe: groupeArg("Limiter à ce groupe et ses sous-groupes") } },
    async run(db, a, { acl, auth, env }) {
      let scope = acl.readable;
      if (a.groupe) {
        const g = acl.resolve(a.groupe);
        if (g.error) return g.error;
        scope = acl.readableSubtree(g.group.id);
      }
      const inScope = acl.sqlIn("group_id", scope);
      if (a.noms_seulement) {
        const ps = (await db.prepare(`SELECT id, name, group_id, parent_id FROM projects WHERE status != 'archive' AND ${inScope} ORDER BY updated_at DESC`).all()).results;
        const ts = (await db.prepare(`SELECT t.name FROM tags t JOIN memory_tags mt ON mt.tag_id = t.id JOIN memories m ON m.id = mt.memory_id WHERE ${acl.sqlIn("m.group_id", scope)} GROUP BY t.id ORDER BY COUNT(*) DESC, t.name`).all()).results;
        // Sous-projets entre parenthèses après leur parent : « Parent (Sous-projet 1, Sous-projet 2) ».
        const kids = new Map(), shown = new Set(ps.map((p) => p.id));
        for (const p of ps) if (p.parent_id && shown.has(p.parent_id)) kids.set(p.parent_id, [...(kids.get(p.parent_id) || []), p.name]);
        const byGroup = new Map();
        for (const p of ps) {
          if (p.parent_id && shown.has(p.parent_id)) continue;
          if (!byGroup.has(p.group_id)) byGroup.set(p.group_id, []);
          byGroup.get(p.group_id).push(p.name + (kids.has(p.id) ? ` (${kids.get(p.id).join(", ")})` : ""));
        }
        const lines = acl.tree.ordered().filter((g) => byGroup.has(g.id)).map((g) => `${acl.label(g.id)} : ${byGroup.get(g.id).join(", ")}`);
        const rap = auth?.showReminders === false ? "" : await reminders(db, acl, scope);
        const canaux = auth?.showReminders === false ? "" : await channelsLine(db, acl, scope, env);
        const appel = auth?.showReminders === false ? "" : await currentCallLine(db, acl, scope);
        return (appel ? appel + "\n" : "") + (rap ? rap + "\n" : "") + (canaux ? canaux + "\n" : "") + (lines.length ? lines.join("\n") : "Projets : (aucun)") + `\nTags : ${ts.length ? ts.map((r) => r.name).join(", ") : "(aucun)"}`;
      }
      let sql = `SELECT p.*, pp.name AS parent, COUNT(m.id) AS n FROM projects p LEFT JOIN projects pp ON pp.id = p.parent_id LEFT JOIN memories m ON m.project_id = p.id WHERE ${acl.sqlIn("p.group_id", scope)} `;
      if (!a.inclure_archives) sql += "AND p.status != 'archive' ";
      sql += "GROUP BY p.id ORDER BY p.updated_at DESC";
      const rows = (await db.prepare(sql).all()).results;
      if (!rows.length) return "Aucun projet pour l'instant.";
      return rows.map((r) => `• ${r.parent ? r.parent + " › " : ""}${r.name} [${r.status}] — ${acl.label(r.group_id)} — ${r.n} souvenir(s), activité ${day(r.updated_at)}` + (r.description ? `\n  ${r.description}` : "")).join("\n");
    },
  },

  set_project: {
    description: "Crée ou met à jour un projet. `description` = résumé vivant du projet (objectif, état, prochaines étapes) : garde-le à jour, c'est ce qui est lu en premier. `statut` : actif | en pause | termine | archive. `groupe` est obligatoire à la création (sauf pour un sous-projet) ; sur un projet existant, un autre `groupe` le déplace avec ses sous-projets, souvenirs et fichiers. `parent` : en fait un sous-projet de ce projet (un seul niveau, même groupe que le parent) ; `parent: \"\"` le détache.",
    annotations: WR,
    inputSchema: { type: "object", required: ["nom"], properties: { nom: str("Nom du projet"), description: str("Résumé"), statut: str("Statut"), nouveau_nom: str("Renommer"), groupe: groupeArg("Groupe du projet : obligatoire à la création, sinon le déplace"), parent: str("Projet parent (pour un sous-projet) ; \"\" pour le détacher") } },
    async run(db, a, { acl }) {
      const nom = String(a.nom || "").trim();
      if (!nom) return "Erreur : nom obligatoire.";
      let target = null;
      if (a.groupe) {
        const g = acl.resolve(a.groupe);
        if (g.error) return g.error;
        target = g.group.id;
      }
      // Projet parent : `undefined` = inchangé, `null` = détacher.
      let parent;
      if (a.parent != null) {
        const pn = String(a.parent).trim();
        parent = null;
        if (pn) {
          parent = await findProject(db, pn);
          if (!parent || !acl.canRead(parent.group_id)) return `Erreur : projet parent « ${pn} » introuvable.`;
          if (target && target !== parent.group_id) return `Erreur : un sous-projet est dans le groupe de son parent (${acl.tree.path(parent.group_id)}).`;
          if (!acl.canWrite(parent.group_id)) return readOnlyError(acl, parent.group_id);
        }
      }
      let r = await findProject(db, nom);
      if (r && !acl.canRead(r.group_id)) return `Erreur : le nom de projet « ${nom} » n'est pas disponible.`;
      let moved = false;
      if (!r) {
        if (parent?.parent_id) return `Erreur : « ${parent.name} » est déjà un sous-projet : un seul niveau de sous-projets.`;
        target = target || parent?.group_id;
        if (!target) return `Erreur : précise le groupe du nouveau projet « ${nom} » (\`groupe\`, voir list_groups).`;
        if (!acl.canWrite(target)) return readOnlyError(acl, target);
        r = await db.prepare("SELECT * FROM projects WHERE id = ?").bind(await createProject(db, nom, target)).first();
        if (parent) await setParent(db, r, parent);
      } else {
        if (!acl.canWrite(r.group_id)) return readOnlyError(acl, r.group_id);
        if (parent) {
          const e = await parentError(db, r, parent);
          if (e) return `Erreur : ${e}`;
          moved = parent.group_id !== r.group_id;
          await setParent(db, r, parent);
          target = parent.group_id;
        } else if (target && target !== r.group_id) {
          if (r.parent_id && parent === undefined) {
            const pp = await db.prepare("SELECT name FROM projects WHERE id = ?").bind(r.parent_id).first();
            return `Erreur : « ${r.name} » est un sous-projet de « ${pp.name} » et suit son groupe. Déplace « ${pp.name} », ou détache d'abord le sous-projet (\`parent: ""\`).`;
          }
          if (!acl.canWrite(target)) return readOnlyError(acl, target);
          if (parent === null) await setParent(db, r, null);
          await moveProject(db, r.id, target);
          moved = true;
        } else if (parent === null && r.parent_id) await setParent(db, r, null);
      }
      try {
        await db.prepare("UPDATE projects SET name=?, description=?, status=?, updated_at=? WHERE id=?")
          .bind(String(a.nouveau_nom || r.name).trim(), a.description != null ? a.description : r.description, a.statut || r.status, now(), r.id).run();
      } catch (e) {
        return `Erreur : le nom de projet « ${a.nouveau_nom} » n'est pas disponible.`;
      }
      if (a.nouveau_nom) await reindexProject(db, r.id);
      const pp = await db.prepare("SELECT p.name FROM projects c JOIN projects p ON p.id = c.parent_id WHERE c.id = ?").bind(r.id).first();
      return `Projet « ${a.nouveau_nom || r.name} » enregistré (groupe ${acl.tree.path(target || r.group_id)}${pp ? `, sous-projet de « ${pp.name} »` : ""}).` + (moved ? " Projet déplacé avec ses souvenirs et ses fichiers." : "");
    },
  },

  project_context: {
    description: "Charge tout le contexte d'un projet : description, sous-projets, tags fréquents, fichiers et derniers souvenirs (ceux des sous-projets compris). À appeler quand l'utilisateur reprend un projet.",
    annotations: RO,
    inputSchema: { type: "object", required: ["nom"], properties: { nom: str("Nom du projet"), nb_souvenirs: int("Nombre de souvenirs (défaut 15)") } },
    async run(db, a, { acl }) {
      const nom = String(a.nom || "").trim();
      const p = await db.prepare("SELECT * FROM projects WHERE name = ? COLLATE NOCASE AND " + acl.sqlIn("group_id")).bind(nom).first();
      if (!p) {
        const like = (await db.prepare("SELECT name FROM projects WHERE name LIKE ? AND " + acl.sqlIn("group_id") + " LIMIT 5").bind(`%${nom}%`).all()).results;
        return `Projet « ${nom} » introuvable.` + (like.length ? " Projets proches : " + like.map((r) => r.name).join(", ") : "");
      }
      const n = Math.max(1, Math.min(parseInt(a.nb_souvenirs ?? 15), 50));
      // Le projet et ses sous-projets (même groupe, donc mêmes droits).
      const ids = "(SELECT id FROM projects WHERE id = ?1 OR parent_id = ?1)";
      const subs = (await db.prepare("SELECT c.name, c.status, (SELECT COUNT(*) FROM memories WHERE project_id = c.id) n FROM projects c WHERE c.parent_id = ? ORDER BY c.status = 'archive', c.updated_at DESC").bind(p.id).all()).results;
      const parent = p.parent_id ? await db.prepare("SELECT name FROM projects WHERE id = ?").bind(p.parent_id).first() : null;
      const mems = (await db.prepare(`SELECT m.*, pr.name AS project FROM memories m JOIN projects pr ON pr.id = m.project_id WHERE m.project_id IN ${ids} ORDER BY m.updated_at DESC LIMIT ?2`).bind(p.id, n).all()).results;
      const tags = (await db.prepare(`SELECT t.name, COUNT(*) n FROM tags t JOIN memory_tags mt ON mt.tag_id=t.id JOIN memories m ON m.id = mt.memory_id WHERE m.project_id IN ${ids} GROUP BY t.id ORDER BY n DESC LIMIT 15`).bind(p.id).all()).results;
      const files = (await db.prepare(`SELECT f.id, f.filename, f.size, f.description FROM files f LEFT JOIN memories m ON m.id = f.memory_id WHERE (f.project_id IN ${ids} OR m.project_id IN ${ids}) AND ` + acl.sqlIn("f.group_id") + " ORDER BY f.created_at DESC").bind(p.id).all()).results;
      const out = [`# Projet : ${p.name}  [${p.status}]`, `Groupe : ${acl.label(p.group_id)}`];
      if (parent) out.push(`Sous-projet de : ${parent.name}`);
      out.push(`Créé ${day(p.created_at)}, dernière activité ${day(p.updated_at)}`, "", p.description || "(pas encore de description — pense à `set_project`)");
      if (subs.length) out.push("", "Sous-projets : " + subs.map((s) => `${s.name} [${s.status}, ${s.n}]`).join(", "));
      if (tags.length) out.push("", "Tags : " + tags.map((t) => `${t.name} (${t.n})`).join(", "));
      if (files.length) out.push("", "Fichiers :", ...files.map((f) => `- ${f.filename} (${f.size} o) id=${f.id} ${f.description}`));
      out.push("", `Derniers souvenirs (${mems.length}) :`, "");
      if (!mems.length) out.push("(aucun)");
      for (const m of mems) out.push(await summary(db, m, 400));
      return out.join("\n");
    },
  },

  list_tags: {
    description: "Liste les tags avec leur nombre d'utilisations (dans les groupes visibles par ce connecteur).",
    annotations: RO,
    inputSchema: { type: "object", properties: {} },
    async run(db, a, { acl }) {
      const rows = (await db.prepare("SELECT t.name, COUNT(*) n FROM tags t JOIN memory_tags mt ON mt.tag_id = t.id JOIN memories m ON m.id = mt.memory_id WHERE " + acl.sqlIn("m.group_id") + " GROUP BY t.id ORDER BY n DESC, t.name").all()).results;
      return rows.length ? rows.map((r) => `${r.name} (${r.n})`).join(", ") : "Aucun tag.";
    },
  },
};
