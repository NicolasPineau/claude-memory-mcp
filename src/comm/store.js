import { defaultRootGroupId } from "../db/groups.js";
import { now } from "../util.js";

// ------------------------------------------------------------------ stockage des messages normalisés (tous canaux)
// Règle d'or : rien n'est stocké hors suivi. Un message est gardé si sa conversation est suivie, si son auteur est un
// contact suivi, ou s'il vient de Nicolas (from_me) dans une conversation privée avec un contact suivi ou une conversation
// qui a déjà des messages gardés (fil de mails). Sinon, il sert seulement à la découverte (conversation, contact, date) et
// son texte est jeté. Insertions idempotentes : (channel, source_id) unique.
export const CHANNELS = ["whatsapp", "gmail", "outlook", "sms", "call", "notification", "telegram", "signal"];
export const CHAT_KINDS = ["prive", "groupe", "fil", "salon"];
export const MSG_KINDS = ["texte", "photo", "vocal", "video", "document", "appel_manque", "autre"];
export const PRIORITIES = ["critique", "important", "normal"];
export const MAX_TEXT = 4000;
const SEP = "\u001f";

// Groupe d'un message pour les droits : celui de la conversation si elle est suivie, sinon celui du contact auteur.
export const MSG_GROUP = "(CASE WHEN ch.followed = 1 THEN ch.group_id ELSE COALESCE(co.group_id, ch.group_id) END)";

// Canal d'une identité : SMS et appels partagent le numéro de téléphone (« tel »), pour un seul contact par personne.
export const idChannel = (channel) => (channel === "sms" || channel === "call" ? "tel" : channel);

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");
// Nom affiché (conversation, auteur) : sur une ligne, sans caractère de contrôle. Ces noms sont choisis par des tiers et
// repris dans le prompt d'analyse, les alertes et les réponses des outils : ils ne doivent pas pouvoir y ajouter de ligne.
const label = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
// Horloge du téléphone ou de l'expéditeur en avance : une date future fausserait la rétention, les réponses en attente
// et le curseur de synchro. Au-delà de cette marge, la date de réception est prise.
export const MAX_FUTURE_MS = 10 * 60_000;

// Contrôle et nettoie un message normalisé. Renvoie { msg } ou { error }.
export function validateMessage(m, channels = CHANNELS) {
  if (!m || typeof m !== "object") return { error: "message invalide" };
  const channel = str(m.channel, 20);
  if (!channels.includes(channel)) return { error: `canal invalide : ${channel || "(vide)"}` };
  const source_id = str(m.source_id, 300);
  if (!source_id) return { error: "source_id manquant" };
  const chat = m.chat && typeof m.chat === "object" ? m.chat : null;
  const chatId = chat && str(chat.source_id, 300);
  if (!chatId) return { error: "chat.source_id manquant" };
  const kind = str(chat.kind, 10) || "prive";
  if (!CHAT_KINDS.includes(kind)) return { error: `chat.kind invalide : ${kind}` };
  const author = m.author && typeof m.author === "object" ? m.author : {};
  const t = Date.parse(m.sent_at);
  if (typeof m.sent_at !== "string" || Number.isNaN(t)) return { error: "sent_at invalide" };
  if (typeof m.text !== "string") return { error: "text manquant" };
  const mk = m.kind == null ? "texte" : str(m.kind, 20);
  if (!MSG_KINDS.includes(mk)) return { error: `kind invalide : ${mk}` };
  if (typeof m.from_me !== "boolean") return { error: "from_me manquant" };
  // L'adresse sert de nom par défaut du contact : elle est nettoyée comme un nom (les identifiants, eux, restent tels quels).
  const address = label(author.address, 300);
  const sent = Math.min(t, Date.now() + MAX_FUTURE_MS) === t ? t : Date.now();
  return {
    msg: {
      channel, source_id,
      chat: { source_id: chatId, name: label(chat.name, 200), kind, members: Number.isInteger(chat.members) && chat.members >= 0 ? chat.members : null },
      author: { address: channel === "gmail" || channel === "outlook" ? address.toLowerCase() : address, name: label(author.name, 200) },
      from_me: m.from_me,
      sent_at: new Date(sent).toISOString().slice(0, 19) + "Z",
      text: m.text.slice(0, MAX_TEXT),
      kind: mk,
      reply_to: str(m.reply_to, 300) || null,
    },
  };
}

