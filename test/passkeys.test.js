import { beforeEach, describe, expect, it } from "vitest";
import { admin, apiKey, call, env, groupId, schema } from "./helpers.js";
import { fakeDevice } from "./fake-passkey.js";
import { CHALLENGE_MS, newChallenge, verifyPasskey } from "../src/auth/passkeys.js";
import { approveUrl, handleSendLink } from "../src/comm/approve.js";
import { ingest, validateMessage } from "../src/comm/store.js";
import { setAccount } from "../src/comm/collect.js";

beforeEach(schema);
const O = "https://memory.test", o = { origin: O, purpose: "envoi", ref: 1 };
const enroll = async (dev, opts) => admin("POST", "empreintes", await dev.create((await admin("POST", "empreintes/defi", {})).defi, "Téléphone", opts));

describe("clés d'accès", () => {
  it("enregistre et vérifie, en ES256 et en RS256", async () => {
    for (const alg of [-7, -257]) {
      const dev = await fakeDevice({ alg });
      expect((await enroll(dev)).ok).toBe(true);
      // Plusieurs signatures : la taille des entiers DER varie.
      for (let i = 0; i < 12; i++) expect((await verifyPasskey(env.DB, await dev.get(await newChallenge(env.DB, "envoi", 1)), o)).passkey?.name).toBe("Téléphone");
    }
    const list = (await admin("GET", "empreintes")).empreintes;
    expect(list).toHaveLength(2);
    expect(JSON.stringify(list)).not.toMatch(/cred_id|public_key/);
  });

  it("refuse un enregistrement sans empreinte, d'un autre site, rejoué ou en double", async () => {
    const dev = await fakeDevice();
    expect((await enroll(dev, { flags: 1 })).erreur).toMatch(/empreinte non vérifiée/);
    expect((await enroll(dev, { origin: "https://pirate.test" })).erreur).toMatch(/autre site/);
    const defi = (await admin("POST", "empreintes/defi", {})).defi, body = await dev.create(defi);
    expect((await admin("POST", "empreintes", body)).ok).toBe(true);
    expect((await admin("POST", "empreintes", body)).erreur).toMatch(/déjà utilisée/);
    expect((await enroll(dev)).erreur).toMatch(/déjà enregistré/);
  });

  it("refuse : défi rejoué, expiré, d'un autre message ou d'un autre usage, signature fausse, compteur figé, appareil retiré", async () => {
    const dev = await fakeDevice(), other = await fakeDevice(), id = (await enroll(dev)).id;
    const c = (ref = 1, p = "envoi", at) => newChallenge(env.DB, p, ref, at), err = async (r) => (await verifyPasskey(env.DB, r, o)).error;
    const once = await dev.get(await c());
    expect(await err(once)).toBeUndefined();
    expect(await err(once)).toMatch(/déjà utilisée/);
    expect(await err(await dev.get(await c(1, "envoi", Date.now() - CHALLENGE_MS - 1000)))).toMatch(/expirée/);
    expect(await err(await dev.get(await c(2)))).toMatch(/expirée/);
    expect(await err(await dev.get(await c(0, "enregistrer")))).toMatch(/expirée/);
    expect(await err(await dev.get("invente"))).toMatch(/expirée/);
    expect(await err({ ...(await other.get(await c())), id: dev.id })).toMatch(/signature/);
    expect(await err(await other.get(await c()))).toMatch(/inconnu/);
    expect(await err(await dev.get(await c(), { flags: 1 }))).toMatch(/empreinte/);
    await env.DB.prepare("UPDATE passkeys SET sign_count = 1000").run();
    expect(await err(await dev.get(await c()))).toMatch(/compteur/);
    expect(await err({})).toMatch(/illisible/);
    expect((await admin("DELETE", `empreintes/${id}`)).ok).toBe(true);
    expect(await err(await dev.get(await c(), { bump: 9 }))).toMatch(/retiré/);
  });
});

