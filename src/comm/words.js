import { STOP } from "../db/memories.js";

// ------------------------------------------------------------------ mots d'une recherche dans les messages
// L'index FTS5 compare des mots exacts (sans accents). Chaque mot est donc cherché avec ses variantes : singulier et pluriel
// (déguisement / déguisements, cheval / chevaux), et ses suites (préfixe) à partir de 4 lettres.
export function variants(word) {
  const w = String(word).toLowerCase(), out = new Set([w]);
  if (w.length > 3 && /[sx]$/.test(w)) out.add(w.slice(0, -1));
  if (w.length > 4 && w.endsWith("aux")) out.add(w.slice(0, -3) + "al");
  if (w.length > 3 && w.endsWith("al")) out.add(w.slice(0, -2) + "aux");
  // Une variante qui commence par une autre est déjà couverte par le préfixe de celle-ci.
  return [...out].filter((v) => ![...out].some((o) => o !== v && o.length >= 4 && v.startsWith(o)));
}

const term = (w) => {
  const v = variants(w).map((x) => (x.length >= 4 ? `"${x}"*` : `"${x}"`));
  return v.length > 1 ? `(${v.join(" OR ")})` : v[0];
};

// Requête FTS5 : tous les mots (AND) ou l'un d'eux (OR). Mots vides retirés, sauf s'il n'y a que ça. "" si rien à chercher.
export function messageQuery(text, op = "AND") {
  const words = String(text ?? "").toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [];
  const useful = words.filter((w) => !STOP.has(w) && w.length > 1);
  return [...new Set(useful.length ? useful : words)].slice(0, 20).map(term).join(` ${op} `);
}
