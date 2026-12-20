import { b64urlToBytes } from "../util.js";
import { decryptText, encryptText } from "./crypto.js";
import { getAccount, setAccount, storeBatch } from "./collect.js";
import { systemAlert } from "./notify.js";
import { selectIn } from "./store.js";
import { keepMessage } from "./policy.js";
import { activeWatches, watchFor } from "./watch.js";
import { recordSenders } from "./unsubscribe.js";
import { commSettings, setSetting } from "./settings.js";

// ------------------------------------------------------------------ adaptateur Gmail (perso), lecture seule
// Même client OAuth que Google Agenda (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET), scope gmail.readonly, retour sur
// /admin/gmail/callback. Jeton de rafraîchissement chiffré dans comm_accounts.secret_enc (avec l'adresse du compte).
// Lecture incrémentale : history.list depuis le dernier historyId (comm_accounts.cursor) ; 404 → resynchro des 7 derniers
// jours. Suivi automatique (V2) : seul l'onglet Principale est suivi d'office ; Promotions, Réseaux sociaux, Notifications,
// Forums et les newsletters (List-Unsubscribe) ne sont gardés que pour une fiche suivie « toujours » ; spam, corbeille et
// rappels de Google Agenda (déjà synchronisé) sont toujours écartés. Le corps n'est demandé que pour un mail gardé ; le
// reste sert à la découverte (expéditeur, volume), sans texte.
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
// V2 : contacts Google du même compte (lecture et écriture, API People), demandés avec Gmail. Une connexion faite avant la
// V2 ne les a pas : reconnexion nécessaire (signalée dans /admin).
export const CONTACTS_SCOPE = "https://www.googleapis.com/auth/contacts";
export const hasContactsScope = (scopes) => String(scopes || "").split(/\s+/).includes(CONTACTS_SCOPE);
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAX_MESSAGES = 40; // messages lus par passage (sous-requêtes bornées) ; la suite au passage suivant
const MAX_PAGES = 5; // pages de history.list suivies par passage
const SKIP_LABELS = ["SPAM", "TRASH"];
const OTHER_TABS = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES", "CATEGORY_FORUMS"];
const RECONNECT = "Autorisation Gmail expirée ou révoquée : reconnecte Gmail dans /admin › Canaux.";

export const gmailConfigured = (env) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
export const gmailRedirect = (origin) => `${origin}/admin/gmail/callback`;

export function gmailAuthUrl(env, origin, state) {
  const q = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: gmailRedirect(origin), response_type: "code", scope: `${GMAIL_SCOPE} ${CONTACTS_SCOPE}`, access_type: "offline", prompt: "consent", state });
  return `${AUTH_URL}?${q}`;
}

class GmailError extends Error {
  constructor(message, { reconnect = false, status = 0, retryAfter = null } = {}) { super(message); Object.assign(this, { reconnect, status, retryAfter }); }
}

async function token(env, params, fetchFn) {
  const res = await fetchFn(TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, ...params }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new GmailError(j.error === "invalid_grant" ? RECONNECT : `Google OAuth : ${j.error_description || j.error || res.status}`, { reconnect: j.error === "invalid_grant", status: res.status });
  return j;
}

async function api(fetchFn, access, path) {
  const res = await fetchFn(API + path, { headers: { Authorization: `Bearer ${access}` } });
  if (res.status === 429 || res.status >= 500) {
    const ra = Number(res.headers.get("Retry-After"));
    throw new GmailError(`Gmail surchargé (HTTP ${res.status})`, { status: res.status, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : 300 });
  }
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new GmailError(`Gmail : ${j.error?.message || res.status}`, { status: res.status });
  return j;
}

