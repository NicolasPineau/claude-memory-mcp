// ------------------------------------------------------------------ compteurs du jour (UTC) du module Communications
// Métriques : container_seconds, tokens_in, tokens_out, messages, alerts (et cap_alert_* : plafond déjà signalé).
export const utcDay = (at = new Date()) => new Date(at).toISOString().slice(0, 10);

export async function addUsage(db, values, at = new Date()) {
  const d = utcDay(at);
  const stmts = Object.entries(values).filter(([, v]) => v).map(([k, v]) =>
    db.prepare("INSERT INTO comm_usage(day, metric, value) VALUES (?, ?, ?) ON CONFLICT(day, metric) DO UPDATE SET value = value + excluded.value").bind(d, k, Math.round(v)));
  if (stmts.length) await db.batch(stmts);
}

export async function usageOf(db, at = new Date()) {
  const rows = (await db.prepare("SELECT metric, value FROM comm_usage WHERE day = ?").bind(utcDay(at)).all()).results;
  return Object.fromEntries(rows.map((r) => [r.metric, r.value]));
}
