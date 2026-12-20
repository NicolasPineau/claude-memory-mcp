import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, call, env, schema } from "./helpers.js";
import { connectGmail } from "../src/comm/gmail.js";
import { readGmail, searchGmail } from "../src/comm/mailsearch.js";

beforeEach(schema);

const ENV = { ...env, GOOGLE_CLIENT_ID: "client-test", GOOGLE_CLIENT_SECRET: "secret-test" };
const b64u = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function fakeGmail() {
  const msgs = [
    { id: "m1", threadId: "t1", internalDate: String(Date.parse("2026-11-28T10:00:00Z")), snippet: "Votre facture &amp; votre échéancier", payload: { mimeType: "text/plain", headers: [{ name: "From", value: "EDF <facture@edf.fr>" }, { name: "Subject", value: "Votre facture de novembre" }], body: { data: b64u("Montant : 84,20 €\n> cité") } } },
    { id: "m2", threadId: "t2", internalDate: String(Date.parse("2026-10-28T10:00:00Z")), snippet: "Facture d'octobre", payload: { headers: [{ name: "From", value: "facture@edf.fr" }, { name: "Subject", value: "Votre facture d'octobre" }] } },
  ];
  const g = { calls: [] };
  g.fetch = async (url, init = {}) => {
    const u = new URL(url);
    g.calls.push(u.pathname + u.search);
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.hostname === "oauth2.googleapis.com") return json({ access_token: "acc", refresh_token: "ref" });
    if (u.pathname.endsWith("/profile")) return json({ emailAddress: "moi@exemple.fr", historyId: "1" });
    if (u.pathname === "/batch/gmail/v1") {
      const ids = [...String(init.body).matchAll(/messages\/([^?]+)\?/g)].map((m) => m[1]);
      const body = ids.map((id, i) => `--b\r\nContent-ID: <response-${i}>\r\n\r\nHTTP/1.1 200 OK\r\n\r\n${JSON.stringify(msgs.find((m) => m.id === id))}\r\n`).join("") + "--b--";
      return new Response(body, { headers: { "Content-Type": "multipart/mixed; boundary=b" } });
    }
    if (u.pathname.endsWith("/messages")) return json(u.searchParams.get("q") === "rien" ? { resultSizeEstimate: 0 } : { messages: msgs.map((m) => ({ id: m.id })), resultSizeEstimate: 37 });
    const m = /\/messages\/(.+)$/.exec(u.pathname);
    const found = m && msgs.find((x) => x.id === m[1]);
    return found ? json(found) : json({}, 404);
  };
  return g;
}

describe("recherche directe dans Gmail", () => {
  it("liste compacte (requête Gmail transmise telle quelle), lecture d'un mail, rien de stocké", async () => {
    const g = fakeGmail();
    await connectGmail(env.DB, ENV, "https://memory.test", "code", g.fetch);
    const r = await searchGmail(env.DB, ENV, "from:edf facture", { limit: 50, fetchFn: g.fetch });
    expect(g.calls.some((c) => c.includes("q=from%3Aedf+facture") && c.includes("maxResults=20"))).toBe(true);
    expect(r).toEqual({ estimate: 37, rows: [
      { id: "m1", date: "2026-11-28", from: "EDF", subject: "Votre facture de novembre", snippet: "Votre facture & votre échéancier" },
      { id: "m2", date: "2026-10-28", from: "facture@edf.fr", subject: "Votre facture d'octobre", snippet: "Facture d'octobre" }] });
    expect(await searchGmail(env.DB, ENV, "rien", { fetchFn: g.fetch })).toEqual({ rows: [], estimate: 0 });
    expect(await readGmail(env.DB, ENV, "m1", { fetchFn: g.fetch })).toEqual({ id: "m1", date: "2026-11-28", from: "EDF <facture@edf.fr>", subject: "Votre facture de novembre", text: "Montant : 84,20 €" });
    expect(await readGmail(env.DB, ENV, "zz", { fetchFn: g.fetch })).toEqual({ error: "Mail introuvable." });
    expect((await env.DB.prepare("SELECT COUNT(*) n FROM comm_messages").first()).n).toBe(0);
  });

  it("outil : Gmail non connecté, requête vide", async () => {
    expect(await call(MASTER, "comm_mail_search", { requete: "facture" })).toBe("Erreur : Gmail non connecté.");
    expect(await call(MASTER, "comm_mail_search", {})).toMatch(/^Erreur : /);
  });

  it("/admin : requête vide refusée, Gmail non connecté signalé ; onglet Mails dans la page", async () => {
    expect((await admin("GET", "comm-mails?q=")).status).toBe(400);
    const r = await admin("GET", "comm-mails?q=facture");
    expect(r.status).toBe(409);
    expect((await admin("GET", "comm-mails/abc")).status).toBe(409);
    const { adminPage } = await import("../src/admin/page.js");
    const h = adminPage("test@exemple.fr");
    for (const t of ['["mails", "Mails"]', "comm-mails?", "Ouvrir dans Gmail"]) expect(h).toContain(t);
  });
});
