// ------------------------------------------------------------------ page « Appels » de /admin (src/calls/)
// Même principe que comm-page.js : code client sérialisé, qui utilise les fonctions globales de la page. Pas de « ${ » dedans.
export const CALLS_NAV = `<button type="button" id="nappels" data-v="appels"><svg viewBox="0 0 24 24"><path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/></svg>Appels</button>`;

/* eslint-disable no-undef */
function callsClient() {
  const TYPES = [["alerte", "Alerte d'un canal"], ["sans_reponse", "Message sans réponse"], ["message", "Message reçu"], ["tache_retard", "Tâche en retard"]];
  const KINDS = [["horaire", "Horaire"], ["agenda", "Rendez-vous de l'agenda"]];
  const ETAT = { attente: "En attente", differe: "Différé (silence)", sonne: "Sonne", decroche: "Décroché", manque: "Manqué", refuse: "Refusé", clos: "Clos" };
  const JOURS = ["lun", "mar", "mer", "jeu", "ven", "sam", "dim"];
  const when = (s) => (s ? new Date(s).toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
  const sel = (name, list, cur) => '<select name="' + name + '">' + list.map((x) => '<option value="' + esc(x[0]) + '"' + (x[0] === cur ? " selected" : "") + ">" + esc(x[1]) + "</option>").join("") + "</select>";
  const inp = (name, value, more) => '<input name="' + name + '" value="' + esc(value == null ? "" : String(value)) + '" ' + (more || "") + ">";
  const fld = (label, html, only) => "<div" + (only ? ' data-only="' + only + '"' : "") + "><label>" + label + "</label>" + html + "</div>";
  const chk = (name, label, on) => '<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="' + name + '"' + (on ? " checked" : "") + ' style="width:auto">' + label + "</label>";
  const box = (kind, x, inner) => '<details class="ap" style="border-top:1px solid var(--bd);padding:8px 0"><summary>' + (x.id ? esc(x.resume) : "Ajouter") + '</summary><form data-k="' + kind + '" data-id="' + (x.id || "") + '">' + inner +
    '<div class="acts"><button class="p">' + (x.id ? "Enregistrer" : "Ajouter") + "</button>" + (x.id ? '<button type="button" class="d" data-del>Supprimer</button>' : "") + "</div></form></details>";
  const rule = (x, niv) => box("appels-regles", x, '<div class="row">' + fld("Type", sel("type", TYPES, x.type)) + fld("Nom (facultatif)", inp("nom", x.name)) + "</div>" +
    '<div class="row">' + fld("Personne, groupe ou sujet (virgule = ou)", inp("cible", x.target)) + fld("Mots cherchés (virgule = ou)", inp("mots", x.words)) + "</div>" +
    '<div class="row">' + fld("Délai en minutes", inp("delai_min", x.delay_min || 0, 'type="number" min="0" max="10080"')) + fld("Criticité", sel("criticite", [["", "La plus critique"]].concat(niv.map((n) => [n, n])), x.level || ""), "tache_retard") + "</div>" +
    '<div data-only="alerte">' + chk("urgentes", "Seulement les alertes urgentes (action attendue sous 24 h)", x.urgent) + "</div>" + chk("outrepasse", "Sonner même pendant une plage silencieuse", x.override) + chk("active", "Active", x.id ? x.active : 1));
  const quiet = (x) => box("appels-plages", x, '<div class="row">' + fld("Type", sel("type", KINDS, x.kind)) + fld("Nom (facultatif)", inp("nom", x.name)) + "</div>" +
    '<div class="row">' + fld("Début", inp("debut", x.from_time, 'type="time"'), "horaire") + fld("Fin", inp("fin", x.to_time, 'type="time"'), "horaire") + fld("Mots du titre", inp("mots", x.words), "agenda") + fld("Durée en minutes", inp("duree_min", x.duration_min || 120, 'type="number" min="5" max="1440"'), "agenda") + "</div>" +
    '<div style="display:flex;flex-wrap:wrap;gap:4px 14px;margin:8px 0">' + JOURS.map((j, i) => '<label style="display:flex;gap:5px;align-items:center"><input type="checkbox" name="jour" value="' + (i + 1) + '" style="width:auto"' + ((x.days || "1234567").includes(String(i + 1)) ? " checked" : "") + ">" + j + "</label>").join("") + "</div>" +
    chk("active", "Active", x.id ? x.active : 1));
  const log = (c) => '<div style="border-top:1px solid var(--bd);padding:8px 0"><b>' + esc(c.reason) + '</b><div class="meta">' + esc(when(c.rang_at || c.created_at)) + " · " + ETAT[c.status] + (c.rang_at && !c.delivered ? " · non transmis au téléphone" : "") + (c.lost ? " · téléphone injoignable : " + c.lost + " essai(s) perdu(s)" : "") + (c.closed_reason ? " · " + esc(c.closed_reason) : "") + (c.next_at ? " · prochain essai " + esc(when(c.next_at)) : "") + " · " + esc(c.rule_name) + "</div>" +
    (c.status === "sonne" ? '<div class="acts"><button type="button" data-etat="decroche" data-c="' + c.id + '">Simuler : décrocher</button><button type="button" data-etat="refuse" data-c="' + c.id + '">Simuler : refuser</button></div>' : "") + "</div>";

  async function appelsPage() {
    setRoute("appels"); state.cur = null; renderList();
    const j = await api("GET", "appels");
    $("#main").innerHTML = '<section class="card"><h2>Appels de Claude</h2><p class="meta">Vérifié chaque minute. Tant que l\'appli du téléphone n\'est pas reliée, rien ne sonne : les appels sont seulement notés dans le journal.' + (j.silence ? " Silence en cours : " + esc(j.silence) + "." : "") + '</p><div class="acts"><button type="button" id="aptest">Appel de test</button><button type="button" id="apmaj">Actualiser</button></div></section>' +
      '<section class="card"><h2>Règles d\'appel</h2><p class="meta">Une règle ne vaut que pour ce qui arrive après sa création.</p>' + j.regles.map((r) => rule(r, j.niveaux)).join("") + rule({}, j.niveaux) + "</section>" +
      '<section class="card"><h2>Plages silencieuses</h2><p class="meta">L\'appel est différé à la fin de la plage, sauf pour les règles qui sonnent même en silence.</p>' + j.plages.map(quiet).join("") + quiet({}) + "</section>" +
      '<section class="card"><h2>Journal</h2>' + (j.journal.map(log).join("") || '<p class="empty">Aucun appel.</p>') + "</section>";
    $("#aptest").onclick = async () => { await api("POST", "appels-test"); toast("Appel de test : il part dans la minute"); appelsPage(); };
    $("#apmaj").onclick = appelsPage;
    $$("[data-etat]").forEach((b) => b.onclick = async () => { await api("POST", "appels-etat/" + b.dataset.c, { etat: b.dataset.etat }); appelsPage(); });
    $$("#main form[data-k]").forEach((f) => {
      const show = () => $$("[data-only]", f).forEach((d) => { d.hidden = d.dataset.only !== f.type.value; });
      f.type.onchange = show; show();
      f.onsubmit = async (e) => {
        e.preventDefault();
        const b = {};
        $$("[name]", f).forEach((i) => { if (i.name !== "jour") b[i.name] = i.type === "checkbox" ? i.checked : i.value; });
        if (f.dataset.k === "appels-regles") { if (b.type !== "tache_retard") b.criticite = ""; if (b.type !== "alerte") b.urgentes = false; }
        if (f.dataset.k === "appels-plages") {
          b.jours = $$("[name=jour]:checked", f).map((i) => i.value).join(",");
          if (!b.jours) { toast("Choisis au moins un jour", true); return; }
        }
        await api(f.dataset.id ? "PATCH" : "POST", f.dataset.k + (f.dataset.id ? "/" + f.dataset.id : ""), b);
        toast("Enregistré"); appelsPage();
      };
      const del = $("[data-del]", f);
      if (del) del.onclick = async () => { if (!confirm("Supprimer ?")) return; await api("DELETE", f.dataset.k + "/" + f.dataset.id); toast("Supprimé"); appelsPage(); };
    });
  }
  window.appelsPage = appelsPage;
}
/* eslint-enable no-undef */

// Substitut local de __name : voir comm-page.js.
export const CALLS_SCRIPT = `(()=>{const __name=(f)=>f;(${callsClient.toString()})();})();`;
