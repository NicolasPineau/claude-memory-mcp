import { DurableObject } from "cloudflare:workers";
import { decryptText, encryptText } from "./crypto.js";
import { addUsage } from "./usage.js";

// ------------------------------------------------------------------ relais WhatsApp : Durable Object CommRelay
// Le DO porte le container du relais (relay/, whatsmeow) et le commande par this.ctx.container. Il démarre le container
// le temps d'une synchro ou d'une liaison, lui envoie la session WhatsApp, récupère la nouvelle session et les messages,
// puis l'arrête (destroy). Le relais ne décide rien : il rend des messages normalisés, que le Worker trie et stocke.
//
// Garanties :
// - une seule synchro à la fois (promesse currentRun) : la seconde attend la première, sans second démarrage ;
// - la session et le lot avancent ensemble : ils sont écrits dans la même transaction (putBlobs) ; si l'écriture échoue,
//   rien n'est rendu et la session précédente reste ;
// - le lot reste « en attente » dans le DO jusqu'à ack(batch_id) par le Worker, après stockage dans D1 : un lot perdu en
//   route (Worker coupé) est rendu de nouveau à la synchro suivante, sans redémarrer le container ; D1 dédoublonne.
//   ack() ne retire que le lot dont il porte l'identifiant (deux passages qui se chevauchent n'effacent pas un lot neuf) ;
// - le container ne peut pas rester allumé sans être compté : une alarme du DO (watchdog) l'arrête si la synchro ou la
//   liaison n'a pas rendu la main (DO redémarré par un déploiement, page de liaison fermée).
export const RELAY_PORT = 8080;
export const SYNC_DEADLINE_MS = 150_000; // container muet au-delà : échec
export const LINK_DEADLINE_MS = 120_000; // liaison par QR code : abandon après 2 min
export const INACTIVITY_MS = 5 * 60_000; // filet de sécurité si destroy() n'est pas appelé
// Morceaux du stockage du DO, en caractères. Une valeur du stockage SQLite d'un DO est limitée à 2 Mo, et une chaîne qui
// contient un caractère hors Latin-1 (émoji) occupe 2 octets par caractère : 250 000 caractères restent loin de la limite.
export const CHUNK = 250_000;
export const MAX_KEYS = 128; // clés par put() du stockage d'un DO
export const MAX_BATCH = 2000; // messages par lot : au-delà (premier historique WhatsApp), seuls les plus récents sont gardés
export const WATCHDOG_MS = 4 * 60_000; // alarme : arrêt forcé du container
const BASE = "http://relay";

// ---- valeurs longues découpées en morceaux : <prefix>:n (nombre), <prefix>:0, <prefix>:1…
// Écrit plusieurs valeurs { prefix: texte } d'un seul tenant : une transaction du stockage (tout ou rien), par put() de
// 128 clés au plus. Les anciens morceaux en trop sont retirés ensuite (sans effet sur la lecture, bornée par <prefix>:n).
export async function putBlobs(storage, blobs, extra = {}) {
  const entries = { ...extra }, stale = [];
  for (const [prefix, text] of Object.entries(blobs)) {
    const old = (await storage.get(`${prefix}:n`)) || 0;
    const n = Math.max(1, Math.ceil(text.length / CHUNK));
    entries[`${prefix}:n`] = n;
    for (let i = 0; i < n; i++) entries[`${prefix}:${i}`] = text.slice(i * CHUNK, (i + 1) * CHUNK);
    for (let i = n; i < old; i++) stale.push(`${prefix}:${i}`);
  }
  const all = Object.entries(entries);
  const write = async (txn) => {
    for (let i = 0; i < all.length; i += MAX_KEYS) await txn.put(Object.fromEntries(all.slice(i, i + MAX_KEYS)));
  };
  if (all.length <= MAX_KEYS || typeof storage.transaction !== "function") await write(storage);
  else await storage.transaction(write);
  for (let i = 0; i < stale.length; i += MAX_KEYS) await storage.delete(stale.slice(i, i + MAX_KEYS));
}

