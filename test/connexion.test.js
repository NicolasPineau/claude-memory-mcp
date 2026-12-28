import { SELF } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { MASTER, admin, apiKey, call, env, groupId, rpc, schema, usage } from "./helpers.js";
import { fakeDevice } from "./fake-passkey.js";
import { connect } from "../src/admin/connect.js";
import { SESSION_MS, lock } from "../src/admin/lock.js";
import { GRACE_MS, GRANT_MS, REDIRECTS, token } from "../src/auth/oauth.js";
import { bytesToB64 } from "../src/util.js";

beforeEach(schema);
const O = "https://memory.test", MAIL = "moi@exemple.fr";
const VERIF = "v".repeat(50), CHAL = bytesToB64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIF)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const Q = { response_type: "code", client_id: "claude", redirect_uri: REDIRECTS[0], code_challenge: CHAL, code_challenge_method: "S256", state: "xyz", resource: O + "/mcp" };
const enroll = async (dev) => (await admin("POST", "empreintes", await dev.create((await admin("POST", "empreintes/defi", {})).defi))).id;
async function go(path, body, { cookie, at } = {}, fn = connect) {
  const url = new URL(O + path), parts = url.pathname.split("/").filter(Boolean);
  const req = new Request(url, { method: body ? "POST" : "GET", headers: cookie ? { Cookie: cookie } : {}, body: body && JSON.stringify(body) });
  return fn === connect ? connect(req, env.DB, env, url, parts, { at }) : lock(req, env.DB, env, url, parts, MAIL, { at });
}
const gate = (path, body, o) => go(path, body, o, lock);
const tok = async (p, at) => { const r = await token(new Request(O + "/oauth/token", { method: "POST", body: new URLSearchParams(p) }), env.DB, { origin: O, at }); return { status: r.status, ...(await r.json()) }; };
const mcp = (bearer, method = "tools/list") => SELF.fetch(O + "/mcp", { method: "POST", headers: { "content-type": "application/json", ...(bearer ? { Authorization: "Bearer " + bearer } : {}) }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }) });

async function setup() {
  const perso = await groupId("Perso"), key = await apiKey("perso", perso, { [perso]: "rw" }), dev = await fakeDevice();
  const devId = await enroll(dev), keyId = (await env.DB.prepare("SELECT id FROM api_keys").first()).id;
  const approve = async (demande = Q, cle = keyId) => { const { defi } = await (await go("/admin/connexion/defi", { cle })).json(); return (await go("/admin/connexion/valider", { demande, cle, empreinte: await dev.get(defi) })).json(); };
  const code = async () => new URL((await approve()).url).searchParams.get("code");
  const link = async (at) => tok({ grant_type: "authorization_code", code: await code(), code_verifier: VERIF, redirect_uri: REDIRECTS[0], client_id: "claude" }, at);
  return { key, keyId, dev, devId, approve, code, link };
}

describe("découverte", () => {
  it("401 qui mène aux métadonnées, enregistrement réservé à Claude", async () => {
    const r = await mcp();
    expect(r.status).toBe(401);
    const meta = /resource_metadata="([^"]+)"/.exec(r.headers.get("WWW-Authenticate"))[1];
    const prm = await (await SELF.fetch(meta)).json();
    expect(prm).toMatchObject({ resource: O + "/mcp", authorization_servers: [O] });
    const as = await (await SELF.fetch(O + "/.well-known/oauth-authorization-server")).json();
    expect(as).toMatchObject({ issuer: O, code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["none"] });
    const reg = (redirect_uris) => SELF.fetch(as.registration_endpoint, { method: "POST", body: JSON.stringify({ redirect_uris, client_name: "Claude" }) });
    expect((await reg([REDIRECTS[0]])).status).toBe(201);
    for (const u of [["https://pirate.test/cb"], [REDIRECTS[0], "https://pirate.test"], ["https://claude.ai.pirate.test/api/mcp/auth_callback"], []]) expect((await reg(u)).status).toBe(400);
  });
});

