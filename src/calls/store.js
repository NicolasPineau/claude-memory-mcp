import { parisNow } from "../db/tasks.js";
import { now } from "../util.js";

// ------------------------------------------------------------------ appels « Claude » : règles d'appel et plages silencieuses
// Réglages globaux (une seule personne) : modifiables dans /admin › Appels et par les outils MCP call_rules et call_quiet.
export const RULE_TYPES = {
  alerte: "Alerte d'un canal",
  sans_reponse: "Message sans réponse",
  message: "Message reçu",
  tache_retard: "Tâche en retard",
};
export const QUIET_KINDS = { horaire: "Horaire", agenda: "Rendez-vous de l'agenda" };
export const DAYS = ["lun", "mar", "mer", "jeu", "ven", "sam", "dim"];

const TIME = /^([01]?\d|2[0-3])[:hH]([0-5]\d)?$/;
const text = (v, n = 200) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const bool = (v) => v === true || v === 1 || /^(true|1|oui|on)$/i.test(String(v));

// « 9h20 », « 09:20 », « 22h », « 24:00 » → « HH:MM », ou null.
export function parseTime(v) {
  const s = String(v ?? "").trim();
  if (/^24[:hH](00)?$/.test(s)) return "24:00";
  const m = TIME.exec(s);
  return m ? `${m[1].padStart(2, "0")}:${m[2] ?? "00"}` : null;
}

// « lun,mar », « dimanche », « 1,7 » ou vide (tous les jours) → « 17 » (1 = lundi … 7 = dimanche), ou null.
export function parseDays(v) {
  const list = (Array.isArray(v) ? v : String(v ?? "").split(/[\s,;]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  if (!list.length) return "1234567";
  const out = new Set();
  for (const x of list) {
    if (x === "tous") return "1234567";
    if (/^[1-7]+$/.test(x)) { for (const c of x) out.add(c); continue; }
    const i = DAYS.indexOf(x.slice(0, 3));
    if (i < 0) return null;
    out.add(String(i + 1));
  }
  return [...out].sort().join("");
}
export const daysLabel = (d) => (d === "1234567" ? "tous les jours" : [...d].map((c) => DAYS[c - 1]).join(", "));

// Champs d'une règle, à partir de l'existante `r` (modification) ou de rien (création). Renvoie { values } ou { error }.
export async function ruleFields(db, b, r = null) {
  const v = r ? { ...r } : { name: "", type: "", target: "", words: "", level_id: null, urgent: 0, delay_min: 0, override: 0, active: 1 };
  if (b.type != null) v.type = text(b.type).toLowerCase();
  if (!Object.hasOwn(RULE_TYPES, v.type)) return { error: `type invalide (${Object.keys(RULE_TYPES).join(", ")}).` };
  if (b.cible != null) v.target = text(b.cible);
  if (b.mots != null) v.words = text(b.mots);
  if (b.delai_min != null && b.delai_min !== "") {
    const n = Number(b.delai_min);
    if (!Number.isInteger(n) || n < 0 || n > 10080) return { error: "delai_min : nombre de minutes entre 0 et 10080." };
    v.delay_min = n;
  }
  if (b.criticite != null) {
    const c = text(b.criticite);
    const l = c ? await db.prepare("SELECT id FROM task_levels WHERE name = ? COLLATE NOCASE").bind(c).first() : null;
    if (c && v.type !== "tache_retard") return { error: "criticite ne vaut que pour tache_retard ; pour les alertes importantes seulement : urgentes." };
    if (c && !l) return { error: `criticité « ${c} » inconnue.` };
    v.level_id = l?.id ?? null;
  }
  if (b.urgentes != null) {
    if (bool(b.urgentes) && v.type !== "alerte") return { error: "urgentes ne vaut que pour le type alerte." };
    v.urgent = bool(b.urgentes) ? 1 : 0;
  }
  if (v.type !== "tache_retard") v.level_id = null;
  if (v.type !== "alerte") v.urgent = 0;
  if (b.outrepasse != null) v.override = bool(b.outrepasse) ? 1 : 0;
  if (b.active != null) v.active = bool(b.active) ? 1 : 0;
  if ((v.type === "sans_reponse" || v.type === "message") && !v.target && !v.words) return { error: "il faut une cible (personne ou groupe) ou des mots." };
  if (b.nom != null) v.name = text(b.nom, 80);
  if (!v.name) v.name = [RULE_TYPES[v.type], v.target, v.words].filter(Boolean).join(" · ").slice(0, 80);
  return { values: v };
}

// Une règle ne regarde que ce qui arrive après `since` : la créer, la réactiver ou changer ce qu'elle surveille ne fait
// jamais sonner pour tout le passé.
export async function saveRule(db, v, old = null) {
  const ts = now();
  if (!old) {
    const r = await db.prepare("INSERT INTO call_rules(name, type, target, words, level_id, urgent, delay_min, override, active, since, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind(v.name, v.type, v.target, v.words, v.level_id, v.urgent, v.delay_min, v.override, v.active, ts, ts, ts).run();
    return r.meta.last_row_id;
  }
  const rearm = (v.active && !old.active) || ["type", "target", "words", "level_id", "urgent"].some((k) => v[k] !== old[k]);
  await db.prepare("UPDATE call_rules SET name=?, type=?, target=?, words=?, level_id=?, urgent=?, delay_min=?, override=?, active=?, since=?, updated_at=? WHERE id=?")
    .bind(v.name, v.type, v.target, v.words, v.level_id, v.urgent, v.delay_min, v.override, v.active, rearm ? ts : old.since, ts, old.id).run();
  return old.id;
}

// Supprimer ou couper une règle retire aussi ses appels pas encore passés.
export const dropWaiting = (db, ruleId) =>
  db.prepare("UPDATE calls SET status = 'clos', next_at = NULL, closed_at = ?, closed_reason = 'règle retirée' WHERE rule_id = ? AND closed_at IS NULL AND (status IN ('attente', 'differe') OR next_at IS NOT NULL)").bind(now(), ruleId).run();

export function quietFields(b, r = null) {
  const v = r ? { ...r } : { name: "", kind: "horaire", days: "1234567", from_time: "", to_time: "", words: "", duration_min: 120, active: 1 };
  if (b.type != null) v.kind = text(b.type).toLowerCase();
  if (!Object.hasOwn(QUIET_KINDS, v.kind)) return { error: `type invalide (${Object.keys(QUIET_KINDS).join(", ")}).` };
  if (b.jours != null) {
    v.days = parseDays(b.jours);
    if (!v.days) return { error: "jours invalides (lun, mar, mer, jeu, ven, sam, dim, ou vide = tous)." };
  }
  if (v.kind === "horaire") {
    for (const [k, col] of [["debut", "from_time"], ["fin", "to_time"]]) if (b[k] != null) v[col] = parseTime(b[k]) ?? "";
    if (!v.from_time || !v.to_time || v.from_time === "24:00") return { error: "debut et fin obligatoires (HH:MM)." };
    if (v.from_time === v.to_time) return { error: "debut et fin identiques." };
  } else {
    if (b.mots != null) v.words = text(b.mots);
    if (!v.words) return { error: "mots obligatoires : ceux du titre des rendez-vous (ex. « cours »)." };
    if (b.duree_min != null && b.duree_min !== "") {
      const n = Number(b.duree_min);
      if (!Number.isInteger(n) || n < 5 || n > 1440) return { error: "duree_min : entre 5 et 1440 minutes." };
      v.duration_min = n;
    }
  }
  if (b.active != null) v.active = bool(b.active) ? 1 : 0;
  if (b.nom != null) v.name = text(b.nom, 80);
  if (!v.name) v.name = v.kind === "horaire" ? `${v.from_time}–${v.to_time}` : v.words;
  return { values: v };
}

export async function saveQuiet(db, v, id = null) {
  const ts = now(), cols = [v.name, v.kind, v.days, v.from_time, v.to_time, v.words, v.duration_min, v.active];
  if (id) {
    await db.prepare("UPDATE call_quiet SET name=?, kind=?, days=?, from_time=?, to_time=?, words=?, duration_min=?, active=?, updated_at=? WHERE id=?").bind(...cols, ts, id).run();
    return id;
  }
  return (await db.prepare("INSERT INTO call_quiet(name, kind, days, from_time, to_time, words, duration_min, active, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").bind(...cols, ts, ts).run()).meta.last_row_id;
}

export const listRules = async (db) =>
  (await db.prepare("SELECT r.*, l.name AS level FROM call_rules r LEFT JOIN task_levels l ON l.id = r.level_id ORDER BY r.id").all()).results;
export const listQuiet = async (db) => (await db.prepare("SELECT * FROM call_quiet ORDER BY id").all()).results;

// ------------------------------------------------------------------ comparaison de textes
// Mots en minuscules, sans accents ni pluriel : « Déguisements » = « déguisement », mais « Marc » ≠ « Marcel ».
export const words = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/[sx]$/, "") : w));

