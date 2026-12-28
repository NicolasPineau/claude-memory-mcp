import { deleteMessagesWhere } from "./store.js";
import { commSettings, settingInt } from "./settings.js";
import { usageOf, utcDay } from "./usage.js";

// ------------------------------------------------------------------ garde-fous du module : plafond de container, rétention
// Minutes de container mesurées par le Durable Object (du démarrage à l'arrêt), cumulées dans comm_usage. Plafond du jour
// (comm_container_min_jour, 150 min par défaut, sous le quota inclus du forfait Workers Paid) : coupure dure jusqu'à minuit UTC.
export async function containerBlocked(db, at = new Date(), s = null) {
  s ??= await commSettings(db);
  const used = (await usageOf(db, at)).container_seconds || 0;
  return used >= settingInt(s, "comm_container_min_jour") * 60;
}

// Purge quotidienne : messages plus vieux que comm_retention_jours (les résumés rangés dans Memory restent), compteurs de plus
// d'un an. Une fois par jour UTC (marqueur dans comm_usage). Renvoie le nombre de messages supprimés, ou null si déjà faite.
export async function purgeOnce(db, at = new Date()) {
  const day = utcDay(at);
  if (await db.prepare("SELECT 1 FROM comm_usage WHERE day = ? AND metric = 'purge'").bind(day).first()) return null;
  await db.prepare("INSERT OR IGNORE INTO comm_usage(day, metric, value) VALUES (?, 'purge', 1)").bind(day).run();
  const s = await commSettings(db);
  const cutoff = new Date(at.getTime() - settingInt(s, "comm_retention_jours") * 86400_000).toISOString().slice(0, 19) + "Z";
  const n = await deleteMessagesWhere(db, "sent_at < ?", [cutoff]);
  await db.prepare("DELETE FROM comm_outbox WHERE created_at < ?").bind(cutoff).run();
  await db.prepare("DELETE FROM comm_usage WHERE day < ? AND day NOT LIKE '-%' AND length(day) = 10").bind(utcDay(new Date(at.getTime() - 400 * 86400_000))).run();
  return n;
}
