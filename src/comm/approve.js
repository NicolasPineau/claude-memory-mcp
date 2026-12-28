import { escHtml } from "../admin/page.js";
import { sendNtfy, signLink, verifyLink } from "../alerts/ntfy.js";
import { sendPush } from "../alerts/push.js";
import { listPasskeys, newChallenge, verifyPasskey } from "../auth/passkeys.js";
import { readableAddress } from "./identity.js";
import { DRAFT_MS, getDraft, sendDraft, sendingOn } from "./send.js";

// ------------------------------------------------------------------ validation d'un envoi WhatsApp : /e/<jeton>[/envoyer|/annuler]
// Seul chemin qui envoie un brouillon. Le lien (notification) montre le destinataire et le texte ; rien ne part sans une
// clé d'accès enregistrée dans /admin, vérifiée ici, pour ce brouillon précis. Claude ne peut donc pas envoyer seul.
export const SEND_PREFIX = "envoi:";
const HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'" };
const text = (body, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...HEADERS } });

export const approveUrl = async (env, origin, id) => `${String(env.PUBLIC_URL || origin).replace(/\/+$/, "")}/e/${await signLink(env, SEND_PREFIX, id)}`;

// Notification directe (chiffrée jusqu'au téléphone) : destinataire et texte, puis la demande d'empreinte s'ouvre toute
// seule (#a). À défaut, ntfy : sans nom ni texte, car ce service peut les lire.
export async function notifyDraft(env, url, d, { push = sendPush, send = sendNtfy } = {}) {
  if (await push(env.DB, env, { title: `WhatsApp à ${d.name}`, message: `${d.text}\nTouche pour envoyer avec ton empreinte.`, click: url + "#a", tag: "envoi" })) return true;
  if (!env.NTFY_TOPIC) return false;
  try { return await send(env, { topic: env.NTFY_TOPIC, title: "Message WhatsApp à valider", message: "Touche pour le relire et l'envoyer avec ton empreinte.", priority: 4, tags: ["lock"], click: url }); }
  catch { return false; }
}

const OUTCOME = (r, d) => (r.status === "envoye" ? `Envoyé à ${d.name}.` : r.status === "incertain" ? "Envoi incertain : vérifie dans WhatsApp avant de recommencer." : `Pas envoyé : ${r.error}.`);
const STATE = { envoye: "Déjà envoyé.", envoi: "Envoi en cours, ou interrompu : vérifie dans WhatsApp.", echec: "Pas envoyé. Demande un nouveau brouillon.", incertain: "Envoi incertain : vérifie dans WhatsApp." };

export async function handleSendLink(request, env, parts, ctx, { relay } = {}) {
  const db = env.DB, origin = new URL(request.url).origin;
  const id = await verifyLink(env, SEND_PREFIX, parts[1]);
  const d = id && (await getDraft(db, id));
  if (!d) return text("Lien invalide ou expiré.", 404);
  const action = parts[2];
  if (!action) {
    if (request.method !== "GET") return text("Méthode non autorisée.", 405);
    const keys = await listPasskeys(db), stale = Date.now() - Date.parse(d.created_at) > DRAFT_MS;
    const closed = STATE[d.status] || (stale ? "Brouillon expiré. Demande-en un nouveau." : !(await sendingOn(db)) ? "Envoi désactivé dans /admin." : !keys.length ? "Aucun appareil enregistré : ajoute ton empreinte dans /admin › Clés." : "");
    const options = closed ? null : { challenge: await newChallenge(db, "envoi", d.id), ids: keys.map((k) => k.cred_id) };
    return new Response(page(d, closed, options), { headers: { "Content-Type": "text/html; charset=utf-8", ...HEADERS } });
  }
  if (request.method !== "POST") return text("Méthode non autorisée.", 405);
  if (request.headers.get("Origin") !== origin) return text("Origine refusée.", 403);
  if (action === "annuler") {
    const r = await db.prepare("UPDATE comm_outbox SET status = 'echec', error = 'annulé par l''utilisateur' WHERE id = ? AND status = 'brouillon'").bind(d.id).run();
    return text(r.meta.changes ? "Annulé, rien n'est parti." : STATE[d.status] || "Rien à annuler.");
  }
  if (action !== "envoyer") return text("Action inconnue.", 404);
  if (!(await sendingOn(db))) return text("Envoi désactivé dans /admin.", 403);
  let body;
  try { body = await request.json(); } catch { return text("Requête invalide.", 400); }
  const v = await verifyPasskey(db, body, { origin, purpose: "envoi", ref: d.id });
  if (v.error) return text(`Pas envoyé : ${v.error}.`, 403);
  // waitUntil : la page fermée pendant l'envoi ne l'interrompt pas.
  const job = sendDraft(db, env, d, relay ? { relay } : {});
  ctx?.waitUntil?.(job);
  const r = await job;
  return text(OUTCOME(r, d), r.status === "envoye" ? 200 : 409);
}

