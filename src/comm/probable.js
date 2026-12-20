import { now } from "../util.js";
import { mergeContacts } from "./fiches.js";
import { refreshNames } from "./identity.js";
import { addKeyToPerson, matchFiches } from "../google/people.js";

// ------------------------------------------------------------------ contacts probables
// Une fiche absente du carnet Google (souvent une adresse mail seule, « patricia_alain_bastoul@… ») : on propose les
// contacts Google et les fiches sans contact Google dont le nom partage des mots avec le nom vu de la fiche ou la partie
// locale de ses adresses. Valider ajoute ses numéros et adresses au contact Google (puis rattache et fusionne les fiches),
// ou fusionne avec l'autre fiche ; refuser (« pas lui ») est retenu dans comm_probable_no.
const STOP = new Set(["contact", "contacts", "info", "infos", "mail", "email", "noreply", "reply", "bonjour", "hello", "admin", "famille", "mme", "madame", "monsieur", "the", "les", "des", "and", "service", "client", "support", "gmail", "orange", "free", "wanadoo"]);
const MAX = 3;

// Mots d'un nom (ou de la partie locale d'une adresse), sans accents, d'au moins 3 lettres.
export function nameTokens(s) {
  const t = String(s || "").includes("@") ? String(s).split("@")[0] : String(s || "");
  return [...new Set(t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !STOP.has(w)))];
}

async function ficheTokens(db, id) {
  const c = await db.prepare("SELECT memory_name, seen_name, name FROM comm_contacts WHERE id = ?").bind(id).first();
  if (!c) return null;
  const ids = (await db.prepare("SELECT channel, address, label FROM comm_identities WHERE contact_id = ?").bind(id).all()).results;
  return new Set([c.memory_name, c.seen_name, c.name, ...ids.map((i) => i.label), ...ids.filter((i) => i.channel === "gmail").map((i) => i.address)].flatMap(nameTokens));
}

// Candidats (chargés une fois) : contacts Google, et fiches personne sans contact Google.
async function candidates(db) {
  const g = (await db.prepare("SELECT resource, name FROM google_contacts WHERE name <> ''").all()).results.map((r) => ({ ref: r.resource, type: "google", name: r.name, tokens: nameTokens(r.name) }));
  const f = (await db.prepare("SELECT id, name, memory_name, seen_name FROM comm_contacts WHERE google_id IS NULL").all()).results
    .map((r) => ({ ref: "p" + r.id, id: r.id, type: "fiche", name: r.name, tokens: [...new Set([r.memory_name, r.seen_name, r.name].flatMap(nameTokens))] }));
  return [...g, ...f].filter((c) => c.tokens.length);
}

function rank(tokens, id, all, no) {
  const scored = [];
  for (const c of all) {
    if (c.id === id || no.has(c.ref)) continue;
    const common = c.tokens.filter((t) => tokens.has(t));
    if (common.length) scored.push({ ref: c.ref, type: c.type, name: c.name, score: common.length, common });
  }
  scored.sort((a, b) => b.score - a.score || (a.type === "google" ? -1 : 1) - (b.type === "google" ? -1 : 1) || a.name.localeCompare(b.name));
  // Un seul mot en commun partagé par beaucoup de candidats (un prénom courant) : trop vague, rien n'est proposé.
  if (scored.length && scored[0].score === 1 && scored.filter((s) => s.score === 1).length > MAX) return [];
  return scored.slice(0, MAX);
}

const refusals = async (db, id) => new Set((await db.prepare("SELECT candidate FROM comm_probable_no WHERE contact_id = ?").bind(id).all()).results.map((r) => r.candidate));

// Contacts probables d'une fiche personne absente du carnet Google ([] sinon).
export async function probablesOf(db, contactId) {
  const c = await db.prepare("SELECT id, google_id FROM comm_contacts WHERE id = ?").bind(contactId).first();
  if (!c || c.google_id) return [];
  const tokens = await ficheTokens(db, c.id);
  if (!tokens?.size) return [];
  return rank(tokens, c.id, await candidates(db), await refusals(db, c.id));
}

