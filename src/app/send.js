import { importKey, derToRaw, newChallenge, takeChallenge } from "../auth/passkeys.js";
import { signLink } from "../alerts/ntfy.js";
import { OUTCOME, SEND_PREFIX, STATE } from "../comm/approve.js";
import { readableAddress } from "../comm/identity.js";
import { json } from "../comm/ingest.js";
import { DRAFT_MS, getDraft, sendDraft, sendingOn } from "../comm/send.js";
import { b64ToBytes } from "../util.js";

// ------------------------------------------------------------------ envoi WhatsApp validé dans Coach, sans passer par le navigateur
// Même garantie que /e/<jeton> : la clé d'appareil ne suffit pas. Le téléphone signe un défi à usage unique avec une clé de son
// Keystore, qu'Android ne débloque que par l'empreinte (ou le code), une fois par signature. L'appli propose sa clé publique ;
// elle ne vaut rien tant qu'elle n'est pas autorisée dans /admin › Canaux › Connexions › Appareils, case « Envoi ».
const PURPOSE = "envoi-coach";
export const POPUP_MS = 3 * 60_000; // au-delà, une simple notification : l'écran ne s'ouvre pas par surprise
export const signedText = (id, challenge) => `coach-envoi:${id}:${challenge}`;
const fail = (status, erreur) => json(status, { ok: false, erreur });

export async function proposeKey(db, device, cle) {
  try { await importKey(-7, b64ToBytes(String(cle || ""))); } catch { return { error: "Clé publique invalide." }; }
  await db.prepare("UPDATE comm_devices SET sign_new = ? WHERE id = ?").bind(cle, device.id).run();
  return { autorisee: device.sign_key === cle };
}

// Case « Envoi » de /admin : autorise la dernière clé proposée, ou retire l'autorisation. Renvoie false si rien à autoriser.
export async function allowKey(db, id, on) {
  const r = await db.prepare(on ? "UPDATE comm_devices SET sign_key = sign_new WHERE id = ? AND sign_new IS NOT NULL AND coach = 1 AND revoked_at IS NULL" : "UPDATE comm_devices SET sign_key = NULL WHERE id = ?").bind(id).run();
  return !!r.meta.changes;
}

export async function popup(db, id, at = new Date()) {
  const d = id && (await getDraft(db, id));
  return !!d && d.status === "brouillon" && at.getTime() - Date.parse(d.created_at) < POPUP_MS;
}

async function verify(db, device, id, b, at) {
  if (!device.sign_key) return "ce téléphone n'est pas autorisé à envoyer (/admin › Canaux › Connexions › Appareils, case « Envoi »)";
  if (!(await takeChallenge(db, b?.defi, PURPOSE, id, at.getTime()))) return "demande expirée ou déjà utilisée, recommence";
  try {
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, await importKey(-7, b64ToBytes(device.sign_key)), derToRaw(b64ToBytes(b.signature)), new TextEncoder().encode(signedText(id, b.defi)));
    return ok ? "" : "empreinte refusée";
  } catch { return "empreinte refusée"; }
}

export async function handleSend(db, env, device, method, id, action, body, { origin, at = new Date(), ctx = null, relay } = {}) {
  const d = await getDraft(db, id);
  if (!d) return fail(404, "Message introuvable.");
  if (method === "GET" && !action) {
    const ferme = STATE[d.status] || (at.getTime() - Date.parse(d.created_at) > DRAFT_MS ? "Brouillon expiré. Demande-en un nouveau." : !(await sendingOn(db)) ? "Envoi désactivé dans /admin." : "");
    return json(200, { ok: true, nom: d.name, texte: d.text, adresse: d.address.endsWith("@g.us") ? "groupe WhatsApp" : readableAddress("whatsapp", d.address), ferme,
      natif: !!device.sign_key, defi: !ferme && device.sign_key ? await newChallenge(db, PURPOSE, id, at.getTime()) : "",
      lien: `${String(env.PUBLIC_URL || origin).replace(/\/+$/, "")}/e/${await signLink(env, SEND_PREFIX, id, at.getTime())}#a` });
  }
  if (method !== "POST") return fail(405, "Méthode non autorisée.");
  if (action === "annuler") {
    const r = await db.prepare("UPDATE comm_outbox SET status = 'echec', error = 'annulé par l''utilisateur' WHERE id = ? AND status = 'brouillon'").bind(id).run();
    return json(200, { ok: true, message: r.meta.changes ? "Annulé, rien n'est parti." : STATE[d.status] || "Rien à annuler." });
  }
  if (action !== "envoyer") return fail(404, "Action inconnue.");
  if (!(await sendingOn(db))) return fail(409, "Envoi désactivé dans /admin.");
  const no = await verify(db, device, id, body, at);
  if (no) return fail(409, `Pas envoyé : ${no}.`);
  // waitUntil : l'appli fermée pendant l'envoi ne l'interrompt pas.
  const job = sendDraft(db, env, d, { at, ...(relay ? { relay } : {}) });
  ctx?.waitUntil?.(job);
  const r = await job;
  return json(200, { ok: true, envoye: r.status === "envoye", message: OUTCOME(r, d) });
}
