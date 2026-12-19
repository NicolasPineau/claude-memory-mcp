// ------------------------------------------------------------------ réglages du module Communications (table settings, clés comm_*)
export const COMM_DEFAULTS = {
  comm_freq_critique: "30", // minutes entre deux analyses d'une conversation Critique
  comm_freq_important: "120", // minutes, Important
  comm_heure_normal: "08:00", // heure de Paris de l'analyse quotidienne Normal
  comm_delai_reponse_h: "24", // heures avant de signaler une réponse en attente
  comm_retention_jours: "90",
  comm_modele: "claude-haiku-5-5",
  comm_tokens_jour: "300000",
  comm_container_min_jour: "150",
  comm_profil: "",
  comm_alerte_debut: "07:00", // plage des alertes Important et Normal (Critique : jour et nuit)
  comm_alerte_fin: "22:00",
  // V2 : un interrupteur par canal (WhatsApp, Gmail, Téléphone = SMS, appels et notifications) ; canal actif = suivi automatique.
  comm_canal_whatsapp: "1",
  comm_canal_gmail: "1",
  comm_canal_tel: "1",
  // Consigne par défaut, ajoutée à toutes les analyses ; la consigne d'une fiche s'y ajoute.
  comm_consigne_defaut: "Les rendez-vous et leurs changements ; ce qu'on me demande directement ; ce qu'on demande à tout le groupe.",
  // Facturation (décision du 19/12 : coût quasi nul). Budget mensuel de l'API Claude, en dollars ; tarif du modèle en $ par million
  // de tokens, pour un prompt de 100 000 tokens au plus (×5 au-delà, mais aucun appel ne le dépasse). Défauts : Claude Haiku 5.5.
  comm_budget_usd: "3",
  comm_prix_entree: "0.10",
  comm_prix_sortie: "0.50",
  comm_prix_cache_lecture: "0.01",
  comm_prix_cache_ecriture: "0.125",
  comm_api_echecs: "0", // échecs de suite (429, 5xx, délai) : alerte au troisième
  comm_api_suspendue: "0", // 1 après un refus 401/403 de l'API : plus aucun appel jusqu'à réactivation dans /admin
};

const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const RULES = {
  comm_freq_critique: ["int", 15, 1440, "Fréquence Critique (minutes)"],
  comm_freq_important: ["int", 15, 1440, "Fréquence Important (minutes)"],
  comm_heure_normal: ["hhmm", 0, 0, "Heure de l'analyse Normal"],
  comm_delai_reponse_h: ["int", 1, 720, "Délai de réponse (heures)"],
  comm_retention_jours: ["int", 7, 3650, "Rétention (jours)"],
  comm_modele: ["text", 1, 100, "Modèle"],
  comm_tokens_jour: ["int", 0, 10_000_000, "Plafond de tokens par jour"],
  comm_container_min_jour: ["int", 0, 1440, "Plafond de minutes de container par jour"],
  comm_profil: ["text", 0, 2000, "Profil"],
  comm_alerte_debut: ["hhmm", 0, 0, "Début des alertes"],
  comm_alerte_fin: ["hhmm", 0, 0, "Fin des alertes"],
  comm_canal_whatsapp: ["bool", 0, 0, "Canal WhatsApp"],
  comm_canal_gmail: ["bool", 0, 0, "Canal Gmail"],
  comm_canal_tel: ["bool", 0, 0, "Canal Téléphone"],
  comm_consigne_defaut: ["text", 0, 2000, "Consigne par défaut"],
  comm_budget_usd: ["num", 0, 1000, "Budget mensuel de l'API ($)"],
  comm_prix_entree: ["num", 0, 1000, "Tarif entrée ($/M tokens)"],
  comm_prix_sortie: ["num", 0, 1000, "Tarif sortie ($/M tokens)"],
  comm_prix_cache_lecture: ["num", 0, 1000, "Tarif lecture de cache ($/M tokens)"],
  comm_prix_cache_ecriture: ["num", 0, 1000, "Tarif écriture de cache ($/M tokens)"],
  comm_api_suspendue: ["bool", 0, 0, "API suspendue"],
};

export async function commSettings(db) {
  const rows = (await db.prepare("SELECT key, value FROM settings WHERE key LIKE 'comm\\_%' ESCAPE '\\'").all()).results;
  return { ...COMM_DEFAULTS, ...Object.fromEntries(rows.filter((r) => r.key in COMM_DEFAULTS).map((r) => [r.key, r.value])) };
}

// Canal actif ? `sw` : whatsapp, gmail ou tel (voir switchOf dans fiches.js).
export const channelOn = (s, sw) => s["comm_canal_" + sw] !== "0";

export const settingInt = (s, k) => parseInt(s[k], 10) || 0;
export const settingNum = (s, k) => Number(s[k]) || 0;

export const setSetting = (db, k, v) => db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, String(v)).run();

// Valide un objet { clé: valeur } ; renvoie { values } (chaînes) ou { error }.
export function validateCommSettings(b) {
  const values = {};
  for (const [k, v] of Object.entries(b || {})) {
    const r = RULES[k];
    if (!r) return { error: `Réglage inconnu : ${k}.` };
    const [type, min, max, label] = r;
    if (type === "int") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < min || n > max) return { error: `${label} : entier entre ${min} et ${max}.` };
      values[k] = String(n);
    } else if (type === "num") {
      const n = Number(String(v).replace(",", "."));
      if (!Number.isFinite(n) || n < min || n > max) return { error: `${label} : nombre entre ${min} et ${max}.` };
      values[k] = String(n);
    } else if (type === "hhmm") {
      if (!HHMM.test(String(v))) return { error: `${label} : heure HH:MM.` };
      values[k] = String(v);
    } else if (type === "bool") values[k] = v === true || v === "1" || v === 1 || v === "true" ? "1" : "0";
    else {
      const s = String(v ?? "").trim();
      if (s.length < min || s.length > max) return { error: `${label} : ${min} à ${max} caractères.` };
      values[k] = s;
    }
  }
  return { values };
}

export async function saveCommSettings(db, values) {
  const stmts = Object.entries(values).map(([k, v]) =>
    db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, v));
  if (stmts.length) await db.batch(stmts);
}
