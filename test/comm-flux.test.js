import { beforeEach, describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { MASTER, admin, apiKey, call, env, groupId, schema } from "./helpers.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { LINK_PREFIX } from "../src/comm/notify.js";
import { signLink } from "../src/alerts/ntfy.js";

// Parcours de bout en bout : traiter une alerte, retirer une réponse en attente, pannes visibles dans le briefing.
beforeEach(schema);

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const old = (days) => new Date(Date.now() - days * 86400_000).toISOString();
let n = 0;
const sms = (o = {}) => validateMessage({
  channel: "sms", source_id: "s" + ++n, from_me: false, sent_at: old(3), text: "Tu peux me rappeler ?",
  chat: { source_id: "+33600000001", name: "Paul", kind: "prive" }, author: { address: "+33600000001", name: "Paul" }, ...o,
}).msg;
const wa = (o = {}) => validateMessage({
  channel: "whatsapp", source_id: "w" + ++n, from_me: false, sent_at: old(3), text: "Qui apporte les tentes ?",
  chat: { source_id: "g1@g.us", name: "Chefs", kind: "groupe" }, author: { address: "100@s.whatsapp.net", name: "Léa" }, ...o,
}).msg;

// Paul (SMS, privé) : deux messages qui attendent une réponse, alerte sur le second. Groupe « Chefs » : deux questions.
async function setup() {
  await ingest(env.DB, [sms(), wa()]);
  await env.DB.prepare("UPDATE comm_chats SET group_id = ?").bind(await groupId("Perso")).run();
  await env.DB.prepare("DELETE FROM comm_messages").run();
  await ingest(env.DB, [sms({ sent_at: old(4), text: "Tu as reçu le devis ?" }), sms(), wa(), wa({ text: "Et les piquets ?", sent_at: old(2) })]);
  await env.DB.prepare("UPDATE comm_messages SET needs_reply = 1, analyzed = 1").run();
  const ids = (await q("SELECT x.id, ch.kind FROM comm_messages x JOIN comm_chats ch ON ch.id = x.chat_id ORDER BY x.sent_at, x.id"));
  const smsLast = ids.filter((r) => r.kind === "prive").pop().id, waFirst = ids.find((r) => r.kind === "groupe").id;
  const ts = new Date().toISOString().slice(0, 19) + "Z";
  await env.DB.prepare(`INSERT INTO comm_alerts(message_id, chat_id, level, priority, summary, reason, created_at) VALUES
    (?, (SELECT chat_id FROM comm_messages WHERE id = ?), 'alerte', 'important', 'Paul demande un rappel', 'Demande directe', ?),
    (?, (SELECT chat_id FROM comm_messages WHERE id = ?), 'alerte', 'normal', 'Tentes à apporter', 'Question au groupe', ?)`).bind(smsLast, smsLast, ts, waFirst, waFirst, ts).run();
  const alerts = (await q("SELECT id FROM comm_alerts ORDER BY id")).map((r) => r.id);
  return { alerts };
}
const pending = async () => ((await call(MASTER, "comm_pending_replies")).match(/^#\d+/gm) || []).length;

describe("parcours des alertes et des réponses en attente", () => {
  it("traiter une alerte : son message sort des réponses en attente (conversation privée : les plus anciens aussi)", async () => {
    const { alerts } = await setup();
    expect(await pending()).toBe(4);
    expect(await call(MASTER, "comm_alerts", { traiter: [alerts[0]] })).toBe("ok 1 traitée(s)");
    expect(await pending()).toBe(2); // les deux SMS de Paul
    // Groupe : seul le message de l'alerte sort ; l'autre question reste.
    const tok = await signLink(env, LINK_PREFIX, alerts[1], Date.now());
    expect(await (await SELF.fetch(`https://memory.test/c/${tok}/traite`, { method: "POST" })).text()).toBe("Traité.");
    expect(await call(MASTER, "comm_pending_replies")).toMatch(/^#\d+ WhatsApp · Chefs · Léa · depuis 2 j : « Et les piquets \? »$/);
  });

  it("comm_pending_replies `repondu` : retire un message (réponse par un autre canal) ; lecture seule refusée", async () => {
    await setup();
    const [first] = (await call(MASTER, "comm_pending_replies")).match(/^#\d+/m);
    const ro = await apiKey("ro", await groupId("Perso"), { [await groupId("Perso")]: "ro" });
    expect(await call(ro, "comm_pending_replies", { repondu: [Number(first.slice(1))] })).toMatch(/lecture seule/);
    expect(await call(MASTER, "comm_pending_replies", { repondu: [Number(first.slice(1)), 999999] })).toBe("ok 1 retiré(s)");
    expect(await pending()).toBe(3);
  });

  it("/admin : réponses en attente, « Répondu », « Tout traiter »", async () => {
    await setup();
    let r = await admin("GET", "comm-attentes");
    expect(r.attentes).toHaveLength(4);
    expect(r.attentes[0]).toMatchObject({ channel: "sms", conversation: "Paul", auteur: "+33600000001", message: "Tu as reçu le devis ?" }); // nom du carnet du téléphone jamais repris
    expect((await admin("PUT", `comm-attentes/${r.attentes[0].id}`, { repondu: true })).ok).toBe(true);
    expect((await admin("GET", "comm-attentes")).attentes).toHaveLength(3);
    r = await admin("PUT", "comm-alertes", { toutes: true });
    expect(r).toMatchObject({ ok: true, traitees: 2 });
    expect((await admin("GET", "comm-alertes")).alertes).toEqual([]);
    expect((await admin("GET", "comm-attentes")).attentes).toHaveLength(1);
    expect((await admin("PUT", "comm-attentes/999999", {})).status).toBe(404);
  });
});

describe("pannes : briefing, ligne « Canaux », /admin", () => {
  it("session expirée, appli muette, analyse sans clé : signalées ; rien quand tout va bien", async () => {
    expect(await call(MASTER, "comm_briefing")).toBe("Rien de neuf sur les canaux.");
    await env.DB.prepare("UPDATE comm_accounts SET status = 'expire' WHERE channel = 'whatsapp'").run();
    await env.DB.prepare("UPDATE comm_accounts SET status = 'erreur', fail_count = 1 WHERE channel = 'gmail'").run(); // échec isolé : pas de bruit
    await env.DB.prepare("INSERT INTO comm_devices(name, key_hash, created_at, last_seen_at) VALUES ('Téléphone', 'h', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')").run();
    let out = await call(MASTER, "comm_briefing");
    expect(out).toBe("Pannes :\nWhatsApp : session expirée, à reconnecter (/admin › Canaux)\nAppli Android « Téléphone » muette depuis plus de 24 h");
    expect(await call(MASTER, "list_projects", { noms_seulement: true })).toMatch(/^Canaux : 2 pannes \(comm_briefing\)\n/);
    // Messages en attente d'analyse sans clé API : aucune alerte possible, il faut le dire.
    await ingest(env.DB, [sms()]);
    out = await call(MASTER, "comm_briefing");
    expect(out).toMatch(/\nAnalyse inactive : secret ANTHROPIC_API_KEY absent \(aucune alerte\)/);
    const r = await admin("GET", "comm");
    expect(r.pannes).toHaveLength(3);
    expect(r).toMatchObject({ cle_api: false, appareils_actifs: 1 });
    // Une clé sans aucun droit ne voit pas les pannes.
    const none = await apiKey("rien", await groupId("Perso"), { [await groupId("Perso")]: "none" });
    expect(await call(none, "comm_briefing")).toBe("Rien de neuf sur les canaux.");
  });
});

describe("réponses en attente récentes", () => {
  it("par défaut, toutes les réponses attendues, même reçues à l'instant ; delai_h filtre ; le briefing les montre en bref", async () => {
    const m = validateMessage({ channel: "whatsapp", source_id: "rq1", from_me: false, sent_at: new Date(Date.now() - 10 * 60_000).toISOString(), text: "Tu peux me rappeler ?",
      chat: { source_id: "33600000042@s.whatsapp.net", name: "Hugo", kind: "prive" }, author: { address: "33600000042@s.whatsapp.net", name: "Hugo" } }).msg;
    await ingest(env.DB, [m]);
    await env.DB.prepare("UPDATE comm_messages SET needs_reply = 1, analyzed = 1").run();
    const line = /^#\d+ WhatsApp · Hugo · Hugo · depuis .* : « Tu peux me rappeler \? »$/;
    expect(await call(MASTER, "comm_pending_replies")).toMatch(line);
    expect(await call(MASTER, "comm_pending_replies", { delai_h: 0 })).toMatch(line);
    expect(await call(MASTER, "comm_pending_replies", { delai_h: 1 })).toBe("Aucune réponse en attente.");
    const b = await call(MASTER, "comm_briefing");
    expect(b).toMatch(/Réponses récentes \(1, dans le délai\) :\n#\d+ WhatsApp · Hugo · Hugo · il y a .* : « Tu peux me rappeler \? »/);
    expect(b).not.toMatch(/Réponses en attente/);
  });
});
