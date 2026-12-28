import { attachProbable, probableLine, refuseProbable, resolveCandidate } from "../../comm/probable.js";
import { findProject } from "../../db/memories.js";
import { SWITCH_LABEL } from "../../comm/fiches.js";
import { e164, identityKey } from "../../comm/identity.js";
import { backfillLine } from "../../comm/backfill.js";
import { ficheDetail, listFiches, parseRef, status, updateFiche, volumesSince } from "../../comm/fiche-view.js";
import { SETTINGS_META, commSettings, saveCommSettings, validateCommSettings } from "../../comm/settings.js";
import { budgetState } from "../../comm/claude.js";
import { MODELS, capCost, fmtEur } from "../../comm/money.js";
import { addFicheToGoogle, linkWithGoogle, splitWithGoogle } from "../../google/people.js";
import { decidePair, deleteContacts, historyList, inactiveContacts, inactiveReadyAt, indicators, markKeep, mergeSure, nameContact, namelessContacts, nextDoubtful, undo } from "../../google/cleanup.js";
import { flooders, unsubscribe } from "../../comm/unsubscribe.js";
import { activeWatches, addWatch, stopWatch, watchLine } from "../../comm/watch.js";
import { syncGmail } from "../../comm/gmail.js";
import { collectWhatsApp, setAccount } from "../../comm/collect.js";
import { containerBlocked } from "../../comm/guard.js";
import { syncContacts } from "../../google/people.js";
import { now } from "../../util.js";
import { readOnlyError } from "../placement.js";
import { DE, RO, WR, groupeArg, int, str, strList } from "../tool-helpers.js";

// ------------------------------------------------------------------ outils MCP des fiches, des réglages et du ménage (V2)
// Tout ce que règle /admin › Canaux se règle aussi ici, à la voix (sauf le QR code WhatsApp et les connexions OAuth).
// Réponses courtes : une ligne par fiche, « ok » pour une écriture.
const PRI_MARK = { maximale: "!!!", critique: "!!", important: "!", normal: "", coupe: "coupé" };
const swLabel = (c) => SWITCH_LABEL[c] || c;
const canalArg = str("Canal : whatsapp, gmail ou tel (SMS, appels, notifications)");
const ficheArg = str("Fiche : référence (p12 personne, g5 groupe), numéro, adresse mail ou nom");

// Réglages globaux (canaux, consigne par défaut, budget, carnet Google) : réservés à une clé qui écrit dans tous les
// groupes racines (le compte de Nicolas), pas à une clé limitée à un sous-ensemble.
export const isOwner = (acl) => {
  const roots = (acl.tree.children.get(0) || []).map((g) => g.id);
  return roots.length > 0 && roots.every((id) => acl.canWrite(id));
};
const OWNER_ONLY = "Erreur : réglage global du module, réservé à une clé qui écrit dans tous les groupes.";

const line = (f) => `${f.ref} ${f.name || "(sans nom)"}${f.type === "g" ? " (groupe)" : ""} · ${f.channels.map(swLabel).join(", ") || "-"} · ${f.volume} msg/30 j · ${f.mode}${PRI_MARK[status(f)] ? " " + PRI_MARK[status(f)] : ""}`;

