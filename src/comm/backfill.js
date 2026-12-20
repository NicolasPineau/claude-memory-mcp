import { googleAccess, header, isNoise, normalizeGmail, parseFrom } from "./gmail.js";
import { ingest, selectIn, validateMessage } from "./store.js";
import { recordSenders } from "./unsubscribe.js";
import { setSetting } from "./settings.js";

// ------------------------------------------------------------------ rattrapage des volumes Gmail (30 jours)
// Une seule fois, à la demande : compte les mails des 30 derniers jours dans les volumes (fiches, expéditeurs), sans
// texte, sans analyse par l'IA (aucun coût), par passages bornés du cron (PER_PASS mails, métadonnées lues par lots de
// BATCH avec l'endpoint batch de Gmail : une sous-requête par lot). Les fils déjà connus au départ sont écartés : ils ont
// déjà été comptés (découverte, synchro en direct). Un passage qui échoue n'écrit rien et reprend la même page.
// État dans settings.comm_gmail_backfill : { start, after, before, page, n, done }.
export const BACKFILL_KEY = "comm_gmail_backfill";
export const BACKFILL_DAYS = 30;
const PER_PASS = 150;
const BATCH = 50;
const LIST = "https://gmail.googleapis.com/gmail/v1/users/me/messages";
const BATCH_URL = "https://www.googleapis.com/batch/gmail/v1";
const FIELDS = "format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=List-Unsubscribe&metadataHeaders=List-Unsubscribe-Post";

const iso = (d) => new Date(d).toISOString().slice(0, 19) + "Z";

export async function backfillState(db) {
  const r = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(BACKFILL_KEY).first();
  try { return r?.value ? JSON.parse(r.value) : null; } catch { return null; }
}

// Lance le rattrapage (sans effet s'il est déjà en cours ou fait, sauf `again`).
export async function startGmailBackfill(db, { at = new Date(), again = false } = {}) {
  const cur = await backfillState(db);
  if (cur && !again) return cur;
  const st = { start: iso(at), after: Math.floor(at.getTime() / 1000) - BACKFILL_DAYS * 86400, before: Math.floor(at.getTime() / 1000), page: "", n: 0, done: null };
  await setSetting(db, BACKFILL_KEY, JSON.stringify(st));
  return st;
}

// Réponse multipart de l'endpoint batch → [{ status, body }] dans l'ordre des Content-ID.
export function parseBatch(text, contentType) {
  const b = /boundary="?([^";]+)"?/i.exec(contentType || "")?.[1];
  if (!b) throw new Error("Gmail batch : réponse sans boundary");
  const out = [];
  for (const part of String(text).split("--" + b)) {
    const st = /HTTP\/1\.1 (\d{3})/.exec(part);
    if (!st) continue;
    const id = Number(/Content-ID:\s*<?response-(\d+)>?/i.exec(part)?.[1]);
    const rest = part.slice(st.index), sep = rest.search(/\r?\n\r?\n/);
    let body = {};
    try { body = sep >= 0 ? JSON.parse(rest.slice(sep).trim() || "{}") : {}; } catch { body = {}; }
    out.push({ id: Number.isFinite(id) ? id : out.length, status: Number(st[1]), body });
  }
  return out.sort((x, y) => x.id - y.id);
}

export async function batchGet(fetchFn, access, ids) {
  const boundary = "memory_batch";
  const body = ids.map((id, i) => `--${boundary}\r\nContent-Type: application/http\r\nContent-ID: <${i}>\r\n\r\nGET /gmail/v1/users/me/messages/${encodeURIComponent(id)}?${FIELDS}\r\n\r\n`).join("") + `--${boundary}--`;
  const res = await fetchFn(BATCH_URL, { method: "POST", headers: { Authorization: `Bearer ${access}`, "Content-Type": `multipart/mixed; boundary=${boundary}` }, body });
  if (!res.ok) throw new Error(`Gmail batch : HTTP ${res.status}`);
  const parts = parseBatch(await res.text(), res.headers.get("Content-Type"));
  // Une partie refusée (débit, erreur serveur) : tout le passage est rejoué plus tard, rien n'est écrit.
  const bad = parts.find((p) => p.status === 429 || p.status >= 500 || (p.status === 403 && /rate/i.test(JSON.stringify(p.body))));
  if (bad) throw new Error(`Gmail batch : HTTP ${bad.status}`);
  return parts.filter((p) => p.status === 200).map((p) => p.body);
}

// Un passage du rattrapage. Ne lève pas d'exception.
export async function backfillGmail(db, env, { at = new Date(), fetchFn = fetch } = {}) {
  const st = await backfillState(db);
  if (!st || st.done) return { status: "ignore" };
  try {
    const g = await googleAccess(db, env, fetchFn);
    if (!g) return { status: "ignore", reason: "Gmail non connecté" };
    const q = new URLSearchParams({ q: `after:${st.after} before:${st.before}`, maxResults: String(PER_PASS) });
    if (st.page) q.set("pageToken", st.page);
    const res = await fetchFn(`${LIST}?${q}`, { headers: { Authorization: `Bearer ${g.access}` } });
    if (!res.ok) throw new Error(`Gmail : HTTP ${res.status}`);
    const list = await res.json();
    const ids = (list.messages || []).map((m) => m.id);
    const metas = [];
    for (let i = 0; i < ids.length; i += BATCH) metas.push(...await batchGet(fetchFn, g.access, ids.slice(i, i + BATCH)));
    // Fils connus avant le départ : déjà comptés.
    const threads = [...new Set(metas.map((m) => m.threadId).filter(Boolean))];
    const known = new Set((await selectIn(db, "SELECT source_id, created_at FROM comm_chats WHERE channel = 'gmail' AND source_id IN (?)", threads)).filter((r) => r.created_at < st.start).map((r) => r.source_id));
    const fresh = metas.filter((m) => !isNoise(m) && !known.has(m.threadId));
    const msgs = [];
    for (const m of fresh) {
      const v = validateMessage(normalizeGmail(m, g.email, false));
      if (!v.error) msgs.push({ msg: v.msg, raw: m });
    }
    await recordSenders(db, msgs.filter((x) => !x.msg.from_me && x.msg.author.address).map(({ msg, raw }) => ({
      address: msg.author.address, name: msg.author.name || parseFrom(header(raw, "From")).name, unsubscribe: header(raw, "List-Unsubscribe"),
      post: header(raw, "List-Unsubscribe-Post"), other: msg.categorie === "autre", sent_at: msg.sent_at })));
    if (msgs.length) await ingest(db, msgs.map((x) => x.msg), { at, volumeOnly: true });
    const next = { ...st, page: list.nextPageToken || "", n: st.n + msgs.length, done: list.nextPageToken ? null : iso(at), error: undefined };
    await setSetting(db, BACKFILL_KEY, JSON.stringify(next));
    return { status: next.done ? "fini" : "en_cours", lus: ids.length, comptes: msgs.length };
  } catch (e) {
    await setSetting(db, BACKFILL_KEY, JSON.stringify({ ...st, error: String(e.message).slice(0, 200) }));
    return { status: "erreur", error: e.message };
  }
}

// Ligne d'état pour les outils et /admin ; null s'il n'y a pas de rattrapage.
export async function backfillLine(db) {
  const st = await backfillState(db);
  if (!st) return null;
  if (st.done) return `Gmail rattrapé sur ${BACKFILL_DAYS} jours (${st.n} mails comptés).`;
  return `Rattrapage Gmail en cours : ${st.n} mails comptés${st.error ? ` (dernier essai : ${st.error})` : ""}.`;
}
