import { bytesToB64, now, randomToken, timingSafeEqual } from "../util.js";
import { KEY_COLUMNS, keyAuth, sha256hex } from "./keys.js";

// ------------------------------------------------------------------ connexion des comptes Claude (OAuth 2.1, spec MCP 2025-11-25)
// Adresse du connecteur : https://<worker>/mcp, sans secret. Claude renvoie l'utilisateur sur /admin/connexion (Cloudflare
// Access, puis empreinte : src/admin/connect.js), qui choisit une clé d'accès : le compte connecté a exactement ses droits.
// - client public unique : seules les adresses de retour de Claude sont acceptées, l'enregistrement ne stocke donc rien ;
// - code à usage unique (2 min, PKCE S256) ; jeton d'accès d'une heure, dont seul le hash est gardé ;
// - jeton de renouvellement remplacé à chaque usage : un ancien jeton présenté de nouveau coupe la connexion ;
// - au bout de 30 jours, il faut se reconnecter avec son empreinte.
export const CLIENT_ID = "claude";
export const REDIRECTS = ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"];
export const CODE_MS = 2 * 60_000;
export const ACCESS_MS = 3600_000;
export const GRANT_MS = 30 * 86400_000;
export const GRACE_MS = 60_000; // deux renouvellements simultanés : le second reçoit le même jeton
const MAX_BODY = 8000;

const json = (body, status = 200, headers = {}) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
const fail = (error, error_description, status = 400) => json({ error, error_description }, status);
const b64url = (bytes) => bytesToB64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const resourceOf = (origin) => `${origin}/mcp`;

export function metadata(parts, origin) {
  if (parts[0] !== ".well-known") return null;
  if (parts[1] === "oauth-protected-resource" && (parts.length === 2 || (parts.length === 3 && parts[2] === "mcp")))
    return json({ resource: resourceOf(origin), authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: ["memoire"] });
  if (parts[1] === "oauth-authorization-server" && parts.length === 2)
    return json({
      issuer: origin, authorization_endpoint: `${origin}/admin/connexion`, token_endpoint: `${origin}/oauth/token`, registration_endpoint: `${origin}/oauth/register`,
      response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"], scopes_supported: ["memoire"], authorization_response_iss_parameter_supported: true,
    });
  return null;
}