export const putBlob = (storage, prefix, text, extra = {}) => putBlobs(storage, { [prefix]: text }, extra);

export async function getBlob(storage, prefix) {
  const n = await storage.get(`${prefix}:n`);
  if (!n) return null;
  const keys = Array.from({ length: n }, (_, i) => `${prefix}:${i}`);
  const map = await storage.get(keys);
  return keys.map((k) => map.get(k) ?? "").join("");
}

export async function deleteBlob(storage, prefix) {
  const n = (await storage.get(`${prefix}:n`)) || 0;
  const keys = [`${prefix}:n`, ...Array.from({ length: n }, (_, i) => `${prefix}:${i}`)];
  // Le compteur part en premier : une suppression interrompue laisse des morceaux orphelins, jamais une valeur tronquée.
  for (let i = 0; i < keys.length; i += MAX_KEYS) await storage.delete(keys.slice(i, i + MAX_KEYS));
}

// ---- logique du relais, indépendante du runtime (testée avec un faux container et un faux stockage)
export class RelayCore {
  constructor({ container, storage, secret, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = () => Date.now() }) {
    this.container = container;
    this.storage = storage;
    this.secret = secret;
    this.sleep = sleep;
    this.clock = clock;
    this.currentRun = null;
  }

  async linked() {
    return !!(await this.storage.get("session:n"));
  }

  async state() {
    return { linked: await this.linked(), pending: !!(await this.storage.get("pending:n")), link_started_at: (await this.storage.get("link_started_at")) || null };
  }

  async start() {
    const c = this.container;
    if (!c) throw new Error("Container non configuré (relais absent en local).");
    // Alarme posée avant le démarrage : même si le DO est redémarré en cours de route, le container sera arrêté.
    await this.storage.setAlarm?.(this.clock() + WATCHDOG_MS);
    if (!c.running) c.start({ image: c.images?.relay, instance: "lite", enableInternet: true });
    await c.setInactivityTimeout(INACTIVITY_MS);
  }

