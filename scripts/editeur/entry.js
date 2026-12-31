// Éditeur de documents de /admin (page /admin/editeur). Reconstruction : cd scripts/editeur && npm ci && npm run build
import { Editor } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import { NodeSelection } from "@tiptap/pm/state";
import css from "./style.css";
import { baseExtensions, faithful, markedOptions, tidy } from "./md.js";
import { fusion, hunks } from "./merge.js";
import { DECIDE, Figure, Outils, searchKey } from "./plugins.js";
import { ago, btn, closeMenu, dialog, h, icon, kbd, menu, mobile, norm, toast } from "./ui.js";

const JALON_MS = 10 * 60_000; // une version dans l'historique toutes les 10 min de travail au plus
const $ = (s) => document.querySelector(s);
const ls = { get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } } };
document.head.append(h("style", {}, css));

async function api(method, path, body) {
  const o = { method, headers: {}, redirect: "manual" };
  if (body instanceof FormData) o.body = body; else if (body) { o.headers["Content-Type"] = "application/json"; o.body = JSON.stringify(body); }
  let r, j;
  try { r = await fetch("/admin/api/" + path, o); } catch { throw Object.assign(new Error("Hors ligne"), { status: 0 }); }
  if (r.type === "opaqueredirect") throw Object.assign(new Error("Session terminée"), { status: 401 });
  try { j = await r.json(); } catch { throw Object.assign(new Error("Réponse inattendue du serveur"), { status: r.status === 200 ? 401 : r.status }); }
  if (!r.ok || j.ok === false) throw Object.assign(new Error(j.erreur || "Erreur"), { status: r.status });
  return j;
}

// ------------------------------------------------------------------ état
let D = null;      // document ouvert : { cle, titre, version, projet_id, groupe_id, souvenir, sale, enregistre, source, jalon }
let ed = null, plan = [], aDecider = [], onglet = "plan", tSave, tDraft, tPlan, tRetry, saving = null, conflit = false;
const texte = () => { const t = D.source ? $("#source").value : tidy(ed.getMarkdown()); return D.souvenir ? t.trim() : t; };
const sansExt = (t) => t.replace(/\.(md|markdown|txt)$/i, "");
const fin = (iso) => new Date(iso).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
function etat(t, cls = "") { const e = $("#etat"); if (e) { e.textContent = t; e.className = cls; } }

// ------------------------------------------------------------------ accueil : liste des documents
async function accueil() {
  document.title = "Éditeur"; ed?.destroy(); ed = D = null;
  const recents = ls.get("ed-recents") || [], f = { q: "", type: ls.get("ed-type") || "f" }, liste = h("div");
  const app = h("div", { id: "accueil" }, h("div", { class: "in" },
    h("div", { class: "ah" }, h("a", { class: "b", href: "/admin", title: "Retour à Memory", "aria-label": "Retour à Memory" }, icon("back")), h("h1", {}, "Mes documents"), h("button", { type: "button", class: "pb p", onclick: nouveau }, "Nouveau document")),
    h("input", { type: "search", placeholder: "Chercher un titre ou un projet", "aria-label": "Chercher un document", oninput: (e) => { f.q = e.target.value; paint(); } }),
    h("div", { class: "filtres" }, [["f", "Documents"], ["s", "Souvenirs"], ["", "Tout"]].map(([k, l]) => h("button", { type: "button", "data-t": k, onclick: () => { f.type = k; ls.set("ed-type", k); paint(); } }, l))), liste));
  document.body.replaceChildren(app);
  let docs;
  liste.append(h("p", { class: "vide" }, "Chargement…"));
  try { docs = (await api("GET", "documents")).documents; } catch (e) { return panne(liste, e); }
  const ligne = (d) => h("a", { class: "doc", href: "#" + d.cle }, icon(d.souvenir ? "para" : "docs"), h("div", {}, h("b", {}, sansExt(d.titre)), h("small", {}, [d.projet, ago(d.date), Math.max(1, Math.round(d.taille / 6.3)).toLocaleString("fr-FR") + " mots environ"].filter(Boolean).join(" · "))));
  function paint() {
    app.querySelectorAll("[data-t]").forEach((b) => b.classList.toggle("on", b.dataset.t === f.type));
    const mots = norm(f.q).split(/\s+/).filter(Boolean), vus = docs.filter((d) => (!f.type || d.cle[0] === f.type) && mots.every((m) => norm(d.titre + " " + (d.projet || "") + " " + (d.description || "")).includes(m)));
    const groupes = new Map(), rec = f.q ? [] : recents.map((c) => docs.find((d) => d.cle === c)).filter(Boolean).slice(0, 4);
    for (const d of vus) { const k = d.projet || "Sans projet"; groupes.set(k, [...(groupes.get(k) || []), d]); }
    liste.replaceChildren(...(rec.length ? [h("h2", {}, "Ouverts récemment"), h("div", {}, rec.map(ligne))] : []), ...[...groupes].flatMap(([k, l]) => [h("h2", {}, k), h("div", {}, l.map(ligne))]), ...(vus.length ? [] : [h("p", {}, f.q ? "Aucun document ne correspond." : "Aucun document pour l'instant. Crée le premier avec le bouton du haut.")]));
  }
  paint();
}
const panne = (el, e) => el.replaceChildren(h("p", {}, e.status === 401 ? "L'administration est verrouillée. " : e.message + ". ", e.status === 401 ? h("a", { href: "/admin" }, "Déverrouiller") : h("button", { type: "button", class: "pb", onclick: () => route() }, "Réessayer")));

async function nouveau() {
  let projets;
  try { projets = (await api("GET", "projets")).projets.filter((p) => p.status !== "archive").sort((a, b) => a.name.localeCompare(b.name, "fr")); } catch (e) { return toast(e.message, { ko: true }); }
  const t = h("input", { required: true, autofocus: true, maxlength: 120, placeholder: "Par exemple : Chapitre 1" }), p = h("select", {}, projets.map((x) => h("option", { value: x.id }, x.name)));
  const def = D?.projet_id || ls.get("ed-projet"); if (projets.some((x) => x.id === def)) p.value = def;
  if (!(await dialog("Nouveau document", [h("label", {}, "Titre"), t, h("label", {}, "Projet"), p], [{ label: "Annuler", value: 0 }, { label: "Créer", value: 1, main: true }]))) return;
  try { const r = await api("POST", "documents", { titre: t.value, projet_id: Number(p.value) }); ls.set("ed-projet", Number(p.value)); neuf = true; location.hash = r.cle; } catch (e) { toast(e.message, { ko: true }); }
}
let neuf = false;