describe("relier un compte Claude", () => {
  it("empreinte, code, jetons : mêmes droits que la clé choisie", async () => {
    const s = await setup(), html = await (await go("/admin/connexion?" + new URLSearchParams(Q))).text();
    expect(html).toContain("claude.ai");
    const back = new URL((await s.approve()).url);
    expect(back.origin + back.pathname).toBe(REDIRECTS[0]);
    expect(back.searchParams.get("state")).toBe("xyz");
    const t = await s.link();
    expect(t).toMatchObject({ status: 200, token_type: "Bearer", expires_in: 3600 });
    const viaToken = (await (await mcp(t.access_token)).json()).result.tools.map((x) => x.name);
    expect(viaToken).toEqual((await rpc(s.key, "tools/list")).result.tools.map((x) => x.name));
    expect(JSON.stringify((await env.DB.prepare("SELECT * FROM oauth_tokens").all()).results)).not.toContain(t.access_token);
  });

  it("refuse une demande étrangère, sans PKCE, ou sans la bonne empreinte", async () => {
    const s = await setup();
    const bad = await go("/admin/connexion?" + new URLSearchParams({ ...Q, redirect_uri: "https://pirate.test/cb" }));
    expect(bad.status).toBe(400);
    expect(bad.headers.get("Location")).toBeNull();
    const nopkce = await go("/admin/connexion?" + new URLSearchParams({ ...Q, code_challenge_method: "plain" }));
    expect(nopkce.headers.get("Location")).toContain("error=invalid_request");
    expect((await s.approve({ ...Q, redirect_uri: "https://pirate.test/cb" })).ok).toBe(false);
    expect((await go("/admin/connexion/valider", { demande: Q, cle: s.keyId })).status).toBe(403);
    // Défi obtenu pour une clé, présenté pour une autre.
    const other = await apiKey("Pro", await groupId("Perso"), {}), id2 = (await env.DB.prepare("SELECT MAX(id) id FROM api_keys").first()).id;
    expect(other).toBeTruthy();
    const { defi } = await (await go("/admin/connexion/defi", { cle: s.keyId })).json();
    expect((await go("/admin/connexion/valider", { demande: Q, cle: id2, empreinte: await s.dev.get(defi) })).status).toBe(403);
    expect((await (await go("/admin/connexion/refuser", { demande: Q })).json()).url).toContain("error=access_denied");
  });

  it("code : une seule fois, bon vérificateur, bonne adresse, 2 minutes", async () => {
    const s = await setup(), base = { grant_type: "authorization_code", code_verifier: VERIF, redirect_uri: REDIRECTS[0] };
    const code = await s.code();
    expect((await tok({ ...base, code })).status).toBe(200);
    expect(await tok({ ...base, code })).toMatchObject({ status: 400, error: "invalid_grant" });
    expect((await tok({ ...base, code: await s.code(), code_verifier: "w".repeat(50) })).error).toBe("invalid_grant");
    expect((await tok({ ...base, code: await s.code(), redirect_uri: REDIRECTS[1] })).error).toBe("invalid_grant");
    expect((await tok({ ...base, code: await s.code() }, Date.now() + 3 * 60_000)).error).toBe("invalid_grant");
    expect((await tok({ ...base, code: await s.code(), resource: "https://autre.test/mcp" })).error).toBe("invalid_target");
    expect((await tok({ grant_type: "password" })).error).toBe("unsupported_grant_type");
  });

  it("renouvellement : jeton remplacé, simultanés tolérés, vieux jeton rejoué = connexion coupée", async () => {
    const s = await setup(), t0 = Date.now(), a = await s.link(t0), ref = (refresh_token, at) => tok({ grant_type: "refresh_token", refresh_token }, at);
    const b = await ref(a.refresh_token, t0 + 1000), again = await ref(a.refresh_token, t0 + 2000);
    expect(b.refresh_token).not.toBe(a.refresh_token);
    expect(again.refresh_token).toBe(b.refresh_token);
    const c = await ref(b.refresh_token, t0 + 3000);
    expect((await mcp(c.access_token)).status).toBe(200);
    expect((await ref(b.refresh_token.replace(/.$/, (x) => (x === "A" ? "B" : "A")), t0 + 4000)).error).toBe("invalid_grant");
    expect((await mcp(c.access_token)).status).toBe(200);
    expect((await ref(b.refresh_token, t0 + 3000 + GRACE_MS + 1)).error).toBe("invalid_grant");
    expect((await mcp(c.access_token)).status).toBe(401);
    expect((await ref(c.refresh_token, t0 + 5000)).error).toBe("invalid_grant");
  });

  it("30 jours au plus ; couper le compte ou révoquer la clé agit tout de suite", async () => {
    const s = await setup(), a = await s.link(), id = (await admin("GET", "connexions")).connexions[0].id;
    expect((await tok({ grant_type: "refresh_token", refresh_token: a.refresh_token }, Date.now() + GRANT_MS + 1000)).error).toBe("invalid_grant");
    expect((await admin("DELETE", `connexions/${id}`)).ok).toBe(true);
    expect((await mcp(a.access_token)).status).toBe(401);
    const b = await s.link();
    expect((await mcp(b.access_token)).status).toBe(200);
    await admin("DELETE", `cles/${s.keyId}`);
    expect((await mcp(b.access_token)).status).toBe(401);
    expect((await tok({ grant_type: "refresh_token", refresh_token: b.refresh_token })).error).toBe("invalid_grant");
  });

  it("ancienne adresse et clé maîtresse : coupées sans toucher au compte relié", async () => {
    const s = await setup(), a = await s.link();
    await admin("PATCH", `cles/${s.keyId}`, { adresse_coupee: true });
    expect((await rpc(s.key, "tools/list")).status).toBe(404);
    expect((await mcp(a.access_token)).status).toBe(200);
    expect(await call(MASTER, "list_groups")).toMatch(/Perso/);
    await admin("PATCH", "cle-maitresse", { active: false });
    expect((await rpc(MASTER, "tools/list")).status).toBe(404);
    expect((await admin("GET", "cles")).cle_maitresse_active).toBe(false);
    await admin("PATCH", "cle-maitresse", { active: true });
    await admin("PATCH", `cles/${s.keyId}`, { adresse_coupee: false });
    expect((await rpc(s.key, "tools/list")).result).toBeTruthy();
    expect((await rpc(MASTER, "tools/list")).result).toBeTruthy();
  });

  it("quota atteint : pas de jeton", async () => {
    await usage({ d1_writes_day: 1e12 });
    expect([400, 503]).toContain((await SELF.fetch(O + "/oauth/token", { method: "POST", body: "grant_type=x" })).status);
  });
});

