import { now } from "../util.js";
import { identityKey, refreshNames } from "./identity.js";

// ------------------------------------------------------------------ fiches : une personne (tous canaux) ou un groupe WhatsApp
// Fiche personne = comm_contacts, avec ses identités (comm_identities). Fiche groupe = comm_chats de type groupe ou salon.
// Réglages d'une fiche : suivi (mode auto, toujours, jamais), priorité, consigne, projet (NULL : « auto », l'IA choisit
// info par info), groupe Memory, canaux coupés (channels_off, liste « whatsapp,gmail,tel »).
export const MODES = ["auto", "toujours", "jamais"];
export const PRIORITIES = ["maximale", "critique", "important", "normal"];
// Interrupteurs : WhatsApp, Gmail, Téléphone (SMS, appels et notifications de l'appli Android).
export const SWITCHES = ["whatsapp", "gmail", "tel"];
export const switchOf = (channel) => (channel === "sms" || channel === "call" || channel === "notification" || channel === "tel" ? "tel" : channel);
export const SWITCH_LABEL = { whatsapp: "WhatsApp", gmail: "Gmail", tel: "Téléphone" };
const RANK = { critique: 3, important: 2, normal: 1 };

export const parseOff = (v) => String(v || "").split(",").map((s) => s.trim()).filter((s) => SWITCHES.includes(s));

// Fusionne deux fiches personne : identités, messages, conversations privées, compteurs et réglages vont à `keepId`.
// Réglages : « toujours » l'emporte, puis « auto » ; la priorité la plus haute des fiches suivies ; le reste est pris à
// `keepId` s'il est renseigné, sinon à l'autre. Renvoie false si l'une des deux n'existe pas.
export async function mergeContacts(db, keepId, dropId) {
  if (keepId === dropId) return false;
  const keep = await db.prepare("SELECT * FROM comm_contacts WHERE id = ?").bind(keepId).first();
  const drop = await db.prepare("SELECT * FROM comm_contacts WHERE id = ?").bind(dropId).first();
  if (!keep || !drop) return false;
  const mode = [keep.mode, drop.mode].includes("toujours") ? "toujours" : [keep.mode, drop.mode].includes("auto") ? "auto" : "jamais";
  const pr = [keep, drop].filter((c) => c.mode !== "jamais").map((c) => RANK[c.priority] || 1);
  const priority = { 3: "critique", 2: "important", 1: "normal" }[Math.max(1, ...pr)];
  const pick = (k) => (keep[k] !== null && keep[k] !== "" ? keep[k] : drop[k]);
  const last = [keep.last_activity_at, drop.last_activity_at].filter(Boolean).sort().pop() || null;
  await db.batch([
    db.prepare("UPDATE comm_identities SET contact_id = ? WHERE contact_id = ?").bind(keepId, dropId),
    db.prepare("UPDATE comm_messages SET contact_id = ? WHERE contact_id = ?").bind(keepId, dropId),
    db.prepare("UPDATE comm_chats SET contact_id = ? WHERE contact_id = ?").bind(keepId, dropId),
    db.prepare(`INSERT INTO comm_activity(kind, ref_id, channel, day, n) SELECT 'contact', ?, channel, day, n FROM comm_activity WHERE kind = 'contact' AND ref_id = ? AND 1
      ON CONFLICT(kind, ref_id, channel, day) DO UPDATE SET n = n + excluded.n`).bind(keepId, dropId),
    db.prepare("DELETE FROM comm_activity WHERE kind = 'contact' AND ref_id = ?").bind(dropId),
    db.prepare(`UPDATE comm_contacts SET top = ?, freq_min = ?, mode = ?, priority = ?, instruction = ?, project_id = ?, group_id = ?, memory_name = ?, google_name = ?, seen_name = ?, google_id = ?,
      last_activity_at = ?, updated_at = ? WHERE id = ?`).bind(Math.max(...[keep, drop].map((c) => (c.mode !== "jamais" && c.top ? 1 : 0))), pick("freq_min"), mode, priority, pick("instruction"), pick("project_id"), pick("group_id"), pick("memory_name"), pick("google_name"),
      pick("seen_name"), pick("google_id"), last, now(), keepId),
    db.prepare("DELETE FROM comm_contacts WHERE id = ?").bind(dropId),
  ]);
  await syncChatGroups(db, [keepId]);
  await refreshNames(db, [keepId]);
  return true;
}

// Les conversations privées suivent le groupe Memory de leur fiche (droits d'accès des messages).
export async function syncChatGroups(db, contactIds) {
  const ids = contactIds.map(Number).filter(Number.isInteger);
  if (!ids.length) return;
  await db.prepare(`UPDATE comm_chats SET group_id = (SELECT group_id FROM comm_contacts c WHERE c.id = comm_chats.contact_id)
    WHERE contact_id IN (${ids.join(",")}) AND kind <> 'groupe' AND kind <> 'salon' AND (SELECT group_id FROM comm_contacts c WHERE c.id = comm_chats.contact_id) IS NOT NULL`).run();
}

// Identités qui vont ensemble : celle donnée et celles de même clé (même numéro sur WhatsApp et par SMS) de la même fiche.
async function sameKey(db, identityId) {
  const i = await db.prepare("SELECT * FROM comm_identities WHERE id = ?").bind(identityId).first();
  if (!i) return null;
  const all = i.key ? (await db.prepare("SELECT * FROM comm_identities WHERE contact_id = ? AND key = ?").bind(i.contact_id, i.key).all()).results : [i];
  return { identity: i, all };
}

