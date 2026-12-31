import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
const { window } = new JSDOM("<!doctype html>");
for (const k of ["document", "Node", "Element", "HTMLElement", "DOMParser", "MutationObserver", "DocumentFragment", "Text"]) globalThis[k] = window[k];
globalThis.window = window;
const { MarkdownManager } = await import("@tiptap/markdown");
const { baseExtensions, faithful, markedOptions, tidy } = await import("./md.js");
const m = new MarkdownManager({ extensions: baseExtensions(), markedOptions });
export const rt = (s) => tidy(m.serialize(m.parse(s)));

const DOC = `# Titre

> **Mode d'emploi.** Les lignes **[À DÉCIDER : …]** signalent un trou, et \`fichier.md\` reste du code.

## Partie 1

— Qui a tiré ?

*Un silence pèse.*

- un
- deux
  - deux bis

1. premier
2. second

- [ ] à faire
- [x] fait

| Écarté | Raison |
|---|---|
| Six archipels | Cinq |

![Une carte](/admin/fichiers/abc123?voir)

[un lien](https://exemple.fr) et ~~barré~~

---

\`\`\`js
const a = [1];
\`\`\`
`;
test("un document courant ressort à l'identique", () => assert.equal(rt(DOC), DOC));
test("les retours à la ligne simples d'un souvenir sont gardés", () => assert.equal(rt("DÉCISIONS\n- une\n- deux\n\nSuite :\nligne 2\n"), "DÉCISIONS\n\n- une\n- deux\n\nSuite :\nligne 2\n"));
test("un second passage ne change plus rien", () => { const o = rt(DOC); assert.equal(rt(o), o); });
test("un texte perdu est détecté", () => { assert.ok(faithful("a **b** c", "a b c")); assert.ok(!faithful("a b c", "a c")); });
for (const f of (process.env.DOCS || "").split(":").filter(Boolean)) test("document réel " + f, () => {
  for (const s of readFileSync(f, "utf8").split(/<<<#\d+>>>\n/).filter(Boolean)) { const o = rt(s); assert.ok(faithful(s, o), "texte perdu : " + s.slice(0, 80)); assert.equal(rt(o), o, "instable : " + s.slice(0, 80)); }
});

const { fusion } = await import("./merge.js");
const B = "# T\n\nun\n\ndeux\n\n- a\n- b\n\ntrois\n";
test("fusion : paragraphes différents, puces voisines", () => {
  assert.equal(fusion(B, B.replace("un", "UN"), B.replace("trois", "TROIS")), B.replace("un", "UN").replace("trois", "TROIS"));
  assert.equal(fusion(B, B.replace("- a", "- A"), B.replace("- b", "- B")), B.replace("- a", "- A").replace("- b", "- B"));
  assert.equal(fusion(B, B.replace("un", "UN"), B + "\nfin\n"), B.replace("un", "UN") + "\nfin\n");
  assert.equal(fusion(B, B.replace("un\n\n", ""), B.replace("trois", "3")), B.replace("un\n\n", "").replace("trois", "3"));
});
test("fusion : ajouts au même endroit, tous gardés ; même changement une seule fois", () => {
  const x = fusion(B, B + "\nmoi\n", B + "\nlui\n"); assert.ok(x.includes("moi\n\nlui"));
  assert.equal(fusion(B, B.replace("un", "1"), B.replace("un", "1").replace("trois", "3")), B.replace("un", "1").replace("trois", "3"));
});
test("fusion : même paragraphe modifié des deux côtés, on demande", () => {
  assert.equal(fusion(B, B.replace("deux", "DEUX"), B.replace("deux", "2")), null);
  assert.equal(fusion(B, B.replace("deux\n\n", ""), B.replace("deux", "2")), null);
});
