import { DurableObject } from "cloudflare:workers";
import { decryptText, encryptText } from "./crypto.js";

// ------------------------------------------------------------------ relais WhatsApp : Durable Object CommRelay
// Le DO porte le container du relais (relay/, whatsmeow) et le commande par this.ctx.container. Il démarre le container
// le temps d'une synchro ou d'une liaison, lui envoie la session WhatsApp, récupère la nouvelle session et les messages,
// puis l'arrête (destroy). Le relais ne décide rien : il rend des messages normalisés, que le Worker trie et stocke.
//
// Garanties :
// - une seule synchro à la fois (promesse currentRun) : la seconde attend la première, sans second démarrage ;
// - la session et le lot avancent ensemble : ils sont écrits dans le même put() ; si l'écriture échoue, rien n'est rendu ;
// - le lot reste « en attente » dans le DO jusqu'à ack() par le Worker, après stockage dans D1 : un lot perdu en route
//   (Worker coupé) est rendu de nouveau à la synchro suivante, sans redémarrer le container ; D1 dédoublonne.
export const RELAY_PORT = 8080;
export const SYNC_DEADLINE_MS = 150_000; // container muet au-delà : échec
export const LINK_DEADLINE_MS = 120_000; // liaison par QR code : abandon après 2 min
export const INACTIVITY_MS = 5 * 60_000; // filet de sécurité si destroy() n'est pas appelé
export const CHUNK = 1_000_000; // morceaux du stockage du DO (caractères)
const BASE = "http://relay";

// ---- valeurs longues découpées en morceaux : <prefix>:n (nombre), <prefix>:0, <prefix>:1…
export async function putBlob(storage, prefix, text, extra = {}) {
  const old = (await storage.get(`${prefix}:n`)) || 0;
  const n = Math.max(1, Math.ceil(text.length / CHUNK));
  const entries = { ...extra, [`${prefix}:n`]: n };
  for (let i = 0; i < n; i++) entries[`${prefix}:${i}`] = text.slice(i * CHUNK, (i + 1) * CHUNK);
  await storage.put(entries);
  const stale = [];
  for (let i = n; i < old; i++) stale.push(`${prefix}:${i}`);
  if (stale.length) await storage.delete(stale);
}

export async function getBlob(storage, prefix) {
  const n = await storage.get(`${prefix}:n`);
  if (!n) return null;
  const keys = Array.from({ length: n }, (_, i) => `${prefix}:${i}`);
  const map = await storage.get(keys);
  return keys.map((k) => map.get(k) ?? "").join("");
}

export async function deleteBlob(storage, prefix) {
  const n = (await storage.get(`${prefix}:n`)) || 0;
  await storage.delete([`${prefix}:n`, ...Array.from({ length: n }, (_, i) => `${prefix}:${i}`)]);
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
  }

  // Synchro : { status: ok | logged_out | error, chats, messages, seconds, error }. Ne lève pas d'exception.
  sync(opts = {}) {
    this.currentRun ??= this.runSync(opts).finally(() => { this.currentRun = null; });
    return this.currentRun;
  }

  async runSync({ since = null, maxSeconds = 120 } = {}) {
    // Lot déjà récupéré mais pas encore confirmé par le Worker : rendu tel quel, sans réveiller le container.
    const pending = await getBlob(this.storage, "pending");
    if (pending) return { ...JSON.parse(pending), seconds: 0, replay: true };
    const enc = await getBlob(this.storage, "session");
    if (!enc) return { status: "logged_out", chats: [], messages: [], seconds: 0, error: "WhatsApp n'est pas lié" };
    const session = await decryptText(this.secret, enc);
    const t0 = this.clock(), deadline = t0 + SYNC_DEADLINE_MS;
    let out;
    try {
      await this.start();
      await this.waitReady(deadline);
      const r = await this.post("/sync", { session, since, max_seconds: Math.min(Math.max(10, maxSeconds), 140) }, deadline);
      out = { status: ["ok", "logged_out", "error"].includes(r.status) ? r.status : "error", chats: r.chats || [], messages: r.messages || [], error: r.error || null, session: r.session || null };
    } catch (e) {
      out = { status: "error", chats: [], messages: [], error: e.message, session: null };
    } finally {
      await this.stop();
    }
    const seconds = Math.round((this.clock() - t0) / 1000);
    if (out.status === "logged_out") {
      await deleteBlob(this.storage, "session");
      return { status: "logged_out", chats: [], messages: [], seconds, error: out.error || "session WhatsApp expirée" };
    }
    if (out.status !== "ok") return { status: "error", chats: [], messages: [], seconds, error: out.error || "erreur du relais" };
    const batch = { status: "ok", chats: out.chats, messages: out.messages, error: null };
    // Session et lot ensemble : si l'écriture échoue, l'exception remonte et rien n'est rendu (session précédente gardée).
    if (out.session) await putBlob(this.storage, "session", await encryptText(this.secret, out.session));
    await putBlob(this.storage, "pending", JSON.stringify(batch));
    return { ...batch, seconds };
  }

  // Le Worker a stocké le lot : il peut être oublié.
  async ack() {
    await deleteBlob(this.storage, "pending");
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
  ack() { return this.core.ack(); }
  state() { return this.core.state(); }
  linkStart() { return this.core.linkStart(); }
  linkPoll() { return this.core.linkPoll(); }
  unlink() { return this.core.unlink(); }
}
