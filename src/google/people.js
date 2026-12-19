import { e164, identityKey, refreshNames } from "../comm/identity.js";
import { linkIdentity, mergeContacts, splitIdentity } from "../comm/fiches.js";
import { googleAccess, hasContactsScope } from "../comm/gmail.js";
import { now } from "../util.js";

// ------------------------------------------------------------------ contacts Google (API People), compte perso de Nicolas
// Même connexion OAuth que Gmail (scope contacts, lecture et écriture). Seul le carnet de ce compte est lu et modifié :
// l'API People n'en voit pas d'autre (les carnets d'autres comptes synchronisés sur le téléphone ne servent jamais).
// Copie locale : google_contacts (nom, numéros, adresses, etag) et google_contact_keys (clé E.164 ou mail → contact).
// Elle sert à nommer les fiches (nom du carnet par numéro ou adresse) et à relier les identités d'une même personne :
// deux fiches rattachées au même contact Google sont fusionnées. Lier une identité l'ajoute au contact Google de la fiche,
// séparer l'en retire ; une fiche absente de Google peut y être ajoutée.
export const PEOPLE = "https://people.googleapis.com/v1";
const FIELDS = "names,phoneNumbers,emailAddresses,metadata";
const MAX_PAGES = 5; // 5 000 contacts par passage ; la suite au passage suivant
const SYNC_EVERY_MS = 60 * 60_000;

export class PeopleError extends Error {
  constructor(message, status = 0) { super(message); this.status = status; }
}

const setS = (db, k, v) => db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(k, String(v ?? "")).run();
const getS = async (db, k) => (await db.prepare("SELECT value FROM settings WHERE key = ?").bind(k).first())?.value ?? "";

