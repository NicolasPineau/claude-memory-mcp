import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, call, env, schema } from "./helpers.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { pendingChats } from "../src/comm/analyze.js";
import { fastPlan, freeLock, runFast, stepOf, takeLock } from "../src/comm/fast.js";
import { FREQS, commSettings } from "../src/comm/settings.js";
import { addUsage } from "../src/comm/usage.js";
import { mergeContacts } from "../src/comm/fiches.js";

beforeEach(schema);
const at = (hm) => new Date(`2026-12-28T${hm}:00Z`);
let n = 0;
const add = (who, o = {}) => ingest(env.DB, [validateMessage({ channel: "whatsapp", source_id: "f" + ++n, from_me: false, sent_at: new Date().toISOString(), text: "SOS", chat: { source_id: who + "@s.whatsapp.net", name: who, kind: "prive" }, author: { address: who + "@s.whatsapp.net", name: who }, ...o }).msg]);
const group = (who) => ({ chat: { source_id: "g@g.us", name: "Groupe", kind: "groupe" }, author: { address: who + "@s.whatsapp.net", name: who } });
const plan = async () => fastPlan(env.DB, await commSettings(env.DB));
const follow = (fiche, o) => call(MASTER, "comm_follow", { fiche, ...o });
const every = async (name) => (await pendingChats(env.DB)).find((c) => c.name === name)?.every;
function spies() {
  const seen = [];
  return { seen, opts: { relay: {}, whatsapp: async () => { seen.push("whatsapp"); return { status: "ok" }; }, gmail: async () => { seen.push("gmail"); return {}; }, fetchFn: async () => { throw new Error("IA appelée"); }, send: async (_, m) => { seen.push(m.message); return true; } } };
}

describe("priorité maximale et rythmes", () => {
  it("maximale : 5 min, alertes de niveau critique ; relisible et réversible", async () => {
    await add("33600000001");
    expect(await every("33600000001")).toBe(120);
    expect(await follow("+33600000001", { priorite: "maximale" })).not.toMatch(/^Erreur/);
    expect((await pendingChats(env.DB))[0]).toMatchObject({ every: 5, effective: "critique", rank: 4 });
    expect(await call(MASTER, "comm_contacts", { fiche: "+33600000001" })).toMatch(/priorité maximale/);
    expect(await call(MASTER, "comm_contacts", {})).toMatch(/!!!/);
    await follow("+33600000001", { priorite: "critique" });
    expect(await every("33600000001")).toBe(30);
    expect(await plan()).toEqual({});
  });

  it("tous les rythmes, par fiche et par priorité ; valeurs refusées", async () => {
    await add("33600000001");
    for (const f of FREQS) {
      expect(await follow("+33600000001", { frequence: Number(f) })).not.toMatch(/^Erreur/);
      expect(await every("33600000001")).toBe(Number(f));
      expect(await call(MASTER, "comm_settings", { regler: { comm_freq_important: Number(f) } })).toMatch(/^ok/);
    }
    expect(await follow("+33600000001", { frequence: 7 })).toMatch(/^Erreur/);
    await follow("+33600000001", { frequence: 0 });
    expect(await every("33600000001")).toBe(120);
    expect(FREQS.map(Number).map(stepOf).slice(0, 5)).toEqual([5, 15, 30, 15, 30]);
  });

  it("groupe : son rythme lent tient, sauf si une personne prioritaire y écrit", async () => {
    await add("33600000001", group("33600000001"));
    const g = "g" + (await env.DB.prepare("SELECT id FROM comm_chats WHERE kind = 'groupe'").first()).id;
    await follow(g, { frequence: 10080 });
    expect(await every("Groupe")).toBe(10080);
    await add("33600000002", group("33600000002"));
    await follow("+33600000002", { priorite: "maximale" });
    expect(await every("Groupe")).toBe(5);
  });

  it("fusion de fiches : garde la priorité maximale", async () => {
    await add("33600000001"); await add("33600000002");
    await follow("+33600000002", { priorite: "maximale" });
    const ids = (await env.DB.prepare("SELECT id FROM comm_contacts ORDER BY id").all()).results.map((r) => r.id);
    await mergeContacts(env.DB, ids[0], ids[1]);
    expect(await env.DB.prepare("SELECT top, priority FROM comm_contacts").first()).toEqual({ top: 1, priority: "critique" });
  });
});