// ------------------------------------------------------------------ commandes de mise en forme
const c = () => ed.chain().focus();
const C = {
  p: { label: "Texte", icon: "para", key: "Mod-Alt-0", run: () => c().setParagraph().run(), on: () => ed.isActive("paragraph") && !ed.isActive("blockquote") },
  ...Object.fromEntries([1, 2, 3, 4].map((n) => ["h" + n, { label: ["Titre du document", "Partie", "Chapitre", "Sous-titre"][n - 1], niveau: n, key: "Mod-Alt-" + n, run: () => c().toggleHeading({ level: n }).run(), on: () => ed.isActive("heading", { level: n }) }])),
  bold: { label: "Gras", icon: "bold", key: "Mod-B", run: () => c().toggleBold().run(), on: () => ed.isActive("bold") },
  italic: { label: "Italique", icon: "italic", key: "Mod-I", run: () => c().toggleItalic().run(), on: () => ed.isActive("italic") },
  strike: { label: "Barré", icon: "strike", key: "Mod-Shift-S", run: () => c().toggleStrike().run(), on: () => ed.isActive("strike") },
  code: { label: "Code", icon: "code", key: "Mod-E", run: () => c().toggleCode().run(), on: () => ed.isActive("code") },
  clear: { label: "Effacer la mise en forme", icon: "clear", run: () => c().unsetAllMarks().clearNodes().run() },
  ul: { label: "Liste à puces", icon: "ul", key: "Mod-Shift-8", run: () => c().toggleBulletList().run(), on: () => ed.isActive("bulletList") },
  ol: { label: "Liste numérotée", icon: "ol", key: "Mod-Shift-7", run: () => c().toggleOrderedList().run(), on: () => ed.isActive("orderedList") },
  task: { label: "Cases à cocher", icon: "task", key: "Mod-Shift-9", run: () => c().toggleTaskList().run(), on: () => ed.isActive("taskList") },
  quote: { label: "Citation", icon: "quote", key: "Mod-Shift-B", run: () => c().toggleBlockquote().run(), on: () => ed.isActive("blockquote") },
  decide: { label: "Point à décider", icon: "decide", run: pointADecider },
  link: { label: "Lien", icon: "link", key: "Mod-K", run: lien, on: () => ed.isActive("link") },
  image: { label: "Image", icon: "image", run: choisirImage },
  table: { label: "Tableau", icon: "table", run: () => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), on: () => ed.isActive("table") },
  hr: { label: "Séparation", icon: "hr", run: () => c().setHorizontalRule().run() },
  undo: { label: "Annuler", icon: "undo", key: "Mod-Z", run: () => c().undo().run(), off: () => !ed.can().undo() },
  redo: { label: "Rétablir", icon: "redo", key: "Mod-Shift-Z", run: () => c().redo().run(), off: () => !ed.can().redo() },
};
const T = {
  rowadd: ["Ligne +", () => c().addRowAfter().run()], coladd: ["Colonne +", () => c().addColumnAfter().run()], rowdel: ["Ligne −", () => c().deleteRow().run()], coldel: ["Colonne −", () => c().deleteColumn().run()], tdel: ["Supprimer le tableau", () => c().deleteTable().run()],
};
const styles = () => ["p", "h1", "h2", "h3", "h4"].map((k) => ({ label: C[k].label, icon: k === "p" ? "para" : null, key: C[k].key, on: C[k].on(), run: C[k].run, cls: "st-" + k }));
const outil = (k) => { const b = btn(C[k].icon, C[k].label, () => C[k].run(), { key: C[k].key }); b.dataset.c = k; return b; };