// Appel à l'API People. Erreurs lisibles : API désactivée (à activer dans la console), droit manquant (reconnexion).
export async function people(fetchFn, access, path, { method = "GET", body } = {}) {
  const res = await fetchFn(PEOPLE + path, { method, headers: { Authorization: `Bearer ${access}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (res.ok) return j;
  const msg = j.error?.message || `HTTP ${res.status}`;
  if (res.status === 403 && /has not been used|is disabled|SERVICE_DISABLED/i.test(msg + JSON.stringify(j.error?.details || ""))) throw new PeopleError("API People désactivée : active « People API » dans la console Google Cloud (projet du client OAuth).", 403);
  if (res.status === 403) throw new PeopleError("Droit sur les contacts manquant : reconnecte Google dans /admin › Canaux.", 403);
  throw new PeopleError(`Contacts Google : ${msg}`, res.status);
}

// Contact People → ligne locale.
export function parsePerson(p) {
  const primary = (list) => (list || []).find((x) => x.metadata?.primary) || (list || [])[0];
  const phones = (p.phoneNumbers || []).map((x) => ({ value: x.value || "", type: x.type || "", key: e164(x.canonicalForm || x.value) }));
  const emails = (p.emailAddresses || []).map((x) => ({ value: x.value || "", type: x.type || "", key: identityKey("gmail", x.value) }));
  return { resource: p.resourceName, etag: p.etag || "", name: (primary(p.names)?.displayName || "").trim(), phones, emails, deleted: !!p.metadata?.deleted };
}

async function storePeople(db, list, ts) {
  const stmts = [];
  for (const c of list) {
    stmts.push(db.prepare("DELETE FROM google_contact_keys WHERE resource = ?").bind(c.resource));
    if (c.deleted) { stmts.push(db.prepare("DELETE FROM google_contacts WHERE resource = ?").bind(c.resource)); continue; }
    stmts.push(db.prepare(`INSERT INTO google_contacts(resource, etag, name, phones, emails, seen_at, updated_at) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(resource) DO UPDATE SET etag = excluded.etag, name = excluded.name, phones = excluded.phones, emails = excluded.emails, seen_at = excluded.seen_at, updated_at = excluded.updated_at`)
      .bind(c.resource, c.etag, c.name, JSON.stringify(c.phones), JSON.stringify(c.emails), ts, ts));
    for (const k of new Set([...c.phones, ...c.emails].map((x) => x.key).filter(Boolean))) stmts.push(db.prepare("INSERT OR IGNORE INTO google_contact_keys(key, resource) VALUES (?, ?)").bind(k, c.resource));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

// Rattache les fiches à leur contact Google (par clé), reprend son nom, fusionne les fiches d'un même contact.
export async function matchFiches(db) {
  const best = `(SELECT k.resource FROM comm_identities i JOIN google_contact_keys k ON k.key = i.key WHERE i.contact_id = comm_contacts.id ORDER BY k.resource LIMIT 1)`;
  await db.prepare(`UPDATE comm_contacts SET google_id = ${best} WHERE google_id IS NOT ${best}`).run();
  const gname = `COALESCE((SELECT g.name FROM google_contacts g WHERE g.resource = comm_contacts.google_id), '')`;
  await db.prepare(`UPDATE comm_contacts SET google_name = ${gname} WHERE google_name IS NOT ${gname}`).run();
  const dup = (await db.prepare("SELECT google_id, GROUP_CONCAT(id) AS ids FROM comm_contacts WHERE google_id IS NOT NULL GROUP BY google_id HAVING COUNT(*) > 1").all()).results;
  let merged = 0;
  for (const d of dup) {
    const ids = d.ids.split(",").map(Number).sort((a, b) => a - b);
    for (const other of ids.slice(1)) if (await mergeContacts(db, ids[0], other)) merged++;
  }
  await refreshNames(db);
  return merged;
}

// Synchro incrémentale (jeton de synchro People), au plus une fois par heure sauf `force`. Ne lève pas d'exception.
export async function syncContacts(db, env, { at = new Date(), fetchFn = fetch, force = false } = {}) {
  if (!force && Date.parse((await getS(db, "gc_last_sync")) || 0) > at.getTime() - SYNC_EVERY_MS) return { status: "attente" };
  let g;
  try { g = await googleAccess(db, env, fetchFn); } catch (e) { return { status: "erreur", error: e.message }; }
  if (!g) return { status: "ignore", reason: "Google non connecté" };
  if (!hasContactsScope(g.scopes)) return { status: "ignore", reason: "reconnexion Google nécessaire (droit sur les contacts)" };
  const ts = new Date(at).toISOString().slice(0, 19) + "Z";
  try {
    let token = await getS(db, "gc_sync_token"), full = !token, page = (await getS(db, "gc_page_token")) || "", pages = 0, n = 0, next = "";
    const fullStart = full ? (await getS(db, "gc_full_start")) || ts : null;
    if (full && !page) await setS(db, "gc_full_start", fullStart);
    do {
      const q = new URLSearchParams({ personFields: FIELDS, pageSize: "1000", requestSyncToken: "true" });
      if (token) q.set("syncToken", token);
      if (page) q.set("pageToken", page);
      let r;
      try { r = await people(fetchFn, g.access, `/people/me/connections?${q}`); }
      catch (e) {
        // Jeton de synchro expiré (7 jours) : synchro complète au passage suivant.
        if (e.status === 410 || (e.status === 400 && /sync token/i.test(e.message))) { await setS(db, "gc_sync_token", ""); await setS(db, "gc_page_token", ""); return { status: "resynchro" }; }
        throw e;
      }
      const list = (r.connections || []).map(parsePerson);
      await storePeople(db, list, full ? fullStart : ts);
      n += list.length;
      page = r.nextPageToken || "";
      next = r.nextSyncToken || next;
    } while (page && ++pages < MAX_PAGES);
    await setS(db, "gc_page_token", page);
    if (!page) {
      // Synchro complète terminée : les contacts qui n'y figurent plus ont été supprimés.
      if (full) {
        await db.prepare("DELETE FROM google_contact_keys WHERE resource IN (SELECT resource FROM google_contacts WHERE seen_at < ?)").bind(fullStart).run();
        await db.prepare("DELETE FROM google_contacts WHERE seen_at < ?").bind(fullStart).run();
        await setS(db, "gc_full_start", "");
      }
      if (next) await setS(db, "gc_sync_token", next);
    }
    const merged = await matchFiches(db);
    await setS(db, "gc_last_sync", ts);
    await setS(db, "gc_error", "");
    return { status: "ok", contacts: n, merged, complete: !page };
  } catch (e) {
    await setS(db, "gc_error", String(e.message).slice(0, 300));
    await setS(db, "gc_last_sync", ts);
    return { status: "erreur", error: e.message };
  }
}

// État pour /admin et les outils : droit donné, dernière synchro, erreur, nombre de contacts.
export async function contactsState(db) {
  const n = (await db.prepare("SELECT COUNT(*) n FROM google_contacts").first()).n;
  return { droit: (await getS(db, "gc_scope")) === "1", derniere_synchro: (await getS(db, "gc_last_sync")) || null, erreur: (await getS(db, "gc_error")) || null, contacts: n };
}

// ------------------------------------------------------------------ écritures dans le carnet Google
async function access(db, env, fetchFn) {
  const g = await googleAccess(db, env, fetchFn);
  if (!g) throw new PeopleError("Google n'est pas connecté (/admin › Canaux).");
  if (!hasContactsScope(g.scopes)) throw new PeopleError("Droit sur les contacts manquant : reconnecte Google dans /admin › Canaux.");
  return g.access;
}

const toApi = (list) => list.map(({ value, type }) => ({ value, ...(type ? { type } : {}) }));

// Relit un contact (etag à jour) et le range localement.
export async function fetchPerson(db, fetchFn, acc, resource) {
  const p = parsePerson(await people(fetchFn, acc, `/${resource}?personFields=${FIELDS}`));
  await storePeople(db, [p], now());
  return p;
}

// Modifie un contact : `change(p)` renvoie { names?, phones?, emails? } (null : rien à faire). Un etag périmé (contact
// modifié entre-temps sur le téléphone) : relecture et un seul nouvel essai.
export async function updatePerson(db, env, resource, change, { fetchFn = fetch } = {}) {
  const acc = await access(db, env, fetchFn);
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = await fetchPerson(db, fetchFn, acc, resource);
    const c = change(p);
    if (!c) return p;
    const body = { etag: p.etag }, fields = [];
    if (c.name != null) { body.names = [{ unstructuredName: c.name }]; fields.push("names"); }
    if (c.phones) { body.phoneNumbers = toApi(c.phones); fields.push("phoneNumbers"); }
    if (c.emails) { body.emailAddresses = toApi(c.emails); fields.push("emailAddresses"); }
    try {
      const r = await people(fetchFn, acc, `/${resource}:updateContact?updatePersonFields=${fields.join(",")}&personFields=${FIELDS}`, { method: "PATCH", body });
      const out = parsePerson(r);
      await storePeople(db, [out], now());
      return out;
    } catch (e) {
      if (attempt === 0 && (e.status === 400 || e.status === 409) && /etag|FAILED_PRECONDITION/i.test(e.message)) continue;
      throw e;
    }
  }
  return null;
}

const isPhone = (key) => key.startsWith("+");

// Ajoute un numéro ou une adresse (clé) à un contact Google, s'il n'y est pas déjà.
export const addKeyToPerson = (db, env, resource, key, opts) => updatePerson(db, env, resource, (p) => {
  const list = isPhone(key) ? p.phones : p.emails;
  if (list.some((x) => x.key === key)) return null;
  const next = [...list, { value: key, type: "" }];
  return isPhone(key) ? { phones: next } : { emails: next };
}, opts);

// Retire un numéro ou une adresse (clé) d'un contact Google.
export const removeKeyFromPerson = (db, env, resource, key, opts) => updatePerson(db, env, resource, (p) => {
  const list = isPhone(key) ? p.phones : p.emails;
  if (!list.some((x) => x.key === key)) return null;
  const next = list.filter((x) => x.key !== key);
  return isPhone(key) ? { phones: next } : { emails: next };
}, opts);

// Crée un contact Google (nom, numéros, adresses) et le range localement. Renvoie la ligne locale.
export async function createPerson(db, env, { name, phones = [], emails = [] }, { fetchFn = fetch } = {}) {
  const acc = await access(db, env, fetchFn);
  const body = { names: name ? [{ unstructuredName: name }] : [], phoneNumbers: phones.map((value) => ({ value })), emailAddresses: emails.map((value) => ({ value })) };
  const p = parsePerson(await people(fetchFn, acc, `/people:createContact?personFields=${FIELDS}`, { method: "POST", body }));
  await storePeople(db, [p], now());
  return p;
}

// Supprime un contact Google (corbeille de Google Contacts) et sa copie locale.
export async function deletePerson(db, env, resource, { fetchFn = fetch } = {}) {
  const acc = await access(db, env, fetchFn);
  await people(fetchFn, acc, `/${resource}:deleteContact`, { method: "DELETE" });
  await storePeople(db, [{ resource, deleted: true }], now());
}

// ------------------------------------------------------------------ fiches ↔ carnet Google
// Clés (numéros, adresses) des identités d'une fiche.
const ficheKeys = async (db, contactId) => [...new Set((await db.prepare("SELECT key FROM comm_identities WHERE contact_id = ? AND key IS NOT NULL ORDER BY id").bind(contactId).all()).results.map((r) => r.key))];

// Après « lier » : les clés de la fiche manquantes dans son contact Google y sont ajoutées. Renvoie le nombre ajouté.
export async function pushFicheKeys(db, env, contactId, opts) {
  const c = await db.prepare("SELECT google_id FROM comm_contacts WHERE id = ?").bind(contactId).first();
  if (!c?.google_id) return 0;
  let n = 0;
  for (const key of await ficheKeys(db, contactId)) {
    const before = await db.prepare("SELECT 1 FROM google_contact_keys WHERE key = ? AND resource = ?").bind(key, c.google_id).first();
    if (before) continue;
    await addKeyToPerson(db, env, c.google_id, key, opts);
    n++;
  }
  return n;
}

// Ajoute une fiche absente du carnet Google : nom affiché, numéros et adresses de ses identités.
export async function addFicheToGoogle(db, env, contactId, opts) {
  const c = await db.prepare("SELECT * FROM comm_contacts WHERE id = ?").bind(contactId).first();
  if (!c) throw new PeopleError("Fiche introuvable.");
  if (c.google_id) return { resource: c.google_id, existing: true };
  const keys = await ficheKeys(db, contactId);
  if (!keys.length) throw new PeopleError("Cette fiche n'a ni numéro ni adresse à enregistrer.");
  const name = c.memory_name || c.seen_name || "";
  const p = await createPerson(db, env, { name, phones: keys.filter(isPhone), emails: keys.filter((k) => !isPhone(k)) }, opts);
  await db.prepare("UPDATE comm_contacts SET google_id = ?, google_name = ?, updated_at = ? WHERE id = ?").bind(p.resource, p.name, now(), contactId).run();
  await refreshNames(db, [contactId]);
  return { resource: p.resource, existing: false };
}

// Lier avec le carnet Google : lien local, puis numéros et adresses ajoutés au contact Google de la fiche. Une erreur
// Google n'annule pas le lien local : elle est rendue dans `google`.
export async function linkWithGoogle(db, env, contactId, identityId, opts) {
  const r = await linkIdentity(db, contactId, identityId);
  if (r.error) return r;
  try { r.google = await pushFicheKeys(db, env, contactId, opts) ? "ajouté au contact Google" : null; } catch (e) { r.google = e.message; }
  return r;
}

// Séparer avec le carnet Google : le numéro ou l'adresse est d'abord retiré du contact Google de la fiche (sinon la
// prochaine synchro relierait de nouveau les deux fiches) ; en cas d'échec, rien n'est séparé.
export async function splitWithGoogle(db, env, identityId, opts) {
  const i = await db.prepare("SELECT i.key, i.address, c.google_id, c.seen_name FROM comm_identities i JOIN comm_contacts c ON c.id = i.contact_id WHERE i.id = ?").bind(identityId).first();
  if (!i) return { error: "Identité introuvable." };
  if (i.google_id && i.key && (await db.prepare("SELECT 1 FROM google_contact_keys WHERE key = ? AND resource = ?").bind(i.key, i.google_id).first())) {
    try { await removeKeyFromPerson(db, env, i.google_id, i.key, opts); } catch (e) { return { error: `Séparation annulée : ${e.message}` }; }
  }
  const r = await splitIdentity(db, identityId);
  if (r.ok) await matchFiches(db);
  return r;
}
