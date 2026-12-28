import { listPasskeys, newChallenge, registerPasskey, verifyPasskey } from "../auth/passkeys.js";
import { sha256hex } from "../auth/keys.js";
import { systemAlert } from "../comm/notify.js";
import { jsonErr, jsonOk, now, randomToken } from "../util.js";

// ------------------------------------------------------------------ verrou de /admin : empreinte, en plus de Cloudflare Access
// Dès qu'un appareil est enregistré, /admin demande une clé d'accès (Touch ID, empreinte), puis reste ouvert 12 h dans ce
// navigateur. Un nouvel appareil s'ajoute avec un code à 8 chiffres, créé depuis un appareil déjà admis.
// Tous les appareils perdus : variable ADMIN_SANS_EMPREINTE = « true » sur le Worker (tableau de bord Cloudflare).
export const SESSION_MS = 12 * 3600_000;
export const INVITE_MS = 10 * 60_000;
export const MAX_TRIES = 5;
const COOKIE = "__Host-memoire";

const cookieOf = (request) => /(?:^|;\s*)__Host-memoire=([\w-]{43})(?:;|$)/.exec(request.headers.get("Cookie") || "")?.[1];

async function openSession(db, passkeyId, email, at) {
  const t = randomToken();
  await db.batch([
    db.prepare("DELETE FROM admin_sessions WHERE expires_at < ?").bind(at),
    db.prepare("INSERT INTO admin_sessions(token_hash, passkey_id, email, expires_at) VALUES (?,?,?,?)").bind(await sha256hex(t), passkeyId, email, at + SESSION_MS),
  ]);
  const r = jsonOk({ ok: true });
  r.headers.append("Set-Cookie", `${COOKIE}=${t}; Path=/; Max-Age=${SESSION_MS / 1000}; Secure; HttpOnly; SameSite=Lax`);
  return r;
}

export async function hasSession(db, request, email, at = Date.now()) {
  const t = cookieOf(request);
  return !!t && !!(await db.prepare("SELECT 1 FROM admin_sessions s JOIN passkeys p ON p.id = s.passkey_id WHERE s.token_hash = ? AND s.email = ? AND s.expires_at > ? AND p.revoked_at IS NULL").bind(await sha256hex(t), email, at).first());
}

export async function closeSession(db, request) {
  const t = cookieOf(request);
  if (t) await db.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").bind(await sha256hex(t)).run();
  const r = jsonOk({ ok: true });
  r.headers.append("Set-Cookie", `${COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`);
  return r;
}

// Code d'ajout d'un appareil : un seul valable à la fois, 10 min, un usage, 5 essais.
export async function newInvite(db, at = Date.now()) {
  let n;
  do { n = crypto.getRandomValues(new Uint32Array(1))[0]; } while (n >= 4_200_000_000); // tirage sans biais
  const code = String(n % 100_000_000).padStart(8, "0");
  await db.batch([
    db.prepare("DELETE FROM passkey_challenges WHERE purpose = 'invitation'"),
    db.prepare("INSERT INTO passkey_challenges(challenge, purpose, ref, expires_at) VALUES (?, 'invitation', 0, ?)").bind(await sha256hex("invitation:" + code), at + INVITE_MS),
  ]);
  return code;
}

async function takeInvite(db, code, at) {
  const ok = await db.prepare("DELETE FROM passkey_challenges WHERE challenge = ? AND purpose = 'invitation' AND expires_at >= ? AND ref < ? RETURNING ref").bind(await sha256hex("invitation:" + String(code ?? "").replace(/\s/g, "")), at, MAX_TRIES).first();
  if (!ok) await db.prepare("UPDATE passkey_challenges SET ref = ref + 1 WHERE purpose = 'invitation'").run();
  return !!ok;
}

export async function announceDevice(db, env, r) {
  await systemAlert(db, env, `empreinte-${r.id}`, `Nouvel appareil autorisé : « ${r.name} ». Si ce n'est pas toi, retire-le tout de suite dans /admin › Clés.`, { period: "once", priority: 5 });
}

// Renvoie null si l'entrée est permise, sinon la réponse à rendre (page de verrou, ou étapes du déverrouillage).
export async function lock(request, db, env, url, parts, email, { at = Date.now() } = {}) {
  const post = request.method === "POST", step = parts[1] === "entree" ? parts[2] || "" : null;
  if (step === null) {
    if (String(env.ADMIN_SANS_EMPREINTE || "").toLowerCase() === "true") return null;
    if (!(await listPasskeys(db)).length) return null; // premier appareil : Access seul, le temps de l'enregistrer
    if (await hasSession(db, request, email, at)) return null;
    if (parts.length === 1 && request.method === "GET") return new Response(lockPage(), { headers: LOCK_HEADERS });
    return jsonErr(401, "Administration verrouillée : recharge la page et valide avec ton empreinte.");
  }
  if (!post) return jsonErr(405, "Méthode non autorisée.");
  if (step === "sortir") return closeSession(db, request);
  if (step === "defi") return jsonOk({ ok: true, defi: await newChallenge(db, "admin", 0, at), ids: (await listPasskeys(db)).map((k) => k.cred_id) });
  if (step === "defi-ajout") return jsonOk({ ok: true, defi: await newChallenge(db, "enregistrer", 0, at), ids: [] });
  let b;
  try { b = await request.json(); } catch { return jsonErr(400, "Requête invalide."); }
  if (step === "ouvrir") {
    const v = await verifyPasskey(db, b, { origin: url.origin, purpose: "admin", ref: 0, at });
    return v.error ? jsonErr(403, `Refusé : ${v.error}.`) : openSession(db, v.passkey.id, email, at);
  }
  if (step === "ajouter") {
    if (!(await takeInvite(db, b.code, at))) return jsonErr(403, "Code faux ou expiré.");
    const r = await registerPasskey(db, b, { origin: url.origin, at });
    if (r.error) return jsonErr(400, `Appareil non enregistré : ${r.error}. Demande un nouveau code.`);
    await announceDevice(db, env, r);
    return openSession(db, r.id, email, at);
  }
  return jsonErr(404, "Étape inconnue.");
}

