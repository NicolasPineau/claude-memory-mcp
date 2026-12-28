import { MODELS, tariffSettings } from "./money.js";

// ------------------------------------------------------------------ réglages du module Communications (table settings, clés comm_*)
// Rythmes de vérification proposés, en minutes : de 5 min à un mois (43200 = 30 jours, 21600 = deux fois par mois).
export const FREQS = ["5", "15", "30", "45", "60", "120", "240", "480", "1440", "2880", "4320", "7200", "10080", "21600", "43200"];

export const COMM_DEFAULTS = {
  comm_freq_maximale: "5", // minutes entre deux vérifications d'une conversation Maximale (passage rapide, src/comm/fast.js)
  comm_freq_critique: "30", // minutes entre deux analyses d'une conversation Critique
  comm_freq_important: "120", // minutes, Important
  comm_freq_normal: "120", // minutes, Normal
  comm_point_heure: "07:30", // heure de Paris du point du matin (ntfy)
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
  comm_envoi_whatsapp: "1", // envoi par comm_send (brouillon validé par empreinte) ; 0 : lecture seule
  // Consigne par défaut, ajoutée à toutes les analyses ; la consigne d'une fiche s'y ajoute.
  comm_consigne_defaut: "Les rendez-vous et leurs changements ; ce qu'on me demande directement ; ce qu'on demande à tout le groupe.",
  // Facturation (décision du 19/12 : coût quasi nul). Budget mensuel de l'API Claude, en euros (V2 : montants en euros,
  // convertis depuis le dollar). Tarifs du modèle en $ par million de tokens, remplis d'après le modèle choisi (money.js).
  comm_budget_eur: "3",
  comm_prix_entree: "0.10",
  comm_prix_sortie: "0.50",
  comm_prix_cache_lecture: "0.01",
  comm_prix_cache_ecriture: "0.125",
  comm_taux_repli: "0.92", // euros pour un dollar, quand le taux de la BCE n'est pas disponible
  comm_taux_usd_eur: "", // taux de la BCE (mis à jour chaque jour)
  comm_taux_date: "",
  comm_taux_maj: "",
  comm_api_echecs: "0", // échecs de suite (429, 5xx, délai) : alerte au troisième
  comm_api_suspendue: "0", // 1 après un refus 401/403 de l'API : plus aucun appel jusqu'à réactivation dans /admin
};

const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const hours = (step) => Array.from({ length: 24 * 60 / step }, (_, i) => `${String(Math.floor((i * step) / 60)).padStart(2, "0")}:${String((i * step) % 60).padStart(2, "0")}`);