// Trouve une fiche visible : référence, numéro ou adresse (identité), sinon nom. Renvoie { ref } ou { error }.
export async function resolveFiche(db, acl, input) {
  const raw = String(input ?? "").trim();
  if (!raw) return { error: "Erreur : fiche obligatoire." };
  const scope = (col) => acl.sqlIn(col);
  if (parseRef(raw)) return (await ficheDetail(db, raw, { scope, messages: 0 })) ? { ref: raw } : { error: `Erreur : fiche ${raw} introuvable.` };
  const key = e164(raw) || identityKey("gmail", raw);
  if (key) {
    const c = await db.prepare(`SELECT c.id FROM comm_identities i JOIN comm_contacts c ON c.id = i.contact_id WHERE (i.key = ? OR i.address = ?) AND ${scope("c.group_id")} LIMIT 1`).bind(key, raw.toLowerCase()).first();
    return c ? { ref: "p" + c.id } : { error: `Erreur : aucune fiche pour ${raw}.`, unknownKey: key };
  }
  const r = await listFiches(db, { q: raw, scope, limit: 10 });
  const exact = r.fiches.filter((f) => f.name.toLowerCase() === raw.toLowerCase());
  const list = exact.length ? exact : r.fiches;
  if (list.length === 1) return { ref: list[0].ref };
  if (!list.length) return { error: `Erreur : aucune fiche « ${raw} ».` };
  return { error: `Plusieurs fiches, précise la référence :\n${list.slice(0, 10).map(line).join("\n")}` };
}

// Fiche complète, compacte.
function ficheText(f) {
  const out = [`${f.ref} ${f.name}${f.type === "g" ? " (groupe WhatsApp" + (f.members ? ", " + f.members + " membres" : "") + ")" : ""} · suivi ${f.mode} · priorité ${f.priority}${f.freq ? `, vérifiée toutes les ${f.freq} min` : ""}${f.off?.length ? " · coupé : " + f.off.map(swLabel).join(", ") : ""}`];
  if (f.instruction) out.push(`Consigne : ${f.instruction}`);
  out.push(`Projet : ${f.project || "auto"}`);
  if (f.type === "p") {
    out.push(`Google : ${f.google ? f.google.name || "(sans nom)" : "absent du carnet"}${f.memory_name ? " · nom donné : " + f.memory_name : ""}`);
    out.push(`Identités : ${f.identities.map((i) => `${i.channel === "tel" ? "tel" : i.channel} ${i.key || i.address}${i.in_google ? " (Google)" : ""}`).join(" ; ")}`);
    if (f.probables?.length) out.push(`Contact probable : ${f.probables.map(probableLine).join(" ; ")} (comm_follow rattacher, ou pas_lui)`);
  }
  if (f.replies.length) out.push("Réponses attendues :", ...f.replies.map((m) => `#${m.id} « ${m.text.slice(0, 120)} »`));
  if (f.recent.length) out.push("Derniers messages :", ...f.recent.slice(0, 5).map((m) => `#${m.id} ${m.author} : « ${m.text.slice(0, 120)} »`));
  return out.join("\n");
}

