// ------------------------------------------------------------------ identités : numéros, adresses, clés de rapprochement
// Une même personne apparaît sous plusieurs adresses : « 33612345678@s.whatsapp.net » (WhatsApp), « +33612345678 » (SMS,
// appels), « paul@exemple.fr » (Gmail). La clé d'une identité (numéro E.164 ou adresse mail en minuscules) les rapproche :
// deux identités de même clé appartiennent à la même fiche, et c'est aussi la clé de recherche dans les contacts Google.

// Numéro au format E.164, France par défaut (comme l'appli Android) : « 06 12 34 56 78 » → « +33612345678 »,
// « 0033… » → « +33… ». Renvoie null pour une valeur qui n'est pas un numéro (expéditeur alphanumérique « NETFLIX »).
export function e164(raw, country = "33") {
  const s = String(raw ?? "").trim();
  if (!s || /[a-z]/i.test(s)) return null;
  const digits = s.replace(/\D/g, "");
  let out;
  if (s.startsWith("+")) out = "+" + digits;
  else if (digits.startsWith("00")) out = "+" + digits.slice(2);
  else if (digits.length === 10 && digits.startsWith("0")) out = "+" + country + digits.slice(1);
  else if (digits.length >= 11) out = "+" + digits; // déjà avec l'indicatif (WhatsApp : « 33612345678 »)
  else return null;
  return /^\+[1-9]\d{6,14}$/.test(out) ? out : null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Clé d'une identité (canal d'identité : whatsapp, tel, gmail…), ou null si elle ne se rapproche de rien.
export function identityKey(channel, address) {
  const a = String(address ?? "").trim();
  if (channel === "whatsapp") {
    const m = /^(\d{6,15})@s\.whatsapp\.net$/.exec(a);
    return m ? e164("+" + m[1]) : null;
  }
  if (channel === "tel" || channel === "sms" || channel === "call") return e164(a);
  if (channel === "gmail") return EMAIL.test(a) ? a.toLowerCase() : null;
  return null;
}

// Adresse lisible d'une identité (dernier recours pour le nom affiché) : numéro E.164 ou adresse mail.
export const readableAddress = (channel, address) => identityKey(channel, address) || String(address ?? "");

// Nom normalisé, pour comparer deux noms (doublons) : minuscules, sans accents ni ponctuation, mots triés.
export const normName = (n) => String(n ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean).sort().join(" ");

// Ordre du nom affiché d'une fiche : nom donné dans Memory, nom du carnet Google de Nicolas, nom vu sur WhatsApp ou dans
// un mail, puis l'adresse. Les noms venus du téléphone (SMS, appels) ne servent jamais : ils peuvent venir d'un autre
// carnet synchronisé sur le téléphone (ex. carnet scouts).
export const NAME_SQL = `COALESCE(NULLIF(memory_name, ''), NULLIF(google_name, ''), NULLIF(seen_name, ''),
  (SELECT COALESCE(i.key, i.address) FROM comm_identities i WHERE i.contact_id = comm_contacts.id ORDER BY i.key IS NULL, i.id LIMIT 1), name)`;

// Recalcule le nom affiché (colonne name) de fiches données, ou de toutes.
export async function refreshNames(db, ids = null) {
  if (ids && !ids.length) return;
  const where = ids ? `AND id IN (${ids.map(Number).filter(Number.isInteger).join(",") || 0})` : "";
  await db.prepare(`UPDATE comm_contacts SET name = ${NAME_SQL} WHERE name IS NOT ${NAME_SQL} ${where}`).run();
}
