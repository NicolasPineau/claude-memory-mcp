import { now } from "../util.js";

// ------------------------------------------------------------------ suivis temporaires (domaine ou adresse mail)
// Demandés par l'utilisateur (« je viens de commander sur Amazon ») : jusqu'à l'échéance, les mails d'un domaine (ou d'une
// adresse) sont gardés et analysés, même envoyés par un robot ; leur fil reçoit la consigne, la priorité et le projet du
// suivi (mode « toujours », donc alertes non limitées). À l'échéance, le suivi s'arrête de lui-même (les fils déjà
// réglés gardent leurs réglages ; la rétention purge leurs messages).
export const WATCH_PRIORITIES = ["critique", "important", "normal"];
export const WATCH_DEFAULT_DAYS = 15;
export const WATCH_MAX_DAYS = 90;

// « Amazon.fr », « @amazon.fr », « https://www.amazon.fr/ » → « amazon.fr » ; une adresse reste une adresse.
export function normTarget(v) {
  let t = String(v || "").trim().toLowerCase().replace(/^mailto:/, "");
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) return t;
  t = t.replace(/^https?:\/\//, "").replace(/^@/, "").replace(/^www\./, "").replace(/[/?#].*$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(t) ? t : null;
}

// L'adresse correspond-elle à la cible (adresse exacte, ou domaine et ses sous-domaines) ?
export function matches(target, address) {
  const a = String(address || "").toLowerCase();
  if (target.includes("@")) return a === target;
  const host = a.split("@")[1] || "";
  return host === target || host.endsWith("." + target);
}

export async function activeWatches(db, at = new Date()) {
  return (await db.prepare("SELECT * FROM comm_watches WHERE ended_at IS NULL AND until >= ? ORDER BY id").bind(at.toISOString().slice(0, 10)).all()).results;
}

export const watchFor = (watches, address) => watches.find((w) => matches(w.target, address)) || null;

// Échéance : date AAAA-MM-JJ, ou nombre de jours ; défaut WATCH_DEFAULT_DAYS, au plus WATCH_MAX_DAYS.
export function untilDate({ jours, jusqu_au } = {}, at = new Date()) {
  const max = new Date(at.getTime() + WATCH_MAX_DAYS * 86400_000).toISOString().slice(0, 10);
  if (jusqu_au) {
    const d = String(jusqu_au).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d))) return { error: "jusqu_au : date AAAA-MM-JJ." };
    if (d < at.toISOString().slice(0, 10)) return { error: "jusqu_au est passé." };
    return { until: d > max ? max : d };
  }
  const n = jours == null ? WATCH_DEFAULT_DAYS : Number(jours);
  if (!Number.isInteger(n) || n < 1) return { error: "jours : entier positif." };
  return { until: new Date(at.getTime() + Math.min(n, WATCH_MAX_DAYS) * 86400_000).toISOString().slice(0, 10) };
}

export async function addWatch(db, { cible, consigne = "", priorite = "important", projet_id = null, jours, jusqu_au }, at = new Date()) {
  const target = normTarget(cible);
  if (!target) return { error: "cible : domaine (amazon.fr) ou adresse mail." };
  if (!WATCH_PRIORITIES.includes(priorite)) return { error: "priorite : critique, important ou normal." };
  const u = untilDate({ jours, jusqu_au }, at);
  if (u.error) return u;
  // Un suivi actif sur la même cible est prolongé et mis à jour plutôt que doublé.
  const cur = (await activeWatches(db, at)).find((w) => w.target === target);
  if (cur) {
    await db.prepare("UPDATE comm_watches SET until = MAX(until, ?), instruction = CASE WHEN ? <> '' THEN ? ELSE instruction END, priority = ?, project_id = COALESCE(?, project_id) WHERE id = ?")
      .bind(u.until, consigne, consigne, priorite, projet_id, cur.id).run();
    return { id: cur.id, target, until: u.until > cur.until ? u.until : cur.until, updated: true };
  }
  const r = await db.prepare("INSERT INTO comm_watches(target, until, instruction, priority, project_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(target, u.until, String(consigne || "").slice(0, 500), priorite, projet_id, now()).run();
  return { id: r.meta.last_row_id, target, until: u.until };
}

export async function stopWatch(db, id) {
  const r = await db.prepare("UPDATE comm_watches SET ended_at = ? WHERE id = ? AND ended_at IS NULL").bind(now(), Number(id)).run();
  return r.meta.changes > 0;
}

// Fils des messages gardés par un suivi : mode « toujours », priorité, consigne et projet du suivi (sans écraser un fil
// déjà réglé à la main).
export function applyWatchStmts(db, chatWatch, watches) {
  const byId = new Map(watches.map((w) => [w.id, w]));
  const out = [];
  for (const [chatId, wid] of chatWatch) {
    const w = byId.get(wid);
    if (!w) continue;
    out.push(db.prepare("UPDATE comm_chats SET mode = 'toujours', priority = ?, instruction = CASE WHEN instruction = '' THEN ? ELSE instruction END, project_id = COALESCE(project_id, ?) WHERE id = ? AND mode = 'auto'")
      .bind(w.priority, w.instruction, w.project_id, chatId));
  }
  return out;
}

export const watchLine = (w) => `#${w.id} ${w.target} jusqu'au ${w.until} · ${w.priority}${w.instruction ? ` · ${w.instruction}` : ""}`;
