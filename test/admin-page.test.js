import { describe, expect, it } from "vitest";
import { EDITOR_HEADERS, editorPage } from "../src/admin/editor-page.js";
import { PAGE_HEADERS, adminPage } from "../src/admin/page.js";

describe("page /admin", () => {
  it("mène à l'éditeur de documents, page sans bibliothèque externe", () => {
    expect(adminPage("test@exemple.fr")).toContain('href="/admin/editeur"');
    expect(editorPage()).toContain('src="/admin/vendor/editeur.js"');
    expect(EDITOR_HEADERS["Content-Security-Policy"]).toMatch(/script-src 'self'/);
  });

  it("propose la page Galaxie et charge sa bibliothèque depuis le Worker", () => {
    const h = adminPage("test@exemple.fr");
    expect(h).toContain('id="ngalaxie"');
    expect(h).toContain("/admin/vendor/galaxie.js");
    expect(PAGE_HEADERS["content-security-policy"] ?? PAGE_HEADERS["Content-Security-Policy"]).toMatch(/script-src 'self'/);
  });

  it("se pilote au clavier dans la Galaxie", () => {
    const h = adminPage("test@exemple.fr");
    expect(h).toContain("KeyW:[0,0,1]");
    expect(h).toContain('removeEventListener("keydown",kd)');
  });

  it("script Canaux : substitut local de __name, inséré par le bundler de wrangler (keepNames)", () => {
    const h = adminPage("test@exemple.fr");
    expect(h).toContain("(()=>{const __name=(f)=>f;(function commClient(");
    expect(h).toContain("window.canauxPage = canauxPage");
  });

  it("réglages : tarifs et coût du plafond recalculés à l'écran quand on change de modèle", () => {
    const h = adminPage("test@exemple.fr");
    expect(h).toContain('id="x-tarifs"');
    expect(h).toContain('["comm_modele", "comm_tokens_jour"].forEach');
  });

  it("trie les souvenirs d'un projet : taille, dates, titre", () => {
    const h = adminPage("test@exemple.fr");
    expect(h).toContain('id="ms"');
    const src = h.slice(h.indexOf("const byTxt="), h.indexOf("const triLu="));
    const { MTRI, memTri } = new Function(src + ";return {MTRI,memTri}")();
    const l = [
      { id: 1, title: "Chapitre 10", content: "abc", created_at: "2026-01-02", updated_at: "2026-03-01" },
      { id: 2, title: "Chapitre 2", content: "abcdef", created_at: "2026-01-03", updated_at: "2026-02-01" },
      { id: 3, title: "Élan", content: "", created_at: "2026-01-01", updated_at: "2026-04-01" },
    ];
    const ids = (k) => memTri(l, k).map((s) => s.id).join();
    expect(Object.fromEntries(Object.keys(MTRI).map((k) => [k, ids(k)]))).toEqual({
      maj: "3,1,2", "maj-asc": "2,1,3", cree: "2,1,3", "cree-asc": "3,1,2",
      taille: "2,1,3", "taille-asc": "3,1,2", titre: "2,1,3", "titre-desc": "3,1,2",
    });
    expect(ids("inconnu")).toBe("3,1,2");
    expect(l.map((s) => s.id).join()).toBe("1,2,3");
  });

  it("propose la déconnexion de Cloudflare Access", () => {
    expect(adminPage("test@exemple.fr")).toContain('href="/cdn-cgi/access/logout"');
  });

  it("a un thème clair et un thème sombre", () => {
    const h = adminPage("test@exemple.fr");
    expect(h).toContain("prefers-color-scheme:dark");
    expect(h).toContain("data-theme=dark");
  });

  it("routeur : chaque écran inscrit sa route, Précédent la rejoue, script valide", () => {
    const h = adminPage("test@exemple.fr");
    for (const t of ['addEventListener("popstate",route)', 'setRoute("taches")', 'setRoute("accueil")', '"projet/"', 'setRoute("canaux/" + cs.tab)', 'setRoute("canaux/fiche/" + ref)', "window.commFiche = ficheView"]) expect(h).toContain(t);
    const scripts = [...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(scripts.length).toBeGreaterThan(0);
    for (const js of scripts) expect(() => new Function(js)).not.toThrow();
  });

  it("page Canaux : mise en route, pannes, réponses en attente, configuration à copier pour l'appli", () => {
    const h = adminPage("test@exemple.fr");
    for (const t of ["Mise en route", "comm-attentes", "Tout traiter", "Copier la configuration", "Chargement des canaux", "Europe/Paris"]) expect(h).toContain(t);
  });

  it("page Canaux V2 : onglets, fiches, ménage, réglages en tableau", () => {
    const h = adminPage("test@exemple.fr");
    for (const t of ["comm-fiches", "Voir les ", "Identités liées", "Réponses attendues", "Pas la même personne", "Fusionner les ", "Plus tard", "comm-expediteurs", "table class=\"rg\"", "Reconnecter Google", "#8b5cf6"]) expect(h).toContain(t);
  });
});
