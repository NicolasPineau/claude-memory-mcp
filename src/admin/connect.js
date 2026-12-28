import { backTo, checkAuthorize, issueCode } from "../auth/oauth.js";
import { listPasskeys, newChallenge, verifyPasskey } from "../auth/passkeys.js";
import { systemAlert } from "../comm/notify.js";
import { jsonErr, jsonOk } from "../util.js";
import { LOCK_HEADERS, LOCK_STYLE, PASSKEY_JS } from "./lock.js";
import { escHtml } from "./page.js";

// ------------------------------------------------------------------ /admin/connexion : relier un compte Claude (OAuth, src/auth/oauth.js)
// Derrière Cloudflare Access, et chaque connexion demande une empreinte. Le compte reçoit les droits de la clé choisie.
const keysOf = async (db) => (await db.prepare("SELECT id, name, can_send FROM api_keys WHERE revoked_at IS NULL ORDER BY created_at, id").all()).results;

export async function connect(request, db, env, url, parts, { at = Date.now() } = {}) {
  if (parts.length === 2 && request.method === "GET") {
    const c = checkAuthorize(Object.fromEntries(url.searchParams), url.origin);
    if (c.fatal) return new Response(page(`<h1>Connexion refusée</h1><p>${escHtml(c.fatal)}</p>`), { status: 400, headers: LOCK_HEADERS });
    if (c.error) return new Response(null, { status: 302, headers: { Location: backTo(c.req, url.origin, { error: c.error }), "Cache-Control": "no-store" } });
    const keys = await keysOf(db), devices = await listPasskeys(db);
    if (!keys.length || !devices.length) return new Response(page(`<h1>Pas encore prêt</h1><p>${devices.length ? "Crée d'abord une clé" : "Ajoute d'abord ton empreinte"} dans <a href="/admin#cles">/admin › Clés</a>, puis relance la connexion depuis Claude.</p>`), { headers: LOCK_HEADERS });
    return new Response(page(`<h1>Relier un compte Claude ?</h1><p>Ce compte pourra lire et modifier ta mémoire, messages compris, selon les droits choisis.</p>
<p class="m">Continue seulement si tu viens toi-même de toucher « Connecter » dans Claude. Retour vers : <b>${escHtml(new URL(c.req.redirect_uri).hostname)}</b></p>
<label for="k">Droits de ce compte</label><select id="k"><option value="">Choisis…</option>${keys.map((k) => `<option value="${k.id}">${escHtml(k.name)}${k.can_send ? " (peut préparer des messages WhatsApp)" : ""}</option>`).join("")}</select>
<button class="p" id="ok">Relier avec mon empreinte</button><button id="no">Refuser</button><p id="s" role="status"></p>
<script>${PASSKEY_JS}
const q=Object.fromEntries(new URLSearchParams(location.search));
$("ok").onclick=()=>step($("ok"),async()=>{const cle=Number($("k").value);if(!cle)throw new Error("Choisis d'abord les droits.");const o=await post("/admin/connexion/defi",{cle});location.href=(await post("/admin/connexion/valider",{demande:q,cle,empreinte:await sign(o)})).url});
$("no").onclick=()=>step($("no"),async()=>{location.href=(await post("/admin/connexion/refuser",{demande:q})).url});</script>`), { headers: LOCK_HEADERS });
  }
  if (parts.length !== 3 || request.method !== "POST") return jsonErr(405, "Méthode non autorisée.");
  let b;
  try { b = await request.json(); } catch { return jsonErr(400, "Requête invalide."); }
  const key = (await keysOf(db)).find((k) => k.id === Number(b.cle));
  if (parts[2] === "defi") return key ? jsonOk({ ok: true, defi: await newChallenge(db, "connexion", key.id, at), ids: (await listPasskeys(db)).map((k) => k.cred_id) }) : jsonErr(400, "Choisis d'abord les droits.");
  const c = checkAuthorize(b.demande || {}, url.origin);
  if (c.fatal || c.error) return jsonErr(400, c.fatal || "Demande de connexion invalide : relance-la depuis Claude.");
  if (parts[2] === "refuser") return jsonOk({ ok: true, url: backTo(c.req, url.origin, { error: "access_denied" }) });
  if (parts[2] !== "valider") return jsonErr(404, "Étape inconnue.");
  if (!key) return jsonErr(400, "Choisis d'abord les droits.");
  const v = await verifyPasskey(db, b.empreinte, { origin: url.origin, purpose: "connexion", ref: key.id, at });
  if (v.error) return jsonErr(403, `Refusé : ${v.error}.`);
  const code = await issueCode(db, c.req, key.id, at);
  await systemAlert(db, env, `connexion-${at}`, `Un compte Claude vient d'être relié à Memory avec les droits « ${key.name} ». Si ce n'est pas toi, coupe-le tout de suite dans /admin › Clés.`, { period: "once", priority: 5 });
  return jsonOk({ ok: true, url: backTo(c.req, url.origin, { code }) });
}

const page = (body) => `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Relier Claude à Memory</title><style>${LOCK_STYLE}</style></head><body><section>${body}</section></body></html>`;
