import { beforeEach, describe, expect, it } from "vitest";
import { env, schema } from "./helpers.js";
import { e164, identityKey, normName } from "../src/comm/identity.js";
import { ingest, validateMessage } from "../src/comm/store.js";

beforeEach(schema);
const q = (sql, ...p) => env.DB.prepare(sql).bind(...p).all().then((r) => r.results);

describe("identités", () => {
  it("numéros E.164 (France par défaut), clés WhatsApp, téléphone et mail", () => {
    expect(e164("06 12 34 56 78")).toBe("+33612345678");
    expect(e164("0033 6 12 34 56 78")).toBe("+33612345678");
    expect(e164("+33 (0)6")).toBeNull();
    expect(e164("NETFLIX")).toBeNull();
    expect(identityKey("whatsapp", "33612345678@s.whatsapp.net")).toBe("+33612345678");
    expect(identityKey("whatsapp", "123456789012@lid")).toBeNull();
    expect(identityKey("tel", "+33612345678")).toBe("+33612345678");
    expect(identityKey("gmail", "Paul@Exemple.FR")).toBe("paul@exemple.fr");
    expect(identityKey("notification", "com.linkedin")).toBeNull();
    expect(normName("Élodie  MARTIN")).toBe(normName("martin elodie"));
  });

  it("même numéro sur WhatsApp et par SMS dans un même lot : une seule fiche", async () => {
    const t = new Date(Date.now() - 3600_000).toISOString();
    await ingest(env.DB, [
      validateMessage({ channel: "sms", source_id: "s", from_me: false, sent_at: t, text: "a", chat: { source_id: "+33612345678", kind: "prive" }, author: { address: "+33612345678" } }).msg,
      validateMessage({ channel: "whatsapp", source_id: "w", from_me: false, sent_at: t, text: "b", chat: { source_id: "33612345678@s.whatsapp.net", name: "Paul", kind: "prive" }, author: { address: "33612345678@s.whatsapp.net", name: "Paul" } }).msg,
    ]);
    expect(await q("SELECT name FROM comm_contacts")).toEqual([{ name: "Paul" }]);
    expect((await q("SELECT DISTINCT contact_id FROM comm_messages")).length).toBe(1);
  });
});
