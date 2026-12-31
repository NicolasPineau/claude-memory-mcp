import { currentCall, endCall, listCalls, settleCall, snoozeCall } from "../../calls/engine.js";
import { QUIET_KINDS, RULE_TYPES, daysLabel, dropWaiting, listQuiet, listRules, quietFields, ruleFields, saveQuiet, saveRule } from "../../calls/store.js";
import { when } from "../../comm/briefing.js";
import { readOnlyError } from "../placement.js";
import { DE, RO, WR, int, str } from "../tool-helpers.js";
import { isOwner } from "./comm-fiches.js";

// ------------------------------------------------------------------ outils MCP des appels « Claude » (src/calls/)
// Règles et plages : réglages globaux, réservés à une clé qui écrit partout. Journal et appel en cours : filtrés par groupe.
const OWNER_ONLY = "Erreur : réglage global des appels, réservé à une clé qui écrit dans tous les groupes.";
const flag = (description) => ({ type: "boolean", description });
const VISIBLE = (acl) => `(ref_kind = 'test' OR ${acl.sqlIn("group_id")})`;

export const ruleLine = (r) => `#${r.id} ${r.name} — ${r.type}` + [
  r.target && ` · cible : ${r.target}`, r.words && ` · mots : ${r.words}`, r.type === "tache_retard" && ` · ${r.level || "niveau le plus critique"}`,
  r.urgent && " · urgentes seulement", ` · ${r.delay_min ? `après ${r.delay_min} min` : "tout de suite"}`, r.override && " · même en silence", !r.active && " · coupée",
].filter(Boolean).join("");
export const quietLine = (q) => `#${q.id} ${q.name} — ` + (q.kind === "horaire" ? `${daysLabel(q.days)} ${q.from_time}–${q.to_time}` : `rendez-vous « ${q.words} », ${q.duration_min} min`) + (q.active ? "" : " · coupée");
export const STATUS_LABEL = { attente: "en attente", differe: "différé (silence)", sonne: "sonne", decroche: "décroché", manque: "manqué", refuse: "refusé", clos: "clos" };

// Actions communes aux règles et aux plages : liste, ajouter, modifier, supprimer.
async function edit(db, a, { acl }, { table, list, line, fields, save, empty, onOff }) {
  const action = String(a.action || "liste").trim().toLowerCase();
  if (action === "liste") {
    if (!isOwner(acl)) return OWNER_ONLY;
    const rows = await list(db);
    return rows.length ? rows.map(line).join("\n") : empty;
  }
  if (!isOwner(acl)) return OWNER_ONLY;
  if (!["ajouter", "modifier", "supprimer"].includes(action)) return "Erreur : action liste, ajouter, modifier ou supprimer.";
  const old = action === "ajouter" ? null : await db.prepare(`SELECT * FROM ${table} WHERE id = ?`).bind(a.id ?? 0).first();
  if (action !== "ajouter" && !old) return `Erreur : #${a.id ?? "?"} introuvable.`;
  if (action === "supprimer") {
    if (onOff) await onOff(db, old.id);
    await db.prepare(`DELETE FROM ${table} WHERE id = ?`).bind(old.id).run();
    return `ok #${old.id} supprimée`;
  }
  const f = await fields(db, a, old);
  if (f.error) return "Erreur : " + f.error;
  const id = await save(db, f.values, old);
  if (old && onOff && !f.values.active) await onOff(db, id);
  return "ok " + line((await list(db)).find((x) => x.id === id));
}
export const RULES = { table: "call_rules", list: listRules, line: ruleLine, fields: ruleFields, save: saveRule, empty: "Aucune règle d'appel.", onOff: dropWaiting };
export const QUIET = { table: "call_quiet", list: listQuiet, line: quietLine, fields: async (db, a, old) => quietFields(a, old), save: (db, v, old) => saveQuiet(db, v, old?.id), empty: "Aucune plage silencieuse." };

const ACTION = str("liste (défaut), ajouter, modifier, supprimer");

