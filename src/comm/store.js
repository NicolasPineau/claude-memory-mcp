import { applyWatchStmts } from "./watch.js";
import { defaultRootGroupId } from "../db/groups.js";
import { now } from "../util.js";
import { identityKey, refreshNames } from "./identity.js";
import { keepMessage } from "./policy.js";
import { commSettings } from "./settings.js";

// ------------------------------------------------------------------ stockage des messages normalisés (tous canaux)
// Chaque message vu met à jour la découverte (conversation, fiche, nom vu, volume du jour) ; son texte n'est gardé que si
// la politique de suivi le retient (src/comm/policy.js : suivi automatique et réglages des fiches). Insertions idempotentes :
// (channel, source_id) unique.
export const CHANNELS = ["whatsapp", "gmail", "sms", "call", "notification", "telegram", "signal"];
export const CHAT_KINDS = ["prive", "groupe", "fil", "salon"];
// Message WhatsApp reçu mais non déchiffré (même valeur que unreadableText dans relay/unreadable.go).
export const UNREADABLE = "[message illisible : à lire sur le téléphone]";
export const MSG_KINDS = ["texte", "photo", "vocal", "video", "document", "appel_manque", "autre"];
export const PRIORITIES = ["maximale", "critique", "important", "normal"];
// « maximale » est rangée comme critique avec top = 1 : mêmes alertes (jour et nuit), mais son propre rythme (5 min).
export const priorityFields = (p) => ({ priority: p === "maximale" ? "critique" : p, top: p === "maximale" ? 1 : 0 });
export const prioritySql = (t) => `CASE WHEN ${t}.top = 1 THEN 'maximale' ELSE ${t}.priority END`;
// flags d'un message : mention de Nicolas, réponse à l'un de ses messages (relais WhatsApp).
export const FLAG_MENTION = 1, FLAG_REPLY_ME = 2;
export const MAX_TEXT = 4000;
const SEP = "\u001f";

