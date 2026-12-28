import { sendNtfy } from "../alerts/ntfy.js";
import { runAnalysis } from "./analyze.js";
import { relayStub } from "./collect.js";
import { switchOf } from "./fiches.js";
import { gmailConfigured, syncGmail } from "./gmail.js";
import { containerBlocked } from "./guard.js";
import { sendCommAlerts, systemAlert } from "./notify.js";
import { commSettings, settingInt } from "./settings.js";
import { fastDue } from "./signal.js";
import { usageOf } from "./usage.js";

// ------------------------------------------------------------------ passage rapide : rythmes de moins de 30 min
// Entre les passages normaux (minutes 00 et 30), toutes les 5 ou 15 min, seulement si une fiche le demande et seulement pour
// ses canaux. Sans nouveau message : aucun appel à l'IA. Les SMS et appels arrivent déjà par l'appli Android.
// WhatsApp démarre un container à chaque fois : on garde toujours de quoi faire les passages normaux jusqu'à minuit UTC.
export const NORMAL_SYNC_S = 35; // durée réservée par passage normal restant
const LOCK_MS = 4 * 60_000;

// Pas du passage qui convient à un rythme : 45 min se vérifie toutes les 15 min.
export const stepOf = (freq) => (freq % 30 === 0 ? 30 : freq % 15 === 0 ? 15 : 5);

// Pas par canal ({ whatsapp, gmail, tel }), sans les canaux à 30 min ou plus.
export async function fastPlan(db, s) {
  const freq = (t) => `COALESCE(${t}.freq_min, CASE WHEN ${t}.top = 1 THEN ? WHEN ${t}.priority = 'critique' THEN ? WHEN ${t}.priority = 'important' THEN ? ELSE ? END)`;
  const f = ["maximale", "critique", "important", "normal"].map((p) => settingInt(s, "comm_freq_" + p));
  const rows = (await db.prepare(`SELECT DISTINCT i.channel, ${freq("c")} AS freq, c.channels_off AS off FROM comm_contacts c JOIN comm_identities i ON i.contact_id = c.id WHERE c.mode <> 'jamais' AND ${freq("c")} % 30 <> 0
    UNION SELECT ch.channel, ${freq("ch")}, '' FROM comm_chats ch WHERE ch.kind IN ('groupe', 'salon') AND ch.mode <> 'jamais' AND ${freq("ch")} % 30 <> 0`).bind(...f, ...f, ...f, ...f).all()).results;
  const plan = {};
  for (const r of rows) {
    const sw = switchOf(r.channel);
    if (s["comm_canal_" + sw] === "0" || (r.off || "").split(",").includes(sw)) continue;
    plan[sw] = Math.min(plan[sw] ?? 30, stepOf(r.freq));
  }
  return plan;
}

// Verrou : un passage rapide ne double jamais un passage en cours.
export async function takeLock(db, at, force = false) {
  const t = at.getTime();
  await db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('comm_passage', '0')").run();
  return (await db.prepare("UPDATE settings SET value = ? WHERE key = 'comm_passage' AND (? = 1 OR CAST(value AS INTEGER) < ?)").bind(String(t), force ? 1 : 0, t - LOCK_MS).run()).meta.changes > 0;
}
export const freeLock = (db) => db.prepare("UPDATE settings SET value = '0' WHERE key = 'comm_passage'").run();

export async function whatsappFastAllowed(db, s, at) {
  if (await containerBlocked(db, at, s)) return false;
  const left = Math.ceil((1440 - at.getUTCHours() * 60 - at.getUTCMinutes()) / 30);
  return ((await usageOf(db, at)).container_seconds || 0) + (left + 1) * NORMAL_SYNC_S < settingInt(s, "comm_container_min_jour") * 60;
}

export async function runFast(db, env, { at = new Date(), relay = relayStub(env), fetchFn = fetch, send = sendNtfy, whatsapp, gmail = gmailConfigured(env) ? syncGmail : null } = {}) {
  const minute = at.getUTCMinutes();
  if (minute % 30 === 0) return null;
  // Le téléphone fait foi : WhatsApp est relevé dès qu'il signale un message, sinon pas du tout (src/comm/signal.js).
  const signal = await fastDue(db, at);
  if (minute % 5 && !signal) return null;
  const s = await commSettings(db), plan = await fastPlan(db, s);
  const due = Object.keys(plan).filter((c) => (c === "whatsapp" && signal !== null ? signal : plan[c] < 30 && minute % plan[c] === 0));
  if (!due.length || !(await takeLock(db, at))) return null;
  const out = {};
  const step = async (name, fn) => { try { out[name] = await fn(); } catch (e) { out[name] = { status: "erreur", error: e.message }; } };
  try {
    if (due.includes("whatsapp") && relay) await step("whatsapp", async () => {
      if (await whatsappFastAllowed(db, s, at)) return whatsapp(db, env, at, relay, send);
      await systemAlert(db, env, "rapide", "Vérification rapide de WhatsApp en pause : le temps de container prévu pour aujourd'hui est presque atteint. Retour à une fois toutes les 30 minutes jusqu'à minuit UTC.", { at, send });
      return { status: "plafond" };
    });
    if (due.includes("gmail") && gmail) await step("gmail", () => gmail(db, env, { at, fetchFn, send }));
    await step("analyse", () => runAnalysis(db, env, { at, fetchFn, send, fastOnly: true }));
    await step("alertes", () => sendCommAlerts(db, env, { at, send }));
  } finally { await freeLock(db); }
  return out;
}