// `wanted` : choix séparés par des virgules ; un choix convient si tous ses mots sont dans le texte. Vide = tout convient.
export function matches(wanted, ...texts) {
  const alts = String(wanted ?? "").split(",").map(words).filter((a) => a.length);
  if (!alts.length) return !String(wanted ?? "").trim();
  const have = new Set(texts.flatMap(words));
  return alts.some((a) => a.every((w) => have.has(w)));
}

// ------------------------------------------------------------------ plage silencieuse en cours (heure de Paris), ou null
const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const isoDay = (date) => String(new Date(date + "T12:00:00Z").getUTCDay() || 7);
const dayBefore = (date) => new Date(Date.parse(date + "T12:00:00Z") - 86400_000).toISOString().slice(0, 10);

export async function quietNow(db, at = new Date()) {
  const list = (await listQuiet(db)).filter((q) => q.active);
  if (!list.length) return null;
  const p = parisNow(at), prev = dayBefore(p.date), m = minutes(p.time);
  for (const q of list.filter((x) => x.kind === "horaire")) {
    const a = minutes(q.from_time), b = minutes(q.to_time);
    // Une plage qui passe minuit appartient au jour où elle commence.
    if (a < b ? m >= a && m < b && q.days.includes(isoDay(p.date)) : (m >= a && q.days.includes(isoDay(p.date))) || (m < b && q.days.includes(isoDay(prev)))) return q;
  }
  const agenda = list.filter((x) => x.kind === "agenda");
  if (!agenda.length) return null;
  const rdv = (await db.prepare(`SELECT m.title, t.due_date, t.due_time FROM tasks t JOIN memories m ON m.id = t.memory_id JOIN task_types ty ON ty.id = t.type_id
    WHERE ty.sync = 'google' AND t.status IN ('a_faire', 'silencieux') AND t.due_date IN (?, ?) AND t.due_time IS NOT NULL`).bind(p.date, prev).all()).results;
  for (const q of agenda) for (const r of rdv) {
    const since = m - minutes(r.due_time) + (r.due_date === prev ? 1440 : 0);
    if (since >= 0 && since < q.duration_min && q.days.includes(isoDay(r.due_date)) && matches(q.words, r.title)) return q;
  }
  return null;
}

