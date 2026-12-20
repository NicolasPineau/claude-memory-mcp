import { bodyText, googleAccess, header, parseFrom } from "./gmail.js";
import { batchGet } from "./backfill.js";

// ------------------------------------------------------------------ recherche directe dans Gmail (lecture seule)
// Requête dans la syntaxe de la barre de recherche Gmail, sur toute la boîte (pas seulement les mails gardés) ; rien
// n'est stocké. Une ligne par mail (id, date, expéditeur, objet, extrait), puis le texte d'un mail sur demande.
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
export const SEARCH_MAX = 20;
const TEXT_MAX = 4000;

const oneLine = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
const day = (ms) => new Date(Number(ms) || 0).toISOString().slice(0, 10);

export async function searchGmail(db, env, query, { limit = 10, fetchFn = fetch } = {}) {
  const q = String(query || "").trim();
  if (!q) return { error: "requete vide." };
  const g = await googleAccess(db, env, fetchFn);
  if (!g) return { error: "Gmail non connecté." };
  const res = await fetchFn(`${API}/messages?${new URLSearchParams({ q, maxResults: String(Math.min(SEARCH_MAX, Math.max(1, limit))) })}`, { headers: { Authorization: `Bearer ${g.access}` } });
  if (!res.ok) return { error: `Gmail : HTTP ${res.status}` };
  const j = await res.json();
  const ids = (j.messages || []).map((m) => m.id);
  if (!ids.length) return { rows: [], estimate: 0 };
  const metas = await batchGet(fetchFn, g.access, ids);
  const rows = metas.map((m) => ({ id: m.id, date: day(m.internalDate), from: parseFrom(header(m, "From")).name || parseFrom(header(m, "From")).address,
    subject: oneLine(header(m, "Subject"), 120) || "(sans objet)", snippet: oneLine(decodeEntities(m.snippet), 140) }));
  return { rows, estimate: j.resultSizeEstimate || rows.length };
}

export async function readGmail(db, env, id, { fetchFn = fetch } = {}) {
  const g = await googleAccess(db, env, fetchFn);
  if (!g) return { error: "Gmail non connecté." };
  const res = await fetchFn(`${API}/messages/${encodeURIComponent(String(id))}?format=full`, { headers: { Authorization: `Bearer ${g.access}` } });
  if (res.status === 404) return { error: "Mail introuvable." };
  if (!res.ok) return { error: `Gmail : HTTP ${res.status}` };
  const m = await res.json();
  const from = parseFrom(header(m, "From"));
  return { id: m.id, date: day(m.internalDate), from: from.name && from.name !== from.address ? `${from.name} <${from.address}>` : from.address,
    subject: oneLine(header(m, "Subject"), 200) || "(sans objet)", text: bodyText(m.payload).slice(0, TEXT_MAX) };
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
const decodeEntities = (s) => String(s || "").replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, k) => ENT[k]);
