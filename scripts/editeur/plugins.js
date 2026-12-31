// Extensions propres à l'éditeur : recherche, passages à décider, images avec légende, raccourcis.
import { Extension } from "@tiptap/core";
import Image from "@tiptap/extension-image";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export const DECIDE = /^\s*\[À DÉCIDER/i;
const fold = (s) => [...Array(s.length).keys()].map((i) => { const c = s[i] === "’" ? "'" : s[i], n = c.normalize("NFD")[0].toLowerCase(); return n.length === 1 ? n : c; }).join("");

export const searchKey = new PluginKey("recherche");
export function findAll(doc, q) {
  const out = [], needle = fold(q);
  if (needle) doc.descendants((n, pos) => {
    if (!n.isTextblock) return;
    const t = fold(n.textBetween(0, n.content.size, "\n", "\ufffc"));
    for (let i = t.indexOf(needle); i >= 0; i = t.indexOf(needle, i + needle.length)) out.push({ from: pos + 1 + i, to: pos + 1 + i + needle.length });
    return false;
  });
  return out;
}
const decide = (doc) => { const d = []; doc.descendants((n, pos) => { if (n.type.name === "blockquote" && DECIDE.test(n.textContent)) { d.push(Decoration.node(pos, pos + n.nodeSize, { class: "decide" })); return false; } return !n.isTextblock; }); return DecorationSet.create(doc, d); };

export const Outils = Extension.create({
  name: "outils",
  addOptions: () => ({ keys: {} }),
  addKeyboardShortcuts() {
    const move = (dir) => ({ editor }) => {
      const { state, view } = editor, { $from } = state.selection;
      if (!$from.depth) return false;
      const i = $from.index(0), pos = $from.before(1), node = state.doc.child(i), j = i + dir;
      if (j < 0 || j >= state.doc.childCount) return true;
      const other = state.doc.child(j), to = dir < 0 ? pos - other.nodeSize : pos + other.nodeSize, off = state.selection.from - pos;
      const tr = state.tr.delete(pos, pos + node.nodeSize).insert(to, node);
      view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(to + off))).scrollIntoView());
      return true;
    };
    return { "Alt-ArrowUp": move(-1), "Alt-ArrowDown": move(1), ...this.options.keys };
  },
  addProseMirrorPlugins: () => [
    new Plugin({ key: new PluginKey("decider"), state: { init: (_, s) => decide(s.doc), apply: (tr, v) => (tr.docChanged ? decide(tr.doc) : v) }, props: { decorations(s) { return this.getState(s); } } }),
    new Plugin({
      key: searchKey,
      state: {
        init: () => ({ q: "", cur: 0, list: [], set: DecorationSet.empty }),
        apply(tr, v, _, s) {
          const m = tr.getMeta(searchKey);
          if (!m && !(tr.docChanged && v.q)) return v;
          const q = m?.q ?? v.q, list = m?.q != null || tr.docChanged ? findAll(s.doc, q) : v.list, cur = list.length ? (((m?.cur ?? v.cur) % list.length) + list.length) % list.length : 0;
          return { q, cur, list, set: DecorationSet.create(s.doc, list.map((r, i) => Decoration.inline(r.from, r.to, { class: i === cur ? "hit cur" : "hit" }))) };
        },
      },
      props: { decorations(s) { return this.getState(s).set; } },
    }),
  ],
});

// Image avec sa légende (le texte alternatif du Markdown).
export const Figure = Image.extend({
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("figure"), img = document.createElement("img"), cap = document.createElement("figcaption");
      const paint = (n) => { if (img.getAttribute("src") !== n.attrs.src) img.src = n.attrs.src || ""; img.alt = cap.textContent = n.attrs.alt || ""; };
      img.loading = "lazy"; dom.append(img, cap); paint(node);
      return { dom, update: (n) => n.type.name === "image" && (paint(n), true), ignoreMutation: () => true };
    };
  },
});
