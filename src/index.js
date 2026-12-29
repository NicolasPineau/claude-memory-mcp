// Mémoire partagée pour Claude — connecteur MCP sur Cloudflare Workers + D1.
// URL du connecteur MCP : https://<worker>.workers.dev/<MEMORY_SECRET>/mcp
// Interface d'administration : https://<worker>.workers.dev/admin (protégée par Cloudflare Access)
//
// Liaisons requises :
//   - base D1 nommée "DB"
//   - secret "MEMORY_SECRET" (24 caractères min.) : clé maîtresse du connecteur MCP (accès à tout)
//   - variable "MASTER_KEY_ENABLED" (facultative) : "false" désactive la clé maîtresse ; les clés par compte
//     se créent dans /admin et donnent chacune accès à certains groupes.
//   - variable "ACCESS_TEAM_DOMAIN" : ex. https://mon-equipe.cloudflareaccess.com
//   - variable "ACCESS_AUD"         : « Application Audience (AUD) Tag » de l'application Access
//   - variable "ADMIN_EMAILS"       : e-mail(s) autorisé(s), séparés par des virgules
// Sans les trois variables Access, /admin reste fermé (erreur 503).
//   - secret "NTFY_TOPIC" (facultatif) : topic ntfy privé des alertes de tâches ; variable "PUBLIC_URL" : adresse du Worker,
//     pour les boutons des notifications ; "NTFY_URL" et "NTFY_TOKEN" (facultatifs) pour un autre serveur ntfy.
//   - variable "GOOGLE_CLIENT_ID" et secret "GOOGLE_CLIENT_SECRET" (facultatifs) : synchro des rendez-vous avec Google Agenda.
//   - secret "ANTHROPIC_API_KEY" (facultatif) : analyse des messages des canaux (module Communications, src/comm/).

import { handleAdmin } from "./admin/index.js";
import { ensureSchema } from "./db/schema.js";
import { downloadResponse, handlePutUpload } from "./files/storage.js";
import { authenticateBearer, metadata, register, token, unauthorized } from "./auth/oauth.js";
import { authenticate, buildAcl } from "./auth/keys.js";
import { blockedMessage, checkQuota } from "./quota/guard.js";
import { handleRpc } from "./mcp/protocol.js";
import { handleTaskLink } from "./alerts/link.js";
import { runAlerts, sendNtfyOnly } from "./alerts/ntfy.js";
import { syncGoogle } from "./google/calendar.js";
export { CommRelay } from "./comm/relay.js";
import { handleCommLink } from "./comm/notify.js";
import { isCommMinute, runComm, whatsapp } from "./comm/run.js";
import { runFast } from "./comm/fast.js";
import { handleSendLink } from "./comm/approve.js";
import { handleIngest } from "./comm/ingest.js";
import { handleApp } from "./app/api.js";
import { fallback, ring } from "./app/push.js";
import { handleSignal } from "./comm/signal.js";
import { CALLS_CRON, handleCallState, runCalls } from "./calls/engine.js";