// Groupe d'un message pour les droits : celui de la conversation (une conversation privée suit le groupe de sa fiche),
// sauf pour un fil de mails, rangé avec la fiche de son auteur.
export const MSG_GROUP = "(CASE WHEN ch.kind = 'fil' THEN COALESCE(co.group_id, ch.group_id) ELSE ch.group_id END)";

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
  if (m.categorie != null && !["principale", "autre"].includes(m.categorie)) return { error: "categorie invalide" };
  // L'adresse sert de nom par défaut du contact : elle est nettoyée comme un nom (les identifiants, eux, restent tels quels).
  const address = label(author.address, 300);
  const sent = Math.min(t, Date.now() + MAX_FUTURE_MS) === t ? t : Date.now();
  return {
    msg: {
      channel, source_id,
      chat: { source_id: chatId, name: label(chat.name, 200), kind, members: Number.isInteger(chat.members) && chat.members >= 0 ? chat.members : null },
      author: { address: channel === "gmail" ? address.toLowerCase() : address, name: label(author.name, 200) },
      from_me: m.from_me,
      sent_at: new Date(sent).toISOString().slice(0, 19) + "Z",
      text: m.text.slice(0, MAX_TEXT),
      kind: mk,
      reply_to: str(m.reply_to, 300) || null,
      flags: (m.mentions_me === true ? FLAG_MENTION : 0) | (m.reply_to_me === true ? FLAG_REPLY_ME : 0),
      categorie: m.categorie || "principale",
      watch: Number.isInteger(m.watch) && m.watch > 0 ? m.watch : null,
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
  const rows = await selectIn(db, "SELECT id, channel, source_id, name, kind, mode, group_id, contact_id FROM comm_chats WHERE channel || char(31) || source_id IN (?)", [...byKey.keys()]);
  return new Map(rows.map((r) => [r.channel + SEP + r.source_id, r]));
}

const IDENTITY_SQL = "SELECT i.id AS identity_id, i.channel, i.address, i.label, c.id, c.mode, c.priority, c.group_id, c.channels_off, c.name, c.seen_name FROM comm_identities i JOIN comm_contacts c ON c.id = i.contact_id WHERE i.channel || char(31) || i.address IN (?)";

// Nom vu sur le canal : WhatsApp (nom choisi par la personne) et mail (nom affiché de l'expéditeur). Les noms des SMS,
// appels et notifications viennent du carnet du téléphone, qui peut mélanger plusieurs comptes : jamais repris.
export const seenName = (channel, name) => (channel === "whatsapp" || channel === "gmail" ? name || "" : "");

// Identités → fiches. `create` : [canal d'identité, adresse, nom vu, sans création] créés s'ils sont absents : une identité
// dont la clé (numéro E.164, adresse mail) existe déjà rejoint cette fiche, sinon une nouvelle fiche (suivi auto) est créée.
// « Sans création » (robots : mails hors onglet Principale) : seulement retrouvée si elle existe (fiche créée à la main).
// Le nom vu est mis à jour quand il change. Renvoie Map(« canal␟adresse » → fiche).
export async function identities(db, create, groupOf) {
  const keys = [...new Set(create.map(([c, a]) => c + SEP + a))];
  if (!keys.length) return new Map();
  let rows = await selectIn(db, IDENTITY_SQL, keys);
  const found = new Map(rows.map((r) => [r.channel + SEP + r.address, r]));
  const missing = new Map();
  for (const [c, a, n, lookupOnly] of create) {
    const k = c + SEP + a;
    if (lookupOnly) continue;
    if (!found.has(k) && !missing.has(k)) missing.set(k, [c, a, n, identityKey(c, a)]);
    else if (missing.has(k) && n && !missing.get(k)[2]) missing.get(k)[2] = n;
  }
  const changed = new Set();
  if (missing.size) {
    const wanted = [...new Set([...missing.values()].map((x) => x[3]).filter(Boolean))];
    const byKey = new Map((await selectIn(db, "SELECT key, MIN(contact_id) AS contact_id FROM comm_identities WHERE key IN (?) GROUP BY key", wanted)).map((r) => [r.key, r.contact_id]));
    const ts = now(), stmts = [], fresh = new Map();
    for (const [c, a, n, key] of missing.values()) {
      const existing = key && (byKey.get(key) ?? fresh.get(key));
      if (existing) {
        stmts.push(db.prepare("INSERT OR IGNORE INTO comm_identities(contact_id, channel, address, key, label) VALUES (?, ?, ?, ?, ?)").bind(existing, c, a, key, n || ""));
        continue;
      }
      // Fiche créée et identité liée dans le même lot ; les identités de même clé du lot rejoignent la fiche ensuite.
      stmts.push(db.prepare("INSERT INTO comm_contacts(name, seen_name, group_id, created_at, updated_at) VALUES (?,?,?,?,?)").bind(n || key || a, n || "", groupOf(c === "tel" ? "sms" : c), ts, ts));
      stmts.push(db.prepare("INSERT OR IGNORE INTO comm_identities(contact_id, channel, address, key, label) VALUES (last_insert_rowid(), ?, ?, ?, ?)").bind(c, a, key, n || ""));
      if (key) fresh.set(key, null);
    }
    // Deux identités nouvelles de même clé dans un même lot (même numéro sur WhatsApp et par SMS) : la seconde est liée
    // après coup, par une requête qui la rattache à la fiche de la première.
    await batched(db, stmts.filter(Boolean), 50);
    const dupKeys = [...fresh.keys()];
    if (dupKeys.length) await db.prepare(`UPDATE comm_identities SET contact_id = (SELECT MIN(j.contact_id) FROM comm_identities j WHERE j.key = comm_identities.key)
      WHERE key IN (${dupKeys.map(() => "?").join(",")})`).bind(...dupKeys).run();
    if (dupKeys.length) await db.prepare("DELETE FROM comm_contacts WHERE NOT EXISTS (SELECT 1 FROM comm_identities i WHERE i.contact_id = comm_contacts.id) AND created_at = ? AND mode = 'auto'").bind(ts).run();
    rows = await selectIn(db, IDENTITY_SQL, keys);
    for (const r of rows) if (missing.has(r.channel + SEP + r.address)) changed.add(r.id);
  }
  // Nom vu qui change (une personne renomme son profil WhatsApp) : mis à jour, sur la fiche et sur l'identité (label : sert
// à nommer la fiche créée quand on sépare cette identité).
  const names = new Map();
  for (const [c, a, n] of create) if (n) names.set(c + SEP + a, n);
  const upd = [];
  for (const r of rows) {
    const n = names.get(r.channel + SEP + r.address);
    if (n && n !== r.label) upd.push(db.prepare("UPDATE comm_identities SET label = ? WHERE id = ?").bind(n, r.identity_id));
    if (n && n !== r.seen_name) { upd.push(db.prepare("UPDATE comm_contacts SET seen_name = ? WHERE id = ?").bind(n, r.id)); r.seen_name = n; changed.add(r.id); }
  }
  await batched(db, upd);
  if (changed.size) {
    await refreshNames(db, [...changed]);
    const fresh = new Map((await selectIn(db, "SELECT id, name FROM comm_contacts WHERE id IN (?)", [...changed])).map((r) => [r.id, r.name]));
    for (const r of rows) if (fresh.has(r.id)) r.name = fresh.get(r.id);
  }
  return new Map(rows.map((r) => [r.channel + SEP + r.address, r]));
}

// Adresse de la personne en face dans une conversation privée (l'identifiant de la conversation), si c'en est une.
const counterpartAddress = (channel, sourceId) => {
  if (channel === "whatsapp") return /@s\.whatsapp\.net$|@lid$/.test(sourceId) ? sourceId : null;
  if (channel === "gmail") return /^[^\s@]+@[^\s@]+$/.test(sourceId) ? sourceId : null;
  return channel === "notification" ? null : sourceId;
};

export const isRobot = (m) => m.channel === "gmail" && m.categorie === "autre";

// Groupe WhatsApp sans sujet : nommé comme dans WhatsApp, par ses membres (nom de leur fiche, sinon numéro), à chaque
// synchro (le relais n'envoie les participants que tant que le groupe n'a pas de sujet).
const PARTICIPANT = /^\d{5,20}@s\.whatsapp\.net$|^\d{5,25}@lid$/;
export async function nameUnnamedGroups(db, chats, chatRows) {
  const todo = chats.filter((c) => c.channel === "whatsapp" && c.kind === "groupe" && !c.name && Array.isArray(c.participants))
    .map((c) => ({ c, parts: [...new Set(c.participants.filter((p) => typeof p === "string" && PARTICIPANT.test(p)))].slice(0, 20) }))
    .filter((x) => x.parts.length);
  if (!todo.length) return;
  const all = [...new Set(todo.flatMap((x) => x.parts))];
  const names = new Map((await selectIn(db, "SELECT i.address, c.name FROM comm_identities i JOIN comm_contacts c ON c.id = i.contact_id WHERE i.channel = 'whatsapp' AND i.address IN (?)", all)).map((r) => [r.address, r.name]));
  // Sans fiche : nom du carnet Google pour ce numéro, sinon le numéro.
  const phones = all.filter((p) => !names.has(p) && p.endsWith("@s.whatsapp.net")).map((p) => "+" + p.split("@")[0]);
  const gnames = new Map((await selectIn(db, "SELECT k.key, g.name FROM google_contact_keys k JOIN google_contacts g ON g.resource = k.resource WHERE g.name <> '' AND k.key IN (?)", phones)).map((r) => [r.key, r.name]));
  const label = (p) => names.get(p) || gnames.get("+" + p.split("@")[0]) || (p.endsWith("@lid") ? "?" : "+" + p.split("@")[0]);
  const stmts = [];
  for (const { c, parts } of todo) {
    const row = chatRows.get(c.channel + SEP + c.source_id);
    if (!row) continue;
    const shown = parts.map(label);
    const name = (shown.slice(0, 4).join(", ") + (shown.length > 4 ? "…" : "")).slice(0, 200);
    if (name !== row.name) { stmts.push(db.prepare("UPDATE comm_chats SET name = ? WHERE id = ?").bind(name, row.id)); row.name = name; }
  }
  await batched(db, stmts);
}

// Stocke un lot de messages normalisés (déjà validés). `chats` : conversations vues sans message (découverte).
// Renvoie { accepted (nouveaux messages gardés), duplicates (déjà en base), ignored (écartés par le suivi), last }.
// `volumeOnly` (rattrapage) : rien n'est gardé, tout compte dans les volumes (l'appelant écarte ce qui est déjà compté).
export async function ingest(db, messages, { chats = [], at = new Date(), volumeOnly = false } = {}) {
  const s = await commSettings(db);
  const groupOf = await defaultGroups(db);
  const allChats = [...chats.map((c) => ({ ...c, last: c.last_message_at || null })), ...messages.map((m) => ({ channel: m.channel, ...m.chat, last: m.sent_at }))];
  if (!allChats.length) return { accepted: 0, duplicates: 0, ignored: 0, last: null };
  // Dernier message déjà vu par conversation : un message plus récent compte dans les volumes (les messages renvoyés
  // par une resynchro, plus anciens, ne comptent pas deux fois).
  const chatKeys = [...new Set(allChats.map((c) => c.channel + SEP + c.source_id))];
  const seenUntil = new Map((await selectIn(db, "SELECT channel, source_id, last_message_at FROM comm_chats WHERE channel || char(31) || source_id IN (?)", chatKeys)).map((r) => [r.channel + SEP + r.source_id, r.last_message_at || ""]));
  const chatRows = await upsertChats(db, allChats, groupOf);
  await nameUnnamedGroups(db, allChats, chatRows);

  // Identités : auteurs des messages reçus, et personne en face de chaque conversation privée.
  const create = [];
  // Un robot (mail hors onglet Principale : autres onglets, newsletters, noreply) ne crée pas de fiche : il reste dans les
  // expéditeurs (volume, désinscription). Une fiche créée à la main pour son adresse est retrouvée.
  for (const m of messages) if (!m.from_me && m.author.address) create.push([idChannel(m.channel), m.author.address, seenName(m.channel, m.author.name), isRobot(m)]);
  for (const c of allChats) {
    const addr = c.kind === "prive" && counterpartAddress(c.channel, c.source_id);
    if (addr) create.push([idChannel(c.channel), addr, seenName(c.channel, c.name)]);
  }
  const ids = await identities(db, create, groupOf);

  // Conversation privée → sa fiche (et le groupe Memory de la fiche).
  const link = [];
  for (const ch of chatRows.values()) {
    if (ch.kind !== "prive") continue;
    const co = ids.get(idChannel(ch.channel) + SEP + ch.source_id);
    if (co && (ch.contact_id !== co.id || ch.group_id !== co.group_id)) {
      link.push(db.prepare("UPDATE comm_chats SET contact_id = ?, group_id = COALESCE(?, group_id) WHERE id = ?").bind(co.id, co.group_id, ch.id));
      ch.contact_id = co.id;
      if (co.group_id) ch.group_id = co.group_id;
    }
  }
  await batched(db, link);

  const fromMeChats = [...new Set(messages.filter((m) => m.from_me).map((m) => chatRows.get(m.channel + SEP + m.chat.source_id)?.id).filter(Boolean))];
  const withMessages = new Set(fromMeChats.length ? (await selectIn(db, "SELECT DISTINCT chat_id FROM comm_messages WHERE chat_id IN (?)", fromMeChats)).map((r) => r.chat_id) : []);

  // Décision message par message : les messages reçus d'abord (un fil de mails gardé garde aussi mes réponses).
  const decided = new Map();
  const order = [...messages.filter((m) => !m.from_me), ...messages.filter((m) => m.from_me)];
  for (const m of order) {
    const chat = chatRows.get(m.channel + SEP + m.chat.source_id);
    const author = m.from_me ? null : ids.get(idChannel(m.channel) + SEP + m.author.address) || null;
    const counterpart = chat.kind === "prive" ? ids.get(idChannel(m.channel) + SEP + chat.source_id) || null : null;
    const keep = !volumeOnly && keepMessage(m, { s, at, chat, author, counterpart, threadKept: withMessages.has(chat.id) });
    if (keep) withMessages.add(chat.id);
    decided.set(m, { keep, chat, author, counterpart });
  }

  const keepList = [];
  let ignored = 0, last = null;
  const volume = new Map(), lastSeen = new Map();
  const bump = (kind, ref, channel, iso) => {
    const k = `${kind}${SEP}${ref}${SEP}${channel}${SEP}${iso.slice(0, 10)}`;
    volume.set(k, (volume.get(k) || 0) + 1);
  };
  for (const m of messages) {
    if (!last || m.sent_at > last) last = m.sent_at;
    const d = decided.get(m);
    if (d.keep) keepList.push({ m, ...d }); else ignored++;
    // Activité : la personne (auteur, ou personne en face en privé) ; le volume d'une conversation de groupe compte
    // pour la fiche du groupe, celui d'une conversation privée pour la fiche de la personne.
    const person = d.author || d.counterpart;
    if (person && (!lastSeen.get(person.id) || m.sent_at > lastSeen.get(person.id))) lastSeen.set(person.id, m.sent_at);
    if (!volumeOnly && m.sent_at <= (seenUntil.get(m.channel + SEP + m.chat.source_id) || "")) continue;
    if (d.chat.kind === "groupe" || d.chat.kind === "salon") bump("chat", d.chat.id, m.channel, m.sent_at);
    else if (person) bump("contact", person.id, m.channel, m.sent_at);
  }
  // Fils gardés par un suivi temporaire : réglés comme le suivi (mode « toujours », consigne, priorité, projet).
  const chatWatch = new Map(keepList.filter((k) => k.m.watch).map((k) => [k.chat.id, k.m.watch]));
  if (chatWatch.size) {
    const ws = await selectIn(db, "SELECT * FROM comm_watches WHERE id IN (?)", [...new Set(chatWatch.values())]);
    await batched(db, applyWatchStmts(db, chatWatch, ws));
  }
  await batched(db, [
    ...[...volume].map(([k, n]) => {
      const [kind, ref, channel, day] = k.split(SEP);
      return db.prepare("INSERT INTO comm_activity(kind, ref_id, channel, day, n) VALUES (?,?,?,?,?) ON CONFLICT(kind, ref_id, channel, day) DO UPDATE SET n = n + excluded.n").bind(kind, Number(ref), channel, day, n);
    }),
    ...[...lastSeen].map(([id, t]) => db.prepare("UPDATE comm_contacts SET last_activity_at = ? WHERE id = ? AND COALESCE(last_activity_at, '') < ?").bind(t, id, t)),
  ]);

  const ts = now();
  // « moi » désigne Nicolas partout (prompt, outils) : un tiers qui porte ce nom est distingué.
  const other = (v) => (/^moi$/i.test(String(v).trim()) ? `${String(v).trim()} (contact)` : v);
  const name = (k) => (k.m.from_me ? "moi" : other(k.author?.name || k.m.author.name || k.m.author.address));
  const res = await batched(db, keepList.map((k) => db.prepare(`INSERT OR IGNORE INTO comm_messages(chat_id, contact_id, channel, source_id, author_name, from_me, sent_at, text, kind, reply_to, flags, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(k.chat.id, k.author?.id ?? null, k.m.channel, k.m.source_id, name(k), k.m.from_me ? 1 : 0, k.m.sent_at, k.m.text, k.m.kind, k.m.reply_to, k.m.flags || 0, ts)));
  const fts = [];
  res.forEach((r, i) => {
    if (!r.meta.changes) return;
    const k = keepList[i];
    fts.push(db.prepare("INSERT OR REPLACE INTO comm_messages_fts(rowid, text, author, chat) VALUES (?,?,?,?)").bind(r.meta.last_row_id, k.m.text, name(k), k.chat.name || k.m.chat.name || ""));
  });
  // Message d'abord illisible, enfin déchiffré : le vrai texte remplace l'avis, et le message repasse à l'analyse.
  const fixed = keepList.filter((k, i) => k.m.channel === "whatsapp" && !res[i].meta.changes && k.m.text !== UNREADABLE);
  const upd = await batched(db, fixed.map((k) => db.prepare("UPDATE comm_messages SET text = ?, kind = ?, reply_to = ?, flags = ?, analyzed = 0 WHERE channel = ? AND source_id = ? AND text = ? RETURNING id")
    .bind(k.m.text, k.m.kind, k.m.reply_to, k.m.flags || 0, k.m.channel, k.m.source_id, UNREADABLE)));
  upd.forEach((r, i) => {
    if (!r.results?.length) return;
    const k = fixed[i];
    fts.push(db.prepare("INSERT OR REPLACE INTO comm_messages_fts(rowid, text, author, chat) VALUES (?,?,?,?)").bind(r.results[0].id, k.m.text, name(k), k.chat.name || k.m.chat.name || ""));
  });
  await batched(db, fts);
  return { accepted: fts.length, duplicates: keepList.length - fts.length, ignored, last };
}

// Messages lus par Nicolas sur son téléphone (relais WhatsApp) : [{ source_ids, read_at }]. Ouvrir une conversation montre
// aussi ce qui précède : les messages plus anciens de la même conversation sont lus. La première heure de lecture reste.
export async function applyReads(db, reads, channel = "whatsapp") {
  const list = (Array.isArray(reads) ? reads : []).map((r) => ({
    ids: (Array.isArray(r?.source_ids) ? r.source_ids : []).filter((x) => typeof x === "string" && x && x.length <= 300), t: Date.parse(r?.read_at),
  })).filter((r) => r.ids.length && !Number.isNaN(r.t)).sort((a, b) => a.t - b.t);
  if (!list.length) return;
  const rows = await selectIn(db, "SELECT source_id, chat_id, sent_at FROM comm_messages WHERE channel || char(31) || source_id IN (?)", [...new Set(list.flatMap((r) => r.ids))].map((x) => channel + SEP + x));
  const known = new Map(rows.map((m) => [m.source_id, m]));
  const stmts = [];
  for (const r of list) {
    const until = new Map();
    for (const id of r.ids) {
      const m = known.get(id);
      if (m && m.sent_at > (until.get(m.chat_id) || "")) until.set(m.chat_id, m.sent_at);
    }
    const at = new Date(Math.min(r.t, Date.now())).toISOString().slice(0, 19) + "Z";
    for (const [chat, sent] of until) stmts.push(db.prepare("UPDATE comm_messages SET read_at = ? WHERE chat_id = ? AND sent_at <= ? AND from_me = 0 AND read_at IS NULL").bind(at, chat, sent));
  }
  await batched(db, stmts);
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
  // Une conversation dont il ne reste aucun message perd aussi son résumé (même durée de conservation).
  if (ids.length) stmts.push(db.prepare("UPDATE comm_chats SET state = '', state_at = NULL WHERE state <> '' AND NOT EXISTS (SELECT 1 FROM comm_messages m WHERE m.chat_id = comm_chats.id)"));
  await batched(db, stmts, 30);
  return ids.length;
}