// Exécute des requêtes par lots (taille d'un batch D1 bornée).
export async function batched(db, stmts, size = 50) {
  const out = [];
  for (let i = 0; i < stmts.length; i += size) out.push(...(await db.batch(stmts.slice(i, i + size))));
  return out;
}

// SELECT … WHERE <expr> IN (?), découpé en paquets de 90 paramètres (D1 en accepte 100 par requête).
export async function selectIn(db, sql, keys) {
  const out = [];
  for (let i = 0; i < keys.length; i += 90) {
    const part = keys.slice(i, i + 90);
    out.push(...(await db.prepare(sql.replace("(?)", `(${part.map(() => "?").join(",")})`)).bind(...part).all()).results);
  }
  return out;
}

// Groupe par défaut des découvertes : celui du canal (comm_accounts.group_id), sinon le groupe racine par défaut.
export async function defaultGroups(db) {
  const root = await defaultRootGroupId(db);
  const rows = (await db.prepare("SELECT channel, group_id FROM comm_accounts").all()).results;
  const map = new Map(rows.filter((r) => r.group_id).map((r) => [r.channel, r.group_id]));
  return (channel) => map.get(channel) || root;
}

// Découverte : crée ou met à jour les conversations (nom, membres, date du dernier message).
export async function upsertChats(db, chats, groupOf) {
  const ts = now(), byKey = new Map();
  for (const c of chats) {
    const k = c.channel + SEP + c.source_id, prev = byKey.get(k);
    byKey.set(k, { ...prev, ...c, name: c.name || prev?.name || "", members: c.members ?? prev?.members ?? null, last: [prev?.last, c.last].filter(Boolean).sort().pop() || null });
  }
  await batched(db, [...byKey.values()].map((c) => db.prepare(`INSERT INTO comm_chats(channel, source_id, name, kind, members, group_id, last_message_at, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(channel, source_id) DO UPDATE SET
    name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE comm_chats.name END,
    members = COALESCE(excluded.members, comm_chats.members),
    last_message_at = CASE WHEN excluded.last_message_at > COALESCE(comm_chats.last_message_at, '') THEN excluded.last_message_at ELSE comm_chats.last_message_at END,
    updated_at = excluded.updated_at`)
    .bind(c.channel, c.source_id, c.name || "", CHAT_KINDS.includes(c.kind) ? c.kind : "prive", c.members ?? null, groupOf(c.channel), c.last || null, ts, ts)));
  const rows = await selectIn(db, "SELECT id, channel, source_id, name, kind, followed, group_id FROM comm_chats WHERE channel || char(31) || source_id IN (?)", [...byKey.keys()]);
  return new Map(rows.map((r) => [r.channel + SEP + r.source_id, r]));
}

const IDENTITY_SQL = "SELECT i.channel, i.address, c.id, c.followed, c.group_id, c.name FROM comm_identities i JOIN comm_contacts c ON c.id = i.contact_id WHERE i.channel || char(31) || i.address IN (?)";

// Identités → contacts. `create` : [channel, address, name] créés (non suivis) s'ils sont absents ; `lookOnly` : clés lues seulement.
export async function identities(db, create, lookOnly, groupOf) {
  const keys = [...new Set([...create.map(([c, a]) => c + SEP + a), ...lookOnly])];
  if (!keys.length) return new Map();
  let rows = await selectIn(db, IDENTITY_SQL, keys);
  const found = new Set(rows.map((r) => r.channel + SEP + r.address));
  const missing = [], seen = new Set();
  for (const [c, a, n] of create) {
    const k = c + SEP + a;
    if (found.has(k) || seen.has(k)) continue;
    seen.add(k);
    missing.push([c, a, n]);
  }
  if (missing.length) {
    const ts = now();
    await batched(db, missing.flatMap(([c, a, n]) => [
      db.prepare("INSERT INTO comm_contacts(name, group_id, created_at, updated_at) VALUES (?,?,?,?)").bind(n || a, groupOf(c === "tel" ? "sms" : c), ts, ts),
      db.prepare("INSERT OR IGNORE INTO comm_identities(contact_id, channel, address) VALUES (last_insert_rowid(), ?, ?)").bind(c, a),
    ]), 50);
    rows = await selectIn(db, IDENTITY_SQL, keys);
  }
  return new Map(rows.map((r) => [r.channel + SEP + r.address, r]));
}