function pointADecider() {
  const { from, to, empty } = ed.state.selection, t = empty ? "" : ed.state.doc.textBetween(from, to, " ");
  const bold = (s) => [{ type: "text", text: s, marks: [{ type: "bold" }] }];
  c().insertContent({ type: "blockquote", content: [{ type: "paragraph", content: bold(`[À DÉCIDER : ${t || "ta question"}]`) }] }).run();
  if (!t) { // sélectionne « ta question » pour la remplacer tout de suite
    let at = null; const near = ed.state.selection.from;
    ed.state.doc.nodesBetween(Math.max(0, near - 60), Math.min(ed.state.doc.content.size, near + 5), (n, p) => { const i = n.isText ? n.text.lastIndexOf("ta question") : -1; if (i >= 0) at = p + i; });
    if (at != null) ed.commands.setTextSelection({ from: at, to: at + 11 });
  }
}
async function lien() {
  const cur = ed.getAttributes("link").href || "", u = h("input", { type: "text", inputmode: "url", value: cur, autofocus: true, placeholder: "https://…" }), vide = ed.state.selection.empty && !cur, t = h("input", { placeholder: "Texte affiché" });
  const r = await dialog("Lien", [h("label", {}, "Adresse"), u, vide && h("label", {}, "Texte"), vide && t], [cur && { label: "Retirer le lien", value: "x" }, { label: "Annuler", value: 0 }, { label: "Valider", value: 1, main: true }].filter(Boolean));
  if (r === "x" || (r && !u.value.trim())) return c().extendMarkRange("link").unsetLink().run();
  if (!r) return ed.commands.focus();
  const href = /^(https?:|mailto:|tel:|\/|#)/i.test(u.value.trim()) ? u.value.trim() : "https://" + u.value.trim();
  if (vide) c().insertContent({ type: "text", text: t.value.trim() || href, marks: [{ type: "link", attrs: { href } }] }).run(); else c().extendMarkRange("link").setLink({ href }).run();
}

// ------------------------------------------------------------------ images
function choisirImage() { const i = h("input", { type: "file", accept: "image/*", multiple: true, onchange: () => images([...i.files]) }); i.click(); }
// Réduite à 2 000 px de large : une photo de téléphone passe de 5 Mo à quelques centaines de Ko.
async function reduire(file) {
  if (/gif|svg/.test(file.type)) return file;
  const b = await createImageBitmap(file).catch(() => null);
  if (!b) throw new Error(`« ${file.name} » n'est pas une image que le navigateur sait lire.`);
  const k = Math.min(1, 2000 / Math.max(b.width, b.height));
  if (k === 1 && file.size < 600_000) return file;
  const cv = h("canvas"); cv.width = Math.round(b.width * k); cv.height = Math.round(b.height * k); cv.getContext("2d").drawImage(b, 0, 0, cv.width, cv.height);
  const blob = await new Promise((ok) => cv.toBlob(ok, "image/webp", 0.86));
  return blob && blob.size < file.size ? new File([blob], file.name.replace(/\.\w+$/, "") + (blob.type === "image/webp" ? ".webp" : ".png"), { type: blob.type }) : file;
}
async function images(files, pos = null) {
  files = files.filter((f) => f.type.startsWith("image/")); if (!files.length) return;
  if (files.some((f) => /svg/.test(f.type))) return toast("Les images SVG ne sont pas affichées dans les documents : exporte-la en PNG.", { ko: true });
  const doc = D.cle; toast("Envoi de l'image…", { ms: 60_000 });
  try {
    for (const f of files) {
      const fd = new FormData(); fd.append("fichier", await reduire(f)); fd.append("description", `Image de « ${D.titre} »`);
      if (D.projet_id) fd.append("projet_id", D.projet_id); else fd.append("groupe_id", D.groupe_id);
      const r = await api("POST", "fichiers", fd); if (D?.cle !== doc) return;
      const n = { type: "image", attrs: { src: `/admin/fichiers/${r.fichiers[0].id}?voir`, alt: "" } };
      pos == null ? c().insertContent(n).run() : ed.chain().insertContentAt(pos, n).run();
    }
    toast("Image ajoutée. Clique dessus pour écrire une légende.");
  } catch (e) { toast(e.message, { ko: true, ms: 7000 }); }
}
async function legende() {
  const s = ed.state.selection, pos = s.from, n = s.node, a = h("input", { value: n.attrs.alt || "", autofocus: true, placeholder: "Ce que montre l'image" });
  const r = await dialog("Image", [h("label", {}, "Légende"), a], [{ label: "Supprimer l'image", value: "x" }, { label: "Valider", value: 1, main: true }]);
  if (r === "x") ed.view.dispatch(ed.state.tr.delete(pos, pos + n.nodeSize)); else if (r) ed.view.dispatch(ed.state.tr.setNodeAttribute(pos, "alt", a.value.trim()));
}

// ------------------------------------------------------------------ enregistrement
function modifie() {
  if (!D) return; D.sale = true; D.rev++;
  etat("Modifié…"); clearTimeout(tDraft); tDraft = setTimeout(brouillon, 500);
  clearTimeout(tSave); if (!conflit) tSave = setTimeout(enregistrer, 1500);
  clearTimeout(tPlan); tPlan = setTimeout(majPlan, 350);
}
const brouillon = () => { if (D?.sale) ls.set("ed-b:" + D.cle, { version: D.version, base: D.ref, contenu: texte(), date: new Date().toISOString() }); };
async function enregistrer({ jalon = false } = {}) {
  clearTimeout(tSave); clearTimeout(tRetry);
  if (saving) { await saving; if (!D?.sale) return true; }
  if (!D?.sale || conflit) return !conflit;
  const doc = D, rev = D.rev, contenu = texte(), j = jalon || Date.now() - (D.jalon || 0) > JALON_MS;
  if (contenu === D.ref) { D.sale = false; ls.set("ed-b:" + D.cle, null); etat("Enregistré", "ok"); return true; } // rien de changé, ou tout annulé
  if (!contenu.trim()) { etat("Document vide, non enregistré", "ko"); return false; }
  etat("Enregistrement…"); brouillon();
  saving = (async () => {
    try {
      const r = await api("PUT", "documents/" + doc.cle, { contenu, version: doc.version, jalon: j });
      doc.version = r.version; doc.etat = r.etat; doc.ref = contenu; if (j) doc.jalon = Date.now();
      if (doc.rev === rev) { doc.sale = false; ls.set("ed-b:" + doc.cle, null); if (doc === D) etat("Enregistré à " + fin(new Date()), "ok"); }
      else { brouillon(); if (doc === D) tSave = setTimeout(enregistrer, 1500); }
      if (doc === D) bandeau(null);
      return true;
    } catch (e) {
      if (doc !== D) return false;
      if (e.status === 409) { setTimeout(rapprocher); return false; }
      etat("Gardé sur cet appareil", "ko");
      if (e.status === 401) bandeau("L'administration s'est verrouillée. Ton texte est gardé sur cet appareil.", ["Déverrouiller", () => window.open("/admin", "_blank")], ["Réessayer", () => enregistrer()]);
      else if (e.status) bandeau(e.message, ["Réessayer", () => enregistrer()]);
      tRetry = setTimeout(enregistrer, 15_000); return false;
    }
  })();
  const r = await saving; saving = null; return r;
}
function bandeau(msg, ...actions) { const b = $("#bandeau"); if (!b) return; b.hidden = !msg; if (msg) b.replaceChildren(h("span", {}, msg), ...actions.map(([l, f]) => h("button", { type: "button", onclick: f }, l))); }
// Le document a changé ailleurs : les deux textes sont réunis, sauf si le même paragraphe a été modifié des deux côtés.
const propre = (md) => { const t = D.source ? md : tidy(ed.markdown.serialize(ed.markdown.parse(md))); return D.souvenir ? t.trim() : t; };
async function rapprocher() {
  if (!D || conflit) return; const d = D; let s;
  try { s = await api("GET", "documents/" + d.cle); } catch { tRetry = setTimeout(enregistrer, 15_000); return; }
  if (d !== D || conflit || saving) return;
  const autre = propre(s.contenu), mien = texte(), neuve = D.ref == null || (!D.source && !faithful(s.contenu, autre)) ? null : fusion(D.ref, mien, autre);
  if (neuve == null) return ouvrirConflit();
  const venu = autre !== D.ref, seul = mien === D.ref; appliquer(neuve); D.version = s.version; D.etat = s.etat; D.ref = autre; D.sale = texte() !== autre; D.rev++;
  if (D.sale) { brouillon(); await enregistrer({ jalon: true }); } else { ls.set("ed-b:" + D.cle, null); etat("À jour", "ok"); }
  if (venu) toast(seul ? "Le document vient d'être modifié ailleurs : tu vois la nouvelle version." : "Le document a aussi été modifié ailleurs. Les deux versions sont réunies.", { ms: 6000 });
}
// Remplace seulement les blocs qui changent : le curseur, la position de lecture et l'annulation restent en place.
function appliquer(md) {
  if (D.source) { const z = $("#source"), [a, b] = [z.selectionStart, z.selectionEnd]; if (z.value !== md) { z.value = md; z.setSelectionRange(a, b); } return; }
  const vieux = ed.state.doc, doc = ed.schema.nodeFromJSON(ed.markdown.parse(md)), A = [], N = [], pos = [];
  vieux.forEach((n, p) => { A.push(n); pos.push(p); }); doc.forEach((n) => N.push(n)); pos.push(vieux.content.size);
  const tr = ed.state.tr; for (const h of hunks(A, N, (x, y) => x.eq(y)).reverse()) tr.replaceWith(pos[h.de], pos[h.a], h.mots);
  if (tr.docChanged) { const s = $("#scroll"), r = repere(); ed.view.dispatch(tr.setMeta("addToHistory", false).setMeta("preventUpdate", true)); if (r?.el.isConnected) s.scrollTop += r.el.getBoundingClientRect().top - r.haut; majPlan(); }
}
const repere = () => { const t = $("#scroll").getBoundingClientRect().top; for (const el of ed.view.dom.children) { const r = el.getBoundingClientRect(); if (r.bottom > t + 40) return { el, haut: r.top }; } return null; };
async function ouvrirConflit(garde = null) {
  conflit = true; etat("Modifié ailleurs", "ko");
  bandeau("Le même passage a été modifié ici et ailleurs (autre appareil, ou Claude). Choisis la version à garder ; l'autre restera dans l'historique.",
    ["Garder la mienne", async () => { try { const s = await api("GET", "documents/" + D.cle); if (garde) mettre(garde); D.version = s.version; D.ref = null; conflit = false; D.sale = true; D.rev++; await enregistrer({ jalon: true }); } catch (e) { toast(e.message, { ko: true }); } }],
    ["Prendre l'autre", async () => {
      try {
        const s = await api("GET", "documents/" + D.cle), mien = garde || texte();
        // La version abandonnée passe par l'historique : enregistrée, puis remplacée par l'autre.
        const a = await api("PUT", "documents/" + D.cle, { contenu: mien, version: s.version }), b = await api("PUT", "documents/" + D.cle, { contenu: s.contenu, version: a.version, jalon: true });
        D.version = b.version; D.etat = b.etat; D.sale = conflit = false; ls.set("ed-b:" + D.cle, null); mettre(s.contenu); D.ref = texte(); bandeau(null); etat("À jour", "ok");
      } catch (e) { toast(e.message, { ko: true }); }
    }]);
}
const mettre = (md) => { if (D.source) $("#source").value = md; else ed.commands.setContent(md, { contentType: "markdown", emitUpdate: false }); majPlan(); };

// ------------------------------------------------------------------ plan et points à décider
function majPlan() {
  if (!ed || !D) return; plan = []; aDecider = [];
  if (!D.source) ed.state.doc.descendants((n, pos, parent) => {
    if (n.type.name === "heading") plan.push({ pos, niveau: n.attrs.level, texte: n.textContent || "(sans titre)", haut: parent === ed.state.doc });
    if (n.type.name === "blockquote" && DECIDE.test(n.textContent)) aDecider.push({ pos, texte: n.textContent.replace(/^\s*\[À DÉCIDER\s*:?\s*/i, "").replace(/\]\s*$/, "") });
    return !n.isTextblock;
  });
  peindrePlan(); compter();
}
function aller(pos) {
  $("#body").classList.remove("feuille"); const s = $("#scroll"), el = ed.view.nodeDOM(pos); if (!el) return;
  s.classList.remove("doux"); s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top - 24;
  if (!mobile() && ed.isEditable) { ed.commands.setTextSelection(pos + 1); ed.view.focus(); }
}
function peindrePlan() {
  const l = $("#liste"); if (!l) return; let glisse = null;
  $("#tab-plan").classList.toggle("on", onglet === "plan"); const td = $("#tab-dec"); td.classList.toggle("on", onglet === "dec"); td.textContent = "À décider" + (aDecider.length ? ` (${aDecider.length})` : "");
  if (onglet === "dec") return l.replaceChildren(...(aDecider.length ? aDecider.map((x) => h("a", { href: "#", class: "q", onclick: (e) => { e.preventDefault(); aller(x.pos); } }, h("span", {}, x.texte[0]?.toUpperCase() + x.texte.slice(1)))) : [h("p", { class: "vide" }, "Aucun point à décider. Ajoute-en un avec le bouton « ? » de la barre d'outils.")]));
  l.replaceChildren(...(plan.length ? plan.map((x, i) => h("a", {
    href: "#", class: "n" + x.niveau, "data-i": i, draggable: x.haut && !mobile() && ed.isEditable, title: x.haut && !mobile() ? "Glisse pour déplacer cette section" : null,
    onclick: (e) => { e.preventDefault(); aller(x.pos); }, ondragstart: (e) => { glisse = i; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", x.texte); },
    ondragover: (e) => { if (glisse != null && x.haut) { e.preventDefault(); e.currentTarget.classList.add("drop"); } }, ondragleave: (e) => e.currentTarget.classList.remove("drop"),
    ondrop: (e) => { e.preventDefault(); e.currentTarget.classList.remove("drop"); if (glisse != null) deplacer(glisse, i); glisse = null; }, ondragend: () => { glisse = null; },
  }, x.texte)) : [h("p", { class: "vide" }, D.source ? "Le plan revient en mode visuel." : "Le plan se construit avec tes titres.")]));
  suivre();
}
// Déplace une section (titre et tout ce qu'il contient) avant un autre titre.
function deplacer(i, j) {
  const a = plan[i], cible = plan[j].pos, suite = plan.slice(i + 1).find((x) => x.haut && x.niveau <= a.niveau), de = a.pos, a2 = suite ? suite.pos : ed.state.doc.content.size;
  if (cible >= de && cible <= a2) return;
  const tr = ed.state.tr, bloc = ed.state.doc.slice(de, a2).content; tr.delete(de, a2); const p = tr.mapping.map(cible); tr.insert(p, bloc); ed.view.dispatch(tr);
  clearTimeout(tPlan); majPlan(); aller(p); toast("Section déplacée.", { action: { label: "Annuler", run: () => { ed.commands.undo(); majPlan(); } } });
}
let raf = 0;
function suivre() {
  cancelAnimationFrame(raf); raf = requestAnimationFrame(() => {
    const s = $("#scroll"); if (!s || !D) return; const lim = s.getBoundingClientRect().top + 90; let k = -1;
    plan.forEach((x, i) => { const el = ed.view.nodeDOM(x.pos); if (el?.getBoundingClientRect && el.getBoundingClientRect().top <= lim) k = i; });
    document.querySelectorAll("#liste [data-i]").forEach((a) => { const on = Number(a.dataset.i) === k; if (on && !a.classList.contains("ici")) a.scrollIntoView({ block: "nearest" }); a.classList.toggle("ici", on); });
  });
}
function compter() {
  const f = $("#mots"); if (!f || !D) return; const s = ed.state.selection, n = D.source ? ($("#source").value.match(/\S+/g) || []).length : ed.storage.characterCount.words();
  const sel = s.empty || D.source || s.node ? 0 : (ed.state.doc.textBetween(s.from, s.to, " ").match(/\S+/g) || []).length;
  f.textContent = (sel ? sel.toLocaleString("fr-FR") + " sur " : "") + n.toLocaleString("fr-FR") + " mots · " + Math.max(1, Math.round(n / 230)) + " min de lecture";
}

// ------------------------------------------------------------------ recherche dans le texte
function chercher() {
  if (D.source) return; const old = $("#cherche"); if (old) { old.querySelector("input").select(); return old.querySelector("input").focus(); }
  const st = () => searchKey.getState(ed.state), envoyer = (m) => ed.view.dispatch(ed.state.tr.setMeta(searchKey, m).setMeta("addToHistory", false)), n = h("span", { class: "n", role: "status" });
  const voir = () => { const s = st(), r = s.list[s.cur]; n.textContent = s.q ? (r ? `${s.cur + 1} / ${s.list.length}` : "Aucun") : ""; document.querySelector(".hit.cur")?.scrollIntoView({ block: "center" }); };
  const pas = (d) => { envoyer({ cur: st().cur + d }); voir(); }, fermer = () => { envoyer({ q: "" }); box.remove(); };
  const q = h("input", { placeholder: "Chercher dans le texte", "aria-label": "Chercher", oninput: () => { envoyer({ q: q.value, cur: 0 }); voir(); }, onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); pas(e.shiftKey ? -1 : 1); } } });
  const r = h("input", { placeholder: "Remplacer par", "aria-label": "Remplacer par" });
  const un = () => { const s = st(), x = s.list[s.cur]; if (x) { ed.view.dispatch(ed.state.tr.insertText(r.value, x.from, x.to)); voir(); } };
  const tout = () => { const l = st().list, tr = ed.state.tr; if (!l.length) return; for (const x of [...l].reverse()) tr.insertText(r.value, x.from, x.to); ed.view.dispatch(tr); voir(); toast(`${l.length} remplacement${l.length > 1 ? "s" : ""}.`, { action: { label: "Annuler", run: () => { ed.commands.undo(); voir(); } } }); };
  const box = h("div", { id: "cherche", onkeydown: (e) => { if (e.key === "Escape") { e.stopPropagation(); fermer(); ed.commands.focus(); } } }, h("div", {}, q, n, btn("up", "Précédent", () => pas(-1)), btn("down", "Suivant", () => pas(1)), btn("x", "Fermer", fermer)), ed.isEditable && h("div", {}, r, btn(null, "Remplacer", un, { text: "Remplacer" }), btn(null, "Tout remplacer", tout, { text: "Tout" })));
  $("#body").append(box); const s = ed.state.selection; if (!s.empty && !s.node) q.value = ed.state.doc.textBetween(s.from, s.to, " ").slice(0, 80);
  q.focus(); q.select(); if (q.value) { envoyer({ q: q.value, cur: 0 }); voir(); }
}

