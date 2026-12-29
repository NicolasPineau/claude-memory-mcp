import { SELF } from "cloudflare:test";
import { handleApp, trialCall } from "../src/app/api.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, call, env, schema } from "./helpers.js";
import { sendNtfy } from "../src/alerts/ntfy.js";
import { fallback, forgetToken, pushAll, ring, saveFirebase, sendCoach } from "../src/app/push.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { runCalls, setCallState, testCall } from "../src/calls/engine.js";

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const app = async (key, method, path, body) => { const r = await SELF.fetch("https://memory.test/app/" + path, { method, headers: { Authorization: `Bearer ${key}` }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, ...(await r.json()) }; };
const essai = async (k) => { const r = await handleApp(new Request("https://memory.test/app/essai", { method: "POST", headers: { Authorization: `Bearer ${k}` } }), env, new URL("https://memory.test/app/essai"), ["app", "essai"]); const { id } = await r.json(); await env.DB.prepare("UPDATE calls SET next_at = created_at WHERE id = ?").bind(id).run(); return { id }; };
const TOKEN = "jeton-du-telephone:0123456789";
let pem, pair;
beforeAll(async () => {
  pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const b = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))));
  pem = `-----BEGIN PRIVATE KEY-----\n${b.match(/.{1,64}/g).join("\n")}\n-----END PRIVATE KEY-----\n`;
});
beforeEach(async () => { await schema(); forgetToken(); });
const services = (o = {}) => JSON.stringify({ project_info: { project_id: "coach-x", project_number: "123" }, client: [{ client_info: { mobilesdk_app_id: "1:123:android:abc", android_client_info: { package_name: "fr.memoire.compagnon" } }, api_key: [{ current_key: "publique" }] }], ...o });
const account = (o = {}) => JSON.stringify({ type: "service_account", project_id: "coach-x", client_email: "coach@coach-x.iam.gserviceaccount.com", private_key: pem, ...o });

async function phone(token = TOKEN) {
  const d = await admin("POST", "comm-appareils", { nom: "Téléphone" });
  await admin("PUT", `comm-appareils/${d.id}`, { coach: true });
  await admin("POST", "comm-firebase", { fichier: services() });
  await admin("POST", "comm-firebase", { fichier: account() });
  if (token) await app(d.cle, "POST", "jeton", { jeton: token });
  return d.cle;
}
function google(reply = () => Response.json({ name: "ok" })) {
  const seen = [];
  const f = async (url, init) => { seen.push({ url, init, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body }); return url.includes("oauth2") ? Response.json({ access_token: "acces" }) : reply(); };
  return { seen, f };
}

