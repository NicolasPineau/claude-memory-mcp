import { beforeEach, describe, expect, it } from "vitest";
import { KEEP } from "../src/admin/docs-api.js";
import { r2Key, versionPrefix } from "../src/files/storage.js";
import { MASTER, admin, call, env, schema } from "./helpers.js";

beforeEach(schema);
const attach = async (nom, txt) => "f-" + (await call(MASTER, "attach_file", { nom_fichier: nom, contenu_texte: txt })).match(/id=([a-f0-9]{12})/)[1];
const versions = async (cle) => (await env.FILES.list({ prefix: versionPrefix(cle) })).objects;

describe("documents de l'éditeur", () => {
  it("liste les fichiers texte et les souvenirs, pas les images", async () => {
    await attach("cours.md", "# Cours"); await attach("photo.png", "x");
    await call(MASTER, "remember", { titre: "Une note", contenu: "bonjour" });
    expect((await admin("GET", "documents")).documents.map((d) => d.titre).sort()).toEqual(["Une note", "cours.md"]);
  });

  it("enregistre un fichier au même identifiant, et Claude relit la nouvelle version", async () => {
    const cle = await attach("cours.md", "# Été");
    const d = await admin("GET", "documents/" + cle);
    const r = await admin("PUT", "documents/" + cle, { contenu: "# Été\n\nà l'étang\n", version: d.version });
    expect(r.ok).toBe(true);
    expect(await call(MASTER, "read_file", { id: cle.slice(2), mode: "contenu" })).toContain("à l'étang");
    expect((await env.DB.prepare("SELECT size FROM files WHERE id = ?").bind(cle.slice(2)).first()).size).toBe(new TextEncoder().encode("# Été\n\nà l'étang\n").length);
    expect((await admin("GET", "documents/" + cle)).version).toBe(r.version);
  });

  it("refuse d'écraser une modification faite ailleurs", async () => {
    const cle = await attach("cours.md", "un"), d = await admin("GET", "documents/" + cle);
    await admin("PUT", "documents/" + cle, { contenu: "deux", version: d.version });
    expect((await admin("PUT", "documents/" + cle, { contenu: "trois", version: d.version })).status).toBe(409);
    expect(await (await env.FILES.get(r2Key(cle.slice(2)))).text()).toBe("deux");
  });

  it("enregistre un souvenir et met à jour la recherche", async () => {
    const id = (await call(MASTER, "remember", { titre: "Note", contenu: "avant" })).match(/#(\d+)/)[1];
    const d = await admin("GET", "documents/s-" + id);
    expect((await admin("PUT", "documents/s-" + id, { contenu: "ékranoplane", version: d.version })).ok).toBe(true);
    expect(await call(MASTER, "recall", { requete: "ékranoplane" })).toContain("#" + id);
  });

  it("garde l'historique sur demande, plafonné, et l'efface avec le document", async () => {
    const cle = await attach("cours.md", "v0");
    let v = (await admin("GET", "documents/" + cle)).version;
    v = (await admin("PUT", "documents/" + cle, { contenu: "v1", version: v })).version;
    expect(await versions(cle)).toHaveLength(0);
    for (let i = 0; i < KEEP + 2; i++) await env.FILES.put(versionPrefix(cle) + `2020-01-01T00:00:${String(i).padStart(2, "0")}`, "x");
    await admin("PUT", "documents/" + cle, { contenu: "v2", version: v, jalon: true });
    expect(await versions(cle)).toHaveLength(KEEP);
    const l = (await admin("GET", "documents-versions/" + cle)).versions;
    expect((await admin("GET", `documents-versions/${cle}?date=${encodeURIComponent(l[0].date)}`)).contenu).toBe("v1");
    await admin("DELETE", "fichiers/" + cle.slice(2));
    expect(await versions(cle)).toHaveLength(0);
  });

  it("crée, renomme, et refuse un contenu vide", async () => {
    const g = (await env.DB.prepare("SELECT id FROM groups WHERE name = 'Perso'").first()).id;
    const { cle } = await admin("POST", "documents", { titre: "Chapitre 1 : l'aube", groupe_id: g });
    const d = await admin("GET", "documents/" + cle);
    expect(d.contenu).toBe("# Chapitre 1 : l'aube\n");
    expect((await admin("PATCH", "documents/" + cle, { titre: "Aube" })).titre).toBe("Aube.md");
    expect((await admin("PUT", "documents/" + cle, { contenu: "  ", version: d.version })).status).toBe(400);
    expect((await admin("GET", "documents/f-inconnu")).status).toBe(404);
  });

  it("edit_file modifie en place, garde ce que l'éditeur vient d'enregistrer, et change la marque", async () => {
    const cle = await attach("cours.md", "Un\n\nDeux\n\nTrois\n"), id = cle.slice(2), d = await admin("GET", "documents/" + cle);
    await admin("PUT", "documents/" + cle, { contenu: "Un\n\nDeux de Nicolas\n\nTrois\n", version: d.version });
    const avant = (await admin("GET", "documents-etat/" + cle)).etat;
    expect(await call(MASTER, "edit_file", { id, remplacements: [{ ancien: "Trois", nouveau: "$& de Claude" }], ajout: "Quatre" })).toMatch(/^ok/);
    const f = await admin("GET", "documents/" + cle);
    expect(f.contenu).toBe("Un\n\nDeux de Nicolas\n\n$& de Claude\n\nQuatre\n");
    expect(f.etat).not.toBe(avant);
    expect((await admin("GET", "documents-etat/" + cle)).etat).toBe(f.etat);
    expect(await versions(cle)).toHaveLength(1);
  });

  it("edit_file : tout ou rien, et droits respectés", async () => {
    const id = (await attach("cours.md", "a a b")).slice(2);
    expect(await call(MASTER, "edit_file", { id, remplacements: [{ ancien: "b", nouveau: "c" }, { ancien: "a", nouveau: "x" }] })).toMatch(/présent 2 fois/);
    expect(await call(MASTER, "edit_file", { id, remplacements: [{ ancien: "zzz", nouveau: "" }] })).toMatch(/introuvable/);
    expect(await call(MASTER, "read_file", { id, mode: "contenu" })).toMatch(/a a b$/);
    expect(await call(MASTER, "edit_file", { id: "000000000000", ajout: "x" })).toMatch(/introuvable/);
  });
});