  // Attend que le relais réponde sur /health, au plus jusqu'à `deadline` (ms, horloge du DO).
  async waitReady(deadline) {
    const port = this.container.getTcpPort(RELAY_PORT);
    let last;
    while (this.clock() < deadline) {
      try {
        const r = await port.fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1000) });
        await r.body?.cancel();
        if (r.ok) return;
        last = new Error(`health ${r.status}`);
      } catch (e) { last = e; }
      await this.sleep(200);
    }
    throw new Error(`relais muet (${last?.message || "délai dépassé"})`);
  }

  async post(path, body, deadline) {
    const ms = Math.max(1000, deadline - this.clock());
    const r = await this.container.getTcpPort(RELAY_PORT).fetch(`${BASE}${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(ms),
    });
    if (!r.ok) throw new Error(`relais ${path} : HTTP ${r.status}`);
    return r.json();
  }

  async stop() {
    try { if (this.container?.running) await this.container.destroy(); } catch { /* déjà arrêté */ }
    try { if (!this.container?.running) await this.storage.deleteAlarm?.(); } catch { /* l'alarme se déclenchera pour rien */ }
  }

  // Synchro : { status: ok | logged_out | error, chats, messages, seconds, error }. Ne lève pas d'exception.
  // Avec `send` (messages à envoyer), elle attend la fin d'une synchro en cours au lieu de la partager : le résultat porte
  // alors `sent`. Un lot en attente est rendu d'abord (replay), sans rien envoyer.
  async sync(opts = {}) {
    if (opts.send?.length) while (this.currentRun) await this.currentRun;
    this.currentRun ??= this.runSync(opts).finally(() => { this.currentRun = null; });
    return this.currentRun;
  }

  async runSync({ since = null, maxSeconds = 120, send = [] } = {}) {
    // Lot déjà récupéré mais pas encore confirmé par le Worker : rendu tel quel, sans réveiller le container.
    const pending = await getBlob(this.storage, "pending");
    if (pending) return { ...JSON.parse(pending), seconds: 0, replay: true };
    // Liaison par QR code en cours : la synchro ne touche pas au container (elle couperait la liaison).
    const linking = await this.storage.get("link_started_at");
    if (linking && this.clock() < linking + LINK_DEADLINE_MS + 60_000) return { status: "error", chats: [], messages: [], seconds: 0, error: "liaison WhatsApp en cours" };
    const enc = await getBlob(this.storage, "session");
    if (!enc) return { status: "logged_out", chats: [], messages: [], seconds: 0, error: "WhatsApp n'est pas lié" };
    const session = await decryptText(this.secret, enc);
    const t0 = this.clock(), deadline = t0 + SYNC_DEADLINE_MS;
    let out, posted = false;
    try {
      await this.start();
      await this.waitReady(deadline);
      posted = true;
      const r = await this.post("/sync", { session, since, max_seconds: Math.min(Math.max(10, maxSeconds), 140), ...(send.length ? { send } : {}) }, deadline);
      out = { status: ["ok", "logged_out", "error"].includes(r.status) ? r.status : "error", chats: r.chats || [], messages: r.messages || [], reads: r.reads, error: r.error || null, session: r.session || null, sent: r.sent };
    } catch (e) {
      // `unsure` : le relais a reçu les messages à envoyer mais n'a pas répondu ; ils sont peut-être partis.
      out = { status: "error", chats: [], messages: [], error: e.message, session: null, unsure: posted && send.length > 0 };
    } finally {
      await this.stop();
    }
    const seconds = Math.round((this.clock() - t0) / 1000);
    const sending = { ...(out.sent?.length ? { sent: out.sent } : {}), ...(out.unsure ? { unsure: true } : {}) };
    if (out.status === "logged_out") {
      await deleteBlob(this.storage, "session");
      return { status: "logged_out", chats: [], messages: [], seconds, error: out.error || "session WhatsApp expirée" };
    }
    if (out.status !== "ok") return { status: "error", chats: [], messages: [], seconds, error: out.error || "erreur du relais", ...sending };
    // Lot borné : un premier historique de plusieurs milliers de messages ferait échouer le stockage à chaque passage
    // (lot rejoué sans fin). Seuls les plus récents sont gardés ; `dropped` compte les autres.
    let messages = Array.isArray(out.messages) ? out.messages : [], dropped = 0;
    if (messages.length > MAX_BATCH) {
      dropped = messages.length - MAX_BATCH;
      messages = [...messages].sort((a, b) => String(a?.sent_at).localeCompare(String(b?.sent_at))).slice(-MAX_BATCH);
    }
    const batch = { status: "ok", batch_id: crypto.randomUUID(), chats: Array.isArray(out.chats) ? out.chats : [], messages, ...(Array.isArray(out.reads) && out.reads.length ? { reads: out.reads.slice(-MAX_BATCH) } : {}), dropped, error: null, ...sending };
    // Session et lot ensemble (une transaction) : si l'écriture échoue, rien n'est rendu et la session précédente reste.
    // Le temps de container est quand même rendu, pour le compteur du jour.
    try {
      const blobs = { pending: JSON.stringify(batch) };
      if (out.session) blobs.session = await encryptText(this.secret, out.session);
      await putBlobs(this.storage, blobs);
    } catch (e) {
      return { status: "error", chats: [], messages: [], seconds, error: `stockage du lot impossible (${e.message})`, ...sending };
    }
    return { ...batch, seconds };
  }

  // Le Worker a stocké le lot : il peut être oublié. Avec `batchId`, seul ce lot est retiré : un passage en retard ne peut
  // pas effacer un lot plus récent qu'il n'a pas stocké. Renvoie true si un lot a été retiré.
  async ack(batchId = null) {
    const pending = await getBlob(this.storage, "pending");
    if (!pending) return false;
    if (batchId) {
      let id = null;
      try { id = JSON.parse(pending).batch_id ?? null; } catch { /* lot illisible : retiré */ }
      if (id && id !== batchId) return false;
    }
    await deleteBlob(this.storage, "pending");
    return true;
  }

  // Alarme du DO : arrête un container resté allumé (synchro interrompue, liaison abandonnée). Renvoie les secondes de
  // liaison à compter, ou 0. Une synchro en cours s'arrête elle-même (finally) : l'alarme est seulement repoussée.
  async watchdog() {
    if (this.currentRun) { await this.storage.setAlarm?.(this.clock() + 60_000); return 0; }
    const t0 = await this.storage.get("link_started_at");
    if (t0 && this.clock() < t0 + LINK_DEADLINE_MS) { await this.storage.setAlarm?.(t0 + LINK_DEADLINE_MS + 5000); return 0; }
    const wasRunning = !!this.container?.running;
    await this.stop();
    if (!t0) return 0;
    await this.storage.delete("link_started_at");
    return wasRunning ? Math.round((this.clock() - t0) / 1000) : 0;
  }

  // Liaison par QR code : démarre le container sans session. Renvoie { status: "qr", qr, expires_in } ou { status: "error" }.
  async linkStart() {
    if (this.currentRun) await this.currentRun;
    const t0 = this.clock();
    try {
      await this.stop();
      await this.start();
      await this.waitReady(t0 + 60_000);
      await this.storage.put("link_started_at", t0);
      return await this.linkStep(t0 + LINK_DEADLINE_MS);
    } catch (e) {
      await this.stop();
      await this.storage.delete("link_started_at");
      return { status: "error", error: e.message, seconds: Math.round((this.clock() - t0) / 1000) };
    }
  }

  // Interrogé par /admin toutes les 3 s : QR code courant, puis « linked » (session enregistrée, container arrêté).
  async linkPoll() {
    const t0 = await this.storage.get("link_started_at");
    if (!t0) return { status: (await this.linked()) ? "linked" : "idle" };
    const deadline = t0 + LINK_DEADLINE_MS;
    if (this.clock() > deadline || !this.container?.running) return this.linkEnd(t0, { status: "expired", error: "QR code non scanné à temps" });
    try {
      return await this.linkStep(deadline);
    } catch (e) {
      return this.linkEnd(t0, { status: "error", error: e.message });
    }
  }

  async linkStep(deadline) {
    const t0 = (await this.storage.get("link_started_at")) ?? this.clock();
    const r = await this.post("/link", { session: null }, Math.min(deadline, this.clock() + 20_000));
    if (r.status === "linked" && r.session) {
      await putBlob(this.storage, "session", await encryptText(this.secret, r.session));
      return this.linkEnd(t0, { status: "linked" });
    }
    if (r.status === "qr") return { status: "qr", qr: r.qr, expires_in: r.expires_in ?? 20 };
    return this.linkEnd(t0, { status: "error", error: r.error || "liaison refusée" });
  }

  async linkEnd(t0, result) {
    await this.stop();
    await this.storage.delete("link_started_at");
    return { ...result, seconds: Math.round((this.clock() - t0) / 1000) };
  }

  async unlink() {
    await this.stop();
    await deleteBlob(this.storage, "session");
    await deleteBlob(this.storage, "pending");
  }
}

// ---- Durable Object : méthodes appelées en RPC par le Worker (env.COMM_RELAY.getByName("whatsapp").sync(…)).
export class CommRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.core = new RelayCore({ container: ctx.container, storage: ctx.storage, secret: env.MEMORY_SECRET });
    // Un DO redémarré (déploiement) perd le délai d'inactivité : il est remis si le container tourne encore.
    if (ctx.container?.running) void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(INACTIVITY_MS));
  }

  sync(opts) { return this.core.sync(opts); }
  ack(batchId) { return this.core.ack(batchId); }

  // Watchdog (voir RelayCore.start) : le temps d'une liaison abandonnée est ajouté au compteur du jour.
  async alarm() {
    const seconds = await this.core.watchdog();
    if (seconds && this.env.DB) { try { await addUsage(this.env.DB, { container_seconds: seconds }); } catch { /* compteur indisponible */ } }
  }
  state() { return this.core.state(); }
  linkStart() { return this.core.linkStart(); }
  linkPoll() { return this.core.linkPoll(); }
  unlink() { return this.core.unlink(); }
}
