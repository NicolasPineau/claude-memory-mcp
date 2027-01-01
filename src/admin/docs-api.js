import { MAX_FILE_MB } from "../config.js";
import { reindex, touchProject } from "../db/memories.js";
import { bytesToChunks, fileBytes, r2Key, storeFile, versionPrefix } from "../files/storage.js";
import { cleanName, jsonOk, now } from "../util.js";

// ------------------------------------------------------------------ documents de l'éditeur (/admin/editeur)
// Un document est un fichier Markdown ou texte (clé « f-<id> ») ou un souvenir (clé « s-<numéro> »).
// Chaque enregistrement donne la version lue au départ (SHA-256 du contenu) : si le document a changé entre-temps, il est refusé (409).
// Historique : l'ancien contenu est copié dans R2 (v/<clé>/<date>) quand l'éditeur pose un jalon ; KEEP copies gardées.
export const MAX_DOC = 2 * 1024 * 1024;
export const KEEP = 40;
const EDITABLE = /\.(md|markdown|txt)$/i;
const enc = new TextEncoder();

async function hash(text) {
  const d = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function load(db, env, cle, fail) {
  const m = /^(?:f-([a-f0-9]{12})|s-(\d+))$/.exec(cle || "");
  if (!m) fail(404, "Document introuvable.");
  if (m[2]) {
    const s = await db.prepare("SELECT m.*, p.name AS projet FROM memories m LEFT JOIN projects p ON p.id = m.project_id WHERE m.id = ?").bind(Number(m[2])).first();
    if (!s) fail(404, "Souvenir introuvable.");
    return { row: s, souvenir: true, titre: s.title, contenu: s.content, date: s.updated_at };
  }
  const f = await db.prepare("SELECT f.*, p.name AS projet FROM files f LEFT JOIN projects p ON p.id = f.project_id WHERE f.id = ?").bind(m[1]).first();
  if (!f || !EDITABLE.test(f.filename)) fail(404, "Document introuvable.");
  if (f.size > MAX_DOC) fail(413, "Document trop long pour l'éditeur (2 Mo au maximum).");
  let contenu, etag = null, date = f.created_at;
  if (f.storage === "r2") {
    const o = await env.FILES?.get(r2Key(f.id));
    if (!o) fail(404, "Contenu du document introuvable.");
    contenu = await o.text(); etag = o.etag; date = o.uploaded.toISOString();
  } else contenu = new TextDecoder().decode(await fileBytes(db, env.FILES, f));
  return { row: f, souvenir: false, titre: f.filename, contenu, etag, date };
}

const view = async (cle, d) => ({ cle, titre: d.titre, contenu: d.contenu, version: await hash(d.contenu), etat: d.souvenir ? d.date : d.etag, date: d.date, projet: d.row.projet || null, projet_id: d.row.project_id, groupe_id: d.row.group_id, souvenir: d.souvenir });

async function keepVersion(env, cle, contenu) {
  if (!env.FILES || !contenu) return;
  await env.FILES.put(versionPrefix(cle) + new Date().toISOString(), contenu, { httpMetadata: { contentType: "text/markdown" } });
  const { objects } = await env.FILES.list({ prefix: versionPrefix(cle), limit: 1000 });
  const old = objects.map((o) => o.key).sort().slice(0, -KEEP);
  if (old.length) await env.FILES.delete(old);
}

// Rend la marque du nouveau contenu (etag R2, ou date du souvenir), comparée par l'éditeur ouvert pour savoir si le document a changé.
async function save(db, env, cle, d, contenu, fail) {
  let etat = null;
  if (d.souvenir) {
    etat = now();
    const r = await db.prepare("UPDATE memories SET content = ?, updated_at = ? WHERE id = ? AND content = ?").bind(contenu, etat, d.row.id, d.contenu).run();
    if (!r.meta.changes) fail(409, "Le document a changé pendant l'enregistrement.");
    await reindex(db, d.row.id);
  } else {
    const bytes = enc.encode(contenu);
    if (env.FILES) {
      // Écriture refusée par R2 si quelqu'un a enregistré entre la lecture et maintenant.
      const o = await env.FILES.put(r2Key(d.row.id), bytes, { httpMetadata: { contentType: d.row.mime }, ...(d.etag ? { onlyIf: { etagMatches: d.etag } } : {}) });
      if (!o) fail(409, "Le document a changé pendant l'enregistrement.");
      etat = o.etag;
      await db.batch([
        db.prepare("UPDATE files SET size = ?, storage = 'r2' WHERE id = ?").bind(bytes.length, d.row.id),
        ...(d.row.storage === "r2" ? [] : [db.prepare("DELETE FROM file_chunks WHERE file_id = ?").bind(d.row.id)]),
      ]);
    } else {
      await db.batch([
        db.prepare("DELETE FROM file_chunks WHERE file_id = ?").bind(d.row.id),
        ...bytesToChunks(bytes).map((data, k) => db.prepare("INSERT INTO file_chunks(file_id, idx, data) VALUES (?,?,?)").bind(d.row.id, k, data)),
        db.prepare("UPDATE files SET size = ? WHERE id = ?").bind(bytes.length, d.row.id),
      ]);
    }
  }
  await touchProject(db, d.row.project_id);
  return etat;
}

// Modification ciblée par Claude (outil edit_file) : chaque « ancien » doit être présent une seule fois, sinon rien n'est écrit.
// Appliquée au contenu du moment, donc sans effacer ce que l'éditeur vient d'enregistrer ; reprise si quelqu'un enregistre en même temps.
export async function editDocument(db, env, id, { remplacements = [], ajout = "" }) {
  const cle = "f-" + id, fail = (status, msg) => { throw Object.assign(new Error(msg), { status }); };
  for (let essai = 1; ; essai++) {
    try {
      const d = await load(db, env, cle, fail);
      let t = d.contenu;
      remplacements.forEach((r, i) => {
        const ancien = String(r?.ancien ?? ""), n = ancien ? t.split(ancien).length - 1 : 0;
        if (n !== 1) fail(400, `remplacement ${i + 1} : texte ${n ? `présent ${n} fois, donne un passage plus long` : "introuvable, relis le fichier"}. Rien n'a été modifié.`);
        t = t.replace(ancien, () => String(r.nouveau ?? ""));
      });
      if (ajout) t = t.trimEnd() + "\n\n" + String(ajout).trim() + "\n";
      if (t === d.contenu) fail(400, "aucun changement demandé.");
      if (!t.trim()) fail(400, "le document serait vide.");
      if (enc.encode(t).length > MAX_DOC) fail(413, "document trop long (2 Mo au maximum).");
      await keepVersion(env, cle, d.contenu);
      await save(db, env, cle, d, t, fail);
      return { titre: d.titre, taille: enc.encode(t).length };
    } catch (e) { if (e.status !== 409 || essai >= 3) throw e; }
  }
}

// `aide` : { fail(status, message), readJson, placementFrom } de src/admin/api.js.
export async function docsApi(request, db, [res, cle], url, env, { fail, readJson, placementFrom }) {
  const m = request.method;
  if (res === "documents" && !cle && m === "GET") {
    const f = (await db.prepare("SELECT f.id, f.filename, f.size, f.created_at, f.project_id, f.group_id, f.description, p.name AS projet FROM files f LEFT JOIN projects p ON p.id = f.project_id WHERE f.size <= ? AND (f.filename LIKE '%.md' OR f.filename LIKE '%.markdown' OR f.filename LIKE '%.txt')").bind(MAX_DOC).all()).results;
    const s = (await db.prepare("SELECT m.id, m.title, LENGTH(m.content) AS size, m.updated_at, m.project_id, m.group_id, p.name AS projet FROM memories m LEFT JOIN projects p ON p.id = m.project_id").all()).results;
    return jsonOk({ documents: [
      ...f.map((x) => ({ cle: "f-" + x.id, titre: x.filename, taille: x.size, date: x.created_at, projet: x.projet, projet_id: x.project_id, description: x.description, souvenir: false })),
      ...s.map((x) => ({ cle: "s-" + x.id, titre: x.title, taille: x.size, date: x.updated_at, projet: x.projet, projet_id: x.project_id, description: "", souvenir: true })),
    ].sort((a, b) => b.date.localeCompare(a.date)) });
  }
  if (res === "documents" && !cle && m === "POST") {
    const b = await readJson(request), titre = String(b.titre || "").trim();
    if (!titre) fail(400, "Donne un titre au document.");
    const place = await placementFrom(db, b.projet_id, b.groupe_id);
    const r = await storeFile(db, env.FILES, { name: cleanName(titre).replace(/\.(md|markdown|txt)$/i, "") + ".md", mime: "text/markdown", bytes: enc.encode(`# ${titre}\n`), projectId: place.projectId, groupId: place.groupId });
    return jsonOk({ ok: true, cle: "f-" + r.id });
  }
  if (res === "documents" && cle && m === "GET") return jsonOk(await view(cle, await load(db, env, cle, fail)));
  if (res === "documents" && cle && m === "PUT") {
    if (Number(request.headers.get("Content-Length") || 0) > MAX_DOC * 2) fail(413, `Document trop long (2 Mo au maximum, fichiers : ${MAX_FILE_MB} Mo).`);
    const b = await readJson(request), contenu = String(b.contenu ?? "");
    if (!contenu.trim()) fail(400, "Un document vide n'est pas enregistré.");
    if (enc.encode(contenu).length > MAX_DOC) fail(413, "Document trop long (2 Mo au maximum).");
    const d = await load(db, env, cle, fail);
    if ((await hash(d.contenu)) !== b.version) fail(409, "Ce document a été modifié ailleurs.");
    let etat = d.souvenir ? d.date : d.etag;
    if (contenu !== d.contenu) {
      if (b.jalon) await keepVersion(env, cle, d.contenu);
      etat = await save(db, env, cle, d, contenu, fail);
    }
    return jsonOk({ ok: true, version: await hash(contenu), etat });
  }
  if (res === "documents" && cle && m === "PATCH") {
    const b = await readJson(request), d = await load(db, env, cle, fail), titre = String(b.titre || "").trim();
    if (!titre) fail(400, "Le titre ne peut pas être vide.");
    if (d.souvenir) {
      await db.prepare("UPDATE memories SET title = ?, updated_at = ? WHERE id = ?").bind(titre, now(), d.row.id).run();
      await reindex(db, d.row.id);
      return jsonOk({ ok: true, titre });
    }
    const nom = cleanName(EDITABLE.test(titre) ? titre : titre + (/\.[a-z]+$/i.exec(d.row.filename)?.[0] || ".md"));
    await db.prepare("UPDATE files SET filename = ? WHERE id = ?").bind(nom, d.row.id).run();
    return jsonOk({ ok: true, titre: nom });
  }
  if (res === "documents-etat" && cle && m === "GET") {
    const id = cle.slice(2);
    if (cle.startsWith("s-")) return jsonOk({ etat: (await db.prepare("SELECT updated_at FROM memories WHERE id = ?").bind(Number(id)).first())?.updated_at ?? null });
    return jsonOk({ etat: /^[a-f0-9]{12}$/.test(id) ? (await env.FILES?.head(r2Key(id)))?.etag ?? null : null });
  }
  if (res === "documents-versions" && cle && m === "GET") {
    await load(db, env, cle, fail);
    if (!env.FILES) return jsonOk({ versions: [] });
    const date = url.searchParams.get("date");
    if (date) {
      const o = await env.FILES.get(versionPrefix(cle) + date);
      if (!o) fail(404, "Version introuvable.");
      return jsonOk({ date, contenu: await o.text() });
    }
    const { objects } = await env.FILES.list({ prefix: versionPrefix(cle), limit: 1000 });
    return jsonOk({ versions: objects.map((o) => ({ date: o.key.slice(versionPrefix(cle).length), taille: o.size })).sort((a, b) => b.date.localeCompare(a.date)) });
  }
  return null;
}

