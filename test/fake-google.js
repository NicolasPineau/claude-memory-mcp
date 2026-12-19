import { CONTACTS_SCOPE, GMAIL_SCOPE } from "../src/comm/gmail.js";

// Faux Google : OAuth, profil Gmail, API People (carnet en mémoire, jeton de synchro, etag).
export function fakeGoogle({ scope = `${GMAIL_SCOPE} ${CONTACTS_SCOPE}` } = {}) {
  const g = { people: new Map(), calls: [], seq: 0, version: 0, deletedSince: [], disabled: false, expired: false };
  g.person = (id, name, phones = [], emails = []) => {
    g.version++;
    g.people.set(`people/${id}`, { resourceName: `people/${id}`, etag: "e" + g.version, names: name ? [{ displayName: name, metadata: { primary: true } }] : [], phoneNumbers: phones.map((value) => ({ value })), emailAddresses: emails.map((value) => ({ value })), v: g.version });
  };
  g.fetch = async (url, init = {}) => {
    const u = new URL(url), method = init.method || "GET";
    g.calls.push(`${method} ${u.pathname}${u.search}`);
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.hostname === "oauth2.googleapis.com") return json({ access_token: "acc", refresh_token: "ref", scope });
    if (u.hostname === "gmail.googleapis.com") return json({ emailAddress: "moi@exemple.fr", historyId: "1" });
    if (g.disabled) return json({ error: { message: "People API has not been used in project 123 before or it is disabled." } }, 403);
    const p = u.pathname.replace("/v1/", "");
    if (p === "people/me/connections") {
      const token = u.searchParams.get("syncToken");
      if (token && g.expired) return json({ error: { message: "Sync token is expired." } }, 410);
      const since = token ? Number(token.slice(1)) : 0;
      const list = [...g.people.values()].filter((x) => x.v > since);
      if (token) for (const d of g.deletedSince.filter((d) => d.v > since)) list.push({ resourceName: d.r, metadata: { deleted: true } });
      return json({ connections: list, nextSyncToken: "s" + g.version });
    }
    if (p === "people:createContact") {
      const b = JSON.parse(init.body);
      const id = "new" + ++g.seq;
      g.person(id, b.names[0]?.unstructuredName, b.phoneNumbers.map((x) => x.value), b.emailAddresses.map((x) => x.value));
      return json(g.people.get(`people/${id}`));
    }
    const m = /^(people\/[^:]+)(?::(\w+))?$/.exec(p);
    if (m && g.people.has(m[1])) {
      const cur = g.people.get(m[1]);
      if (!m[2]) return json(cur);
      if (m[2] === "deleteContact") { g.people.delete(m[1]); g.version++; g.deletedSince.push({ r: m[1], v: g.version }); return json({}); }
      if (m[2] === "updateContact") {
        const b = JSON.parse(init.body);
        if (b.etag !== cur.etag) return json({ error: { message: "Request person.etag is different than the current person.etag. FAILED_PRECONDITION" } }, 400);
        g.version++;
        Object.assign(cur, { etag: "e" + g.version, v: g.version, ...(b.phoneNumbers ? { phoneNumbers: b.phoneNumbers } : {}), ...(b.emailAddresses ? { emailAddresses: b.emailAddresses } : {}), ...(b.names ? { names: [{ displayName: b.names[0].unstructuredName }] } : {}) });
        return json(cur);
      }
    }
    return json({ error: { message: "introuvable" } }, 404);
  };
  return g;
}

