import { parseOff, switchOf } from "./fiches.js";
import { channelOn } from "./settings.js";

// ------------------------------------------------------------------ suivi automatique : quels messages sont gardés
// Sans configuration, le système suit modérément ; les réglages d'une fiche complètent ce comportement, ils ne le remplacent
// pas. Un message gardé est stocké (texte) puis analysé ; un message écarté ne compte que dans les volumes (sans texte).
// - Canal coupé (interrupteur global) ou coupé sur la fiche : écarté.
// - Suivi automatique : rien de plus vieux que 30 jours (une fiche « toujours » garde tout ; la rétention purge).
// - Groupe WhatsApp : « jamais » l'écarte (sauf auteur suivi « toujours ») ; sinon gardé. Un groupe muet n'envoie rien :
//   il est ignoré de fait, et repart tout seul quand il se réveille. Les alertes d'un groupe en suivi de base sont
//   limitées par l'analyse (mention de Nicolas, réponse à ses messages, demande à tout le groupe).
// - Personne : « jamais » écarte, « toujours » garde ; « auto » garde WhatsApp, SMS, appels et les mails de l'onglet
//   Principale, et écarte les notifications des autres applis. Un robot (mail hors Principale) n'a pas de fiche : son mail
//   n'est gardé que dans un fil déjà gardé.
export const AUTO_DAYS = 30;

export function keepMessage(m, { s, at = new Date(), chat, counterpart = null, author = null, threadKept = false }) {
  const sw = switchOf(m.channel);
  if (!channelOn(s, sw)) return false;
  // Suivi temporaire (domaine ou adresse) : gardé tant qu'il court.
  if (m.watch) return true;
  const old = Date.parse(m.sent_at) < at.getTime() - AUTO_DAYS * 86400_000;
  const off = (c) => parseOff(c?.channels_off).includes(sw);
  if (chat.kind === "groupe" || chat.kind === "salon") {
    if (author && author.mode === "toujours" && !off(author)) return true;
    if (chat.mode === "toujours") return true;
    return chat.mode !== "jamais" && !old;
  }
  const person = m.from_me ? (chat.kind === "prive" ? counterpart : null) : author || counterpart;
  // Sans fiche : ma réponse dans un fil gardé, ou un robot (mail sans fiche) qui écrit dans un fil gardé.
  if (!person) return (m.from_me || m.channel === "gmail") && threadKept && !old;
  if (off(person) || person.mode === "jamais") return false;
  if (person.mode === "toujours") return true;
  if (old || m.channel === "notification") return false;
  if (m.channel === "gmail" && m.categorie === "autre") return threadKept;
  return true;
}