describe("verrou de /admin", () => {
  const cookieFrom = (r) => r.headers.get("Set-Cookie").split(";")[0];
  const unlock = async (dev, o) => gate("/admin/entree/ouvrir", await dev.get((await (await gate("/admin/entree/defi", {})).json()).defi), o);

  it("ouvert tant qu'aucun appareil n'existe, puis fermé sans session", async () => {
    expect(await gate("/admin")).toBeNull();
    const dev = await fakeDevice();
    await enroll(dev);
    const page = await gate("/admin");
    expect(await page.text()).toContain("Memory est verrouillé");
    for (const p of ["/admin/api/souvenirs", "/admin/fichiers/x", "/admin/sauvegardes/x", "/admin/google/connect"]) expect((await gate(p)).status).toBe(401);
    expect((await gate("/admin", null, { cookie: "__Host-memoire=" + "a".repeat(43) })).status).toBe(200); // page de verrou
    expect((await gate("/admin/api/x", null, { cookie: "__Host-memoire=" + "a".repeat(43) })).status).toBe(401);
  });

  it("s'ouvre avec l'empreinte pour 12 h ; appareil retiré ou sortie : refermé", async () => {
    const dev = await fakeDevice(), id = await enroll(dev), r = await unlock(dev), set = r.headers.get("Set-Cookie"), cookie = cookieFrom(r);
    for (const x of ["__Host-memoire=", "Secure", "HttpOnly", "SameSite=Lax", "Path=/"]) expect(set).toContain(x);
    expect(await gate("/admin/api/x", null, { cookie })).toBeNull();
    expect((await gate("/admin/api/x", null, { cookie, at: Date.now() + SESSION_MS + 1000 })).status).toBe(401);
    const c2 = cookieFrom(await unlock(dev));
    await gate("/admin/entree/sortir", {}, { cookie: c2 });
    expect((await gate("/admin/api/x", null, { cookie: c2 })).status).toBe(401);
    await admin("DELETE", `empreintes/${id}`);
    await enroll(await fakeDevice());
    expect((await gate("/admin/api/x", null, { cookie })).status).toBe(401);
  });

  it("un défi pour un envoi ou une connexion n'ouvre pas /admin", async () => {
    const s = await setup(), { defi } = await (await go("/admin/connexion/defi", { cle: s.keyId })).json();
    expect((await gate("/admin/entree/ouvrir", await s.dev.get(defi))).status).toBe(403);
  });

  it("nouvel appareil : code à usage unique, 5 essais, 10 minutes", async () => {
    await enroll(await fakeDevice());
    const add = async (code, o) => { const d = await fakeDevice(); return gate("/admin/entree/ajouter", { code, ...(await d.create((await (await gate("/admin/entree/defi-ajout", {})).json()).defi, "Mac")) }, o); };
    expect((await add("12345678")).status).toBe(403);
    let { code } = await admin("POST", "empreintes/code", {});
    expect(code).toMatch(/^\d{8}$/);
    const ok = await add(code.slice(0, 4) + " " + code.slice(4));
    expect(await gate("/admin/api/x", null, { cookie: cookieFrom(ok) })).toBeNull();
    expect((await add(code)).status).toBe(403);
    ({ code } = await admin("POST", "empreintes/code", {}));
    for (let i = 0; i < 5; i++) expect((await add("x" + i)).status).toBe(403);
    expect((await add(code)).status).toBe(403);
    ({ code } = await admin("POST", "empreintes/code", {}));
    expect((await add(code, { at: Date.now() + 11 * 60_000 })).status).toBe(403);
  });

  it("secours : ADMIN_SANS_EMPREINTE", async () => {
    await enroll(await fakeDevice());
    const url = new URL(O + "/admin");
    expect(await lock(new Request(url), env.DB, { ...env, ADMIN_SANS_EMPREINTE: "true" }, url, ["admin"], MAIL)).toBeNull();
  });
});