// Fiches récentes (activité sur `days` jours) absentes du carnet Google qui ont un contact probable.
export async function probableList(db, { at = new Date(), days = 30, limit = 30, scope = () => "1=1" } = {}) {
  const since = new Date(at.getTime() - days * 86400_000).toISOString();
  const fiches = (await db.prepare(`SELECT id, name FROM comm_contacts WHERE google_id IS NULL AND last_activity_at >= ? AND ${scope("group_id")} ORDER BY last_activity_at DESC LIMIT 200`).bind(since).all()).results;
  if (!fiches.length) return [];
  const all = await candidates(db), out = [];
  for (const f of fiches) {
    const tokens = await ficheTokens(db, f.id);
    const p = tokens?.size ? rank(tokens, f.id, all, await refusals(db, f.id)) : [];
    if (p.length) out.push({ ref: "p" + f.id, id: f.id, name: f.name, probables: p });
    if (out.length >= limit) break;
  }
  return out;
}

// Candidat donné par sa référence (people/…, p12) ou son nom (contact Google ou fiche, sans ambiguïté).
export async function resolveCandidate(db, contactId, v) {
  const s = String(v || "").trim();
  if (/^people\//.test(s)) return (await db.prepare("SELECT resource FROM google_contacts WHERE resource = ?").bind(s).first()) ? { ref: s, type: "google" } : { error: "Contact Google introuvable." };
  const m = /^p(\d+)$/i.exec(s);
  if (m) return Number(m[1]) === contactId ? { error: "C'est la même fiche." } : { ref: "p" + m[1], type: "fiche", id: Number(m[1]) };
  const norm = nameTokens(s).join(" ");
  if (!norm) return { error: "Candidat : nom, people/… ou p12." };
  const g = (await db.prepare("SELECT resource, name FROM google_contacts").all()).results.filter((r) => nameTokens(r.name).join(" ") === norm);
  if (g.length === 1) return { ref: g[0].resource, type: "google" };
  if (g.length > 1) return { error: `Plusieurs contacts Google « ${s} » : précise people/…` };
  const f = (await db.prepare("SELECT id, name FROM comm_contacts WHERE id <> ?").bind(contactId).all()).results.filter((r) => nameTokens(r.name).join(" ") === norm);
  if (f.length === 1) return { ref: "p" + f[0].id, type: "fiche", id: f[0].id };
  return { error: f.length ? `Plusieurs fiches « ${s} » : précise p12.` : `Aucun contact ni fiche « ${s} ».` };
}

// Valide un candidat : contact Google → numéros et adresses de la fiche ajoutés au contact, puis rattachement (et fusion
// avec la fiche déjà liée à ce contact) ; fiche → fusion (la fiche candidate est gardée). Renvoie { ref } de la fiche finale.
export async function attachProbable(db, env, contactId, cand, opts) {
  const c = await db.prepare("SELECT id, google_id FROM comm_contacts WHERE id = ?").bind(contactId).first();
  if (!c) return { error: "Fiche introuvable." };
  if (cand.type === "fiche") {
    const other = await db.prepare("SELECT id, google_id FROM comm_contacts WHERE id = ?").bind(cand.id).first();
    if (!other) return { error: "Fiche candidate introuvable." };
    if (c.google_id && other.google_id && c.google_id !== other.google_id) return { error: "Les deux fiches sont liées à deux contacts Google différents." };
    const keep = other.google_id || !c.google_id ? other.id : c.id, drop = keep === other.id ? c.id : other.id;
    await mergeContacts(db, keep, drop);
    await refreshNames(db, [keep]);
    return { ref: "p" + keep };
  }
  if (c.google_id && c.google_id !== cand.ref) return { error: "Fiche déjà liée à un autre contact Google : sépare-la d'abord." };
  const keys = [...new Set((await db.prepare("SELECT key FROM comm_identities WHERE contact_id = ? AND key IS NOT NULL").bind(contactId).all()).results.map((r) => r.key))];
  if (!keys.length) return { error: "Cette fiche n'a ni numéro ni adresse à ajouter." };
  for (const k of keys) await addKeyToPerson(db, env, cand.ref, k, opts);
  await matchFiches(db);
  const f = await db.prepare("SELECT id FROM comm_contacts WHERE google_id = ? ORDER BY id LIMIT 1").bind(cand.ref).first();
  return { ref: f ? "p" + f.id : "p" + contactId };
}

export async function refuseProbable(db, contactId, candidate) {
  await db.prepare("INSERT OR IGNORE INTO comm_probable_no(contact_id, candidate, at) VALUES (?, ?, ?)").bind(contactId, String(candidate), now()).run();
}

export const probableLine = (p) => `${p.name} (${p.type === "google" ? "Google" : "fiche"} ${p.ref})`;