// Stocke un lot de messages normalisés (déjà validés). `chats` : conversations vues sans message (découverte).
// Renvoie { accepted (nouveaux messages gardés), duplicates (déjà en base), ignored (hors suivi), last (date du plus récent) }.
export async function ingest(db, messages, { chats = [] } = {}) {
  const groupOf = await defaultGroups(db);
  const allChats = [...chats.map((c) => ({ ...c, last: c.last_message_at || null })), ...messages.map((m) => ({ channel: m.channel, ...m.chat, last: m.sent_at }))];
  if (!allChats.length) return { accepted: 0, duplicates: 0, ignored: 0, last: null };
  const chatRows = await upsertChats(db, allChats, groupOf);
  const authors = messages.filter((m) => !m.from_me && m.author.address).map((m) => [idChannel(m.channel), m.author.address, m.author.name]);
  // Conversation privée : la personne en face a pour adresse l'identifiant de la conversation.
  const counterparts = messages.filter((m) => m.from_me && m.chat.kind === "prive").map((m) => idChannel(m.channel) + SEP + m.chat.source_id);
  const ids = await identities(db, authors, counterparts, groupOf);
  const fromMeChats = [...new Set(messages.filter((m) => m.from_me).map((m) => chatRows.get(m.channel + SEP + m.chat.source_id)?.id).filter(Boolean))];
  const withMessages = new Set(fromMeChats.length ? (await selectIn(db, "SELECT DISTINCT chat_id FROM comm_messages WHERE chat_id IN (?)", fromMeChats)).map((r) => r.chat_id) : []);

  const keep = [];
  let ignored = 0, last = null;
  for (const m of messages) {
    if (!last || m.sent_at > last) last = m.sent_at;
    const chat = chatRows.get(m.channel + SEP + m.chat.source_id);
    const author = m.from_me ? null : ids.get(idChannel(m.channel) + SEP + m.author.address);
    const followed = chat.followed === 1 || author?.followed === 1 ||
      (m.from_me && (withMessages.has(chat.id) || (m.chat.kind === "prive" && ids.get(idChannel(m.channel) + SEP + m.chat.source_id)?.followed === 1)));
    if (!followed) { ignored++; continue; }
    keep.push({ m, chat, author });
  }
  const ts = now();
  // « moi » désigne Nicolas partout (prompt, outils) : un tiers qui porte ce nom est distingué.
  const other = (v) => (/^moi$/i.test(String(v).trim()) ? `${String(v).trim()} (contact)` : v);
  const name = (k) => (k.m.from_me ? "moi" : other(k.author?.name || k.m.author.name || k.m.author.address));
  const res = await batched(db, keep.map((k) => db.prepare(`INSERT OR IGNORE INTO comm_messages(chat_id, contact_id, channel, source_id, author_name, from_me, sent_at, text, kind, reply_to, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(k.chat.id, k.author?.id ?? null, k.m.channel, k.m.source_id, name(k), k.m.from_me ? 1 : 0, k.m.sent_at, k.m.text, k.m.kind, k.m.reply_to, ts)));
  const fts = [];
  res.forEach((r, i) => {
    if (!r.meta.changes) return;
    const k = keep[i];
    fts.push(db.prepare("INSERT OR REPLACE INTO comm_messages_fts(rowid, text, author, chat) VALUES (?,?,?,?)").bind(r.meta.last_row_id, k.m.text, name(k), k.chat.name || k.m.chat.name || ""));
  });
  await batched(db, fts);
  return { accepted: fts.length, duplicates: keep.length - fts.length, ignored, last };
}

// Supprime des messages et leurs entrées d'index (rétention, oubli d'une conversation).
export async function deleteMessagesWhere(db, where, params = []) {
  const ids = (await db.prepare(`SELECT id FROM comm_messages WHERE ${where}`).bind(...params).all()).results.map((r) => r.id);
  const stmts = [];
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90), q = part.map(() => "?").join(",");
    stmts.push(db.prepare(`DELETE FROM comm_messages_fts WHERE rowid IN (${q})`).bind(...part));
    stmts.push(db.prepare(`UPDATE comm_alerts SET message_id = NULL WHERE message_id IN (${q})`).bind(...part));
    stmts.push(db.prepare(`DELETE FROM comm_messages WHERE id IN (${q})`).bind(...part));
  }
  await batched(db, stmts, 30);
  return ids.length;
}