export const CALLS_TOOLS = {
  call_rules: {
    description: `Règles qui font appeler l'utilisateur sur son téléphone (« appelle-moi si X m'écrit pour Y »), sur sa demande. \`type\` : alerte (alerte d'un canal qui parle de la cible ; \`urgentes\` : seulement celles qui demandent une action sous 24 h) | sans_reponse (message qui attend une réponse depuis \`delai_min\`) | message (tout message reçu de la cible et/ou contenant \`mots\`) | tache_retard (tâche de \`criticite\` en retard de \`delai_min\`). \`cible\` : personne ou groupe ; virgule = ou. \`outrepasse\` : sonne même pendant une plage silencieuse. Un message WhatsApp déjà lu qui n'attend ni réponse ni action ne fait pas sonner. Une règle ne vaut que pour la suite.`,
    annotations: DE,
    inputSchema: { type: "object", properties: { action: ACTION, id: int("Règle à modifier ou supprimer"), type: str(Object.keys(RULE_TYPES).join(" | ")), cible: str("Personne ou groupe"), mots: str("Mots cherchés, séparés par des virgules"), delai_min: int("Délai en minutes"), urgentes: flag("Type alerte : seulement les urgentes"), criticite: str("Type tache_retard : niveau des tâches (défaut : le plus critique)"), outrepasse: flag("Sonne même en silence"), active: flag("false = coupée"), nom: str("Nom de la règle") } },
    run: (db, a, ctx) => edit(db, a, ctx, RULES),
  },

  call_quiet: {
    description: `Plages où le téléphone ne sonne pas (appels différés à la fin, sauf règles \`outrepasse\`), sur demande. \`type\` : horaire (\`jours\`, \`debut\`, \`fin\`, peut passer minuit) | agenda (pendant les rendez-vous de Memory dont le titre contient \`mots\`, pendant \`duree_min\`).`,
    annotations: DE,
    inputSchema: { type: "object", properties: { action: ACTION, id: int("Plage à modifier ou supprimer"), type: str(Object.keys(QUIET_KINDS).join(" | ")), jours: str("lun, mar… (vide = tous)"), debut: str("HH:MM"), fin: str("HH:MM"), mots: str("Mots du titre du rendez-vous"), duree_min: int("Durée d'un rendez-vous (défaut 120)"), active: flag("false = coupée"), nom: str("Nom") } },
    run: (db, a, ctx) => edit(db, a, ctx, QUIET),
  },

  call_log: {
    description: "Journal des appels passés à l'utilisateur : une ligne par appel (motif, état, heure).",
    annotations: RO,
    inputSchema: { type: "object", properties: { limite: int("Nombre d'appels (défaut 10, max 50)") } },
    async run(db, a, { acl }) {
      const rows = await listCalls(db, VISIBLE(acl), Math.min(50, Math.max(1, a.limite || 10)));
      return rows.length ? rows.map((c) => `#${c.id} ${when(c.rang_at || c.created_at)} · ${STATUS_LABEL[c.status]}${c.rang_at && !c.delivered ? " (non transmis au téléphone)" : ""}${c.lost ? ` (téléphone injoignable : ${c.lost} essai(s) perdu(s))` : ""}${c.closed_reason ? ` : ${c.closed_reason}` : ""} · « ${c.reason} » · ${c.rule_name}`).join("\n") : "Aucun appel.";
    },
  },

  call_close: {
    description: "Conclut l'appel en cours (ou `id`). `action` : regle (« c'est réglé » : ferme aussi l'alerte, la réponse attendue ou la tâche) | reporter (« rappelle-moi dans une heure » : `dans_min`) | terminer (fin de l'appel, le sujet reste ouvert).",
    annotations: WR,
    inputSchema: { type: "object", required: ["action"], properties: { action: str("regle | reporter | terminer"), dans_min: int("Minutes avant le rappel"), id: int("Appel (défaut : celui en cours)") } },
    async run(db, a, { acl }) {
      const c = a.id != null ? (await listCalls(db, `id = ${parseInt(a.id) || 0} AND ${VISIBLE(acl)}`, 1))[0] : await currentCall(db, acl);
      if (!c) return a.id != null ? `Erreur : appel #${a.id} introuvable.` : "Erreur : aucun appel en cours.";
      if (c.group_id && !acl.canWrite(c.group_id)) return readOnlyError(acl, c.group_id);
      const action = String(a.action || "").trim().toLowerCase();
      if (action === "regle") { const e = await settleCall(db, c); return e || `ok #${c.id} réglé`; }
      if (action === "terminer") { await endCall(db, c); return `ok #${c.id}`; }
      if (action !== "reporter") return "Erreur : action regle, reporter ou terminer.";
      const min = Number(a.dans_min);
      if (!Number.isInteger(min) || min < 1 || min > 10080) return "Erreur : dans_min entre 1 et 10080.";
      await snoozeCall(db, c, min);
      return `ok #${c.id} rappel ${when(new Date(Date.now() + min * 60_000).toISOString())}`;
    },
  },
};
