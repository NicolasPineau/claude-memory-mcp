import { allowKey } from "../app/send.js";
import { dropFirebase, firebaseState, saveFirebase } from "../app/push.js";
import { readGmail, searchGmail } from "../comm/mailsearch.js";
import { attachProbable, probableList, refuseProbable, resolveCandidate } from "../comm/probable.js";
import { activeWatches, stopWatch } from "../comm/watch.js";
import { jsonOk, now } from "../util.js";
import { SETTINGS_META, commSettings, saveCommSettings, validateCommSettings } from "../comm/settings.js";
import { MODELS, capCost, usdToEur } from "../comm/money.js";
import { priorityFields, PRIORITIES } from "../comm/store.js";
import { addUsage, usageOf } from "../comm/usage.js";
import { collectWhatsApp, getAccount, relayStub, setAccount } from "../comm/collect.js";
import { budgetState } from "../comm/claude.js";
import { containerBlocked } from "../comm/guard.js";
import { gmailConfigured, syncGmail } from "../comm/gmail.js";
import { pendingRepliesSql, replyCutoff } from "../comm/analyze.js";
import { healthLines } from "../comm/briefing.js";
import { handleAlerts } from "../comm/notify.js";
import { generateKey, sha256hex } from "../auth/keys.js";
import { MODES } from "../comm/fiches.js";
import { addFicheToGoogle, contactsState, linkWithGoogle, splitWithGoogle, syncContacts } from "../google/people.js";
import { backfillLine } from "../comm/backfill.js";
import { TOP, ficheDetail, listFiches, searchIdentities, updateFiche, volumesSince } from "../comm/fiche-view.js";
import { activitySince, decidePair, deleteContacts, historyList, inactiveContacts, inactiveReadyAt, indicators, markKeep, mergeSure, nameContact, namelessContacts, nextDoubtful, undo } from "../google/cleanup.js";
import { flooders, unsubscribe } from "../comm/unsubscribe.js";

// ------------------------------------------------------------------ /admin/api/comm* : page « Canaux »
// Appelé par adminApi (src/admin/api.js) ; les écritures sont déjà filtrées (origine, quota) par src/admin/index.js.
export class CommApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, msg) => { throw new CommApiError(status, msg); };

async function body(request) {
  try { return await request.json(); } catch { return fail(400, "JSON invalide."); }
}

const PAGE = 50;

// Champs communs d'une conversation ou d'un contact suivi : { suivi, consigne, priorite, projet_id, groupe_id }.
async function followFields(db, b) {
  const f = {};
  if (b.suivi != null) f.mode = b.suivi ? "toujours" : "auto";
  if (b.mode != null) {
    if (!MODES.includes(b.mode)) fail(400, `Suivi invalide (${MODES.join(", ")}).`);
    f.mode = b.mode;
  }
  if (b.consigne != null) f.instruction = String(b.consigne).trim().slice(0, 2000);
  if (b.priorite != null) {
    if (!PRIORITIES.includes(b.priorite)) fail(400, `Priorité invalide (${PRIORITIES.join(", ")}).`);
    Object.assign(f, priorityFields(b.priorite));
  }
  if (b.projet_id !== undefined) {
    if (!b.projet_id) f.project_id = null;
    else {
      const p = await db.prepare("SELECT id, group_id FROM projects WHERE id = ?").bind(Number(b.projet_id)).first();
      if (!p) fail(404, "Projet introuvable.");
      f.project_id = p.id;
      if (b.groupe_id == null) f.group_id = p.group_id; // l'élément rejoint le groupe de son projet
    }
  }
  if (b.groupe_id != null && b.groupe_id !== "") {
    const g = await db.prepare("SELECT id FROM groups WHERE id = ?").bind(Number(b.groupe_id)).first();
    if (!g) fail(404, "Groupe introuvable.");
    f.group_id = g.id;
  }
  return f;
}