// ------------------------------------------------------------------ menu « / » et bulle de sélection
const SLASH = ["h2", "h3", "h4", "ul", "ol", "task", "quote", "decide", "image", "table", "hr"];
let sl = null;
function slash() {
  const { $from, empty } = ed.state.selection, m = empty && $from.parent.type.name === "paragraph" && /^\/([\p{L} ]{0,20})$/u.exec($from.parent.textBetween(0, $from.parentOffset, "", "\ufffc")), fermer = () => { sl?.el.remove(); sl = null; };
  if (!m || !ed.isEditable || !ed.isFocused) return fermer();
  const items = SLASH.filter((k) => norm(C[k].label).includes(norm(m[1]))); if (!items.length) return fermer();
  const from = $from.start(), to = $from.pos, i = sl && sl.items.join() === items.join() ? sl.i : 0; sl?.el.remove();
  const go = (k) => { ed.chain().focus().deleteRange({ from, to }).run(); fermer(); C[k].run(); };
  const el = h("div", { class: "menu", id: "slash" }, items.map((k, n) => h("button", { type: "button", class: n === i ? "sel" : "", onmousedown: (e) => { e.preventDefault(); go(k); } }, C[k].icon ? icon(C[k].icon) : h("i", {}, "T"), h("span", {}, C[k].label))));
  document.body.append(el); sl = { el, items, i, go, fermer };
  if (!mobile()) { const p = ed.view.coordsAtPos(from); el.style.left = p.left + "px"; el.style.top = (p.bottom + el.offsetHeight + 10 > innerHeight ? p.top - el.offsetHeight - 6 : p.bottom + 6) + "px"; }
}
function toucheSlash(e) {
  if (!sl) return false;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { sl.i = (sl.i + (e.key === "ArrowDown" ? 1 : -1) + sl.items.length) % sl.items.length; [...sl.el.querySelectorAll("button")].forEach((b, n) => { b.classList.toggle("sel", n === sl.i); if (n === sl.i) b.scrollIntoView({ block: "nearest" }); }); return true; }
  if (e.key === "Enter" || e.key === "Tab") { sl.go(sl.items[sl.i]); return true; }
  if (e.key === "Escape") { sl.fermer(); return true; }
  return false;
}
let souris = false;
function bulle() {
  $("#bulle")?.remove(); const s = ed?.state.selection;
  if (!s || s.empty || s.node || souris || mobile() || !ed.isEditable || !ed.isFocused || D.source || $("#cherche") || !ed.state.doc.textBetween(s.from, s.to, " ").trim()) return;
  const b = h("div", { id: "bulle", role: "toolbar", "aria-label": "Mise en forme de la sélection" }, ["bold", "italic", "strike", "link", "h3", "quote", "decide", "clear"].map((k) => { const x = btn(C[k].icon, C[k].label, () => { C[k].run(); bulle(); }, { key: C[k].key, text: C[k].icon ? null : "T" }); x.classList.toggle("on", !!C[k].on?.()); return x; }));
  document.body.append(b); const a = ed.view.coordsAtPos(s.from), z = ed.view.coordsAtPos(s.to), haut = $("#body").getBoundingClientRect().top;
  if (z.bottom < haut || a.top > innerHeight) return b.remove();
  b.style.left = Math.max(8, Math.min((a.left + (a.top === z.top ? z.left : a.left)) / 2 - b.offsetWidth / 2, innerWidth - b.offsetWidth - 8)) + "px"; b.style.top = (a.top - b.offsetHeight - 8 > haut ? a.top - b.offsetHeight - 8 : Math.min(z.bottom + 8, innerHeight - 50)) + "px";
}
addEventListener("mousedown", (e) => { if (e.target.closest?.(".ProseMirror")) { souris = true; $("#bulle")?.remove(); } });
addEventListener("mouseup", () => { if (souris) { souris = false; setTimeout(() => ed && bulle(), 10); } });