export const LOCK_HEADERS = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'" };

export const LOCK_STYLE = `:root{color-scheme:light dark;--bg:#f6f6f4;--card:#fff;--txt:#1d1d1b;--mut:#6b6b66;--bd:#e3e2dd}@media(prefers-color-scheme:dark){:root{--bg:#1c1c1a;--card:#262624;--txt:#eceae4;--mut:#9b9a94;--bd:#3a3936}}
*{box-sizing:border-box}body{margin:0;padding:16px;font:17px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--txt)}section{max-width:480px;margin:6vh auto 0;background:var(--card);border:1px solid var(--bd);border-radius:12px;padding:18px}
h1{font-size:1.3rem;margin:0 0 6px}p{margin:0 0 12px}.m{color:var(--mut);font-size:.95rem}label{display:block;font-size:.9rem;color:var(--mut);margin:10px 0 4px}input,select{font:inherit;width:100%;padding:11px;border-radius:10px;border:1px solid var(--bd);background:var(--bg);color:var(--txt)}
button{font:inherit;width:100%;padding:13px;border-radius:10px;border:1px solid var(--bd);background:var(--card);color:var(--txt);margin-top:12px}button.p{background:#b0522f;border-color:#b0522f;color:#fff;font-weight:600}button:disabled{opacity:.6}summary{margin-top:16px;color:var(--mut)}#s{margin:14px 0 0;font-weight:600}`;

// Fonctions du navigateur communes au verrou et à la connexion d'un compte Claude.
export const PASSKEY_JS = `const $=(i)=>document.getElementById(i),dec=(s)=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")),(c)=>c.charCodeAt(0)),enc=(b)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");
async function post(u,b){const r=await fetch(u,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b||{})});let j;try{j=await r.json()}catch(_){throw new Error("Réponse inattendue, recharge la page.")}if(!r.ok||j.ok===false)throw new Error(j.erreur||"Erreur");return j}
async function sign(o){const c=await navigator.credentials.get({publicKey:{challenge:dec(o.defi),rpId:location.hostname,userVerification:"required",timeout:120000,allowCredentials:o.ids.map((i)=>({type:"public-key",id:dec(i)}))}});
return{id:c.id,clientDataJSON:enc(c.response.clientDataJSON),authenticatorData:enc(c.response.authenticatorData),signature:enc(c.response.signature)}}
async function step(btn,f){btn.disabled=true;$("s").textContent="";try{if(!window.PublicKeyCredential)throw new Error("Ce navigateur ne gère pas les clés d'accès : essaie avec Chrome.");await f()}catch(e){$("s").textContent=e.name==="NotAllowedError"?"Empreinte non validée.":e.message;btn.disabled=false}}`;

function lockPage() {
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Memory, verrouillé</title><style>${LOCK_STYLE}</style></head><body><section>
<h1>Memory est verrouillé</h1><p class="m">Valide avec ton empreinte ou Touch ID.</p><button class="p" id="ok">Déverrouiller</button>
<details><summary>Ajouter cet appareil</summary><p class="m">Crée un code depuis un appareil déjà admis : /admin › Clés › Empreintes.</p>
<form id="f"><label for="code">Code à 8 chiffres</label><input id="code" inputmode="numeric" autocomplete="one-time-code" required><label for="nom">Nom de cet appareil</label><input id="nom" maxlength="60" placeholder="Téléphone, Mac…" required><button id="add">Ajouter et déverrouiller</button></form></details>
<p id="s" role="status"></p></section><script>${PASSKEY_JS}
$("ok").onclick=()=>step($("ok"),async()=>{await post("/admin/entree/ouvrir",await sign(await post("/admin/entree/defi")));location.reload()});
$("f").onsubmit=(e)=>{e.preventDefault();step($("add"),async()=>{const o=await post("/admin/entree/defi-ajout"),nom=$("nom").value.trim();
const c=await navigator.credentials.create({publicKey:{challenge:dec(o.defi),rp:{id:location.hostname,name:"Memory"},user:{id:crypto.getRandomValues(new Uint8Array(16)),name:nom,displayName:nom},pubKeyCredParams:[{type:"public-key",alg:-7},{type:"public-key",alg:-257}],authenticatorSelection:{authenticatorAttachment:"platform",userVerification:"required",residentKey:"discouraged"},attestation:"none",timeout:120000}}),r=c.response;
await post("/admin/entree/ajouter",{code:$("code").value,nom,id:c.id,alg:r.getPublicKeyAlgorithm(),publicKey:enc(r.getPublicKey()),clientDataJSON:enc(r.clientDataJSON),authenticatorData:enc(r.getAuthenticatorData())});location.reload()})};
</script></body></html>`;
}