// Réglages modifiables, dans l'ordre d'affichage (tableau de /admin et outil comm_settings) : libellé détaillé, type,
// bornes, choix possibles (liste déroulante), section. Types : int, num, hhmm, bool, text, select.
export const SETTINGS_META = [
  { key: "comm_canal_whatsapp", type: "bool", section: "Canaux", label: "WhatsApp : suivi automatique des conversations privées et des groupes actifs" },
  { key: "comm_canal_gmail", type: "bool", section: "Canaux", label: "Gmail : suivi automatique de l'onglet Principale" },
  { key: "comm_canal_tel", type: "bool", section: "Canaux", label: "Téléphone : SMS, appels manqués et notifications de l'appli Android" },
  { key: "comm_envoi_whatsapp", type: "bool", section: "Canaux", label: "WhatsApp : Claude peut envoyer un message que tu as dicté, validé par ton empreinte" },
  { key: "comm_consigne_defaut", type: "text", min: 0, max: 2000, section: "Analyse", label: "Consigne par défaut, pour toutes les fiches (la consigne d'une fiche s'y ajoute)" },
  { key: "comm_profil", type: "text", min: 0, max: 2000, section: "Analyse", label: "Profil : qui tu es, tes rôles, ce qui compte pour toi (envoyé à l'IA qui trie)" },
  { key: "comm_freq_maximale", type: "int", min: 5, max: 43200, choices: FREQS, unit: "min", section: "Priorités", label: "Maximale (pastille rouge foncé) : vérification toutes les… ; alerte tout de suite, jour et nuit" },
  { key: "comm_freq_critique", type: "int", min: 5, max: 43200, choices: FREQS, unit: "min", section: "Priorités", label: "Critique (pastille rouge) : analyse toutes les… ; alerte tout de suite, jour et nuit" },
  { key: "comm_freq_important", type: "int", min: 5, max: 43200, choices: FREQS, unit: "min", section: "Priorités", label: "Important (pastille violette) : analyse toutes les… ; alertes dans la plage horaire" },
  { key: "comm_freq_normal", type: "int", min: 5, max: 43200, choices: FREQS, unit: "min", section: "Priorités", label: "Normal (pastille bleue) : analyse toutes les… ; alertes dans la plage horaire" },
  { key: "comm_point_heure", type: "hhmm", choices: hours(30), section: "Alertes", label: "Point du matin envoyé à… (heure de Paris)" },
  { key: "comm_alerte_debut", type: "hhmm", choices: hours(30), section: "Alertes", label: "Alertes Important et Normal à partir de…" },
  { key: "comm_alerte_fin", type: "hhmm", choices: hours(30), section: "Alertes", label: "…et jusqu'à" },
  { key: "comm_delai_reponse_h", type: "int", min: 1, max: 720, choices: ["4", "8", "12", "24", "48", "72"], unit: "h", section: "Alertes", label: "Réponse en attente signalée après…" },
  { key: "comm_modele", type: "select", choices: Object.keys(MODELS), section: "Coût", label: "Modèle d'analyse (ses tarifs sont remplis automatiquement)" },
  { key: "comm_budget_eur", type: "num", min: 0, max: 1000, unit: "€", section: "Coût", label: "Budget mensuel de l'API Claude (à 80 % une alerte, à 100 % plus aucune analyse jusqu'au mois suivant)" },
  { key: "comm_tokens_jour", type: "int", min: 0, max: 10_000_000, choices: ["100000", "200000", "300000", "500000", "1000000"], unit: "tokens", section: "Coût", label: "Plafond de tokens par jour (coupure jusqu'à minuit UTC)" },
  { key: "comm_taux_repli", type: "num", min: 0.1, max: 10, unit: "€ pour 1 $", section: "Coût", label: "Taux de conversion de repli, si celui de la BCE n'est pas disponible" },
  { key: "comm_container_min_jour", type: "int", min: 0, max: 1440, choices: ["60", "100", "150", "200", "300"], unit: "min", section: "Limites", label: "Plafond de minutes de container (relais WhatsApp) par jour" },
  { key: "comm_retention_jours", type: "int", min: 7, max: 3650, choices: ["30", "60", "90", "180", "365"], unit: "jours", section: "Limites", label: "Durée de conservation des messages (les infos rangées dans Memory restent)" },
  { key: "comm_prix_entree", type: "num", min: 0, max: 1000, unit: "$/M", section: "Tarifs", label: "Tarif entrée", hidden: true },
  { key: "comm_prix_sortie", type: "num", min: 0, max: 1000, unit: "$/M", section: "Tarifs", label: "Tarif sortie", hidden: true },
  { key: "comm_prix_cache_lecture", type: "num", min: 0, max: 1000, unit: "$/M", section: "Tarifs", label: "Tarif lecture de cache", hidden: true },
  { key: "comm_prix_cache_ecriture", type: "num", min: 0, max: 1000, unit: "$/M", section: "Tarifs", label: "Tarif écriture de cache", hidden: true },
  { key: "comm_api_suspendue", type: "bool", section: "Analyse", label: "Analyse suspendue après un refus de la clé API", hidden: true },
];
const META = Object.fromEntries(SETTINGS_META.map((m) => [m.key, m]));

export async function commSettings(db) {
  const rows = (await db.prepare("SELECT key, value FROM settings WHERE key LIKE 'comm\\_%' ESCAPE '\\'").all()).results;
  const out = { ...COMM_DEFAULTS, ...Object.fromEntries(rows.filter((r) => r.key in COMM_DEFAULTS).map((r) => [r.key, r.value])) };
  // Budget réglé en dollars avant la V2 : repris tel quel en euros (même ordre de grandeur), jusqu'au prochain réglage.
  const old = rows.find((r) => r.key === "comm_budget_usd");
  if (old && !rows.some((r) => r.key === "comm_budget_eur")) out.comm_budget_eur = old.value;
  return out;
}

// Canal actif ? `sw` : whatsapp, gmail ou tel (voir switchOf dans fiches.js).
export const channelOn = (s, sw) => s["comm_canal_" + sw] !== "0";

export const settingInt = (s, k) => parseInt(s[k], 10) || 0;
export const settingNum = (s, k) => Number(s[k]) || 0;

export const setSetting = (db, k, v) => db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, String(v)).run();

// Valide un objet { clé: valeur } ; renvoie { values } (chaînes) ou { error }. Choisir un modèle remplit ses tarifs.
export function validateCommSettings(b) {
  const values = {};
  for (const [k, v] of Object.entries(b || {})) {
    const r = META[k];
    if (!r) return { error: `Réglage inconnu : ${k}.` };
    const { type, min, max } = r, label = r.label.replace(/ \(.*$|….*$/, "");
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
    } else if (type === "bool") values[k] = v === true || v === "1" || v === 1 || v === "true" || v === "oui" ? "1" : "0";
    else if (type === "select") {
      if (!r.choices.includes(String(v))) return { error: `${label} : ${r.choices.join(", ")}.` };
      values[k] = String(v);
      if (k === "comm_modele") Object.assign(values, tariffSettings(values[k]));
    } else {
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
