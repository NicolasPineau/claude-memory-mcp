// ------------------------------------------------------------------ montants en euros, modèles et tarifs
// L'API Claude facture en dollars : tout est affiché en euros (budget, coût du mois, tarifs), converti au taux de la BCE
// (source gratuite sans clé, mise à jour une fois par jour). Sans taux récent, la valeur de repli du réglage
// comm_taux_repli est prise.
export const ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

// Modèles proposés pour l'analyse, avec leur tarif en dollars par million de tokens (prompt de 100 000 tokens au plus :
// au-delà, Haiku 5.5 coûte 5 fois plus ; aucun appel ne dépasse cette taille). Source : page des tarifs de l'API Claude.
export const MODELS = {
  "claude-haiku-5-5": { label: "Claude Haiku 5.5 (conseillé)", entree: 0.10, sortie: 0.50, cache_lecture: 0.01, cache_ecriture: 0.125 },
  "claude-sonnet-5-5": { label: "Claude Sonnet 5.5", entree: 2, sortie: 10, cache_lecture: 0.10, cache_ecriture: 2.50 },
  "claude-opus-5-5": { label: "Claude Opus 5.5", entree: 4, sortie: 20, cache_lecture: 0.20, cache_ecriture: 5 },
  "claude-fable-5-2": { label: "Claude Fable 5.2", entree: 8, sortie: 40, cache_lecture: 0.20, cache_ecriture: 10 },
};

// Réglages de tarif remplis d'après le modèle choisi.
export const tariffSettings = (model) => {
  const m = MODELS[model];
  return m ? { comm_prix_entree: String(m.entree), comm_prix_sortie: String(m.sortie), comm_prix_cache_lecture: String(m.cache_lecture), comm_prix_cache_ecriture: String(m.cache_ecriture) } : {};
};

// Taux : euros pour un dollar. Réglage comm_taux_usd_eur (mis à jour par la BCE) s'il date de moins de 7 jours, sinon repli.
export function usdToEur(s, at = new Date()) {
  const rate = Number(s.comm_taux_usd_eur), date = Date.parse(s.comm_taux_date || "");
  if (rate > 0 && Number.isFinite(date) && at.getTime() - date < 7 * 86400_000) return rate;
  return Number(s.comm_taux_repli) > 0 ? Number(s.comm_taux_repli) : 0.92;
}

export const eur = (usd, s, at) => usd * usdToEur(s, at);
export const fmtEur = (v) => `${(Math.round(v * 100) / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

// Lit le taux EUR/USD du jour dans le fichier de la BCE (« 1 € = x $ ») ; renvoie les euros pour un dollar, ou null.
export function parseEcb(xml) {
  const m = /currency=['"]USD['"]\s+rate=['"]([\d.]+)['"]/.exec(String(xml || ""));
  const t = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(String(xml || ""));
  const r = m ? Number(m[1]) : 0;
  return r > 0 ? { rate: Math.round((1 / r) * 1e6) / 1e6, date: t ? t[1] : null } : null;
}

// Mise à jour du taux, une fois par jour au plus (cron). Ne lève pas d'exception ; un échec garde le taux précédent.
export async function refreshRate(db, s, { at = new Date(), fetchFn = fetch, set } = {}) {
  const day = new Date(at).toISOString().slice(0, 10);
  if ((s.comm_taux_maj || "") >= day) return { status: "attente" };
  await set(db, "comm_taux_maj", day);
  try {
    const res = await fetchFn(ECB_URL, { signal: AbortSignal.timeout(10_000) });
    const p = res.ok ? parseEcb(await res.text()) : null;
    if (!p) return { status: "erreur", error: `BCE : réponse illisible (HTTP ${res.status})` };
    await set(db, "comm_taux_usd_eur", String(p.rate));
    await set(db, "comm_taux_date", new Date(at).toISOString().slice(0, 19) + "Z");
    return { status: "ok", rate: p.rate, date: p.date };
  } catch (e) {
    return { status: "erreur", error: e.message };
  }
}

// Coût du plafond de tokens s'il était entièrement consommé (90 % d'entrée, 10 % de sortie, comme une analyse type),
// en euros par jour et par mois (30 jours), au tarif du modèle choisi.
export function capCost(s, at) {
  const tokens = Number(s.comm_tokens_jour) || 0;
  const usd = (tokens * (0.9 * (Number(s.comm_prix_entree) || 0) + 0.1 * (Number(s.comm_prix_sortie) || 0))) / 1e6;
  const day = eur(usd, s, at);
  return { jour: day, mois: day * 30 };
}
