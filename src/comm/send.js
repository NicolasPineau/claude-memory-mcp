import { now } from "../util.js";
import { collectWhatsApp, relayStub } from "./collect.js";
import { containerBlocked } from "./guard.js";
import { e164 } from "./identity.js";
import { commSettings } from "./settings.js";
import { MAX_TEXT } from "./store.js";

// ------------------------------------------------------------------ envoi d'un message WhatsApp (table comm_outbox)
// En deux temps : un brouillon (rien ne part), puis sa confirmation. Le message part pendant une synchro du relais, sur la
// même connexion. Un brouillon ne part qu'une fois : il est réservé (« envoi ») avant l'appel au relais, et un envoi
// incertain n'est jamais retenté tout seul.
export const DRAFT_MS = 30 * 60_000; // un brouillon plus vieux ne part plus
export const MAX_SENDS_DAY = 5; // envois par 24 h : borne une erreur, et le risque de blocage du compte par WhatsApp

const stamp = (ms) => new Date(ms).toISOString().slice(0, 19) + "Z";

export const sendingOn = async (db) => (await commSettings(db)).comm_envoi_whatsapp !== "0";

// Adresse WhatsApp d'une fiche (p12 personne, g5 groupe). `input` : ce qu'a donné l'appelant (un numéro départage une
// personne qui en a plusieurs). Renvoie { address, name, group_id } ou { error }.
export async function sendTarget(db, ref, input = "") {
  const id = Number(ref.slice(1));
  if (ref[0] === "g") {
    const g = await db.prepare("SELECT source_id AS address, name, group_id, channel FROM comm_chats WHERE id = ?").bind(id).first();
    return g?.channel === "whatsapp" && g.address.endsWith("@g.us") ? g : { error: "ce n'est pas un groupe WhatsApp" };
  }
  const c = await db.prepare("SELECT name, group_id FROM comm_contacts WHERE id = ?").bind(id).first();
  const all = (await db.prepare("SELECT address, key FROM comm_identities WHERE contact_id = ? AND channel = 'whatsapp' ORDER BY id").bind(id).all()).results;
  // Adresse masquée (@lid) seulement à défaut de numéro : les deux désignent la même personne.
  const phones = all.filter((i) => i.address.endsWith("@s.whatsapp.net")), asked = e164(input);
  let list = phones.length ? phones : all.filter((i) => i.address.endsWith("@lid"));
  if (asked) list = list.filter((i) => i.key === asked);
  if (!c || !list.length) return { error: `${c?.name || "cette personne"} n'a pas de conversation WhatsApp connue${asked ? " à ce numéro" : ""}` };
  if (list.length > 1) return { error: `${c.name} a plusieurs numéros WhatsApp, précise lequel : ${list.map((i) => i.key || i.address).join(", ")}` };
  return { ...c, address: list[0].address };
}

// Retire un brouillon encore en attente. Renvoie false s'il est déjà parti, en cours d'envoi ou retiré.
export const cancelDraft = async (db, id, error = "annulé par l'utilisateur") =>
  !!(await db.prepare("UPDATE comm_outbox SET status = 'echec', error = ? WHERE id = ? AND status = 'brouillon'").bind(error, id).run()).meta.changes;

// `replace` : brouillon corrigé par celui-ci. S'il n'attend plus, rien n'est créé : la correction ferait un doublon.
export async function createDraft(db, target, text, replace = null) {
  const t = String(text ?? "").trim();
  if (!t) return { error: "texte vide" };
  if (t.length > MAX_TEXT) return { error: `texte trop long (${MAX_TEXT} caractères au plus)` };
  if (replace && !(await cancelDraft(db, replace, "remplacé par une correction"))) return { error: `le brouillon #${replace} n'attend plus de validation (déjà parti ou retiré) : rien n'a été préparé` };
  // Le même texte, encore en attente pour la même personne : un doublon, jamais voulu.
  await db.prepare("UPDATE comm_outbox SET status = 'echec', error = 'doublon' WHERE status = 'brouillon' AND address = ? AND text = ?").bind(target.address, t).run();
  // Identifiant WhatsApp fixé dès le brouillon, au format de WhatsApp Web.
  const wa = "3EB0" + [...crypto.getRandomValues(new Uint8Array(9))].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  const r = await db.prepare("INSERT INTO comm_outbox(wa_id, address, name, group_id, text, created_at) VALUES (?,?,?,?,?,?) RETURNING id")
    .bind(wa, target.address, target.name, target.group_id ?? null, t, now()).first();
  return { id: r.id, text: t };
}

export const getDraft = (db, id) => db.prepare("SELECT * FROM comm_outbox WHERE id = ?").bind(id).first();

// Envoie un brouillon confirmé. Renvoie { status: envoye | echec | incertain | refuse, error }.
export async function sendDraft(db, env, d, { at = new Date(), relay = relayStub(env) } = {}) {
  const refuse = (error) => ({ status: "refuse", error });
  if (d.status !== "brouillon") return refuse({ envoye: "déjà envoyé", envoi: "envoi déjà en cours", echec: "envoi en échec : refais un brouillon", incertain: "envoi incertain : vérifie sur le téléphone avant d'en refaire un" }[d.status]);
  if (at.getTime() - Date.parse(d.created_at) > DRAFT_MS) return refuse("brouillon expiré (30 min) : refais-le");
  if (await containerBlocked(db, at)) return refuse("plafond de minutes de container atteint aujourd'hui");
  const n = (await db.prepare("SELECT COUNT(*) n FROM comm_outbox WHERE status <> 'brouillon' AND created_at > ?").bind(stamp(at.getTime() - 86400_000)).first()).n;
  if (n >= MAX_SENDS_DAY) return refuse(`plafond de ${MAX_SENDS_DAY} envois par 24 h atteint`);
  const claim = await db.prepare("UPDATE comm_outbox SET status = 'envoi' WHERE id = ? AND status = 'brouillon'").bind(d.id).run();
  if (!claim.meta.changes) return refuse("envoi déjà en cours");

  const send = [{ id: d.wa_id, to: d.address, text: d.text }];
  let out = { status: "echec", error: "relais occupé, réessaie dans une minute" };
  try {
    // Un lot resté en attente est rendu d'abord, sans envoi : il est rangé, puis la synchro est redemandée.
    for (let i = 0; i < 3; i++) {
      const r = await collectWhatsApp(db, env, { at, relay, send });
      const mine = r.sent?.find((x) => x.id === d.wa_id);
      if (mine) out = { status: mine.status === "ok" ? "envoye" : mine.status === "incertain" ? "incertain" : "echec", error: mine.error || "", sent_at: mine.sent_at };
      else if (r.unsure) out = { status: "incertain", error: r.error || "" };
      else if (r.status === "ok" && r.replay) continue;
      // Relais qui répond « ok » sans dire l'issue : ancienne image, encore sans envoi.
      else out = { status: "echec", error: r.status === "ok" ? "le relais ne sait pas encore envoyer (déploiement en cours ?)" : r.error || r.reason || r.status };
      break;
    }
  } catch (e) { out = { status: "incertain", error: e.message }; }
  await db.prepare("UPDATE comm_outbox SET status = ?, error = ?, sent_at = ? WHERE id = ?").bind(out.status, String(out.error || "").slice(0, 300), out.sent_at || null, d.id).run();
  return out;
}
