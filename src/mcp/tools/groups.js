import { MAX_DEPTH } from "../../db/groups.js";
import { now } from "../../util.js";
import { RO, WR, groupeArg, str } from "../tool-helpers.js";

export const GROUPS_TOOLS = {
  list_groups: {
    description: "Liste les groupes visibles par ce connecteur, en arbre : chemin, droits (lecture seule ou lecture-écriture), nombre de projets et de souvenirs, groupe par défaut. ",
    annotations: RO,
    inputSchema: { type: "object", properties: {} },
    async run(db, a, { acl }) {
      const groups = acl.tree.ordered().filter((g) => acl.canRead(g.id));
      if (!groups.length) return "Aucun groupe accessible pour ce connecteur.";
      const count = async (table) => new Map((await db.prepare(`SELECT group_id, COUNT(*) n FROM ${table} WHERE ${acl.sqlIn("group_id")} GROUP BY group_id`).all()).results.map((r) => [r.group_id, r.n]));
      const [np, nm] = [await count("projects"), await count("memories")];
      return groups.map((g) => {
        const tags = [acl.canWrite(g.id) ? "lecture-écriture" : "lecture seule", `${np.get(g.id) || 0} projet(s)`, `${nm.get(g.id) || 0} souvenir(s)`];
        if (g.id === acl.defaultGroupId) tags.push("par défaut");
        return `${"  ".repeat(g.depth - 1)}• ${g.path} [${tags.join(" | ")}]` + (g.description ? `\n${"  ".repeat(g.depth)}${g.description}` : "");
      }).join("\n");
    },
  },
  create_group: {
    description: "Crée un groupe ou un sous-groupe (4 niveaux maximum). Sous-groupe : seulement dans un groupe en lecture-écriture, dont il hérite les droits. Groupe racine : cette clé y reçoit la lecture-écriture.",
    annotations: WR,
    // Réservé aux clés habilitées dans /admin (et à la clé maîtresse) : masqué sinon.
    available: (ctx) => !!ctx.auth?.canCreateGroups,
    inputSchema: {
      type: "object",
      properties: { nom: str("Nom du groupe (sans « / » ni « › »)"), parent: groupeArg("Groupe parent : chemin (« Perso/Scoutisme ») ou nom seul s'il est unique ; vide = groupe racine"), description: str("Courte description") },
      required: ["nom"],
    },
    async run(db, a, { acl, auth }) {
      const nom = String(a.nom ?? "").trim();
      if (!nom || /[\/›]/.test(nom)) return "Erreur : nom de groupe invalide (obligatoire, sans « / » ni « › »).";
      let parent = null;
      if (String(a.parent ?? "").trim()) {
        const r = acl.resolve(a.parent);
        if (r.error) return r.error;
        parent = r.group.id;
        if (!acl.canWrite(parent)) return `Erreur : le groupe « ${acl.tree.path(parent)} » est en lecture seule pour ce connecteur.`;
        if (acl.tree.depth(parent) >= MAX_DEPTH) return `Erreur : profondeur maximale de ${MAX_DEPTH} niveaux atteinte sous « ${acl.tree.path(parent)} ».`;
      }
      const ts = now();
      let id;
      try {
        id = (await db.prepare("INSERT INTO groups(parent_id, name, description, created_at, updated_at) VALUES (?,?,?,?,?)").bind(parent, nom, String(a.description ?? ""), ts, ts).run()).meta.last_row_id;
      } catch (e) {
        return `Erreur : un groupe « ${nom} » existe déjà à cet endroit.`;
      }
      // Un groupe racine n'hérite d'aucun droit : la clé qui le crée y reçoit la lecture-écriture.
      if (!parent && !auth.isMaster) await db.prepare("INSERT OR REPLACE INTO api_key_rules(key_id, group_id, access) VALUES (?,?,'rw')").bind(auth.keyId, id).run();
      return `ok #${id} : ${parent ? acl.tree.path(parent) + " › " : ""}${nom}`;
    },
  },
};