const idChan = (c) => (c === "sms" || c === "call" ? "tel" : c);

// Déplace des identités (et leurs messages, conversations privées) d'une fiche à une autre. Un message ne garde pas
// l'adresse de son auteur : si la fiche d'origine garde une autre identité sur le même canal, seuls les messages des
// conversations privées déplacées suivent.
async function moveIdentities(db, list, fromId, toId) {
  const movedIds = new Set(list.map((i) => i.id));
  const remaining = (await db.prepare("SELECT id, channel FROM comm_identities WHERE contact_id = ?").bind(fromId).all()).results.filter((i) => !movedIds.has(i.id));
  const otherChans = new Set(remaining.flatMap((i) => (i.channel === "tel" ? ["sms", "call"] : [i.channel])));
  const stmts = [];
  for (const i of list) {
    stmts.push(db.prepare("UPDATE comm_identities SET contact_id = ? WHERE id = ?").bind(toId, i.id));
    const chans = i.channel === "tel" ? ["sms", "call"] : [i.channel];
    for (const c of chans) stmts.push(db.prepare("UPDATE comm_chats SET contact_id = ? WHERE contact_id = ? AND source_id = ? AND channel = ?").bind(toId, fromId, i.address, c));
  }
  for (const c of new Set(list.flatMap((i) => (i.channel === "tel" ? ["sms", "call"] : [i.channel])))) {
    stmts.push(otherChans.has(c)
      ? db.prepare("UPDATE comm_messages SET contact_id = ? WHERE contact_id = ? AND channel = ? AND chat_id IN (SELECT id FROM comm_chats WHERE contact_id = ?)").bind(toId, fromId, c, toId)
      : db.prepare("UPDATE comm_messages SET contact_id = ? WHERE contact_id = ? AND channel = ?").bind(toId, fromId, c));
  }
  await db.batch(stmts);
}

// Lier : l'identité (et celles de même clé) rejoint la fiche `contactId`. La fiche d'origine, vide, est fusionnée.
// Renvoie { ok, moved: [identités], merged } ou { error }.
export async function linkIdentity(db, contactId, identityId) {
  const s = await sameKey(db, identityId);
  if (!s) return { error: "Identité introuvable." };
  const from = s.identity.contact_id;
  if (from === contactId) return { ok: true, moved: [], merged: false };
  if (!(await db.prepare("SELECT 1 FROM comm_contacts WHERE id = ?").bind(contactId).first())) return { error: "Fiche introuvable." };
  const rest = (await db.prepare("SELECT COUNT(*) n FROM comm_identities WHERE contact_id = ?").bind(from).first()).n;
  if (rest <= s.all.length) {
    await mergeContacts(db, contactId, from);
    return { ok: true, moved: s.all, merged: true };
  }
  await moveIdentities(db, s.all, from, contactId);
  await syncChatGroups(db, [contactId]);
  await refreshNames(db, [contactId, from]);
  return { ok: true, moved: s.all, merged: false };
}

// Séparer : l'identité (et celles de même clé) quitte sa fiche pour une nouvelle fiche, mêmes groupe et réglages par défaut.
// Renvoie { ok, contactId (nouvelle fiche), moved } ou { error }.
export async function splitIdentity(db, identityId, seenName = "") {
  const s = await sameKey(db, identityId);
  if (!s) return { error: "Identité introuvable." };
  const from = s.identity.contact_id;
  const total = (await db.prepare("SELECT COUNT(*) n FROM comm_identities WHERE contact_id = ?").bind(from).first()).n;
  if (total <= s.all.length) return { error: "C'est la seule identité de la fiche : rien à séparer." };
  const src = await db.prepare("SELECT group_id FROM comm_contacts WHERE id = ?").bind(from).first();
  const ts = now();
  const seen = seenName || s.all.map((i) => i.label).find(Boolean) || "";
  const r = await db.prepare("INSERT INTO comm_contacts(name, seen_name, group_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").bind(seen || s.identity.address, seen, src.group_id, ts, ts).run();
  const id = r.meta.last_row_id;
  await moveIdentities(db, s.all, from, id);
  await syncChatGroups(db, [id]);
  await refreshNames(db, [id, from]);
  return { ok: true, contactId: id, moved: s.all };
}

// Clés manquantes (identités créées avant la v12) et fiches à fusionner car elles partagent une clé.
export async function backfillKeys(db) {
  const rows = (await db.prepare("SELECT id, channel, address FROM comm_identities WHERE key IS NULL").all()).results;
  const stmts = rows.map((r) => [r.id, identityKey(idChan(r.channel), r.address)]).filter(([, k]) => k).map(([id, k]) => db.prepare("UPDATE comm_identities SET key = ? WHERE id = ?").bind(k, id));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return mergeByKey(db);
}

// Fiches distinctes qui partagent une clé (même numéro, même adresse) : fusionnées dans la plus ancienne.
export async function mergeByKey(db) {
  let n = 0;
  for (let round = 0; round < 5; round++) {
    const dup = (await db.prepare("SELECT key, GROUP_CONCAT(DISTINCT contact_id) AS ids FROM comm_identities WHERE key IS NOT NULL GROUP BY key HAVING COUNT(DISTINCT contact_id) > 1").all()).results;
    if (!dup.length) break;
    for (const d of dup) {
      const ids = [...new Set(d.ids.split(",").map(Number))].sort((a, b) => a - b);
      for (const other of ids.slice(1)) if (await mergeContacts(db, ids[0], other)) n++;
    }
  }
  return n;
}
