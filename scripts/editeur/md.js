// Markdown <-> éditeur : extensions TipTap, et remise au propre de la sortie pour qu'ouvrir puis enregistrer ne réécrive pas le document.
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import Image from "@tiptap/extension-image";

// Pas de souligné : il n'existe pas en Markdown.
export const baseExtensions = () => [
  StarterKit.configure({ underline: false, trailingNode: false, link: { openOnClick: false, autolink: true, defaultProtocol: "https" }, heading: { levels: [1, 2, 3, 4] } }),
  TableKit.configure({ table: { resizable: false } }),
  TaskList, TaskItem.configure({ nested: true }), Image,
];
// Un retour à la ligne simple reste un retour à la ligne (les souvenirs sont écrits ainsi).
export const markedOptions = { gfm: true, breaks: true };

const cells = (l) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());
export function tidy(md) {
  const out = [];
  let fence = null, item = 0; // item : retrait du texte de la puce en cours
  for (let l of md.replace(/\r\n?/g, "\n").split("\n")) {
    const f = /^[\s>]*(```+|~~~+)/.exec(l);
    if (f) { if (!fence) fence = f[1]; else if (f[1].startsWith(fence)) fence = null; out.push(l.trimEnd()); continue; }
    if (fence) { out.push(l); continue; }
    l = l.replace(/&nbsp;/g, "\u00a0").replace(/[ \t]+$/, "");
    if (/^\s*>+$/.test(l) && /^\s*>/.test(out.at(-1) || "") === false) continue; // ligne « > » isolée
    if (/^\|.*\|$/.test(l)) l = cells(l).every((c) => /^:?-+:?$/.test(c)) ? "|" + cells(l).map((c) => c.replace(/-+/, "---")).join("|") + "|" : "| " + cells(l).join(" | ") + " |";
    // Crochets échappés sans nécessité : [À DÉCIDER : …] reste lisible (un vrai lien ou une référence garde sa protection).
    l = l.replace(/\\\[((?:[^\[\]\\]|\\(?![\[\]]))*)\\\](?![(\[:])/g, (m, t) => (/^[ xX]$/.test(t) ? m : `[${t}]`));
    const li = /^(\s*)([-*+]|\d+[.)]) (\[[ xX]\] )?/.exec(l);
    if (li) item = li[1].length + li[2].length + 1;
    else if (!l) item = 0;
    else if (item) l = " ".repeat(item) + l.trim(); // suite d'une puce après un retour à la ligne
    if (!l && !out.at(-1)) continue; // jamais deux lignes vides de suite
    out.push(l);
  }
  return out.join("\n").trim() + "\n";
}

// Lettres et chiffres seuls : sert à vérifier que rien ne se perd entre le fichier et l'éditeur.
export const letters = (s) => (s.normalize("NFC").replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, " ").match(/[\p{L}\p{N}]/gu) || []).join("");
export const faithful = (source, output) => letters(source.replace(/^(\s*)\d+[.)] /gm, "$1")) === letters(output.replace(/^(\s*)\d+[.)] /gm, "$1"));
