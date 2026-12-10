// ------------------------------------------------------------------ seuils de consommation
// Deux offres Cloudflare, choisies par la variable QUOTA_PLAN (« free » par défaut, « paid » pour Workers Paid à 5 $/mois).
// - free (limites vérifiées le 23/11/2026) : seuils par défaut à 50 %, car dépasser bloque tout le compte jusqu'à minuit UTC.
// - paid : rien n'est bloqué, le dépassement est facturé. Les quotas inclus sont mensuels (10 M requêtes Workers,
//   25 Md lignes D1 lues, 50 M lignes écrites, 5 Go de stockage D1) : le seuil journalier en est la part d'un jour (÷ 30),
//   pour ne pas payer de supplément. R2 garde les mêmes quotas gratuits quelle que soit l'offre Workers.
// Chaque seuil se règle aussi par une variable d'environnement QUOTA_*, sans redéploiement ; elle l'emporte sur l'offre.
export const METRICS = {
  requests_day: { label: "requêtes Workers", unit: "", period: "day", env: "QUOTA_REQUESTS_DAY", def: 50_000, real: 100_000, paid: 330_000 },
  d1_reads_day: { label: "lignes D1 lues", unit: "", period: "day", env: "QUOTA_D1_READS_DAY", def: 2_500_000, real: 5_000_000, paid: 830_000_000 },
  d1_writes_day: { label: "lignes D1 écrites", unit: "", period: "day", env: "QUOTA_D1_WRITES_DAY", def: 50_000, real: 100_000, paid: 1_650_000 },
  d1_size_mb: { label: "taille de la base D1", unit: " Mo", period: null, env: "QUOTA_D1_SIZE_MB", def: 250, real: 500, paid: 5_000 },
  r2_storage_gb: { label: "stockage R2", unit: " Go", period: null, env: "QUOTA_R2_STORAGE_GB", def: 5, real: 10 },
  r2_class_a_month: { label: "opérations R2 classe A", unit: "", period: "month", env: "QUOTA_R2_CLASS_A_MONTH", def: 500_000, real: 1_000_000 },
  r2_class_b_month: { label: "opérations R2 classe B", unit: "", period: "month", env: "QUOTA_R2_CLASS_B_MONTH", def: 5_000_000, real: 10_000_000 },
};

// Offre déclarée : « paid » si QUOTA_PLAN vaut paid (ou payant), sinon « free ».
export const plan = (env = {}) => (/^(paid|payant)$/i.test(String(env.QUOTA_PLAN || "").trim()) ? "paid" : "free");

// Quota de référence d'une métrique pour l'offre : limite gratuite, ou part journalière de l'inclus payant.
export const reference = (m, p) => (p === "paid" && m.paid ? m.paid : m.real);

export const WARN_RATIO = 0.8;

// Ce qui appartient à Memory dans le compte, pour mesurer sa consommation propre (variables du Worker, voir wrangler.toml) :
// MEMORY_WORKER (nom du Worker, « memory » par défaut), MEMORY_D1_ID (identifiant de la base, sans lui pas de lignes D1 propres),
// MEMORY_R2_BUCKETS (noms des buckets séparés par des virgules).
export function memoryScope(env = {}) {
  return {
    script: String(env.MEMORY_WORKER || "memory").trim(),
    databaseId: String(env.MEMORY_D1_ID || "").trim(),
    buckets: String(env.MEMORY_R2_BUCKETS || "memoire-fichiers,memoire-sauvegardes").split(",").map((b) => b.trim()).filter(Boolean),
  };
}

export function thresholds(env = {}) {
  const out = {}, p = plan(env);
  for (const [k, m] of Object.entries(METRICS)) {
    const v = Number(env[m.env]);
    out[k] = Number.isFinite(v) && v > 0 ? v : p === "paid" && m.paid ? m.paid : m.def;
  }
  return out;
}

// Début de la période en cours (UTC) : « 2026-11-23 » pour un jour, « 2026-11 » pour un mois.
export function periodKey(period, date = new Date()) {
  const iso = date.toISOString();
  return period === "day" ? iso.slice(0, 10) : period === "month" ? iso.slice(0, 7) : "";
}

// Opérations R2 de classe B (lectures). DeleteObject, DeleteBucket et AbortMultipartUpload sont gratuites.
// Toute autre opération, connue ou non, est comptée en classe A, la plus restrictive.
export const R2_CLASS_B = new Set(["HeadBucket", "HeadObject", "GetObject", "UsageSummary", "GetBucketEncryption", "GetBucketLocation", "GetBucketCors", "GetBucketLifecycleConfiguration"]);
export const R2_FREE = new Set(["DeleteObject", "DeleteBucket", "AbortMultipartUpload"]);
