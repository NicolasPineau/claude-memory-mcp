import { sendNtfy } from "../alerts/ntfy.js";
import { runAnalysis } from "./analyze.js";
import { fileInfos } from "./file.js";
import { containerBlocked, purgeOnce } from "./guard.js";
import { gmailConfigured, syncGmail } from "./gmail.js";
import { syncContacts } from "../google/people.js";
import { backfillGmail, backfillState, startGmailBackfill } from "./backfill.js";
import { refreshRate } from "./money.js";
import { commSettings, setSetting } from "./settings.js";
import { collectWhatsApp, getAccount, relayStub } from "./collect.js";
import { freeLock, takeLock } from "./fast.js";
import { afterSync, regularDue } from "./signal.js";
import { morningPoint } from "./point.js";
import { resetSystemAlert, sendCommAlerts, systemAlert } from "./notify.js";

// ------------------------------------------------------------------ passage du module Communications (cron, minutes 00 et 30)
// Collecte (chaque canal dans son propre try : un canal en panne n'arrête pas les autres), analyse des conversations dont
// le tour est venu, rangement des infos dans Memory, envoi des alertes. Appelé par scheduled (src/index.js) après la synchro Google et les alertes de tâches,
// seulement si aucun seuil de quota n'est atteint.
export const isCommMinute = (at) => new Date(at).getUTCMinutes() % 30 === 0;

// Reprise après échec du relais : 30 min, puis 2 h, puis une fois par jour.
export function retryDelayMs(failCount) {
  if (failCount <= 0) return 0;
  return failCount === 1 ? 30 * 60_000 : failCount === 2 ? 2 * 3600_000 : 24 * 3600_000;
}

export async function whatsapp(db, env, at, relay, send) {
  const acc = await getAccount(db, "whatsapp");
  if (!acc || acc.status === "deconnecte" || acc.status === "expire") return { status: "ignore" };
  if (await containerBlocked(db, at)) {
    await systemAlert(db, env, "container", "Plafond de minutes de container atteint aujourd'hui : synchro WhatsApp arrêtée jusqu'à minuit UTC.", { at, send });
    return { status: "plafond" };
  }
  if (acc.status === "erreur" && acc.last_attempt && at.getTime() - Date.parse(acc.last_attempt) < retryDelayMs(acc.fail_count) - 60_000) return { status: "attente" };
  const r = await collectWhatsApp(db, env, { at, relay });
  if (r.status === "ok") await afterSync(db, at);
  if (r.status === "expire") await systemAlert(db, env, "whatsapp-expire", "WhatsApp est délié ou la session a expiré : relie WhatsApp dans /admin › Canaux.", { at, period: "once", send, priority: 5 });
  if (r.status === "erreur" && r.fail_count === 3) await systemAlert(db, env, "whatsapp-echecs", `Relais WhatsApp en échec 3 fois de suite (${r.error}). Prochain essai dans 24 h.`, { at, send });
  if (r.status === "ok") await resetSystemAlert(db, "whatsapp-expire");
  return r;
}

// Appli Android muette depuis plus de 24 h : une alerte par jour au plus et par appareil (pastille dans /admin).
async function silentDevices(db, env, at, send) {
  const limit = new Date(at.getTime() - 86400_000).toISOString().slice(0, 19) + "Z";
  const rows = (await db.prepare("SELECT id, name FROM comm_devices WHERE revoked_at IS NULL AND COALESCE(last_seen_at, created_at) < ?").bind(limit).all()).results;
  for (const d of rows) await systemAlert(db, env, `appareil-${d.id}`, `L'appli Android « ${d.name} » n'a rien envoyé depuis plus de 24 h (téléphone éteint, appli arrêtée ou optimisation de batterie ?).`, { at, send });
  return rows.length;
}

// Adaptateurs HTTP lus par le Worker (le relais WhatsApp et l'appli Android sont à part).
// Contacts Google (même connexion que Gmail) : noms des fiches et liens entre numéros et adresses, une fois par heure.
export const defaultAdapters = (env) => (gmailConfigured(env) ? { gmail: syncGmail, contacts: syncContacts } : {});

export async function runComm(db, env, { at = new Date(), relay = relayStub(env), fetchFn = fetch, send = sendNtfy, adapters = defaultAdapters(env) } = {}) {
  const out = {};
  const step = async (name, fn) => {
    try { out[name] = await fn(); } catch (e) { out[name] = { status: "erreur", error: e.message }; }
  };
  await takeLock(db, at, true); // les passages rapides attendent (src/comm/fast.js)
  if (relay) await step("whatsapp", async () => ((await regularDue(db, at)) ? whatsapp(db, env, at, relay, send) : { status: "rien de nouveau" }));
  for (const [name, fn] of Object.entries(adapters)) await step(name, () => fn(db, env, { at, fetchFn, send }));
  // Rattrapage des volumes Gmail sur 30 jours : lancé une fois, après la découverte, puis par passages bornés.
  if (adapters.gmail) await step("rattrapage", async () => {
    if (!(await backfillState(db))) {
      const acc = await getAccount(db, "gmail");
      if (acc?.status !== "connecte" || !acc.cursor || acc.cursor.startsWith("discover:")) return { status: "attente" };
      await startGmailBackfill(db, { at });
    }
    return backfillGmail(db, env, { at, fetchFn });
  });
  await step("taux", async () => refreshRate(db, await commSettings(db), { at, fetchFn, set: setSetting }));
  await step("analyse", () => runAnalysis(db, env, { at, fetchFn, send }));
  await step("rangement", () => fileInfos(db, { at }));
  await step("alertes", () => sendCommAlerts(db, env, { at, send }));
  await step("point", () => morningPoint(db, env, { at, send }));
  await step("appareils", () => silentDevices(db, env, at, send));
  await step("purge", () => purgeOnce(db, at));
  await freeLock(db);
  return out;
}