describe("page de validation d'un envoi", () => {
  const LEA = "33600000002@s.whatsapp.net";
  const req = (url, method = "GET", body, origin = O) => new Request(url, { method, headers: method === "POST" ? { Origin: origin } : {}, body: body && JSON.stringify(body) });
  async function setup(texte = "Coucou <b>Léa</b>") {
    await ingest(env.DB, [validateMessage({ channel: "whatsapp", source_id: "m1", from_me: false, sent_at: new Date().toISOString(), text: "?", chat: { source_id: LEA, name: "Léa", kind: "prive" }, author: { address: LEA, name: "Léa" } }).msg]);
    await setAccount(env.DB, "whatsapp", { status: "connecte" });
    const perso = await groupId("Perso"), key = await apiKey("moi", perso, { [perso]: "rw" });
    await env.DB.prepare("UPDATE api_keys SET can_send = 1").run();
    const dev = await fakeDevice();
    const before = await call(key, "comm_send", { destinataire: "Léa", texte });
    await enroll(dev);
    const out = await call(key, "comm_send", { destinataire: "Léa", texte }), id = Number(/#(\d+)/.exec(out)[1]);
    const sent = [], relay = { async sync(x) { sent.push(x.send[0]); return { status: "ok", chats: [], messages: [], sent: [{ id: x.send[0].id, status: "ok" }] }; }, async ack() {} };
    const url = await approveUrl(env, O, id);
    const go = async (path = "", method, body, origin) => { const r = await handleSendLink(req(url + path, method, body, origin), env, new URL(url + path).pathname.split("/").filter(Boolean), null, { relay }); return { status: r.status, text: await r.text() }; };
    const challenge = async () => JSON.parse(/const O=(\{.*?\}),base/.exec((await go()).text)[1]).challenge;
    return { key, dev, before, out, id, sent, go, challenge };
  }

  it("sans appareil enregistré : pas de brouillon ; ensuite, un lien, et l'outil n'envoie jamais", async () => {
    const s = await setup();
    expect(s.before).toMatch(/^Erreur : aucun appareil/);
    expect(s.out).toMatch(/pas envoyé.*Léa \(\+33600000002\)/);
    expect(s.out).toMatch(/\/e\/\d+\.\d+\./);
    expect(await call(s.key, "comm_send", { confirmer: s.id })).toMatch(/^Erreur/);
    expect(await call(s.key, "comm_send", { etat: s.id })).toMatch(/en attente de son empreinte/);
  });

  it("montre le texte échappé, envoie après l'empreinte, une seule fois", async () => {
    const s = await setup(), html = (await s.go()).text;
    expect(html).toContain("Coucou &lt;b&gt;Léa&lt;/b&gt;");
    expect(html).toContain("+33600000002");
    expect(await s.go("/envoyer", "POST", await s.dev.get(await s.challenge()))).toEqual({ status: 200, text: "Envoyé à Léa." });
    expect(s.sent).toEqual([{ id: expect.stringMatching(/^3EB0/), to: LEA, text: "Coucou <b>Léa</b>" }]);
    expect((await s.go()).text).toMatch(/Déjà envoyé/);
    const c = await newChallenge(env.DB, "envoi", s.id);
    expect((await s.go("/envoyer", "POST", await s.dev.get(c))).status).toBe(409);
    expect(s.sent).toHaveLength(1);
    expect(await call(s.key, "comm_send", { etat: s.id })).toMatch(/: envoyé/);
  });

  it("refuse sans empreinte, d'une autre origine, avec un lien faux ; annuler bloque l'envoi", async () => {
    const s = await setup();
    expect((await s.go("/envoyer", "POST", {})).status).toBe(403);
    expect((await s.go("/envoyer", "POST", await s.dev.get(await s.challenge()), "https://pirate.test")).status).toBe(403);
    expect((await s.go("/envoyer")).status).toBe(405);
    expect((await handleSendLink(req(`${O}/e/${s.id}.9999999999.faux`), env, ["e", `${s.id}.9999999999.faux`])).status).toBe(404);
    const c = await s.challenge();
    expect((await s.go("/annuler", "POST")).text).toMatch(/Annulé/);
    expect((await s.go("/envoyer", "POST", await s.dev.get(c))).status).toBe(409);
    expect(s.sent).toHaveLength(0);
  });
});