export const unauthorized = (origin) => json({ error: "invalid_token" }, 401, { "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="memoire"` });

export async function register(request) {
  let b;
  try { const t = await request.text(); if (t.length > MAX_BODY) throw 0; b = JSON.parse(t); } catch { return fail("invalid_client_metadata", "JSON invalide"); }
  const uris = b?.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || !uris.every((u) => REDIRECTS.includes(u))) return fail("invalid_redirect_uri", "Seul Claude peut se connecter à ce serveur.");
  return json({ client_id: CLIENT_ID, client_name: "Claude", redirect_uris: uris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }, 201);
}

// Demande de connexion. { fatal } : adresse de retour douteuse, ne jamais y renvoyer ; { error } : à renvoyer à Claude ; { req }.
export function checkAuthorize(q, origin) {
  const v = (k) => String(q[k] ?? "");
  if (v("client_id") !== CLIENT_ID || !REDIRECTS.includes(v("redirect_uri"))) return { fatal: "Cette demande de connexion ne vient pas de Claude." };
  const req = { redirect_uri: v("redirect_uri"), state: v("state").slice(0, 2000), code_challenge: v("code_challenge") };
  if (v("response_type") !== "code") return { req, error: "unsupported_response_type" };
  if (v("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(req.code_challenge)) return { req, error: "invalid_request" };
  if (q.resource && v("resource").replace(/\/$/, "") !== resourceOf(origin)) return { req, error: "invalid_target" };
  return { req };
}

export function backTo(req, origin, params) {
  const u = new URL(req.redirect_uri);
  for (const [k, v] of Object.entries({ ...params, ...(req.state ? { state: req.state } : {}), iss: origin })) u.searchParams.set(k, v);
  return u.href;
}

export async function issueCode(db, req, keyId, at = Date.now()) {
  const code = randomToken();
  await db.batch([
    db.prepare("DELETE FROM oauth_codes WHERE expires_at < ?").bind(at),
    db.prepare("INSERT INTO oauth_codes(code_hash, key_id, redirect_uri, code_challenge, expires_at) VALUES (?,?,?,?,?)").bind(await sha256hex(code), keyId, req.redirect_uri, req.code_challenge, at + CODE_MS),
  ]);
  return code;
}

// Jeton de renouvellement : <connexion>.<numéro>.<signature>, signé par un secret propre à la connexion (jamais MEMORY_SECRET,
// qui a pu circuler dans l'adresse du connecteur).
async function refreshToken(g, n) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(g.secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `${g.id}.${n}.${b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${g.id}.${n}`))))}`;
}

async function tokens(db, g, n, at) {
  const access = randomToken(), end = Math.min(at + ACCESS_MS, g.expires_at);
  await db.batch([
    db.prepare("DELETE FROM oauth_tokens WHERE expires_at < ?").bind(at),
    db.prepare("INSERT INTO oauth_tokens(token_hash, grant_id, expires_at) VALUES (?,?,?)").bind(await sha256hex(access), g.id, end),
  ]);
  return json({ access_token: access, token_type: "Bearer", expires_in: Math.floor((end - at) / 1000), refresh_token: await refreshToken(g, n), scope: "memoire" });
}

export async function revokeGrant(db, id) {
  const r = await db.batch([
    db.prepare("DELETE FROM oauth_tokens WHERE grant_id = ?").bind(id),
    db.prepare("UPDATE oauth_grants SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(now(), id),
  ]);
  return r[1].meta.changes > 0;
}

export async function token(request, db, { origin, at = Date.now() }) {
  let p;
  try { const t = await request.text(); if (t.length > MAX_BODY) throw 0; p = new URLSearchParams(t); } catch { return fail("invalid_request", "Requête invalide"); }
  if (p.has("client_id") && p.get("client_id") !== CLIENT_ID) return fail("invalid_client", "Client inconnu", 401);
  if (p.get("resource") && p.get("resource").replace(/\/$/, "") !== resourceOf(origin)) return fail("invalid_target", "Autre serveur");
  const bad = () => fail("invalid_grant", "Connexion expirée ou coupée : reconnecte-toi.");

  if (p.get("grant_type") === "authorization_code") {
    // Le code est consommé dès la première présentation, même fausse.
    const c = await db.prepare("DELETE FROM oauth_codes WHERE code_hash = ? RETURNING *").bind(await sha256hex(p.get("code") || "")).first();
    const verifier = p.get("code_verifier") || "";
    if (!c || c.expires_at < at || p.get("redirect_uri") !== c.redirect_uri || !/^[\w.~-]{43,128}$/.test(verifier)) return bad();
    const hash = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    if (!timingSafeEqual(hash, c.code_challenge)) return bad();
    if (!(await db.prepare("SELECT 1 FROM api_keys WHERE id = ? AND revoked_at IS NULL").bind(c.key_id).first())) return bad();
    const g = await db.prepare("INSERT INTO oauth_grants(key_id, secret, serial, created_at, rotated_at, expires_at) VALUES (?,?,1,?,?,?) RETURNING *").bind(c.key_id, randomToken(), now(), at, at + GRANT_MS).first();
    return tokens(db, g, 1, at);
  }

  if (p.get("grant_type") === "refresh_token") {
    const m = /^(\d{1,12})\.(\d{1,12})\.[\w-]{43}$/.exec(p.get("refresh_token") || "");
    const g = m && (await db.prepare("SELECT g.* FROM oauth_grants g JOIN api_keys k ON k.id = g.key_id WHERE g.id = ? AND g.revoked_at IS NULL AND k.revoked_at IS NULL").bind(Number(m[1])).first());
    if (!g || g.expires_at <= at || !timingSafeEqual(m[0], await refreshToken(g, Number(m[2])))) return bad();
    const n = Number(m[2]);
    const r = await db.prepare("UPDATE oauth_grants SET serial = serial + 1, rotated_at = ? WHERE id = ? AND serial = ?").bind(at, g.id, n).run();
    if (r.meta.changes) return tokens(db, g, n + 1, at);
    const cur = await db.prepare("SELECT serial, rotated_at FROM oauth_grants WHERE id = ?").bind(g.id).first();
    if (cur.serial === n + 1 && at - cur.rotated_at <= GRACE_MS) return tokens(db, g, cur.serial, at);
    // Vieux jeton rejoué : quelqu'un d'autre l'a peut-être copié. Toute la connexion est coupée.
    await revokeGrant(db, g.id);
    return bad();
  }
  return fail("unsupported_grant_type", "Type non pris en charge");
}

// Compte connecté : même forme que authenticate() (src/auth/keys.js), ou null.
export async function authenticateBearer(db, request, at = Date.now()) {
  const m = /^Bearer ([\w-]{43})$/i.exec(request.headers.get("Authorization") || "");
  if (!m) return null;
  const row = await db.prepare(`SELECT ${KEY_COLUMNS}, g.id AS grant_id, g.last_used_at AS grant_used FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id JOIN api_keys k ON k.id = g.key_id
    WHERE t.token_hash = ? AND t.expires_at > ? AND g.expires_at > ? AND g.revoked_at IS NULL AND k.revoked_at IS NULL`).bind(await sha256hex(m[1]), at, at).first();
  if (!row) return null;
  if (!row.grant_used || at - Date.parse(row.grant_used) > 3600_000) await db.prepare("UPDATE oauth_grants SET last_used_at = ? WHERE id = ?").bind(now(), row.grant_id).run();
  return keyAuth(db, row);
}

export const listGrants = async (db, at = Date.now()) => (await db.prepare(`SELECT g.id, k.name, g.created_at, g.last_used_at, g.expires_at FROM oauth_grants g JOIN api_keys k ON k.id = g.key_id
  WHERE g.revoked_at IS NULL AND k.revoked_at IS NULL AND g.expires_at > ? ORDER BY g.id`).bind(at).all()).results;