// ------------------------------------------------------------------ page d'un document
function outils() {
  if (!ed || !$("#tools")) return; const ok = ed.isEditable && !D.source;
  document.querySelectorAll("[data-c]").forEach((b) => { const k = C[b.dataset.c]; b.classList.toggle("on", ok && !!k.on?.()); if (k.on) b.setAttribute("aria-pressed", !!k.on()); b.disabled = !ok || !!k.off?.(); });
  const st = ["h1", "h2", "h3", "h4"].find((k) => C[k].on()); const s = $("#style"); s.disabled = !ok; s.querySelector("span").textContent = C[st || "p"].label;
  $("#outils-table").hidden = !ed.isActive("table"); document.querySelectorAll("#tools .ed").forEach((e) => { e.hidden = !ok && e.id !== "outils-table" ? true : e.id === "outils-table" ? !ok || !ed.isActive("table") : false; });
}
function modeEdition(on, focus = true) {
  if (on && D.source) return; let pos = null;
  if (on && focus) { const r = $("#paper").getBoundingClientRect(); pos = ed.view.posAtCoords({ left: r.left + r.width / 2, top: innerHeight * 0.35 })?.pos; }
  ed.setEditable(on, false); $("#app").classList.toggle("edition", on); if (!mobile()) ls.set("ed-lecture", !on);
  const b = $("#mode"); b.replaceChildren(icon(on ? "eye" : "edit"), h("span", {}, on ? "Lire" : "Modifier")); b.title = b.ariaLabel = on ? "Passer en lecture" : "Modifier le texte"; $("#fini").hidden = !on; $("#side-b").hidden = false;
  if (on && focus) { ed.commands.setTextSelection(pos ?? 1); ed.view.focus(); } if (!on) { ed.view.dom.blur(); enregistrer(); $("#bulle")?.remove(); sl?.fermer(); }
  outils(); peindrePlan();
}
const plus = (e) => menu(e.currentTarget, [
  mobile() && { label: "Chercher dans le texte", icon: "search", run: chercher }, mobile() && { label: "Mes documents", icon: "docs", run: () => { location.hash = ""; } }, mobile() && "-",
  { label: "Nouveau document", icon: "plus", run: nouveau }, { label: "Historique des versions", icon: "history", run: historique }, "-",
  { label: "Télécharger en Markdown", icon: "dl", run: exporter }, { label: "Imprimer ou enregistrer en PDF", icon: "print", key: "Mod-P", run: () => { if (D.source) sourceMode(false); setTimeout(print, 100); } }, "-",
  { label: D.source ? "Revenir au mode visuel" : "Voir le Markdown", icon: "src", run: () => sourceMode(!D.source) }, !mobile() && { label: "Mode concentration", icon: "focus", key: "Mod-Shift-F", run: concentration }, { label: "Thème clair ou sombre", icon: "theme", run: theme }, !mobile() && { label: "Raccourcis clavier", icon: "kbd", key: "Mod-/", run: raccourcis },
]);
function exporter() { const a = h("a", { href: URL.createObjectURL(new Blob([texte()], { type: "text/markdown" })), download: sansExt(D.titre).replace(/[\\/:*?"<>|]+/g, "-") + ".md" }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
function theme() { const n = getComputedStyle(document.documentElement).colorScheme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = n; try { localStorage.setItem("mem-theme", n); } catch { /* navigation privée */ } }
function concentration() { const on = !$("#app").classList.contains("conc"); $("#app").classList.toggle("conc", on); $("#tools").hidden = $("#foot").hidden = on; $("#body").classList.toggle("seul", on || !!ls.get("ed-sansplan")); if (on) toast(`Mode concentration. ${kbd("Mod-Shift-F")} pour en sortir.`); }
function raccourcis() { const l = [...["p", "h1", "h2", "h3", "h4", "bold", "italic", "strike", "ul", "ol", "task", "quote", "link", "undo", "redo"].map((k) => [C[k].label, C[k].key]), ["Monter ou descendre un paragraphe", "Alt-Up"], ["Chercher et remplacer", "Mod-F"], ["Enregistrer tout de suite", "Mod-S"], ["Mode concentration", "Mod-Shift-F"], ["Menu d'insertion, en début de ligne", "/"]]; dialog("Raccourcis clavier", h("div", { class: "rac" }, l.flatMap(([a, b]) => [h("span", {}, a), h("kbd", {}, kbd(b))]))); }
function sourceMode(on, { neutre = false } = {}) {
  if (on === D.source) return; const md = texte(); D.source = on; $("#source")?.remove(); ed.view.dom.hidden = on; $("#cherche")?.remove();
  if (on) $("#paper").append(h("textarea", { id: "source", spellcheck: "false", "aria-label": "Texte Markdown", value: neutre || md, oninput: modifie })); else { ed.commands.setContent(md, { contentType: "markdown", emitUpdate: false }); }
  $("#mode").disabled = on; outils(); majPlan();
}
async function historique() {
  await enregistrer(); let v; try { v = (await api("GET", "documents-versions/" + D.cle)).versions; } catch (e) { return toast(e.message, { ko: true }); }
  if (!v.length) return dialog("Historique des versions", h("p", {}, "Pas encore de version. Une copie est gardée au début de chaque séance, puis toutes les 10 minutes de travail."));
  const vue = h("div", {}, h("p", {}, "Choisis une version pour la relire.")), l = h("div", { class: "l" }); let choix = null, apercu = null;
  l.append(...v.map((x) => h("button", { type: "button", onclick: async (e) => {
    l.querySelectorAll("button").forEach((b) => b.classList.remove("on")); e.currentTarget.classList.add("on");
    try { choix = await api("GET", `documents-versions/${D.cle}?date=${encodeURIComponent(x.date)}`); apercu?.destroy(); vue.replaceChildren(); apercu = new Editor({ element: vue, editable: false, extensions: [...baseExtensions().filter((q) => q.name !== "image"), Figure, Markdown.configure({ markedOptions })], content: choix.contenu, contentType: "markdown" }); vue.scrollTop = 0; } catch (err) { toast(err.message, { ko: true }); }
  } }, new Date(x.date).toLocaleString("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }), h("small", {}, Math.round(x.taille / 6.3).toLocaleString("fr-FR") + " mots environ"))));
  const r = await dialog("Historique des versions", h("div", { class: "vers" }, l, vue), [{ label: "Fermer", value: 0 }, { label: "Restaurer cette version", value: 1, main: true }], { cls: "large" }); apercu?.destroy();
  if (r && choix) { mettre(choix.contenu); D.sale = true; D.rev++; await enregistrer({ jalon: true }); toast("Version restaurée. La précédente est dans l'historique."); } else if (r) toast("Choisis d'abord une version dans la liste.");
}

async function ouvrir(cle) {
  ed?.destroy(); ed = D = null; conflit = false; closeMenu(); $("#bulle")?.remove(); sl?.fermer();
  document.body.replaceChildren(h("div", { id: "accueil" }, h("div", { class: "in" }, h("p", {}, "Ouverture du document…"))));
  let d; try { d = await api("GET", "documents/" + cle); } catch (e) { return panne($("#accueil .in"), e); }
  D = { ...d, sale: false, rev: 0, source: false, jalon: 0 }; document.title = sansExt(d.titre);
  ls.set("ed-recents", [cle, ...(ls.get("ed-recents") || []).filter((x) => x !== cle)].slice(0, 12));
  const sep = () => h("i", { class: "s ed" }), grp = (...k) => k.map((x) => { const b = outil(x); b.classList.add("ed"); return b; });
  const styleB = btn(null, "Style du paragraphe", (e) => menu(e.currentTarget, styles()), { text: "Texte" }); styleB.id = "style"; styleB.classList.add("ed"); styleB.append(icon("down"));
  const mode = btn("eye", "", () => modeEdition(!ed.isEditable), { cls: "pc" }), fini = btn("check", "Terminer", () => modeEdition(false), { cls: "mo" }); mode.id = "mode"; fini.id = "fini";
  const sideB = btn("outline", "Plan du document", () => { if (mobile()) $("#body").classList.toggle("feuille"); else { const s = !$("#body").classList.contains("seul"); $("#body").classList.toggle("seul", s); ls.set("ed-sansplan", s); } }); sideB.id = "side-b";
  const titre = h("input", { id: "titre", value: sansExt(d.titre), "aria-label": "Titre du document", spellcheck: "false", onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } }, onchange: async () => { try { D.titre = (await api("PATCH", "documents/" + cle, { titre: titre.value })).titre; titre.value = document.title = sansExt(D.titre); toast("Titre enregistré."); } catch (e) { titre.value = sansExt(D.titre); toast(e.message, { ko: true }); } } });
  document.body.replaceChildren(h("div", { id: "app" },
    h("header", { id: "top" }, btn("back", "Mes documents", () => { location.hash = ""; }), sideB, h("div", { class: "tt" }, titre, h("span", { id: "etat", role: "status" })), fini, btn("search", "Chercher et remplacer", chercher, { key: "Mod-F", cls: "pc" }), btn("history", "Historique des versions", historique, { cls: "pc" }), mode, btn("more", "Plus d'actions", plus)),
    h("div", { id: "tools", role: "toolbar", "aria-label": "Mise en forme" }, grp("undo", "redo"), sep(), styleB, sep(), grp("bold", "italic", "strike"), sep(), grp("ul", "ol", "task"), sep(), grp("quote", "decide"), sep(), grp("link", "image", "table", "hr"), sep(), grp("clear"), h("span", { id: "outils-table", class: "ed", hidden: true }, Object.values(T).map(([l, f]) => btn(null, l, f, { text: l })))),
    h("div", { id: "bandeau", role: "alert", hidden: true }),
    h("div", { id: "body", class: ls.get("ed-sansplan") ? "seul" : "", onclick: (e) => { if (e.target.id === "body") e.target.classList.remove("feuille"); } },
      h("aside", { id: "side", "aria-label": "Plan" }, h("div", { class: "tabs" }, h("button", { type: "button", id: "tab-plan", onclick: () => { onglet = "plan"; peindrePlan(); } }, "Plan"), h("button", { type: "button", id: "tab-dec", onclick: () => { onglet = "dec"; peindrePlan(); $("#liste").scrollTop = 0; } }, "À décider")), h("nav", { id: "liste" })),
      h("main", { id: "scroll", onscroll: () => { suivre(); $("#bulle")?.remove(); sl?.fermer(); clearTimeout(ouvrir.t); ouvrir.t = setTimeout(() => { const s = $("#scroll"); if (s && D?.cle === cle) ls.set("ed-pos:" + cle, Math.round(s.scrollTop)); }, 400); } }, h("div", { id: "paper", onclick: (e) => { // sous le texte : une ligne vide pour continuer après un tableau, une image ou une citation
        if (e.target.id !== "paper" || !ed.isEditable || D.source || e.clientY < ed.view.dom.getBoundingClientRect().bottom) return; const z = ed.state.doc; if (z.lastChild?.type.name === "paragraph") ed.commands.focus("end"); else ed.chain().insertContentAt(z.content.size, { type: "paragraph" }).focus("end").run();
      } }))),
    h("footer", { id: "foot" }, h("span", { id: "mots" }), h("span", { class: "g" }), h("span", {}, d.projet || "")),
    h("div", { id: "mtools", role: "toolbar", "aria-label": "Mise en forme" }, outil("undo"), outil("redo"), btn(null, "Style", (e) => menu(e.currentTarget, [...styles(), "-", ...["ol", "task", "quote", "strike"].map((k) => ({ ...C[k], on: C[k].on() }))]), { text: "Aa" }), outil("bold"), outil("italic"), outil("ul"), btn("plus", "Insérer", (e) => menu(e.currentTarget, ed.isActive("table") ? Object.values(T).map(([label, run]) => ({ label, run })) : ["image", "decide", "link", "table", "hr"].map((k) => ({ ...C[k], on: false }))))),
    h("button", { id: "crayon", type: "button", "aria-label": "Modifier le texte", onclick: () => modeEdition(true) }, icon("edit"))));
  ed = new Editor({
    element: $("#paper"), content: d.contenu, contentType: "markdown", editable: false,
    extensions: [...baseExtensions().filter((x) => x.name !== "image"), Figure, Markdown.configure({ markedOptions }), CharacterCount, Placeholder.configure({ placeholder: ({ node }) => (node.type.name === "heading" ? "Titre" : "Écris ici, ou tape / pour insérer") }),
      Outils.configure({ keys: { "Mod-k": () => (lien(), true), "Mod-Alt-0": ({ editor }) => editor.commands.setParagraph() } })],
    editorProps: {
      attributes: { spellcheck: "true", lang: "fr", role: "textbox", "aria-multiline": "true", "aria-label": "Texte du document" }, scrollMargin: { top: 40, bottom: 90, left: 0, right: 0 }, scrollThreshold: { top: 30, bottom: 80, left: 0, right: 0 },
      handleKeyDown: (_, e) => toucheSlash(e),
      handlePaste: (_, e) => {
        const f = [...(e.clipboardData?.files || [])].filter((x) => x.type.startsWith("image/")); if (f.length && !e.clipboardData.getData("text/html").includes("<p")) { images(f); return true; }
        const t = e.clipboardData?.getData("text/plain") || ""; // Markdown collé tel quel : mis en forme
        if (!e.clipboardData?.types.includes("text/html") && /^(#{1,4} |[-*] |\d+\. |> |\|)|\*\*[^*]+\*\*/m.test(t)) { ed.commands.insertContent(t, { contentType: "markdown" }); return true; }
        return false;
      },
      handleDrop: (v, e, _s, moved) => { const f = [...(e.dataTransfer?.files || [])]; if (moved || !f.some((x) => x.type.startsWith("image/"))) return false; e.preventDefault(); images(f, v.posAtCoords({ left: e.clientX, top: e.clientY })?.pos); return true; },
      handleClickOn: (v, _p, node, pos) => { if (node.type.name !== "image" || !v.editable) return false; v.dispatch(v.state.tr.setSelection(NodeSelection.create(v.state.doc, pos))); legende(); return true; },
      handleClick: (_, __, e) => { const a = e.target.closest?.("a[href]"); if (a && (e.metaKey || e.ctrlKey || !ed.isEditable)) { open(a.href, "_blank", "noopener"); return true; } return false; },
    },
    onUpdate: modifie, onTransaction: () => { if (!ed) return; clearTimeout(ouvrir.o); ouvrir.o = setTimeout(outils, 40); }, onSelectionUpdate: () => { slash(); bulle(); compter(); }, onBlur: () => setTimeout(() => { if (ed && !ed.isFocused) { $("#bulle")?.remove(); } }, 150),
  });
  ed.on("update", slash);
  etat(mobile() ? "Enregistré" : "Enregistré, modifié " + ago(d.date), "ok");
  if (!faithful(d.contenu, tidy(ed.getMarkdown()))) { sourceMode(true, { neutre: d.contenu }); bandeau("Ce document contient une mise en forme que le mode visuel ne garderait pas. Il est ouvert en Markdown pour ne rien perdre."); }
  D.ref = texte();
  const b = ls.get("ed-b:" + cle); // texte pas encore enregistré, resté sur cet appareil
  if (b?.contenu && b.contenu.trim() !== d.contenu.trim()) {
    if (b.version === d.version) { mettre(b.contenu); D.sale = true; D.rev++; enregistrer({ jalon: true }); toast("Modifications retrouvées sur cet appareil, et enregistrées."); }
    else {
      const u = b.base ? fusion(b.base, b.contenu, D.ref) : null; D.sale = true; D.rev++;
      if (u != null) { mettre(u); enregistrer({ jalon: true }); toast("Modifications retrouvées sur cet appareil, et réunies avec la version plus récente."); } else { mettre(b.contenu); ouvrirConflit(b.contenu); }
    }
  } else if (b) ls.set("ed-b:" + cle, null);
  if (!D.source) modeEdition(neuf || (!mobile() && !ls.get("ed-lecture")), false);
  majPlan(); const y = ls.get("ed-pos:" + cle); if (y && !neuf) $("#scroll").scrollTop = y; if (neuf) ed.chain().insertContentAt(ed.state.doc.content.size, { type: "paragraph" }).focus("end").run(); neuf = false;
}

// ------------------------------------------------------------------ navigation, clavier, retour au premier plan
async function route() {
  const cle = decodeURIComponent(location.hash.slice(1)); if (D && cle === D.cle) return;
  if (D?.sale) { clearTimeout(tDraft); brouillon(); await enregistrer(); }
  clearTimeout(tSave); clearTimeout(tRetry); /^[fs]-\w+$/.test(cle) ? await ouvrir(cle) : await accueil();
}
addEventListener("hashchange", route);
addEventListener("keydown", (e) => {
  if (!D || document.querySelector("dialog[open]")) return; const m = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
  if (m && k === "s" && !e.shiftKey) { e.preventDefault(); enregistrer().then((ok) => ok && etat("Enregistré à " + fin(new Date()), "ok")); }
  else if (m && k === "f" && !e.shiftKey && !D.source) { e.preventDefault(); chercher(); }
  else if (m && e.shiftKey && k === "f") { e.preventDefault(); concentration(); }
  else if (m && e.key === "/") { e.preventDefault(); raccourcis(); }
});
addEventListener("beforeunload", (e) => { if (D?.sale) { brouillon(); e.preventDefault(); } });
addEventListener("online", () => D?.sale && enregistrer());
// Toutes les 20 s, tant que la page est visible et utilisée : le document a-t-il changé ailleurs ? (une seule lecture légère)
let actif = Date.now(), regarde = false;
for (const e of ["pointerdown", "keydown", "wheel", "touchmove"]) addEventListener(e, () => { actif = Date.now(); }, { passive: true });
async function regarder() {
  if (!D || regarde || document.hidden || saving || conflit || Date.now() - actif > 10 * 60_000) return;
  const d = D; regarde = true;
  try { const r = await api("GET", "documents-etat/" + d.cle); if (d === D && !saving && r.etat !== D.etat) await rapprocher(); } catch { /* prochain tour */ } finally { regarde = false; }
}
setInterval(regarder, 20_000);
document.addEventListener("visibilitychange", async () => {
  if (!D) return;
  if (document.hidden) { if (D.sale) { brouillon(); enregistrer(); } return; }
  actif = Date.now(); if (D.sale) await enregistrer(); regarder();
});
// Barre du téléphone au-dessus du clavier.
const vv = window.visualViewport, clavier = () => document.documentElement.style.setProperty("--kb", Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) + "px");
vv?.addEventListener("resize", clavier); vv?.addEventListener("scroll", clavier);
window.__editeur = { regarder, get ed() { return ed; }, deplacer, get plan() { return plan; } };
route();