function page(d, closed, options) {
  const to = d.address.endsWith("@g.us") ? "groupe WhatsApp" : readableAddress("whatsapp", d.address);
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Message WhatsApp à valider</title>
<style>:root{color-scheme:light dark;--bg:#f6f6f4;--card:#fff;--txt:#1d1d1b;--mut:#6b6b66;--bd:#e3e2dd}@media(prefers-color-scheme:dark){:root{--bg:#1c1c1a;--card:#262624;--txt:#eceae4;--mut:#9b9a94;--bd:#3a3936}}
*{box-sizing:border-box}body{margin:0;padding:16px;font:17px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--txt)}section{max-width:520px;margin:auto;background:var(--card);border:1px solid var(--bd);border-radius:12px;padding:16px}
h1{font-size:1.25rem;margin:0}.m{color:var(--mut);font-size:.95rem;margin:0}blockquote{margin:16px 0;padding:12px 14px;border:1px solid var(--bd);border-radius:10px;background:var(--bg);white-space:pre-wrap;overflow-wrap:anywhere}
button{font:inherit;width:100%;padding:14px;border-radius:10px;border:1px solid var(--bd);background:var(--card);color:var(--txt);margin-top:10px}button.p{background:#b0522f;border-color:#b0522f;color:#fff;font-weight:600}button:disabled{opacity:.6}#s{margin:14px 0 0;font-weight:600}</style></head><body><section>
<p class="m">Message WhatsApp à</p><h1>${escHtml(d.name)}</h1><p class="m">${escHtml(to)}</p><blockquote>${escHtml(d.text)}</blockquote>
${closed ? `<p id="s">${escHtml(closed)}</p>` : `<div id="b"><button class="p" id="ok">Envoyer avec mon empreinte</button><button id="no">Annuler</button></div><p id="s" role="status"></p>
<script>
const O=${JSON.stringify(options)},base=location.pathname.replace(/\\/$/,""),$=(i)=>document.getElementById(i);
const dec=(s)=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")),(c)=>c.charCodeAt(0));
const enc=(b)=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");
const lock=(v)=>{$("ok").disabled=$("no").disabled=v};
async function post(a,body){const r=await fetch(base+"/"+a,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body||{})});$("s").textContent=await r.text();$("b").remove()}
$("ok").onclick=async()=>{lock(true);$("s").textContent="";let c;
try{if(!window.PublicKeyCredential)throw new Error("ce navigateur ne gère pas les clés d'accès, ouvre le lien dans Chrome");
c=await navigator.credentials.get({publicKey:{challenge:dec(O.challenge),rpId:location.hostname,userVerification:"required",timeout:120000,allowCredentials:O.ids.map((i)=>({type:"public-key",id:dec(i)}))}})}
catch(e){$("s").textContent=e.name==="NotAllowedError"?"Empreinte non validée. Rien n'est parti.":"Impossible : "+e.message;lock(false);return}
$("s").textContent="Envoi en cours, environ 30 secondes…";
try{await post("envoyer",{id:c.id,clientDataJSON:enc(c.response.clientDataJSON),authenticatorData:enc(c.response.authenticatorData),signature:enc(c.response.signature)})}
catch(e){$("s").textContent="Connexion coupée : vérifie dans WhatsApp avant de recommencer.";$("b").remove()}};
$("no").onclick=async()=>{lock(true);try{await post("annuler")}catch(e){$("s").textContent="Connexion coupée.";lock(false)}};
if(location.hash==="#a")$("ok").click();
</script>`}</section></body></html>`;
}