export async function commApi(request, db, path, url, env, quota = null) {
  const m = request.method, [res, id] = path, q = url.searchParams;
  const page = Math.max(1, parseInt(q.get("page")) || 1);

  if (res === "comm" && !id && m === "GET") {
    const canaux = (await db.prepare(`SELECT a.channel, a.status, a.group_id, a.last_sync, a.last_error, a.fail_count,
      (SELECT COUNT(*) FROM comm_chats c WHERE c.channel = a.channel) AS n_conversations,
      (SELECT COUNT(*) FROM comm_chats c WHERE c.channel = a.channel AND c.mode = 'toujours') AS n_suivies,
      (SELECT COUNT(*) FROM comm_messages x WHERE x.channel = a.channel) AS n_messages
      FROM comm_accounts a ORDER BY a.channel`).all()).results;
    let whatsapp = null;
    const relay = relayStub(env);
    if (relay) { try { whatsapp = await relay.state(); } catch (e) { whatsapp = { erreur: e.message }; } }
    const reglages = await commSettings(db);
    const d1 = Object.fromEntries((quota?.rows || []).filter((r) => r.metric.startsWith("d1_")).map((r) => [r.metric, { valeur: r.value, limite: r.limit }]));
    return jsonOk({ canaux, whatsapp, gmail_configure: gmailConfigured(env), relais_configure: !!relay, cle_api: !!env.ANTHROPIC_API_KEY, ntfy: !!env.NTFY_TOPIC,
      pannes: await healthLines(db, env), appareils_actifs: (await db.prepare("SELECT COUNT(*) n FROM comm_devices WHERE revoked_at IS NULL").first()).n, compteurs: await usageOf(db), reglages, budget: await budgetState(db, reglages), d1,
      meta: SETTINGS_META.filter((x) => !x.hidden), modeles: MODELS, cout_plafond: capCost(reglages), taux: { valeur: usdToEur(reglages), date: reglages.comm_taux_date || null },
      contacts_google: await contactsState(db),
      contacts_suivis: (await db.prepare("SELECT COUNT(*) n FROM comm_contacts WHERE mode = 'toujours'").first()).n,
      alertes_ouvertes: (await db.prepare("SELECT COUNT(*) n FROM comm_alerts WHERE handled_at IS NULL AND level = 'alerte'").first()).n });
  }
  if (res === "comm-reglages" && !id && m === "PUT") {
    const v = validateCommSettings(await body(request));
    if (v.error) fail(400, v.error);
    await saveCommSettings(db, v.values);
    return jsonOk({ ok: true });
  }
  // Groupe par défaut des conversations et contacts découverts sur un canal (ex. un groupe « Pro »).
  if (res === "comm-canaux" && id && m === "PUT") {
    const b = await body(request);
    if (!(await getAccount(db, id))) fail(404, "Canal inconnu.");
    const f = await followFields(db, { groupe_id: b.groupe_id });
    await setAccount(db, id, { group_id: f.group_id ?? null });
    return jsonOk({ ok: true });
  }

  // Fiches (personnes tous canaux, groupes WhatsApp) : les 30 plus actives sur 30 jours, puis « Voir les N autres ».
  if (res === "comm-fiches" && !id && m === "GET") {
    const tout = q.get("tout") === "1";
    const r = await listFiches(db, { q: q.get("q") || "", canal: q.get("canal") || "", limit: tout ? 2000 : TOP, offset: Math.max(0, Number(q.get("offset")) || 0) });
    if (r.error) fail(400, r.error);
    return jsonOk({ ...r, autres: Math.max(0, r.total - r.fiches.length), since: await volumesSince(db), rattrapage: await backfillLine(db) });
  }
  if (res === "comm-fiches" && id && m === "GET") {
    const f = await ficheDetail(db, id);
    if (!f) fail(404, "Fiche introuvable.");
    return jsonOk({ fiche: f, since: await volumesSince(db) });
  }
  if (res === "comm-fiches" && id && m === "PUT") {
    const r = await updateFiche(db, id, await body(request));
    if (r.error) fail(r.status, r.error);
    return jsonOk({ ok: true });
  }
  // Lier / séparer une identité (avec le carnet Google), ajouter une fiche à Google, chercher une identité à lier.
  if (res === "comm-identites" && !id && m === "GET") return jsonOk({ identites: await searchIdentities(db, q.get("q") || "", { exclude: Number(q.get("sauf")) || 0 }) });
  if (res === "comm-lier" && id && m === "POST") {
    const r = await linkWithGoogle(db, env, Number(id), Number((await body(request)).identite));
    if (r.error) fail(404, r.error);
    return jsonOk({ ok: true, fusion: r.merged, google: r.google || null });
  }
  if (res === "comm-separer" && id && m === "POST") {
    const r = await splitWithGoogle(db, env, Number(id));
    if (r.error) fail(409, r.error);
    return jsonOk({ ok: true, fiche: "p" + r.contactId });
  }
  // Contacts probables (src/comm/probable.js) : liste des fiches récentes absentes du carnet Google, validation, refus.
  if (res === "comm-probables" && !id && m === "GET") return jsonOk({ fiches: await probableList(db) });
  if ((res === "comm-rattacher" || res === "comm-pas-lui") && id && m === "POST") {
    const b = await body(request);
    const c = await resolveCandidate(db, Number(id), b.candidat);
    if (c.error) fail(400, c.error);
    if (res === "comm-pas-lui") { await refuseProbable(db, Number(id), c.ref); return jsonOk({ ok: true }); }
    let x;
    try { x = await attachProbable(db, env, Number(id), c); } catch (e) { fail(502, e.message); }
    if (x.error) fail(409, x.error);
    return jsonOk({ ok: true, ref: x.ref });
  }
  if (res === "comm-google-ajout" && id && m === "POST") {
    try { return jsonOk({ ok: true, ...(await addFicheToGoogle(db, env, Number(id))) }); } catch (e) { fail(502, e.message); }
  }

  if (res === "comm-alertes" && !id && m === "GET") {
    const st = q.get("statut") || "ouvertes";
    const cond = st === "traitees" ? "a.handled_at IS NOT NULL" : st === "toutes" ? "1" : "a.handled_at IS NULL";
    const alertes = (await db.prepare(`SELECT a.*, ch.name AS conversation, ch.channel, x.author_name AS auteur, substr(x.text, 1, 300) AS message, x.sent_at AS message_date, p.name AS projet
      FROM comm_alerts a LEFT JOIN comm_chats ch ON ch.id = a.chat_id LEFT JOIN comm_messages x ON x.id = a.message_id LEFT JOIN projects p ON p.id = a.project_id
      WHERE ${cond} ORDER BY a.created_at DESC, a.id DESC LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`).all()).results;
    return jsonOk({ alertes, page, par_page: PAGE });
  }
  if (res === "comm-alertes" && id && m === "PUT") {
    const b = await body(request);
    if (!(await db.prepare("SELECT 1 FROM comm_alerts WHERE id = ?").bind(Number(id)).first())) fail(404, "Alerte introuvable.");
    if (b.traitee === false) await db.prepare("UPDATE comm_alerts SET handled_at = NULL, closed_by = NULL, closed_reason = '' WHERE id = ?").bind(Number(id)).run();
    else await handleAlerts(db, [Number(id)]);
    return jsonOk({ ok: true });
  }
  // « Tout traiter » : toutes les alertes ouvertes d'un coup.
  if (res === "comm-alertes" && !id && m === "PUT") {
    const ids = (await db.prepare("SELECT id FROM comm_alerts WHERE handled_at IS NULL AND level = 'alerte'").all()).results.map((r) => r.id);
    for (let i = 0; i < ids.length; i += 500) await handleAlerts(db, ids.slice(i, i + 500));
    return jsonOk({ ok: true, traitees: ids.length });
  }
  // Réponses en attente (calcul de comm_pending_replies) ; PUT retire un message de la liste (répondu autrement).
  // Recherche directe dans Gmail (src/comm/mailsearch.js) : liste, puis un mail ; rien n'est stocké.
  if (res === "comm-mails" && !id && m === "GET") {
    const r = await searchGmail(db, env, q.get("q") || "", { limit: Number(q.get("n")) || 20 });
    if (r.error) fail(r.error === "requete vide." ? 400 : 409, r.error);
    return jsonOk(r);
  }
  if (res === "comm-mails" && id && m === "GET") {
    const r = await readGmail(db, env, id);
    if (r.error) fail(r.error === "Mail introuvable." ? 404 : 409, r.error);
    return jsonOk(r);
  }
  // Suivis temporaires (src/comm/watch.js) : liste et arrêt ; l'ajout passe par l'outil comm_watch.
  if (res === "comm-suivis" && !id && m === "GET") return jsonOk({ suivis: await activeWatches(db) });
  if (res === "comm-suivis" && id && m === "DELETE") {
    if (!(await stopWatch(db, id))) fail(404, "Suivi introuvable ou déjà arrêté.");
    return jsonOk({ ok: true });
  }
  if (res === "comm-attentes" && !id && m === "GET") {
    const s = await commSettings(db);
    const attentes = (await db.prepare(pendingRepliesSql() + " LIMIT 50").bind(replyCutoff(s)).all()).results
      .map((x) => ({ id: x.id, channel: x.chat_channel, conversation: x.chat_name, auteur: x.author_name, sent_at: x.sent_at, message: String(x.text || "").slice(0, 300) }));
    return jsonOk({ attentes });
  }
  if (res === "comm-attentes" && id && m === "PUT") {
    const r = await db.prepare("UPDATE comm_messages SET needs_reply = 0 WHERE id = ?").bind(Number(id)).run();
    if (!r.meta.changes) fail(404, "Message introuvable.");
    return jsonOk({ ok: true });
  }

  // Liaison WhatsApp : POST lance (QR code), GET interroge (toutes les 3 s), DELETE délie (la session est oubliée).
  if (res === "comm-lien" && id === "whatsapp") {
    const relay = relayStub(env);
    if (!relay) fail(503, "Relais WhatsApp non configuré (liaison COMM_RELAY absente).");
    let r;
    if (m === "POST") {
      // La liaison démarre le container : elle respecte le plafond du jour, comme la synchro.
      if (await containerBlocked(db)) fail(429, "Plafond de minutes de container atteint aujourd'hui (réglable).");
      r = await relay.linkStart();
    }
    else if (m === "GET") r = await relay.linkPoll();
    else if (m === "DELETE") {
      await relay.unlink();
      await setAccount(db, "whatsapp", { status: "deconnecte", cursor: null, fail_count: 0, last_error: null });
      return jsonOk({ ok: true });
    } else fail(405, "Méthode non autorisée.");
    if (r.seconds) await addUsage(db, { container_seconds: r.seconds });
    if (r.status === "linked") await setAccount(db, "whatsapp", { status: "connecte", last_error: null, fail_count: 0 });
    return jsonOk({ ok: true, ...r });
  }
  // Gmail : déconnexion (jeton oublié) et synchro manuelle. La connexion passe par /admin/gmail/connect (OAuth).
  if (res === "comm-lien" && id === "gmail" && m === "DELETE") {
    await setAccount(db, "gmail", { status: "deconnecte", secret_enc: null, cursor: null, last_error: null, fail_count: 0, retry_after: null });
    return jsonOk({ ok: true });
  }
  if (res === "comm-synchro" && id === "gmail" && m === "POST") {
    if (!gmailConfigured(env)) fail(503, "Gmail non configuré (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET).");
    await setAccount(db, "gmail", { retry_after: null });
    const r = await syncGmail(db, env);
    if (r.status !== "ok") fail(r.status === "ignore" ? 409 : 502, `Synchro impossible : ${r.error || r.reason}.`);
    return jsonOk({ ok: true, ...r });
  }
  // Appareils (appli Android) : la clé n'est affichée qu'une fois, en texte et en QR code ; seul son hash est stocké.
  if (res === "comm-appareils" && !id && m === "GET") {
    const appareils = (await db.prepare("SELECT id, name, coach, sign_key IS NOT NULL AS envoi, sign_new IS NOT NULL AND sign_new IS NOT sign_key AS envoi_attente, created_at, last_seen_at, revoked_at FROM comm_devices ORDER BY revoked_at IS NOT NULL, created_at DESC").all()).results;
    const limit = new Date(Date.now() - 86400_000).toISOString();
    for (const a of appareils) a.muet = !a.revoked_at && (!a.last_seen_at || a.last_seen_at < limit);
    return jsonOk({ appareils });
  }
  if (res === "comm-appareils" && !id && m === "POST") {
    const nom = String((await body(request)).nom || "").trim().slice(0, 100);
    if (!nom) fail(400, "Le nom est obligatoire.");
    const key = generateKey();
    const r = await db.prepare("INSERT INTO comm_devices(name, key_hash, created_at) VALUES (?, ?, ?)").bind(nom, await sha256hex(key), now()).run();
    return jsonOk({ ok: true, id: r.meta.last_row_id, cle: key, url: url.origin, qr: JSON.stringify({ url: url.origin, key }) });
  }
  // Firebase (réveil du téléphone) : dépôt des deux fichiers, état, retrait.
  if (res === "comm-firebase" && !id && m === "GET") return jsonOk(await firebaseState(db));
  if (res === "comm-firebase" && !id && m === "POST") {
    const r = await saveFirebase(db, env, String((await body(request)).fichier || ""));
    if (r.error) fail(400, `Firebase : ${r.error}.`);
    return jsonOk({ ok: true, ...r, ...(await firebaseState(db)) });
  }
  if (res === "comm-firebase" && !id && m === "DELETE") { await dropFirebase(db); return jsonOk({ ok: true }); }
  // Droit Coach : l'appareil peut lire les tâches et agir dessus (src/app/api.js).
  // Case « Envoi » : autorise la clé de signature proposée par le téléphone (src/app/send.js).
  if (res === "comm-appareils" && id && m === "PUT") {
    const b = await body(request);
    if (b.envoi != null) {
      if (!(await allowKey(db, Number(id), !!b.envoi))) fail(409, "Ce téléphone n'a pas encore proposé sa clé : dans Coach, Réglages › Vérifier la connexion (droit Coach nécessaire).");
      return jsonOk({ ok: true });
    }
    const r = await db.prepare("UPDATE comm_devices SET coach = ? WHERE id = ? AND revoked_at IS NULL").bind(b.coach ? 1 : 0, Number(id)).run();
    if (!r.meta.changes) fail(404, "Appareil introuvable ou révoqué.");
    return jsonOk({ ok: true });
  }
  if (res === "comm-appareils" && id && m === "DELETE") {
    const r = await db.prepare("UPDATE comm_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(now(), Number(id)).run();
    if (!r.meta.changes) fail(404, "Appareil introuvable ou déjà révoqué.");
    return jsonOk({ ok: true });
  }
  // Contacts Google : synchro manuelle (sinon une fois par heure avec le cron).
  if (res === "comm-synchro" && id === "contacts" && m === "POST") {
    const r = await syncContacts(db, env, { force: true });
    if (r.status !== "ok" && r.status !== "resynchro") fail(r.status === "ignore" ? 409 : 502, `Synchro impossible : ${r.error || r.reason}.`);
    return jsonOk({ ok: true, ...r });
  }
  // Ménage du carnet Google (src/google/cleanup.js). Les écritures passent par Google : erreur Google → 502.
  if (res === "comm-menage") {
    const g = async (fn) => { try { return await fn(); } catch (e) { return fail(e instanceof CommApiError ? e.status : 502, e.message); } };
    if (!id && m === "GET") return jsonOk({ indicateurs: await indicators(db), historique: await historyList(db), etat: await contactsState(db) });
    if (id === "surs" && m === "POST") return jsonOk({ ok: true, ...(await g(() => mergeSure(db, env))) });
    if (id === "douteux" && m === "GET") return jsonOk(await nextDoubtful(db));
    if (id === "decision" && m === "POST") { const b = await body(request); return jsonOk({ ok: true, ...(await g(() => decidePair(db, env, String(b.a), String(b.b), b.decision, b.nom))) }); }
    if (id === "inactifs" && m === "GET") return jsonOk({ contacts: await inactiveContacts(db), depuis: await activitySince(db), fiable_le: await inactiveReadyAt(db) });
    if (id === "supprimer" && m === "POST") { const b = await body(request); return jsonOk({ ok: true, ...(await g(() => deleteContacts(db, env, (b.contacts || []).map(String)))) }); }
    if (id === "garder" && m === "POST") { const b = await body(request); return jsonOk({ ok: true, n: await markKeep(db, (b.contacts || []).map(String), b.garder !== false) }); }
    if (id === "sans-nom" && m === "GET") return jsonOk({ contacts: await namelessContacts(db) });
    if (id === "nom" && m === "POST") { const b = await body(request); return jsonOk({ ok: true, historique: await g(() => nameContact(db, env, String(b.contact), b.nom)) }); }
    if (id === "annuler" && m === "POST") { const b = await body(request); return jsonOk(await g(() => undo(db, env, Number(b.id)))); }
  }
  // Expéditeurs qui inondent la boîte ; désinscription en un clic si l'expéditeur le permet, sinon le lien.
  if (res === "comm-expediteurs" && !id && m === "GET") return jsonOk({ expediteurs: await flooders(db) });
  if (res === "comm-expediteurs" && id === "desinscrire" && m === "POST") return jsonOk(await unsubscribe(db, (await body(request)).expediteur));
  if (res === "comm-synchro" && id === "whatsapp" && m === "POST") {
    if (await containerBlocked(db)) fail(429, "Plafond de minutes de container atteint aujourd'hui (réglable).");
    const r = await collectWhatsApp(db, env);
    if (r.status === "erreur" || r.status === "expire" || r.status === "ignore") fail(r.status === "ignore" ? 409 : 502, `Synchro impossible : ${r.error || r.reason}.`);
    return jsonOk({ ok: true, ...r });
  }
  return null;
}