describe("Firebase", () => {
  it("fichiers : reconnus dans les deux ordres, clé chiffrée, erreurs claires", async () => {
    expect((await admin("GET", "comm-firebase"))).toMatchObject({ appli: false, compte: false, appareils: 0 });
    expect((await saveFirebase(env.DB, env, "x")).error).toMatch(/JSON/);
    expect((await saveFirebase(env.DB, env, "{}")).error).toMatch(/non reconnu/);
    expect((await saveFirebase(env.DB, env, account({ private_key: "abc" }))).error).toMatch(/illisible/);
    expect((await saveFirebase(env.DB, env, account())).quoi).toBe("compte");
    expect((await saveFirebase(env.DB, env, services({ project_info: { project_id: "autre", project_number: "1" } }))).error).toMatch(/autre projet/);
    expect((await saveFirebase(env.DB, env, services({ client: [] }))).error).toMatch(/fr.memoire.compagnon/);
    expect((await saveFirebase(env.DB, env, services())).quoi).toBe("appli");
    expect(JSON.stringify(await q("SELECT value FROM settings"))).not.toMatch(/PRIVATE KEY/);
  });

  it("jeton d'accès signé ; Google ne reçoit qu'un type et un numéro", async () => {
    await phone();
    const g = google();
    expect(await ring(env, { id: 12, reason: "Message de Paul" }, { fetcher: g.f })).toBe(true);
    const [h, p, s] = g.seen[0].body.get("assertion").split(".");
    const bytes = Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    expect(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", pair.publicKey, bytes, new TextEncoder().encode(`${h}.${p}`))).toBe(true);
    expect(g.seen[1].url).toBe("https://fcm.googleapis.com/v1/projects/coach-x/messages:send");
    expect(g.seen[1].body).toEqual({ message: { token: TOKEN, data: { type: "appel", id: "12" }, android: { priority: "HIGH", ttl: "50s" } } });
    await ring(env, { id: 13 }, { fetcher: g.f });
    expect(g.seen.length).toBe(3); // jeton d'accès réutilisé
  });

  it("jeton périmé oublié ; droit Coach retiré : plus rien n'est envoyé", async () => {
    await phone();
    const g = google(() => new Response('{"error":{"details":[{"errorCode":"UNREGISTERED"}]}}', { status: 404 }));
    expect(await pushAll(env.DB, env, { type: "appel", id: "1" }, { fetcher: g.f })).toBe(0);
    expect((await q("SELECT push_token FROM comm_devices"))[0].push_token).toBeNull();
    await env.DB.prepare("UPDATE comm_devices SET push_token = ?, coach = 0").bind(TOKEN).run();
    const h = google();
    expect(await pushAll(env.DB, env, { type: "appel", id: "1" }, { fetcher: h.f })).toBe(0);
    expect(h.seen.length).toBe(0);
  });

  it("notification : lue par l'appli, confirmée ; sinon ntfy au bout de 3 minutes, une fois", async () => {
    const k = await phone(), g = google(), sent = [], ntfy = async (_, m) => { sent.push(m.title); return true; };
    const msg = { topic: "secret", title: "Appeler Paul", message: "En retard", priority: 5, cle: "tache-1" };
    expect(await sendCoach(env.DB, env, msg, { fetcher: g.f })).toBe(true);
    expect(await sendCoach(env.DB, env, { ...msg, title: "Autre" }, { fetcher: g.f })).toBe(true);
    const id = Number(g.seen[1].body.message.data.id);
    const r = await app(k, "GET", `message/${id}`);
    expect(r).toMatchObject({ titre: "Appeler Paul", texte: "En retard", priorite: 5, cle: "tache-1", deja: false });
    expect(JSON.stringify(r)).not.toMatch(/secret/);
    await app(k, "POST", `message/${id}/recu`);
    expect(await fallback(env.DB, env, ntfy, new Date(Date.now() + 60_000))).toBe(0);
    const late = new Date(Date.now() + 4 * 60_000);
    expect(await fallback(env.DB, env, ntfy, late)).toBe(1);
    expect(await fallback(env.DB, env, ntfy, late)).toBe(0);
    expect(sent).toEqual(["Autre"]);
  });

  it("sans téléphone relié, ou si Google refuse : rien n'est gardé, ntfy prend le relais", async () => {
    await phone(null);
    expect(await sendCoach(env.DB, env, { title: "x" }, { fetcher: google().f })).toBe(false);
    await env.DB.prepare("UPDATE comm_devices SET push_token = ?").bind(TOKEN).run();
    expect(await sendCoach(env.DB, env, { title: "x" }, { fetcher: async () => { throw new Error("panne"); } })).toBe(false);
    expect(await q("SELECT id FROM app_messages")).toEqual([]);
    expect(typeof sendNtfy).toBe("function");
  });
});

describe("appels dans Coach", () => {
  it("essai : motif lu par l'appli, jamais après la sonnerie", async () => {
    const k = await phone();
    const { id } = await essai(k);
    expect(await app(k, "GET", `appel/${id}`)).toMatchObject({ motif: "Appel de test", sonne: false });
    const rung = [];
    await runCalls(env.DB, env, { deliver: async (_, c) => { rung.push(c.id); return true; } });
    expect(rung).toEqual([id]);
    expect((await app(k, "GET", `appel/${id}`)).sonne).toBe(true);
    expect((await env.DB.prepare("SELECT delivered FROM calls WHERE id = ?").bind(id).first()).delivered).toBe(2); // reçu
    await setCallState(env.DB, id, "refuse");
    expect((await app(k, "GET", `appel/${id}`)).sonne).toBe(false);
    expect((await app(k, "GET", "appel/999")).status).toBe(404);
  });

  it("essai : 15 secondes après, sans attendre la minute suivante", async () => {
    const k = await phone(), rung = [], waits = [], deliver = async (_, c) => { rung.push(c.id); return true; }, jobs = [];
    const r = await handleApp(new Request("https://memory.test/app/essai", { method: "POST", headers: { Authorization: `Bearer ${k}` } }), env, new URL("https://memory.test/app/essai"), ["app", "essai"], { ctx: { waitUntil: (p) => { jobs.push(p); } } });
    const { id } = await r.json();
    expect(jobs.length).toBe(1);
    await runCalls(env.DB, env, { deliver });
    expect(rung).toEqual([]); // trop tôt
    await trialCall(env, { deliver, wait: async (ms) => { waits.push(ms); await env.DB.prepare("UPDATE calls SET next_at = created_at").run(); } });
    expect(rung).toEqual([id]);
    expect(waits).toEqual([16000]);
    await env.DB.prepare("UPDATE calls SET status = 'clos', closed_at = 'x'").run();
  });

  it("deux essais de suite sonnent, et remplacent le précédent même décroché", async () => {
    const k = await phone(), rung = [], deliver = async (_, c) => { rung.push(c.id); return true; };
    const a = (await essai(k)).id;
    await runCalls(env.DB, env, { deliver });
    await setCallState(env.DB, a, "decroche");
    await essai(k);
    const c = (await essai(k)).id;
    await runCalls(env.DB, env, { deliver });
    expect(rung).toEqual([a, c]);
    expect((await q("SELECT COUNT(*) n FROM calls WHERE closed_at IS NULL"))[0].n).toBe(1);
  });

  it("pendant une conversation : un sujet prioritaire sonne, un sujet ordinaire attend", async () => {
    const at = new Date("2026-12-28T10:00:00Z"), rung = [], deliver = async (_, c) => { rung.push(c.reason); return true; };
    await ingest(env.DB, [validateMessage({ channel: "sms", source_id: "m1", from_me: false, sent_at: "2026-12-28T09:00:00Z", text: "t", chat: { source_id: "+33600000001", name: "Paul", kind: "prive" }, author: { address: "+33600000001", name: "Paul" } }).msg], { at });
    const add = (reason, override, status, answered = null) => env.DB.prepare("INSERT INTO calls(rule_type, ref_kind, ref_id, ref_key, reason, override, status, next_at, answered_at, created_at) VALUES ('x', 'message', (SELECT id FROM comm_messages LIMIT 1), ?, ?, ?, ?, ?, ?, '2026-12-28T09:00:00Z')").bind("k:" + reason, reason, override, status, answered ? null : "2026-12-28T10:00:00Z", answered).run();
    await add("en cours", 0, "decroche", "2026-12-28T09:58:00Z"); await add("ordinaire", 0, "attente");
    await runCalls(env.DB, env, { at, deliver });
    expect(rung).toEqual([]);
    await add("prioritaire", 1, "attente");
    await runCalls(env.DB, env, { at, deliver });
    expect(rung).toEqual(["prioritaire"]);
  });

  it("deux sujets ordinaires ne sonnent pas coup sur coup ; un sujet prioritaire, si ; Claude dit les autres", async () => {
    const at = new Date("2026-12-28T10:00:00Z"), min = (n) => new Date(at.getTime() + n * 60_000), rung = [];
    const deliver = async (_, c) => { rung.push(c.reason); return true; };
    const add = (reason, override) => env.DB.prepare("INSERT INTO calls(rule_type, ref_kind, ref_key, reason, override, status, next_at, created_at, group_id) VALUES ('x', 'message', ?, ?, ?, 'attente', '2026-12-28T10:00:00Z', '2026-12-28T10:00:00Z', (SELECT id FROM groups LIMIT 1))").bind("k:" + reason, reason, override).run();
    await ingest(env.DB, [validateMessage({ channel: "sms", source_id: "m1", from_me: false, sent_at: "2026-12-28T09:00:00Z", text: "t", chat: { source_id: "+33600000001", name: "Paul", kind: "prive" }, author: { address: "+33600000001", name: "Paul" } }).msg], { at });
    const msg = await env.DB.prepare("SELECT id FROM comm_messages").first();
    await add("premier", 0); await add("second", 0);
    await env.DB.prepare("UPDATE calls SET ref_id = ?").bind(msg.id).run();
    await runCalls(env.DB, env, { at, deliver });
    const id = (await q("SELECT id FROM calls WHERE reason = 'premier'"))[0].id;
    await setCallState(env.DB, id, "decroche", min(0));
    expect(await call(MASTER, "list_projects", { noms_seulement: true })).not.toMatch(/second/); // appel trop ancien pour être en cours
    await env.DB.prepare("UPDATE calls SET answered_at = ? WHERE id = ?").bind(new Date().toISOString().slice(0, 19) + "Z", id).run();
    expect(await call(MASTER, "list_projects", { noms_seulement: true })).toMatch(/APPEL EN COURS.*premier.*second/s);
    await env.DB.prepare("UPDATE calls SET status = 'clos', closed_at = 'x' WHERE id = ?").bind(id).run();
    await runCalls(env.DB, env, { at: min(5), deliver });
    expect(rung).toEqual(["premier"]);
    await add("prioritaire", 1);
    await env.DB.prepare("UPDATE calls SET ref_id = ?").bind(msg.id).run();
    await runCalls(env.DB, env, { at: min(6), deliver });
    expect(rung).toEqual(["premier", "prioritaire"]);
    expect(await testCall(env.DB)).toBeGreaterThan(0);
  });
});