export const COMM_FICHES_TOOLS = {
  comm_contacts: {
    description: "Fiches des canaux : une personne (tous ses canaux) ou un groupe WhatsApp. Sans `fiche` : les plus actives sur 30 jours (une ligne : référence, nom, canaux, volume, suivi, !! critique ! important), avec `recherche` et `canal`. Avec `fiche` : la fiche complète (réglages, identités, réponses attendues, derniers messages).",
    annotations: RO,
    inputSchema: { type: "object", properties: { fiche: ficheArg, recherche: str("Nom, numéro ou adresse"), canal: canalArg, limite: int("Nombre (défaut 30)"), depuis_le: int("Rang de départ, pour voir les suivantes") } },
    async run(db, a, { acl }) {
      if (a.fiche) {
        const r = await resolveFiche(db, acl, a.fiche);
        if (r.error) return r.error;
        return ficheText(await ficheDetail(db, r.ref, { scope: (c) => acl.sqlIn(c) }));
      }
      const r = await listFiches(db, { q: a.recherche || "", canal: a.canal || "", scope: (c) => acl.sqlIn(c), limit: Math.min(100, Math.max(1, a.limite || 30)), offset: Math.max(0, a.depuis_le || 0) });
      if (r.error) return "Erreur : " + r.error;
      if (!r.fiches.length) return "Aucune fiche.";
      const rest = r.total - (a.depuis_le || 0) - r.fiches.length;
      const since = await volumesSince(db);
      const ratt = await backfillLine(db);
      return (since ? `Volumes comptés depuis le ${since.slice(0, 16).replace("T", " ")} UTC seulement${ratt ? ` ; ${ratt}` : "."}\n` : ratt ? ratt + "\n" : "") + r.fiches.map(line).join("\n") + (rest > 0 ? `\n+ ${rest} autres (depuis_le: ${(a.depuis_le || 0) + r.fiches.length})` : "");
    },
  },

  comm_follow: {
    description: "Règle une fiche, seulement sur demande de l'utilisateur : `suivi` auto (modéré, par défaut) / toujours / jamais, `priorite` maximale (vérifiée toutes les 5 min, jour et nuit) / critique / important / normal, `frequence` (rythme propre à la fiche), `consigne` (s'ajoute à la consigne par défaut), `projet` (nom, ou « auto » : l'IA choisit), `groupe`, `canaux_coupes`, `nom` (nom donné dans Memory). `lier` : numéro ou adresse d'une autre fiche à rattacher (ajouté au contact Google) ; `rattacher` : contact Google ou fiche (nom, people/…, p12) auquel rattacher cette fiche (ses numéros et adresses sont ajoutés au contact Google) ; `pas_lui` : contact probable à ne plus proposer ; `separer` : numéro ou adresse à détacher (retiré du contact Google) ; `ajouter_google` : crée le contact dans le carnet Google. Un numéro ou une adresse inconnus créent la fiche.",
    annotations: WR,
    inputSchema: { type: "object", required: ["fiche"], properties: {
      fiche: ficheArg, suivi: str("auto, toujours ou jamais"), priorite: str("maximale, critique, important ou normal"), frequence: int("Rythme de vérification en minutes : 5, 15, 30, 45, 60, 120, 240, 480, 1440 (jour), 2880, 4320, 7200, 10080 (semaine), 21600 (2 fois par mois), 43200 (mois) ; 0 : selon la priorité"), consigne: str("Consigne en langage naturel (vide : aucune)"),
      projet: str("Projet Memory (nom) ou « auto »"), groupe: groupeArg(), canaux_coupes: strList("Canaux coupés pour cette fiche : whatsapp, gmail, tel ([] : aucun)"),
      nom: str("Nom donné dans Memory (vide : nom du carnet Google)"), lier: str("Numéro ou adresse à rattacher à la fiche"), separer: str("Numéro ou adresse à détacher dans une nouvelle fiche"),
      ajouter_google: { type: "boolean", description: "Ajouter la fiche au carnet Google" },
      rattacher: str("Contact Google ou fiche (nom, people/…, p12) auquel rattacher cette fiche"), pas_lui: str("Contact probable à ne plus proposer (people/… ou p12)"),
    } },
    async run(db, a, { acl, env }) {
      let r = await resolveFiche(db, acl, a.fiche);
      if (r.error && r.unknownKey && (a.suivi || a.priorite || a.consigne || a.frequence)) {
        // Numéro ou adresse inconnus : nouvelle fiche dans le groupe donné, sinon celui de la clé.
        const gid = a.groupe ? acl.resolve(a.groupe).group?.id : acl.defaultGroupId;
        if (!gid || !acl.canRead(gid)) return a.groupe ? acl.resolve(a.groupe).error : "Erreur : précise `groupe` (voir list_groups).";
        if (!acl.canWrite(gid)) return readOnlyError(acl, gid);
        const channel = r.unknownKey.startsWith("+") ? "tel" : "gmail", ts = now();
        const [c] = await db.batch([
          db.prepare("INSERT INTO comm_contacts(name, group_id, created_at, updated_at) VALUES (?, ?, ?, ?)").bind(r.unknownKey, gid, ts, ts),
          db.prepare("INSERT INTO comm_identities(contact_id, channel, address, key) VALUES (last_insert_rowid(), ?, ?, ?)").bind(channel, r.unknownKey, r.unknownKey),
        ]);
        r = { ref: "p" + c.meta.last_row_id, created: true };
      }
      if (r.error) return r.error;
      const ref = r.ref, scope = (c) => acl.sqlIn(c);
      const f = await ficheDetail(db, ref, { scope, messages: 0 });
      if (!acl.canWrite(f.group_id)) return readOnlyError(acl, f.group_id);
      const b = {};
      if (a.suivi != null) b.mode = a.suivi;
      if (a.priorite != null) b.priorite = a.priorite;
      if (a.frequence != null) b.frequence = a.frequence;
      if (a.consigne != null) b.consigne = a.consigne;
      if (a.canaux_coupes != null) b.canaux_coupes = a.canaux_coupes;
      if (a.nom != null) b.nom = a.nom;
      if (a.groupe) {
        const g = acl.resolve(a.groupe);
        if (g.error) return g.error;
        if (!acl.canWrite(g.group.id)) return readOnlyError(acl, g.group.id);
        b.groupe_id = g.group.id;
      }
      if (a.projet != null) {
        if (String(a.projet).trim().toLowerCase() === "auto" || !String(a.projet).trim()) b.projet_id = null;
        else {
          const p = await findProject(db, a.projet);
          if (!p || !acl.canRead(p.group_id)) return `Erreur : projet « ${a.projet} » introuvable.`;
          // Lier un projet y fait écrire des souvenirs (infos « à ranger ») : le droit d'écriture sur son groupe est requis.
          if (!acl.canWrite(p.group_id)) return readOnlyError(acl, p.group_id);
          b.projet_id = p.id;
        }
      }
      const u = await updateFiche(db, ref, b, { scope });
      if (u.error) return "Erreur : " + u.error;
      const notes = [];
      const identity = async (v) => {
        const key = e164(v) || identityKey("gmail", v);
        return db.prepare(`SELECT i.id, i.contact_id FROM comm_identities i JOIN comm_contacts c ON c.id = i.contact_id WHERE (i.key = ? OR i.address = ?) AND ${scope("c.group_id")} LIMIT 1`).bind(key || "", String(v).trim().toLowerCase()).first();
      };
      if (a.lier) {
        if (f.type !== "p") return "Erreur : on lie une identité à une fiche personne.";
        const i = await identity(a.lier);
        if (!i) return `Erreur : aucune identité ${a.lier}.`;
        const src = await db.prepare("SELECT group_id FROM comm_contacts WHERE id = ?").bind(i.contact_id).first();
        if (!acl.canWrite(src.group_id)) return readOnlyError(acl, src.group_id);
        const l = await linkWithGoogle(db, env, f.id, i.id);
        if (l.error) return "Erreur : " + l.error;
        notes.push("lié" + (l.google ? ` (${l.google})` : ""));
      }
      if (a.separer) {
        const i = await identity(a.separer);
        if (!i || i.contact_id !== f.id) return `Erreur : ${a.separer} n'est pas une identité de ${ref}.`;
        const s = await splitWithGoogle(db, env, i.id);
        if (s.error) return "Erreur : " + s.error;
        notes.push(`séparé dans p${s.contactId}`);
      }
      if (a.ajouter_google) {
        if (f.type !== "p") return "Erreur : seul une fiche personne va dans le carnet Google.";
        try { const g = await addFicheToGoogle(db, env, f.id); notes.push(g.existing ? "déjà dans Google" : "ajouté à Google"); }
        catch (e) { return "Erreur : " + e.message; }
      }
      if (a.pas_lui) {
        if (f.type !== "p") return "Erreur : contact probable d'une fiche personne seulement.";
        const c = await resolveCandidate(db, f.id, a.pas_lui);
        if (c.error) return "Erreur : " + c.error;
        await refuseProbable(db, f.id, c.ref);
        notes.push(`${c.ref} ne sera plus proposé`);
      }
      let final = ref;
      if (a.rattacher) {
        if (f.type !== "p") return "Erreur : on rattache une fiche personne.";
        const c = await resolveCandidate(db, f.id, a.rattacher);
        if (c.error) return "Erreur : " + c.error;
        if (c.type === "fiche") {
          const o = await db.prepare(`SELECT group_id FROM comm_contacts WHERE id = ? AND ${scope("group_id")}`).bind(c.id).first();
          if (!o) return "Erreur : fiche candidate introuvable.";
          if (!acl.canWrite(o.group_id)) return readOnlyError(acl, o.group_id);
        }
        try {
          const x = await attachProbable(db, env, f.id, c);
          if (x.error) return "Erreur : " + x.error;
          final = x.ref;
          notes.push(c.type === "google" ? "rattachée au contact Google (numéros et adresses ajoutés)" : "fusionnée");
        } catch (e) { return "Erreur : " + e.message; }
      }
      return `ok ${final}${r.created ? " (nouvelle fiche)" : ""}${notes.length ? " · " + notes.join(" · ") : ""}`;
    },
  },

  comm_watch: {
    description: "Suivi temporaire d'un expéditeur mail, sur demande (ex. « je viens de commander sur Amazon ») : jusqu'à l'échéance, ses mails sont gardés et analysés même s'ils viennent d'un robot, avec la consigne et le projet donnés. `action` : ajouter (cible : domaine amazon.fr ou adresse ; jours, défaut 15, ou jusqu_au AAAA-MM-JJ ; consigne ; priorite, défaut important ; projet), liste, arreter (id).",
    annotations: WR,
    inputSchema: { type: "object", required: ["action"], properties: {
      action: str("ajouter, liste ou arreter"), cible: str("Domaine (amazon.fr) ou adresse mail"), jours: int("Durée en jours (défaut 15, max 90)"),
      jusqu_au: str("Échéance AAAA-MM-JJ"), consigne: str("Ce qu'il faut signaler (ex. annulation, échec de paiement, retard)"),
      priorite: str("critique, important ou normal"), projet: str("Projet Memory (nom)"), id: int("Suivi à arrêter"),
    } },
    async run(db, a, { acl }) {
      if (a.action === "liste") {
        const l = await activeWatches(db);
        return l.length ? l.map(watchLine).join("\n") : "Aucun suivi temporaire.";
      }
      if (!isOwner(acl)) return OWNER_ONLY;
      if (a.action === "arreter") return (await stopWatch(db, a.id)) ? "ok" : "Erreur : suivi introuvable ou déjà arrêté.";
      if (a.action !== "ajouter") return "Erreur : action ajouter, liste ou arreter.";
      let projet_id = null;
      if (a.projet) {
        const p = await findProject(db, a.projet);
        if (!p || !acl.canRead(p.group_id)) return `Erreur : projet « ${a.projet} » introuvable.`;
        if (!acl.canWrite(p.group_id)) return readOnlyError(acl, p.group_id);
        projet_id = p.id;
      }
      const r = await addWatch(db, { cible: a.cible, consigne: a.consigne || "", priorite: a.priorite || "important", projet_id, jours: a.jours, jusqu_au: a.jusqu_au });
      return r.error ? "Erreur : " + r.error : `ok #${r.id} ${r.target} jusqu'au ${r.until}${r.updated ? " (suivi existant prolongé)" : ""}`;
    },
  },
  comm_settings: {
    description: "Réglages du module Canaux, sur demande : sans `regler`, la liste (clé = valeur, coût du mois en euros). `synchroniser` : whatsapp, gmail ou contacts (synchro immédiate). `regler` : { clé: valeur }, par ex. comm_consigne_defaut (consigne par défaut), comm_canal_whatsapp / comm_canal_gmail / comm_canal_tel (true/false : suivi automatique du canal), comm_budget_eur, comm_modele, fréquences des priorités, plage des alertes.",
    annotations: WR,
    inputSchema: { type: "object", properties: { regler: { type: "object", description: "Réglages à changer { clé: valeur }" }, synchroniser: str("whatsapp, gmail ou contacts") } },
    async run(db, a, { acl, env }) {
      if (a.synchroniser) {
        if (!isOwner(acl)) return OWNER_ONLY;
        const k = String(a.synchroniser).trim().toLowerCase();
        let r;
        if (k === "contacts") r = await syncContacts(db, env, { force: true });
        else if (k === "gmail") { await setAccount(db, "gmail", { retry_after: null }); r = await syncGmail(db, env); }
        else if (k === "whatsapp") r = (await containerBlocked(db)) ? { status: "erreur", error: "plafond de minutes de container atteint aujourd'hui" } : await collectWhatsApp(db, env);
        else return "Erreur : synchroniser whatsapp, gmail ou contacts.";
        if (!["ok", "resynchro"].includes(r.status)) return `Erreur : synchro impossible (${r.error || r.reason || r.status}).`;
        return k === "contacts" ? `ok ${r.contacts ?? 0} contact(s) lu(s)` : `ok ${r.accepted ?? 0} message(s) gardé(s)`;
      }
      if (a.regler && Object.keys(a.regler).length) {
        if (!isOwner(acl)) return OWNER_ONLY;
        const v = validateCommSettings(a.regler);
        if (v.error) return "Erreur : " + v.error;
        await saveCommSettings(db, v.values);
        return `ok ${Object.keys(a.regler).join(", ")}`;
      }
      const s = await commSettings(db), b = await budgetState(db, s), cap = capCost(s);
      const val = (m) => (m.key === "comm_modele" ? MODELS[s[m.key]]?.label || s[m.key] : m.type === "bool" ? (s[m.key] === "1" ? "oui" : "non") : s[m.key] + (m.unit ? " " + m.unit : ""));
      return [`Coût du mois : ${fmtEur(b.spent)} sur ${fmtEur(b.budget)} (fin de mois estimée ${fmtEur(b.estimate)}) ; plafond de tokens : ${fmtEur(cap.jour)}/jour, ${fmtEur(cap.mois)}/mois`,
        ...SETTINGS_META.filter((m) => !m.hidden).map((m) => `${m.key} = ${val(m)}`)].join("\n");
    },
  },

  comm_google_cleanup: {
    description: "Ménage du carnet Google de l'utilisateur, sur demande et une étape à la fois. `action` : indicateurs ; fusionner_surs (doublons sûrs : même numéro ou adresse et même nom) ; doublon_suivant (doublon douteux, côte à côte) ; decider (a, b, decision fusionner / distinct / plus_tard, nom à garder) ; inactifs (sans activité depuis 2 ans) ; supprimer (contacts : corbeille Google) ; garder (contacts « à garder ») ; sans_nom ; nommer (contact, nom) ; historique ; annuler (id). Demande confirmation avant fusionner_surs, decider fusionner et supprimer.",
    annotations: DE,
    inputSchema: { type: "object", required: ["action"], properties: {
      action: str("indicateurs, fusionner_surs, doublon_suivant, decider, inactifs, supprimer, garder, sans_nom, nommer, historique, annuler"),
      a: str("Premier contact (people/…)"), b: str("Second contact (people/…)"), decision: str("fusionner, distinct, plus_tard"), nom: str("Nom à garder ou à donner"),
      contact: str("Contact (people/…)"), contacts: strList("Contacts (people/…)"), id: int("Action de l'historique à annuler"),
    } },
    async run(db, a, { acl, env }) {
      if (!isOwner(acl)) return OWNER_ONLY;
      const keys = (c) => [...c.phones, ...c.emails].map((x) => x.key || x.value).join(", ");
      try {
        switch (a.action) {
          case "indicateurs": {
            const k = await indicators(db);
            return `${k.contacts} contacts · ${k.doublons_surs} doublons sûrs · ${k.doublons_douteux} douteux · ${k.sans_activite === null ? `sans activité : connu à partir du ${(k.inactifs_fiables_le || "?").slice(0, 10)}` : `${k.sans_activite} sans activité depuis 2 ans`} · ${k.sans_nom} sans nom · ${k.a_garder} à garder\nActivité connue seulement par les canaux, depuis le ${(k.activite_connue_depuis || "?").slice(0, 10)}.`;
          }
          case "fusionner_surs": { const r = await mergeSure(db, env); return `ok ${r.merged} fusion(s) (annulables : historique)`; }
          case "doublon_suivant": {
            const d = await nextDoubtful(db);
            if (!d.reste) return "Aucun doublon douteux.";
            return `${d.reste} à examiner. a=${d.a.resource} « ${d.a.name} » ${keys(d.a)}\nb=${d.b.resource} « ${d.b.name} » ${keys(d.b)}\nEn commun : ${d.communs.join(", ") || "le nom"} ; nom proposé : « ${d.proposition} »`;
          }
          case "decider": await decidePair(db, env, String(a.a || ""), String(a.b || ""), a.decision, a.nom); return "ok";
          case "inactifs": {
            const l = await inactiveContacts(db), pret = await inactiveReadyAt(db);
            if (!pret || pret > new Date().toISOString()) return `Pas encore fiable : activité connue seulement par les canaux, liste disponible à partir du ${(pret || "?").slice(0, 10)}.`;
            return l.length ? l.slice(0, 50).map((c) => `${c.resource} ${c.name || "(sans nom)"} ${keys(c)}`).join("\n") + (l.length > 50 ? `\n+ ${l.length - 50} autres` : "") + "\n(activité connue seulement par les canaux suivis)" : "Aucun.";
          }
          case "supprimer": { const r = await deleteContacts(db, env, (a.contacts || []).map(String)); return `ok ${r.deleted} supprimé(s) (corbeille Google, annulable)`; }
          case "garder": return `ok ${await markKeep(db, (a.contacts || []).map(String))}`;
          case "sans_nom": {
            const l = await namelessContacts(db);
            return l.length ? l.map((c) => `${c.resource} ${keys(c)}${c.proposition ? ` → « ${c.proposition} »` : ""}`).join("\n") : "Aucun.";
          }
          case "nommer": await nameContact(db, env, String(a.contact || ""), a.nom); return "ok";
          case "historique": {
            const l = await historyList(db, 20);
            return l.length ? l.map((h) => `#${h.id} ${h.summary}${h.undone_at ? " (annulé)" : ""}`).join("\n") : "Rien.";
          }
          case "annuler": await undo(db, env, Number(a.id)); return "ok";
          default: return "Erreur : action inconnue.";
        }
      } catch (e) {
        return "Erreur : " + e.message;
      }
    },
  },

  comm_unsubscribe: {
    description: "Désinscriptions Gmail (lecture seule), sur demande : sans `expediteur`, les expéditeurs qui inondent la boîte sur 30 jours ; avec `expediteur` (adresse), désinscription en un clic si l'expéditeur le permet, sinon le lien à ouvrir par l'utilisateur.",
    annotations: WR,
    inputSchema: { type: "object", properties: { expediteur: str("Adresse de l'expéditeur") } },
    async run(db, a, { acl }) {
      if (!isOwner(acl)) return OWNER_ONLY;
      if (!a.expediteur) {
        const l = await flooders(db);
        return l.length ? l.map((s) => `${s.address} · ${s.n} mails · ${s.unsubscribed_at ? "désinscrit" : s.moyen === "un_clic" ? "un clic" : s.moyen === "lien" ? "lien" : "pas de lien"}`).join("\n") : "Aucun expéditeur noté.";
      }
      const r = await unsubscribe(db, a.expediteur);
      return r.status === "fait" ? "ok désinscrit" : r.status === "lien" ? `Lien à ouvrir : ${r.lien}` : r.status === "echec" ? `Échec (${r.error}) ; lien : ${r.lien}` : r.status === "aucun" ? "Pas de lien de désinscription." : "Erreur : expéditeur inconnu.";
    },
  },
};