// Échange le code OAuth, lit l'adresse et le historyId de départ, enregistre le compte (jeton chiffré).
export async function connectGmail(db, env, origin, code, fetchFn = fetch) {
  const t = await token(env, { code, grant_type: "authorization_code", redirect_uri: gmailRedirect(origin) }, fetchFn);
  if (!t.refresh_token) throw new Error("Google n'a pas renvoyé de jeton de rafraîchissement : retire l'accès de l'app dans ton compte Google, puis reconnecte.");
  const profile = await api(fetchFn, t.access_token, "/profile");
  const secret = await encryptText(env.MEMORY_SECRET, JSON.stringify({ refresh_token: t.refresh_token, email: String(profile.emailAddress || "").toLowerCase(), scopes: t.scope || GMAIL_SCOPE }));
  // Droit sur les contacts (non secret, lu par /admin sans déchiffrer le jeton) ; nouvelle synchro complète des contacts.
  await setSetting(db, "gc_scope", hasContactsScope(t.scope) ? "1" : "0");
  await setSetting(db, "gc_sync_token", "");
  // cursor « discover:<historyId> » : la première synchro fait la découverte des 30 derniers jours, puis repart de ce historyId.
  await setAccount(db, "gmail", { status: "connecte", secret_enc: secret, cursor: `discover:${profile.historyId}`, last_error: null, fail_count: 0, retry_after: null });
}

// Jeton d'accès du compte Google connecté (Gmail, et contacts si le droit a été donné). null si non connecté.
export async function googleAccess(db, env, fetchFn = fetch) {
  const acc = await getAccount(db, "gmail");
  if (!gmailConfigured(env) || !acc?.secret_enc || acc.status === "deconnecte" || acc.status === "expire") return null;
  const sec = JSON.parse(await decryptText(env.MEMORY_SECRET, acc.secret_enc));
  const t = await token(env, { refresh_token: sec.refresh_token, grant_type: "refresh_token" }, fetchFn);
  return { access: t.access_token, email: sec.email, scopes: sec.scopes || GMAIL_SCOPE };
}

