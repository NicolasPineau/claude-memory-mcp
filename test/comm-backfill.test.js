import { beforeEach, describe, expect, it } from "vitest";
import { env, schema } from "./helpers.js";
import { connectGmail } from "../src/comm/gmail.js";
import { backfillGmail, backfillLine, backfillState, parseBatch, startGmailBackfill } from "../src/comm/backfill.js";
import { runComm } from "../src/comm/run.js";

beforeEach(schema);

const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);
const ENV = { ...env, GOOGLE_CLIENT_ID: "client-test", GOOGLE_CLIENT_SECRET: "secret-test" };
const AT = new Date("2026-12-20T02:00:00Z");

// Faux Gmail : liste paginée (2 par page), endpoint batch multipart, aucune lecture du corps permise.
function fakeGmail() {
  const g = { msgs: [], calls: [], failBatch: false };
  g.add = (id, { from = "Paul Martin <paul@exemple.fr>", labels = ["INBOX"], thread = "t-" + id, unsub = false, day = "2026-12-10" } = {}) => {
    const headers = [{ name: "From", value: from }, { name: "Subject", value: "Sujet " + id }];
    if (unsub) headers.push({ name: "List-Unsubscribe", value: "<https://x.fr/u>" }, { name: "List-Unsubscribe-Post", value: "List-Unsubscribe=One-Click" });
    g.msgs.push({ id, threadId: thread, labelIds: labels, internalDate: String(Date.parse(day + "T10:00:00Z")), payload: { headers } });
  };
  g.fetch = async (url, init = {}) => {
    const u = new URL(url);
    g.calls.push(u.pathname + u.search);
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.hostname === "oauth2.googleapis.com") return json({ access_token: "acc", refresh_token: "ref" });
    if (u.pathname.endsWith("/profile")) return json({ emailAddress: "moi@exemple.fr", historyId: "100" });
    if (u.pathname === "/batch/gmail/v1") {
      if (g.failBatch) return json({}, 503);
      const ids = [...String(init.body).matchAll(/messages\/([^?]+)\?/g)].map((m) => decodeURIComponent(m[1]));
      const body = ids.map((id, i) => `--b1\r\nContent-Type: application/http\r\nContent-ID: <response-${i}>\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(g.msgs.find((m) => m.id === id))}\r\n`).join("") + "--b1--";
      return new Response(body, { headers: { "Content-Type": "multipart/mixed; boundary=b1" } });
    }
    if (u.pathname.endsWith("/messages")) {
      const start = Number(u.searchParams.get("pageToken") || 0);
      const page = g.msgs.slice(start, start + 2);
      return json({ messages: page.map((m) => ({ id: m.id })), ...(start + 2 < g.msgs.length ? { nextPageToken: String(start + 2) } : {}) });
    }
    return json({}, 404);
  };
  return g;
}

describe("rattrapage des volumes Gmail", () => {
  it("lecture d'une réponse batch multipart", () => {
    const t = '--x\r\nContent-ID: <response-1>\r\n\r\nHTTP/1.1 404 Not Found\r\n\r\n{"error":{}}\r\n--x\r\nContent-ID: <response-0>\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"id":"a"}\r\n--x--';
    expect(parseBatch(t, 'multipart/mixed; boundary="x"')).toEqual([{ id: 0, status: 200, body: { id: "a" } }, { id: 1, status: 404, body: { error: {} } }]);
  });

  it("compte les volumes par passages, sans texte ni analyse, sans recompter les fils connus ; robots sans fiche", async () => {
    const g = fakeGmail();
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    // Fil déjà connu (découverte) avant le départ : écarté.
    await env.DB.prepare("INSERT INTO comm_chats(channel, source_id, name, kind, created_at, updated_at) VALUES ('gmail', 't-old', 'x', 'fil', '2026-12-19T00:00:00Z', 'x')").run();
    g.add("m1"); g.add("m2", { thread: "t-m1", day: "2026-12-11" }); g.add("m3", { thread: "t-old" });
    g.add("m4", { from: "News <news@x.fr>", unsub: true }); g.add("m5", { from: "Moi <moi@exemple.fr>", labels: ["SENT"] });
    await startGmailBackfill(env.DB, { at: AT });
    expect(await backfillGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "en_cours", lus: 2, comptes: 2 });
    expect(await backfillGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "en_cours", lus: 2, comptes: 1 });
    // Échec d'un lot : rien n'est écrit, la page est rejouée.
    g.failBatch = true;
    expect(await backfillGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "erreur" });
    g.failBatch = false;
    expect(await backfillGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "fini", lus: 1, comptes: 1 });
    expect(await backfillGmail(env.DB, ENV, { at: AT, fetchFn: g.fetch })).toMatchObject({ status: "ignore" });
    expect(g.calls.some((c) => c.includes("format=full"))).toBe(false);
    expect(await q("SELECT id FROM comm_messages")).toEqual([]);
    // Paul : deux mails comptés ; la newsletter : expéditeur seulement ; m3 (fil connu) et mes envois : rien.
    expect(await q("SELECT c.name, a.day, a.n FROM comm_activity a JOIN comm_contacts c ON c.id = a.ref_id WHERE a.kind = 'contact' ORDER BY a.day"))
      .toEqual([{ name: "Paul Martin", day: "2026-12-10", n: 1 }, { name: "Paul Martin", day: "2026-12-11", n: 1 }]);
    expect(await q("SELECT s.address, SUM(a.n) n, s.one_click FROM comm_senders s JOIN comm_activity a ON a.kind = 'sender' AND a.ref_id = s.id GROUP BY s.address ORDER BY s.address"))
      .toEqual([{ address: "news@x.fr", n: 1, one_click: 1 }, { address: "paul@exemple.fr", n: 2, one_click: 0 }]);
    expect((await q("SELECT name FROM comm_contacts")).map((r) => r.name)).toEqual(["Paul Martin"]);
    expect(await backfillLine(env.DB)).toBe("Gmail rattrapé sur 30 jours (4 mails comptés).");
    expect((await backfillState(env.DB)).after).toBe(Math.floor(AT.getTime() / 1000) - 30 * 86400);
  });

  it("lancé par le cron une fois la découverte faite", async () => {
    const g = fakeGmail();
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    const noop = async () => ({ status: "ok" });
    let r = await runComm(env.DB, ENV, { at: AT, relay: null, fetchFn: g.fetch, send: noop, adapters: { gmail: noop } });
    expect(r.rattrapage).toEqual({ status: "attente" });
    await env.DB.prepare("UPDATE comm_accounts SET cursor = '100' WHERE channel = 'gmail'").run();
    g.add("m1");
    r = await runComm(env.DB, ENV, { at: AT, relay: null, fetchFn: g.fetch, send: noop, adapters: { gmail: noop } });
    expect(r.rattrapage).toMatchObject({ status: "fini", comptes: 1 });
  });
});