describe("passage rapide", () => {
  it("rien tant qu'aucune fiche ne le demande, ni aux minutes 00 et 30", async () => {
    await add("33600000001");
    const s = spies();
    expect(await runFast(env.DB, env, { at: at("10:05"), ...s.opts })).toBeNull();
    await follow("+33600000001", { priorite: "maximale" });
    for (const m of ["10:00", "10:30", "10:07"]) expect(await runFast(env.DB, env, { at: at(m), ...s.opts })).toBeNull();
    expect(s.seen).toEqual([]);
  });

  it("seulement les canaux concernés, sans IA quand il n'y a rien de nouveau", async () => {
    await add("33600000001");
    await follow("+33600000001", { priorite: "maximale" });
    await env.DB.prepare("UPDATE comm_messages SET analyzed = 1").run();
    expect(await plan()).toEqual({ whatsapp: 5 });
    const s = spies(), r = await runFast(env.DB, env, { at: at("10:05"), ...s.opts });
    expect(s.seen).toEqual(["whatsapp"]);
    expect(r.analyse).toMatchObject({ calls: 0, stopped: null });
    await follow("+33600000001", { priorite: "normal", frequence: 45 });
    expect(await runFast(env.DB, env, { at: at("10:20"), ...s.opts })).toBeNull();
    expect(await runFast(env.DB, env, { at: at("10:45"), ...s.opts })).not.toBeNull();
    await follow("+33600000001", { canaux_coupes: ["whatsapp"] });
    expect(await plan()).toEqual({});
  });

  it("réserve de container : WhatsApp rapide en pause avant de priver les passages normaux", async () => {
    await add("33600000001");
    await follow("+33600000001", { priorite: "maximale" });
    await env.DB.prepare("UPDATE comm_messages SET analyzed = 1").run();
    await addUsage(env.DB, { container_seconds: 8400 }, at("10:05"));
    const s = spies(), e = { ...env, NTFY_TOPIC: "t" };
    expect((await runFast(env.DB, e, { at: at("10:05"), ...s.opts })).whatsapp).toEqual({ status: "plafond" });
    await runFast(env.DB, e, { at: at("10:10"), ...s.opts });
    expect(s.seen).toEqual([expect.stringMatching(/en pause/)]);
    // En fin de journée, la même consommation laisse assez de marge.
    expect((await runFast(env.DB, e, { at: at("23:35"), ...s.opts })).whatsapp).toEqual({ status: "ok" });
  });

  it("verrou : pas de passage rapide pendant un autre, libéré ensuite ou après 4 min", async () => {
    await add("33600000001");
    await follow("+33600000001", { priorite: "maximale" });
    expect(await takeLock(env.DB, at("10:01"), true)).toBe(true);
    const s = spies();
    expect(await runFast(env.DB, env, { at: at("10:05"), ...s.opts, whatsapp: undefined })).toBeNull();
    expect(await runFast(env.DB, env, { at: at("10:10"), ...s.opts })).not.toBeNull();
    expect(await takeLock(env.DB, at("10:11"))).toBe(true);
    await freeLock(env.DB);
  });

  it("/admin accepte le rythme d'une fiche", async () => {
    await add("33600000001");
    const id = "p" + (await env.DB.prepare("SELECT id FROM comm_contacts").first()).id;
    expect((await admin("PUT", `comm-fiches/${id}`, { priorite: "maximale", frequence: "15" })).ok).toBe(true);
    expect(await env.DB.prepare("SELECT top, freq_min FROM comm_contacts").first()).toEqual({ top: 1, freq_min: 15 });
  });
});