export const header = (msg, name) => (msg.payload?.headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || "";

// « Paul Martin <paul@exemple.fr> » → { name, address }.
export function parseFrom(v) {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(v || "");
  if (m) return { name: m[1].trim() || m[2].trim(), address: m[2].trim().toLowerCase() };
  const a = String(v || "").trim().toLowerCase();
  return { name: a, address: a };
}

const decode = (data) => new TextDecoder().decode(b64urlToBytes(data || ""));

// Texte d'un message : partie text/plain, sinon text/html sans balises ; citations (« > ») et signature retirées.
export function bodyText(payload) {
  const parts = [], walk = (p) => { if (!p) return; parts.push(p); (p.parts || []).forEach(walk); };
  walk(payload);
  const plain = parts.find((p) => p.mimeType === "text/plain" && p.body?.data);
  let text = plain ? decode(plain.body.data) : "";
  if (!text) {
    const html = parts.find((p) => p.mimeType === "text/html" && p.body?.data);
    if (html) text = decode(html.body.data).replace(/<(style|script)[\s\S]*?<\/\1>/gi, "").replace(/<br\s*\/?>|<\/p>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
  }
  const lines = [];
  for (const l of text.replace(/\r/g, "").split("\n")) {
    if (/^-- ?$/.test(l)) break;
    if (/^\s*>/.test(l) || /^Le .+ a écrit\s*:\s*$|^On .+ wrote:\s*$/.test(l)) continue;
    lines.push(l);
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// Message Gmail (format metadata ou full) → message normalisé. `me` : adresse du compte.
export function normalizeGmail(m, me, withBody) {
  const other = isOtherTab(m);
  const from = parseFrom(header(m, "From"));
  const subject = header(m, "Subject").trim() || "(sans objet)";
  const fromMe = (m.labelIds || []).includes("SENT") || from.address === me;
  return {
    channel: "gmail", source_id: m.id,
    chat: { source_id: m.threadId || m.id, name: subject.replace(/^((re|tr|fwd?)\s*:\s*)+/i, "").slice(0, 200) || subject, kind: "fil" },
    author: fromMe ? { address: me, name: "moi" } : from,
    from_me: fromMe,
    sent_at: new Date(Number(m.internalDate) || Date.parse(header(m, "Date")) || Date.now()).toISOString(),
    text: withBody ? `Objet : ${subject}\n${bodyText(m.payload)}`.slice(0, 4000) : "",
    kind: "texte",
    categorie: other ? "autre" : "principale",
  };
}

// Toujours écarté : spam, corbeille, rappels de Google Agenda.
export const isNoise = (m) => (m.labelIds || []).some((l) => SKIP_LABELS.includes(l)) || /^calendar-notification@google\.com$/i.test(parseFrom(header(m, "From")).address);
// Hors onglet Principale : autres onglets, newsletters, robots (noreply, notifications). Un tel expéditeur n'a pas de fiche.
export const isOtherTab = (m) => (m.labelIds || []).some((l) => OTHER_TABS.includes(l)) || !!header(m, "List-Unsubscribe") || /^(no-?reply|ne-?pas-?repondre|do-?not-?reply|notifications?@|mailer-daemon)/i.test(parseFrom(header(m, "From")).address);

// Lit les messages `ids`, ne demande le corps que pour les mails gardés par le suivi, et les stocke.
async function readMessages(db, fetchFn, access, ids, me, at) {
  const metas = [];
  for (const id of ids) {
    try { metas.push(await api(fetchFn, access, `/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post`)); }
    catch (e) { if (e.status === 404) continue; throw e; }
  }
  const kept = metas.filter((m) => !isNoise(m));
  const s = await commSettings(db);
  const senders = [...new Set(kept.map((m) => parseFrom(header(m, "From")).address))];
  const fiches = new Map((await selectIn(db, "SELECT i.address, c.mode, c.channels_off FROM comm_identities i JOIN comm_contacts c ON c.id = i.contact_id WHERE i.channel = 'gmail' AND i.address IN (?)", senders)).map((r) => [r.address, r]));
  const threads = [...new Set(kept.map((m) => m.threadId).filter(Boolean))];
  const keptThreads = new Set((await selectIn(db, "SELECT c.source_id FROM comm_chats c WHERE c.channel = 'gmail' AND EXISTS (SELECT 1 FROM comm_messages x WHERE x.chat_id = c.id) AND c.source_id IN (?)", threads)).map((r) => r.source_id));
  const watches = await activeWatches(db, at);
  const out = [];
  for (const m of kept) {
    const meta = normalizeGmail(m, me, false);
    const w = meta.from_me ? null : watchFor(watches, meta.author.address);
    // Expéditeur inconnu : nouvelle fiche, en suivi automatique ; un robot n'en a pas.
    const author = meta.from_me ? null : fiches.get(meta.author.address) || (meta.categorie === "autre" ? null : { mode: "auto", channels_off: "" });
    if (w) meta.watch = w.id;
    const wanted = keepMessage(meta, { s, at, chat: { kind: "fil", mode: "auto" }, author, threadKept: keptThreads.has(m.threadId) });
    if (wanted && m.threadId) keptThreads.add(m.threadId);
    const full = wanted ? normalizeGmail(await api(fetchFn, access, `/messages/${encodeURIComponent(m.id)}?format=full`), me, true) : meta;
    if (w) full.watch = w.id;
    out.push(full);
  }
  // Expéditeurs (volume, lien de désinscription) : pour la liste de ceux qui inondent la boîte.
  await recordSenders(db, out.filter((x) => !x.from_me && x.author.address).map((x) => {
    const m = kept.find((k) => k.id === x.source_id) || {};
    return { address: x.author.address, name: x.author.name, unsubscribe: header(m, "List-Unsubscribe"), post: header(m, "List-Unsubscribe-Post"), other: x.categorie === "autre", sent_at: new Date(x.sent_at).toISOString() };
  }));
  return storeBatch(db, "gmail", out, [], at);
}

async function listIds(fetchFn, access, q, max) {
  const r = await api(fetchFn, access, `/messages?${new URLSearchParams({ q, maxResults: String(max) })}`);
  return (r.messages || []).map((m) => m.id);
}

// Une synchro. Ne lève pas d'exception : l'état va dans comm_accounts (status, last_error, retry_after).
export async function syncGmail(db, env, { at = new Date(), fetchFn = fetch, send } = {}) {
  if (!gmailConfigured(env)) return { status: "ignore", reason: "non configuré" };
  const acc = await getAccount(db, "gmail");
  if (!acc?.secret_enc || acc.status === "expire" || acc.status === "deconnecte") return { status: "ignore", reason: "non connecté" };
  if (acc.retry_after && Date.parse(acc.retry_after) > at.getTime()) return { status: "attente" };
  const ts = new Date(at).toISOString().slice(0, 19) + "Z";
  try {
    const { refresh_token, email } = JSON.parse(await decryptText(env.MEMORY_SECRET, acc.secret_enc));
    const access = (await token(env, { refresh_token, grant_type: "refresh_token" }, fetchFn)).access_token;
    let cursor = acc.cursor || "", ids = [], next = cursor, mode = "incremental";
    if (cursor.startsWith("discover:")) {
      mode = "decouverte";
      ids = await listIds(fetchFn, access, "newer_than:30d", MAX_MESSAGES);
      next = cursor.slice(9);
    } else {
      // history.list peut rendre une page sans enregistrement mais avec nextPageToken (filtre historyTypes) : sans suivre
      // la page suivante, le curseur ne bougerait plus jamais. On suit donc les pages, dans la limite de MAX_PAGES.
      let h = null, pageToken = null, truncated = false, pages = 0;
      do {
        const q = new URLSearchParams({ startHistoryId: cursor, historyTypes: "messageAdded", maxResults: "100" });
        if (pageToken) q.set("pageToken", pageToken);
        try { h = await api(fetchFn, access, `/history?${q}`); }
        catch (e) {
          if (e.status !== 404 || pages) throw e;
          // historyId trop ancien : resynchro bornée aux 7 derniers jours.
          h = null;
          mode = "resynchro";
          ids = await listIds(fetchFn, access, "newer_than:7d", MAX_MESSAGES);
          next = String((await api(fetchFn, access, "/profile")).historyId);
          break;
        }
        // On avance jusqu'au dernier enregistrement traité (la suite éventuelle au passage suivant).
        for (const rec of h.history || []) {
          const add = (rec.messagesAdded || []).map((x) => x.message.id);
          if (ids.length && ids.length + add.length > MAX_MESSAGES) { truncated = true; break; }
          ids.push(...add);
          next = rec.id;
        }
        pageToken = h.nextPageToken || null;
      } while (pageToken && !truncated && ++pages < MAX_PAGES);
      if (h && !truncated && !pageToken) next = h.historyId || next;
    }
    const r = await readMessages(db, fetchFn, access, [...new Set(ids)], email, at);
    await setAccount(db, "gmail", { status: "connecte", cursor: String(next), last_sync: ts, last_attempt: ts, last_error: null, fail_count: 0, retry_after: null });
    return { status: "ok", mode, ...r };
  } catch (e) {
    if (e.reconnect) {
      await setAccount(db, "gmail", { status: "expire", last_attempt: ts, last_error: e.message });
      await systemAlert(db, env, "gmail-expire", RECONNECT, { at, period: "once", send, priority: 4 });
      return { status: "expire", error: e.message };
    }
    const retry = e.retryAfter ? new Date(at.getTime() + e.retryAfter * 1000).toISOString().slice(0, 19) + "Z" : null;
    await setAccount(db, "gmail", { status: "erreur", last_attempt: ts, last_error: String(e.message).slice(0, 300), fail_count: (acc.fail_count || 0) + 1, retry_after: retry });
    return { status: "erreur", error: e.message };
  }
}