// ------------------------------------------------------------------ routage
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const secret = env.MEMORY_SECRET || "";
    if (secret.length < 24) return new Response("Configuration incomplète : secret MEMORY_SECRET manquant.", { status: 500 });
    if (!env.DB) return new Response("Configuration incomplète : base D1 « DB » non liée.", { status: 500 });
    const notFound = () => new Response("Not found", { status: 404 });
    const db = env.DB;

    // Interface d'administration (Cloudflare Access + vérification du jeton).
    if (parts[0] === "admin") {
      if (url.pathname.endsWith("/") && parts.length === 1) return Response.redirect(url.origin + "/admin", 301);
      return handleAdmin(request, env, url, parts);
    }

    // Liens par jeton (sans la clé secrète), refusés quand un seuil de consommation est atteint.
    const quotaRefusal = async () => {
      const q = await checkQuota(db, env);
      return q.blocked.length ? Response.json({ ok: false, erreur: blockedMessage(q) }, { status: 429 }) : null;
    };
    if (parts.length === 2 && parts[0] === "dl") {
      if (request.method !== "GET") return notFound();
      await ensureSchema(db);
      const refused = await quotaRefusal();
      if (refused) return refused;
      const t = await db.prepare("SELECT fichier_id FROM jetons WHERE jeton = ? AND type = 'download' AND expire_le > ?").bind(parts[1], Date.now()).first();
      const f = t && await db.prepare("SELECT * FROM files WHERE id = ?").bind(t.fichier_id).first();
      return f ? downloadResponse(db, env.FILES, f) : notFound();
    }
    if (parts.length === 2 && parts[0] === "upload") {
      if (request.method !== "PUT") return notFound();
      await ensureSchema(db);
      const refused = await quotaRefusal();
      if (refused) return refused;
      return handlePutUpload(request, db, env.FILES, parts[1]);
    }

    // Liens des notifications de tâches : /t/<jeton signé>[/<action>].
    if (parts[0] === "t" && (parts.length === 2 || parts.length === 3)) {
      await ensureSchema(db);
      const refused = await quotaRefusal();
      if (refused) return refused;
      return handleTaskLink(request, env, parts);
    }

    // Appli Android compagnon : POST /comm/ingest (clé d'appareil dans l'en-tête Authorization, quota vérifié).
    if (parts.length === 2 && parts[0] === "comm" && parts[1] === "ingest") {
      await ensureSchema(db);
      return handleIngest(request, env);
    }

    // Appli Android : POST /comm/signal, un WhatsApp vient d'arriver (même clé, quota vérifié).
    if (parts.length === 2 && parts[0] === "comm" && parts[1] === "signal") {
      await ensureSchema(db);
      return handleSignal(request, env);
    }

    // Appli Coach : /app/* (clé d'appareil avec le droit Coach, quota vérifié).
    if (parts[0] === "app" && parts.length >= 2 && parts.length <= 4) {
      await ensureSchema(db);
      return handleApp(request, env, url, parts, { ctx });
    }

    // Appels « Claude » : POST /appel/etat, le téléphone dit si l'appel est décroché, refusé ou manqué (clé d'appareil, quota vérifié).
    if (parts.length === 2 && parts[0] === "appel" && parts[1] === "etat") {
      await ensureSchema(db);
      return handleCallState(request, env);
    }

    // Liens des alertes des canaux : /c/<jeton signé>[/traite].
    if (parts[0] === "c" && (parts.length === 2 || parts.length === 3)) {
      await ensureSchema(db);
      const refused = await quotaRefusal();
      if (refused) return refused;
      return handleCommLink(request, env, parts);
    }

    // Validation d'un envoi WhatsApp par empreinte : /e/<jeton signé>[/envoyer|/annuler].
    if (parts[0] === "e" && (parts.length === 2 || parts.length === 3)) {
      await ensureSchema(db);
      const refused = await quotaRefusal();
      if (refused) return refused;
      return handleSendLink(request, env, parts, ctx);
    }

    // Connexion sans secret dans l'adresse (OAuth) : découverte, enregistrement de Claude, jetons.
    if (parts[0] === ".well-known") return (request.method === "GET" && metadata(parts, url.origin)) || notFound();
    if (parts[0] === "oauth" && parts.length === 2) {
      if (request.method !== "POST") return notFound();
      if (parts[1] === "register") return register(request);
      if (parts[1] !== "token") return notFound();
      await ensureSchema(db);
      if ((await checkQuota(db, env)).blocked.length) return Response.json({ error: "temporarily_unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
      return token(request, db, { origin: url.origin });
    }

    // Connecteur MCP : /mcp (compte connecté), ou /<clé>/mcp avec une clé de /admin ou la clé maîtresse (ancienne adresse).
    const open = parts.length === 1 && parts[0] === "mcp";
    if (!open && (parts.length !== 2 || parts[1] !== "mcp")) return notFound();
    await ensureSchema(db);
    const auth = open ? await authenticateBearer(db, request) : await authenticate(db, env, parts[0]);
    if (!auth) return open ? unauthorized(url.origin) : notFound();

    if (request.method === "GET") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
    if (request.method === "DELETE") return new Response(null, { status: 204 });
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

    let body;
    try { body = await request.json(); }
    catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON invalide" } }, { status: 400 }); }

    const rpc = { origin: url.origin, env, auth, acl: await buildAcl(db, auth), quota: await checkQuota(db, env) };
    const batch = Array.isArray(body);
    const replies = (await Promise.all((batch ? body : [body]).map((m) => handleRpc(m, env, rpc)))).filter(Boolean);
    if (!replies.length) return new Response(null, { status: 202 });
    return Response.json(batch ? replies : replies[0]);
  },

  // Cron (wrangler.toml, toutes les 15 min) : alertes ntfy des tâches dues. Rien n'est envoyé si un seuil de consommation est atteint.
  // Puis synchro Google Agenda (src/google/calendar.js), avant les alertes pour qu'un RDV modifié dans Google alerte à la bonne heure.
  async scheduled(controller, env, ctx) {
    if (!env.DB) return;
    ctx.waitUntil((async () => {
      await ensureSchema(env.DB);
      if ((await checkQuota(env.DB, env)).blocked.length) { console.log("Cron : quota atteint, rien n'est fait"); return; }
      const at = new Date(controller.scheduledTime);
      // Cron de chaque minute : seulement les appels « Claude ». Le journal n'est écrit que s'il se passe quelque chose.
      if (controller.cron === CALLS_CRON) {
        const r = await runCalls(env.DB, env, { at, deliver: ring });
        if (r.nouveaux || r.clos || r.sonne) console.log("appels :", JSON.stringify(r));
        const n = await fallback(env.DB, env, sendNtfyOnly, at);
        if (n) console.log(`coach : ${n} message(s) non confirmé(s), envoyé(s) par ntfy`);
        // Canaux au rythme de 5 à 25 min : rien ne se passe si aucune fiche ne le demande.
        const f = await runFast(env.DB, env, { at, whatsapp });
        if (f) console.log("canaux (rapide) :", JSON.stringify(f));
        return;
      }
      console.log("synchro Google :", JSON.stringify(await syncGoogle(env.DB, env, { at })));
      console.log(`alertes : ${await runAlerts(env.DB, env, { at })} envoyée(s)`);
      // Module Communications : aux minutes 00 et 30 (collecte, analyse, alertes). Journal sans texte de message.
      if (isCommMinute(at)) console.log("canaux :", JSON.stringify(await runComm(env.DB, env, { at })));
    })());
  },
};
