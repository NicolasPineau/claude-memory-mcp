import { now } from "../util.js";

// ------------------------------------------------------------------ types de souvenir (administrables dans /admin)
// « tache » est lié aux tâches (table tasks) : il ne peut être ni renommé ni supprimé.
export const TASK_KIND = "tache";
export const DEFAULT_KINDS = [
  ["note", "Note libre"],
  ["decision", "Décision prise"],
  ["fait", "Fait à retenir"],
  ["idee", "Idée"],
  ["resume", "Résumé de session"],
  [TASK_KIND, "Tâche ou rappel (préfère add_task)"],
  ["evenement", "Événement passé ou à venir"],
];

// Nom d'un type : court, sans espace ni « / » (il sert d'identifiant dans les URL de /admin).
export const KIND_NAME = /^[\p{L}\p{N}_-]{1,30}$/u;

export async function listKinds(db) {
  return (await db.prepare("SELECT name, description, position FROM memory_kinds ORDER BY position, name").all()).results;
}

// Ajoute les types par défaut et ceux déjà utilisés par des souvenirs (migration).
export async function seedKinds(db) {
  const ts = now();
  await db.batch(DEFAULT_KINDS.map(([name, description], i) =>
    db.prepare("INSERT OR IGNORE INTO memory_kinds(name, description, position, created_at, updated_at) VALUES (?,?,?,?,?)").bind(name, description, i + 1, ts, ts)));
  await db.prepare("INSERT OR IGNORE INTO memory_kinds(name, description, position, created_at, updated_at) SELECT DISTINCT kind, '', 100, ?1, ?1 FROM memories WHERE kind <> ''").bind(ts).run();
}

// Type valide (insensible à la casse) ; `undefined`/vide = `fallback`. Renvoie { name } ou { error }.
export async function resolveKind(db, input, fallback = "note") {
  const raw = input == null ? "" : String(input).trim();
  if (!raw) return { name: fallback };
  const r = await db.prepare("SELECT name FROM memory_kinds WHERE name = ? COLLATE NOCASE").bind(raw).first();
  if (r) return { name: r.name };
  return { error: `Erreur : type « ${raw} » inconnu. Types : ${(await listKinds(db)).map((k) => k.name).join(" | ")}.` };
}

// Liste ajoutée aux descriptions des outils (types administrables).
export async function kindVocabulary(db) {
  const ks = await listKinds(db);
  return ` Types : ${ks.map((k) => k.name + (k.description ? ` (${k.description})` : "")).join(" | ")}.`;
}
