// Fusion à trois : la dernière version commune, la mienne, l'autre (Claude ou un autre appareil).
// L'unité est la ligne, c'est-à-dire en Markdown un paragraphe, un titre, une puce ou une ligne de tableau.
// Deux changements sur des lignes différentes passent ensemble ; sur la même ligne, la fusion rend null et l'éditeur demande.
const lignes = (t) => (t.trim() + "\n\n").match(/[^\n]*\n+/g) || [];

// Différences de a vers b : [{ de, a, mots }] = les éléments de..a de `a` deviennent `mots`.
export function hunks(a, b, eq = (x, y) => x === y) {
  let d = 0, fa = a.length, fb = b.length;
  while (d < fa && d < fb && eq(a[d], b[d])) d++;
  while (fa > d && fb > d && eq(a[fa - 1], b[fb - 1])) { fa--; fb--; }
  const n = fa - d, m = fb - d, out = [];
  if (!n && !m) return out;
  if (n * m > 6e6) return [{ de: d, a: fa, mots: b.slice(d, fb) }];
  const w = m + 1, L = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * w + j] = eq(a[d + i], b[d + j]) ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
  let i = 0, j = 0, h = null;
  while (i < n || j < m) {
    if (i < n && j < m && eq(a[d + i], b[d + j])) { h = null; i++; j++; continue; }
    if (!h) out.push((h = { de: d + i, a: d + i, mots: [] }));
    if (j >= m || (i < n && L[(i + 1) * w + j] >= L[i * w + j + 1])) h.a = d + ++i; else h.mots.push(b[d + j++]);
  }
  return out;
}

export function fusion(base, mienne, autre) {
  if (mienne === autre || autre === base) return mienne;
  if (mienne === base) return autre;
  const B = lignes(base), x = hunks(B, lignes(mienne)), y = hunks(B, lignes(autre)), out = [];
  let i = 0, p = 0, q = 0;
  while (p < x.length || q < y.length) {
    const u = x[p], v = y[q];
    if (u && v) {
      const pareil = u.de === v.de && u.a === v.a && u.mots.join("") === v.mots.join("");
      if (pareil) { q++; continue; }
      const insU = u.de === u.a, insV = v.de === v.a; // deux ajouts au même endroit : on garde les deux
      if (u.de < v.a && v.de < u.a || (u.de === v.de && !insU && !insV)) return null;
    }
    const h = !v || (u && (u.de < v.de || (u.de === v.de && u.a <= v.a))) ? (p++, u) : (q++, v);
    if (h.de < i) return null;
    out.push(...B.slice(i, h.de), ...h.mots); i = h.a;
  }
  return out.concat(B.slice(i)).join("").trim() + (/\n$/.test(mienne) ? "\n" : "");
}
