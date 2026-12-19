import { settingNum } from "./settings.js";
import { utcDay } from "./usage.js";

// ------------------------------------------------------------------ appel à l'API Claude, coût et budget
// Facturation (décision du 19/12) : budget mensuel en dollars, calculé sur le champ `usage` de chaque réponse et le tarif
// du modèle (réglages comm_prix_*) ; plafond journalier de tokens ; aucun prompt au-delà de 100 000 tokens (tarif ×5 au-delà).
export const API_URL = "https://api.anthropic.com/v1/messages";
export const API_VERSION = "2026-10-21";
export const MAX_PROMPT_TOKENS = 100_000;
export const TIMEOUT_MS = 30_000;

// Estimation prudente (≈ 3 caractères par token en français, plus large que la réalité) : sert seulement à découper.
export const estimateTokens = (text) => Math.ceil(String(text ?? "").length / 3);

// Coût d'une réponse en micro-dollars : tarif en $ par million de tokens × tokens = µ$.
export function costMicroUsd(usage = {}, s) {
  const input = usage.input_tokens || 0, output = usage.output_tokens || 0;
  const read = usage.cache_read_input_tokens || 0, write = usage.cache_creation_input_tokens || 0;
  const mult = input + read + write > MAX_PROMPT_TOKENS ? 5 : 1;
  return Math.ceil(mult * (input * settingNum(s, "comm_prix_entree") + output * settingNum(s, "comm_prix_sortie")
    + read * settingNum(s, "comm_prix_cache_lecture") + write * settingNum(s, "comm_prix_cache_ecriture")));
}

export const tokensOf = (usage = {}) => (usage.input_tokens || 0) + (usage.output_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);

const monthOf = (at) => utcDay(at).slice(0, 7);
const daysIn = (month) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).getUTCDate();

// Coût du mois en cours (UTC), budget, et estimation de fin de mois (rythme moyen des jours écoulés).
export async function budgetState(db, s, at = new Date()) {
  const month = monthOf(at);
  const r = await db.prepare("SELECT COALESCE(SUM(value), 0) AS v FROM comm_usage WHERE metric = 'cost_microusd' AND day LIKE ?").bind(month + "-%").first();
  const spent = r.v / 1e6, budget = settingNum(s, "comm_budget_usd"), day = new Date(at).getUTCDate();
  return { month, spent, budget, ratio: budget > 0 ? spent / budget : spent > 0 ? Infinity : 0, estimate: (spent / day) * daysIn(month) };
}

// Appel autorisé ? Renvoie null, ou la raison du refus (« budget », « tokens », « suspendue », « cle »).
export async function apiBlocked(db, env, s, at = new Date()) {
  if (!env.ANTHROPIC_API_KEY) return "cle";
  if (s.comm_api_suspendue === "1") return "suspendue";
  if ((await budgetState(db, s, at)).ratio >= 1) return "budget";
  const t = await db.prepare("SELECT COALESCE(SUM(value), 0) AS v FROM comm_usage WHERE day = ? AND metric IN ('tokens_in', 'tokens_out')").bind(utcDay(at)).first();
  if (t.v >= settingNum(s, "comm_tokens_jour")) return "tokens";
  return null;
}

// Un appel. `system` : tableau de blocs texte (les blocs `cache: true` portent un point de cache).
// Renvoie { kind: ok | max_tokens | refusal | invalid | retry | auth | too_big, data, usage, status, error }.
export async function callClaude({ env, model, system, user, schema, maxTokens = 1024, fetchFn = fetch, maxPromptTokens = MAX_PROMPT_TOKENS }) {
  const prompt = system.map((b) => b.text).join("\n") + user;
  if (estimateTokens(prompt) > maxPromptTokens) return { kind: "too_big", error: "prompt trop long" };
  const body = {
    model, max_tokens: maxTokens,
    system: system.map((b) => ({ type: "text", text: b.text, ...(b.cache ? { cache_control: { type: "ephemeral" } } : {}) })),
    messages: [{ role: "user", content: user }],
    output_config: { format: { type: "json_schema", schema } },
  };
  let res;
  try {
    res = await fetchFn(API_URL, {
      method: "POST",
      headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": API_VERSION, "content-type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    return { kind: "retry", error: `API injoignable (${e.name === "TimeoutError" ? "délai de 30 s dépassé" : e.message})` };
  }
  const j = await res.json().catch(() => ({}));
  if (res.status === 401 || res.status === 403) return { kind: "auth", status: res.status, error: j.error?.message || `HTTP ${res.status}` };
  if (res.status === 429 || res.status >= 500) return { kind: "retry", status: res.status, error: j.error?.message || `HTTP ${res.status}` };
  if (!res.ok) return { kind: "invalid", status: res.status, usage: j.usage, error: j.error?.message || `HTTP ${res.status}` };
  const usage = j.usage || {};
  if (j.stop_reason === "max_tokens") return { kind: "max_tokens", usage };
  if (j.stop_reason === "refusal") return { kind: "refusal", usage, error: "refus du modèle" };
  const text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  try { return { kind: "ok", data: JSON.parse(text), usage }; }
  catch { return { kind: "invalid", usage, error: "JSON non conforme" }; }
}
