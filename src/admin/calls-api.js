import { listCalls, setCallState, testCall } from "../calls/engine.js";
import { quietNow } from "../calls/store.js";
import { QUIET, RULES, quietLine, ruleLine } from "../mcp/tools/calls.js";
import { jsonOk } from "../util.js";

// ------------------------------------------------------------------ /admin/api/appels* : page « Appels »
// Appelé par adminApi ; les écritures sont déjà filtrées (origine, quota) par src/admin/index.js. Renvoie null si rien ne convient.
export async function callsApi(request, db, [res, id], fail) {
  const m = request.method;
  const body = async () => { try { return (await request.json()) || {}; } catch { return fail(400, "JSON invalide."); } };
  if (res === "appels" && !id && m === "GET") {
    const [regles, plages, journal, niveaux, silence] = [await RULES.list(db), await QUIET.list(db), await listCalls(db), (await db.prepare("SELECT name FROM task_levels ORDER BY position, id").all()).results, await quietNow(db)];
    return jsonOk({ regles: regles.map((r) => ({ ...r, resume: ruleLine(r) })), plages: plages.map((q) => ({ ...q, resume: quietLine(q) })), journal, niveaux: niveaux.map((l) => l.name), silence: silence?.name ?? null });
  }
  const kind = { "appels-regles": RULES, "appels-plages": QUIET }[res];
  if (kind) {
    const old = id ? await db.prepare(`SELECT * FROM ${kind.table} WHERE id = ?`).bind(Number(id)).first() : null;
    if (id && !old) fail(404, "Introuvable.");
    if (id && m === "DELETE") {
      if (kind.onOff) await kind.onOff(db, old.id);
      await db.prepare(`DELETE FROM ${kind.table} WHERE id = ?`).bind(old.id).run();
      return jsonOk({});
    }
    if ((!id && m === "POST") || (id && m === "PATCH")) {
      const f = await kind.fields(db, await body(), old);
      if (f.error) fail(400, f.error);
      const nid = await kind.save(db, f.values, old);
      if (old && kind.onOff && !f.values.active) await kind.onOff(db, nid);
      return jsonOk({ id: nid });
    }
  }
  if (res === "appels-test" && !id && m === "POST") return jsonOk({ id: await testCall(db) });
  if (res === "appels-etat" && id && m === "POST") {
    if (!(await setCallState(db, Number(id), String((await body()).etat)))) fail(409, "Cet appel ne sonne plus.");
    return jsonOk({});
  }
  return null;
}
