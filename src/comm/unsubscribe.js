import { now } from "../util.js";

// ------------------------------------------------------------------ désinscriptions (Gmail reste en lecture seule)
// Chaque expéditeur Gmail est noté (comm_senders) avec son lien de désinscription (en-tête List-Unsubscribe) et son volume
// (comm_activity, kind « sender »). Sur demande de Nicolas seulement : si l'expéditeur accepte la désinscription en un clic
// (List-Unsubscribe-Post: List-Unsubscribe=One-Click, RFC 8058), le serveur envoie la requête POST lui-même ; sinon le lien
// (page web ou adresse mail) est rendu et Nicolas finit lui-même. Aucun mail n'est envoyé, rien n'est modifié dans Gmail.

// « <https://…>, <mailto:…> » → { https, mailto }.
export function parseListUnsubscribe(v) {
  const links = [...String(v || "").matchAll(/<([^>]+)>/g)].map((m) => m[1].trim());
  return { https: links.find((l) => /^https:\/\//i.test(l)) || null, mailto: links.find((l) => /^mailto:/i.test(l)) || null };
}
export const isOneClick = (post) => /List-Unsubscribe\s*=\s*One-Click/i.test(String(post || ""));

// Note les expéditeurs d'un lot de mails (métadonnées Gmail déjà lues) et leur volume du jour.
// `list` : [{ address, name, unsubscribe, post, other, sent_at }].
export async function recordSenders(db, list) {
  if (!list.length) return;
  const stmts = [];
  for (const x of list) {
    stmts.push(db.prepare(`INSERT INTO comm_senders(address, name, unsubscribe, one_click, other_tab, last_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE comm_senders.name END,
      unsubscribe = CASE WHEN excluded.unsubscribe <> '' THEN excluded.unsubscribe ELSE comm_senders.unsubscribe END,
      one_click = CASE WHEN excluded.unsubscribe <> '' THEN excluded.one_click ELSE comm_senders.one_click END,
      other_tab = MAX(comm_senders.other_tab, excluded.other_tab),
      last_at = CASE WHEN excluded.last_at > COALESCE(comm_senders.last_at, '') THEN excluded.last_at ELSE comm_senders.last_at END`)
      .bind(x.address, x.name || "", x.unsubscribe || "", isOneClick(x.post) ? 1 : 0, x.other ? 1 : 0, x.sent_at));
    stmts.push(db.prepare(`INSERT INTO comm_activity(kind, ref_id, channel, day, n) VALUES ('sender', (SELECT id FROM comm_senders WHERE address = ?), 'gmail', ?, 1)
      ON CONFLICT(kind, ref_id, channel, day) DO UPDATE SET n = n + 1`).bind(x.address, x.sent_at.slice(0, 10)));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
}

// Expéditeurs qui inondent la boîte : les plus gros volumes sur `days` jours, avec leur moyen de désinscription.
export async function flooders(db, { days = 30, limit = 20, at = new Date() } = {}) {
  const since = new Date(at.getTime() - days * 86400_000).toISOString().slice(0, 10);
  return (await db.prepare(`SELECT s.id, s.address, s.name, s.unsubscribe, s.one_click, s.other_tab, s.unsubscribed_at, SUM(a.n) AS n
    FROM comm_senders s JOIN comm_activity a ON a.kind = 'sender' AND a.ref_id = s.id WHERE a.day >= ?
    GROUP BY s.id ORDER BY n DESC, s.address LIMIT ?`).bind(since, limit).all()).results
    .map((r) => ({ ...r, moyen: r.one_click && parseListUnsubscribe(r.unsubscribe).https ? "un_clic" : parseListUnsubscribe(r.unsubscribe).https || parseListUnsubscribe(r.unsubscribe).mailto ? "lien" : "aucun" }));
}

// Désinscription d'un expéditeur (adresse ou id). Renvoie { status: fait | lien | aucun | echec, lien?, error? }.
export async function unsubscribe(db, sender, { fetchFn = fetch } = {}) {
  const s = await db.prepare("SELECT * FROM comm_senders WHERE address = ? OR id = ?").bind(String(sender).toLowerCase().trim(), Number(sender) || -1).first();
  if (!s) return { status: "inconnu" };
  const { https, mailto } = parseListUnsubscribe(s.unsubscribe);
  if (s.one_click && https) {
    try {
      // RFC 8058 : POST, corps « List-Unsubscribe=One-Click », sans cookie ni redirection suivie.
      const res = await fetchFn(https, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click", redirect: "manual", signal: AbortSignal.timeout(15_000) });
      if (res.status >= 200 && res.status < 400) {
        await db.prepare("UPDATE comm_senders SET unsubscribed_at = ? WHERE id = ?").bind(now(), s.id).run();
        return { status: "fait", address: s.address };
      }
      return { status: "echec", address: s.address, error: `HTTP ${res.status}`, lien: https };
    } catch (e) {
      return { status: "echec", address: s.address, error: e.message, lien: https };
    }
  }
  if (https || mailto) return { status: "lien", address: s.address, lien: https || mailto };
  return { status: "aucun", address: s.address };
}
