import { beforeEach, describe, expect, it } from "vitest";
import { admin, env, group, schema } from "./helpers.js";
import { ingest, validateMessage } from "../src/comm/store.js";

beforeEach(schema);
const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
let n = 0;
const t = (h) => new Date(Date.now() - h * 3600_000).toISOString();
const wa = (num, name, o = {}) => validateMessage({ channel: "whatsapp", source_id: "w" + ++n, from_me: false, sent_at: t(2), text: "message " + n, chat: { source_id: `${num}@s.whatsapp.net`, name, kind: "prive" }, author: { address: `${num}@s.whatsapp.net`, name }, ...o }).msg;
const grp = (o = {}) => validateMessage({ channel: "whatsapp", source_id: "g" + ++n, from_me: false, sent_at: t(3), text: "Qui vient samedi ?", chat: { source_id: "g1@g.us", name: "Foot U11", kind: "groupe", members: 18 }, author: { address: "33600000001@s.whatsapp.net", name: "Paul" }, ...o }).msg;
const sms = (num, o = {}) => validateMessage({ channel: "sms", source_id: "s" + ++n, from_me: false, sent_at: t(1), text: "SMS " + n, chat: { source_id: num, kind: "prive" }, author: { address: num }, ...o }).msg;

describe("fiches dans /admin", () => {
  it("les 30 plus actives sur 30 jours, triées par volume, puis « Voir les N autres » ; recherche et filtre par canal", async () => {
    const list = [];
    for (let i = 0; i < 32; i++) list.push(wa(`336000001${String(i).padStart(2, "0")}`, `Personne ${i}`));
    list.push(grp(), grp(), grp(), sms("+33700000001"), sms("+33700000001"));
    await ingest(env.DB, list);
    let r = await admin("GET", "comm-fiches");
    expect(r.fiches).toHaveLength(30);
    expect(r).toMatchObject({ total: 35, autres: 5 });
    expect(r.fiches[0]).toMatchObject({ type: "g", name: "Foot U11", volume: 3, mode: "auto", priority: "normal" });
    expect(r.fiches[1]).toMatchObject({ type: "p", name: "+33700000001", volume: 2, channels: ["tel"] });
    expect((await admin("GET", "comm-fiches?tout=1")).fiches).toHaveLength(35);
    expect((await admin("GET", "comm-fiches?q=personne 3")).fiches.map((f) => f.name)).toEqual(expect.arrayContaining(["Personne 3", "Personne 30", "Personne 31"]));
    expect((await admin("GET", "comm-fiches?q=07 00 00 00 01")).fiches.map((f) => f.name)).toEqual(["+33700000001"]);
    expect((await admin("GET", "comm-fiches?canal=tel")).fiches.map((f) => f.name)).toEqual(["+33700000001"]);
    expect((await admin("GET", "comm-fiches?canal=fax")).status).toBe(400);
  });

  it("fiche personne : réglages (suivi, priorité, consigne, projet auto, groupe, canaux, nom), identités, réponses attendues, derniers messages", async () => {
    await ingest(env.DB, [wa("33612345678", "Paul"), sms("+33612345678")]);
    const [{ id }] = await q("SELECT id FROM comm_contacts");
    await env.DB.prepare("UPDATE comm_messages SET needs_reply = 1, sent_at = ?").bind(t(30)).run();
    let f = (await admin("GET", `comm-fiches/p${id}`)).fiche;
    expect(f).toMatchObject({ name: "Paul", mode: "auto", priority: "normal", project_id: null, off: [], google: null });
    expect(f.identities.map((i) => i.channel + " " + i.key)).toEqual(["tel +33612345678", "whatsapp +33612345678"]);
    expect(f.replies).toHaveLength(2);
    expect(f.recent).toHaveLength(2);
    const pro = await group("Pro");
    expect((await admin("PUT", `comm-fiches/p${id}`, { mode: "toujours", priorite: "critique", consigne: "tout sur le devis", projet_id: "auto", groupe_id: pro, canaux_coupes: ["tel"], nom: "Paul Martin" })).ok).toBe(true);
    f = (await admin("GET", `comm-fiches/p${id}`)).fiche;
    expect(f).toMatchObject({ name: "Paul Martin", mode: "toujours", priority: "critique", instruction: "tout sur le devis", group_id: pro, off: ["tel"] });
    expect((await q("SELECT DISTINCT group_id FROM comm_chats WHERE kind = 'prive'")).map((r) => r.group_id)).toEqual([pro]);
    // Canal Téléphone coupé pour cette personne : ses SMS ne sont plus gardés, WhatsApp oui.
    expect(await ingest(env.DB, [sms("+33612345678"), wa("33612345678", "Paul")])).toMatchObject({ accepted: 1, ignored: 1 });
    expect((await admin("PUT", `comm-fiches/p${id}`, { mode: "parfois" })).status).toBe(400);
    expect((await admin("PUT", `comm-fiches/p${id}`, { canaux_coupes: ["fax"] })).status).toBe(400);
    expect((await admin("PUT", "comm-fiches/p9999", { mode: "auto" })).status).toBe(404);
    expect((await admin("GET", "comm-fiches/x1")).status).toBe(404);
  });

  it("fiche groupe ; lier une identité d'une autre fiche puis la séparer (sans carnet Google)", async () => {
    await ingest(env.DB, [grp(), wa("33611111111", "Léa"), validateMessage({ channel: "gmail", source_id: "m1", from_me: false, sent_at: t(1), text: "Objet : x", chat: { source_id: "t1", name: "x", kind: "fil" }, author: { address: "lea@exemple.fr", name: "Léa D." } }).msg]);
    const [g] = await q("SELECT id FROM comm_chats WHERE kind = 'groupe'");
    expect((await admin("GET", `comm-fiches/g${g.id}`)).fiche).toMatchObject({ type: "g", name: "Foot U11", members: 18 });
    expect((await admin("PUT", `comm-fiches/g${g.id}`, { mode: "jamais" })).ok).toBe(true);
    expect((await admin("GET", "comm-fiches?q=foot")).fiches[0].mode).toBe("jamais");
    const lea = (await q("SELECT contact_id FROM comm_identities WHERE channel = 'whatsapp' AND address LIKE '3361%'"))[0].contact_id;
    const found = await admin("GET", "comm-identites?q=lea@&sauf=" + lea);
    expect(found.identites.map((i) => i.address)).toEqual(["lea@exemple.fr"]);
    expect(await admin("POST", `comm-lier/${lea}`, { identite: found.identites[0].id })).toMatchObject({ ok: true, fusion: true, google: null });
    expect((await q("SELECT COUNT(*) n FROM comm_identities WHERE contact_id = ?", lea))[0].n).toBe(2);
    const r = await admin("POST", `comm-separer/${found.identites[0].id}`);
    expect(r.fiche).toMatch(/^p\d+$/);
    expect((await admin("GET", `comm-fiches/${r.fiche}`)).fiche.name).toBe("Léa D.");
    expect((await admin("POST", `comm-separer/${found.identites[0].id}`)).status).toBe(409);
  });
});
