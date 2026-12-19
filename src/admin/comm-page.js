import { qrMatrix } from "./qr.js";

// ------------------------------------------------------------------ page « Canaux » de /admin (module Communications)
// Code client sérialisé (`.toString()`) dans la page : il utilise les fonctions globales de la page ($, $$, api, esc, toast,
// state, groupOpts, projOpts, renderList). Pas de barre oblique inverse ni de « ${ » dans ce code (il traverse un gabarit).
export const COMM_NAV = `<button type="button" id="ncanaux" data-v="canaux"><svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/></svg>Canaux</button>`;

/* eslint-disable no-undef */
function commClient(qrMatrix) {
  const CH = { tel: "Téléphone", whatsapp: "WhatsApp", gmail: "Gmail", outlook: "Outlook (notifications)", sms: "SMS", call: "Appels manqués", notification: "Notifications Android", telegram: "Telegram", signal: "Signal" };
  const ST = { connecte: "connecté", deconnecte: "déconnecté", expire: "session expirée", erreur: "erreur" };
  const PRI = ["critique", "important", "normal"];
  const cs = { chatsPage: 1, contactsPage: 1, alertes: "ouvertes", poll: null };
  const when = (s) => (s ? s.slice(0, 16).replace("T", " ") + " UTC" : "jamais");
  const qrSvg = (text) => {
    const m = qrMatrix(text), n = m.length + 8;
    let p = "";
    m.forEach((row, y) => row.forEach((on, x) => { if (on) p += "M" + (x + 4) + " " + (y + 4) + "h1v1h-1z"; }));
    return '<svg viewBox="0 0 ' + n + " " + n + '" width="240" height="240" style="background:#fff;border-radius:8px"><path d="' + p + '" fill="#000"/></svg>';
  };
  window.commQrSvg = qrSvg;
  const followForm = (x, kind) => '<form class="cf" data-kind="' + kind + '" data-id="' + x.id + '" hidden>' +
    (kind === "contacts" ? '<label>Nom</label><input name="nom" value="' + esc(x.name) + '">' : "") +
    '<label>Consigne (vide : tout surveiller)</label><textarea name="consigne" placeholder="ex. seulement les dates de réunion et ce qu\'on me demande">' + esc(x.instruction) + "</textarea>" +
    '<div class="row"><div><label>Priorité</label><select name="priorite">' + PRI.map((p) => '<option' + (p === x.priority ? " selected" : "") + ">" + p + "</option>").join("") + "</select></div>" +
    '<div><label>Projet lié</label><select name="projet_id">' + projOpts(x.project_id) + "</select></div>" +
    '<div><label>Groupe</label><select name="groupe_id">' + groupOpts(x.group_id) + "</select></div></div>" +
    '<div class="acts"><button class="p">Enregistrer</button></div></form>';
  const row = (x, kind, meta) => '<div class="crow" style="border-top:1px solid var(--bd);padding:8px 0">' +
    '<div style="display:flex;gap:10px;align-items:center"><input type="checkbox" style="width:auto" data-follow="' + kind + ":" + x.id + '"' + (x.followed ? " checked" : "") + ' title="Suivre">' +
    '<div style="flex:1;min-width:0"><b>' + esc(x.name || "(sans nom)") + '</b> <span class="meta">' + meta + "</span></div>" +
    (x.followed ? '<span class="badge">' + esc(x.priority) + "</span>" : "") +
    (kind === "contacts" ? '<button type="button" class="ib" data-merge="' + x.id + '" data-name="' + esc(x.name) + '" title="Fusionner avec un autre contact (même personne)">⇄</button>' : "") +
    '<button type="button" class="ib" data-edit="' + kind + ":" + x.id + '" title="Réglages">⚙</button></div>' + followForm(x, kind) + "</div>";

  // Coût et compteurs : budget API du mois, estimation de fin de mois, plafonds du jour (coupure dure), D1.
  function costHtml(j) {
    const b = j.budget, c = j.compteurs || {}, r = j.reglages;
    const pct = (v, max) => (max > 0 ? Math.min(100, Math.round((v / max) * 100)) : 0);
    const bar = (v, max) => '<div style="height:6px;border-radius:3px;background:var(--bd);margin:2px 0 8px"><div style="height:6px;border-radius:3px;width:' + pct(v, max) + '%;background:' + (v >= max ? "var(--ko)" : v >= 0.8 * max ? "#b26a00" : "var(--acc)") + '"></div></div>';
    const usd = (x) => x.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " $";
    const tok = (c.tokens_in || 0) + (c.tokens_out || 0), cmin = Math.round((c.container_seconds || 0) / 60);
    const d1 = j.d1 || {}, d1l = (k, label) => (d1[k] ? " · " + label + " " + Number(d1[k].valeur).toLocaleString("fr-FR") + " / " + Number(d1[k].limite).toLocaleString("fr-FR") : "");
    return '<div class="row"><div><b>API Claude ce mois-ci : ' + usd(b.spent) + " / " + usd(b.budget) + '</b><span class="meta"> · fin de mois estimée ' + usd(b.estimate) + "</span>" + bar(b.spent, b.budget) + "</div>" +
      "<div><b>Tokens aujourd'hui : " + tok.toLocaleString("fr-FR") + " / " + Number(r.comm_tokens_jour).toLocaleString("fr-FR") + "</b>" + bar(tok, Number(r.comm_tokens_jour)) + "</div>" +
      "<div><b>Container aujourd'hui : " + cmin + " / " + r.comm_container_min_jour + " min</b>" + bar(cmin, Number(r.comm_container_min_jour)) + "</div></div>" +
      '<p class="meta">Aujourd\'hui : ' + (c.messages || 0) + " message(s) stocké(s), " + (c.alerts || 0) + " alerte(s)" + d1l("d1_reads_day", "lignes D1 lues") + d1l("d1_writes_day", "écrites") + ". Au-delà d'un plafond, tout s'arrête jusqu'à minuit UTC (le budget, jusqu'au 1er du mois).</p>";
  }

  function gmailHtml(j) {
    const g = j.canaux.find((a) => a.channel === "gmail") || {};
    if (!j.gmail_configure) return '<section class="card"><h3>Gmail</h3><p class="meta">Non configuré : GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET (client OAuth de l\'agenda) sur le Worker.</p></section>';
    const on = g.status === "connecte" || g.status === "erreur";
    return '<section class="card"><h3>Gmail</h3><p class="meta">' + (on ? "Connecté (lecture seule). Seuls les mails des expéditeurs suivis sont gardés ; promotions, réseaux sociaux et newsletters sont écartés." : g.status === "expire" ? "Autorisation expirée : reconnecte." : "Non connecté.") + "</p>" +
      '<div class="acts">' + (on ? '<button type="button" data-a="gmsync">Synchroniser maintenant</button><button type="button" class="d" data-a="gmoff">Déconnecter</button>' : '<a href="/admin/gmail/connect"><button type="button" class="p">Connecter Gmail</button></a>') + "</div></section>";
  }

  async function canauxPage() {
    state.cur = null; renderList();
    const j = await api("GET", "comm");
    const c = j.compteurs || {}, r = j.reglages;
    const wa = j.whatsapp || {};
    const chan = (a) => '<tr><td>' + esc(CH[a.channel] || a.channel) + "</td><td>" + esc(ST[a.status] || a.status) + (a.fail_count ? " · " + a.fail_count + " échec(s)" : "") + "</td><td>" + esc(when(a.last_sync)) + "</td><td>" + a.n_suivies + " / " + a.n_conversations + "</td><td>" + a.n_messages + "</td>" +
      '<td><select data-cgroup="' + a.channel + '">' + groupOpts(a.group_id, "— par défaut —") + "</select></td></tr>" +
      (a.last_error ? '<tr><td></td><td colspan="5" style="color:var(--ko)">' + esc(a.last_error) + "</td></tr>" : "");
    $("#main").innerHTML = (r.comm_api_suspendue === "1" ? '<section class="card" style="border-color:var(--ko)"><b>Analyse suspendue</b> : l\'API Claude a refusé la clé (401/403). Vérifie le secret ANTHROPIC_API_KEY, puis <button type="button" data-a="apion">Réactiver</button></section>' : "") +
      '<section class="card"><h2>Canaux</h2>' + costHtml(j) + '<p class="meta">' + j.alertes_ouvertes + " alerte(s) ouverte(s), " + j.contacts_suivis + " contact(s) suivi(s).</p>" +
      '<table style="width:100%;font-size:.9rem"><tr class="meta"><td>Canal</td><td>État</td><td>Dernière synchro</td><td>Suivies</td><td>Messages</td><td>Groupe des découvertes</td></tr>' + j.canaux.map(chan).join("") + "</table>" +
      '<h3>WhatsApp</h3><p class="meta">' + (wa.linked ? "Lié." : "Non lié.") + (wa.pending ? " Un lot attend d'être stocké." : "") + (wa.erreur ? " " + esc(wa.erreur) : "") + "</p>" +
      '<div class="acts"><button type="button" class="p" data-a="walink">' + (wa.linked ? "Relier" : "Lier") + ' (QR code)</button><button type="button" data-a="wasync">Synchroniser maintenant</button>' + (wa.linked ? '<button type="button" class="d" data-a="waunlink">Délier</button>' : "") + "</div><div id=\"waqr\"></div></section>" +
      gmailHtml(j) +
      '<section class="card"><div class="tb"><h3>Conversations</h3><span class="sp"></span><input id="cq" type="search" placeholder="Rechercher…"><select id="ccanal"><option value="">Tous canaux</option>' + Object.keys(CH).filter((k) => k !== "tel").map((k) => '<option value="' + k + '">' + CH[k] + "</option>").join("") + '</select><select id="csuivi"><option value="">Toutes</option><option value="1">Suivies</option><option value="0">Non suivies</option></select></div><div id="clist"></div></section>' +
      '<section class="card"><div class="tb"><h3>Contacts</h3><span class="sp"></span><input id="kq" type="search" placeholder="Nom, numéro, adresse…"><select id="ksuivi"><option value="">Tous</option><option value="1">Suivis</option><option value="0">Non suivis</option></select></div><p class="meta">Une personne suivie l\'est partout : ses messages privés et ses messages dans tous les groupes.</p><div id="klist"></div></section>' +
      '<section class="card"><h3>Appareils (appli Android)</h3><p class="meta">SMS, appels manqués et notifications (dont Outlook) envoyés par le téléphone. Installation : dossier android/ du dépôt.</p><div id="dlist"></div><form id="df" class="row"><div><label>Nouvel appareil</label><input name="nom" placeholder="ex. Téléphone de Nicolas" required></div><div style="align-self:end"><button class="p">Créer une clé</button></div></form><div id="dnew"></div></section>' +
      '<section class="card"><div class="tb"><h3>Alertes</h3><span class="sp"></span><select id="astat"><option value="ouvertes">Ouvertes</option><option value="traitees">Traitées</option><option value="toutes">Toutes</option></select></div><div id="alist"></div></section>' +
      '<section class="card"><h2>Réglages du module</h2><form id="crf"><div class="row">' +
      [["comm_freq_critique", "Analyse Critique (min)", "number"], ["comm_freq_important", "Analyse Important (min)", "number"], ["comm_heure_normal", "Analyse Normal (heure de Paris)", "time"]].map(fld).join("") + '</div><div class="row">' +
      [["comm_alerte_debut", "Alertes Important/Normal : début", "time"], ["comm_alerte_fin", "fin", "time"], ["comm_delai_reponse_h", "Réponse en attente après (h)", "number"], ["comm_retention_jours", "Rétention des messages (jours)", "number"]].map(fld).join("") + '</div><div class="row">' +
      [["comm_modele", "Modèle d'analyse", "text"], ["comm_tokens_jour", "Plafond de tokens par jour", "number"], ["comm_container_min_jour", "Plafond de minutes de container par jour", "number"]].map(fld).join("") + '</div><div class="row">' +
      [["comm_budget_usd", "Budget API par mois ($)", "text"], ["comm_prix_entree", "Tarif entrée ($/M)", "text"], ["comm_prix_sortie", "Tarif sortie ($/M)", "text"], ["comm_prix_cache_lecture", "Lecture de cache ($/M)", "text"], ["comm_prix_cache_ecriture", "Écriture de cache ($/M)", "text"]].map(fld).join("") + "</div>" +
      '<label>Profil (qui est Nicolas, son rôle : donné à l\'IA)</label><textarea name="comm_profil">' + esc(r.comm_profil) + "</textarea>" +
      '<label style="display:flex;gap:8px;align-items:center;color:var(--txt)"><input type="checkbox" name="comm_outlook_apercu" style="width:auto"' + (r.comm_outlook_apercu === "1" ? " checked" : "") + "> Envoyer aussi l'aperçu des notifications Outlook à l'analyse (sinon expéditeur et objet seuls)</label>" +
      '<div class="acts"><button class="p">Enregistrer</button></div></form></section>';
    function fld([k, label, type]) { return '<div><label>' + label + '</label><input name="' + k + '" type="' + type + '" value="' + esc(r[k]) + '"></div>'; }
    $("#crf").onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target, o = {};
      Object.keys(r).forEach((k) => { if (f[k]) o[k] = f[k].type === "checkbox" ? f[k].checked : f[k].value; });
      await api("PUT", "comm-reglages", o); toast("Réglages enregistrés");
    };
    $$("[data-cgroup]").forEach((s) => s.onchange = async () => { await api("PUT", "comm-canaux/" + s.dataset.cgroup, { groupe_id: s.value ? Number(s.value) : null }); toast("Enregistré"); });
    $('[data-a="walink"]').onclick = waLink;
    const on = $('[data-a="apion"]');
    if (on) on.onclick = async () => { await api("PUT", "comm-reglages", { comm_api_suspendue: false }); toast("Analyse réactivée"); canauxPage(); };
    $('[data-a="wasync"]').onclick = async () => { toast("Synchro en cours (jusqu'à 2 min)…"); const x = await api("POST", "comm-synchro/whatsapp"); toast("WhatsApp : " + x.accepted + " nouveau(x) message(s), " + x.ignored + " hors suivi"); canauxPage(); };
    const gs = $('[data-a="gmsync"]'), go = $('[data-a="gmoff"]');
    if (gs) gs.onclick = async () => { toast("Synchro Gmail…"); const x = await api("POST", "comm-synchro/gmail"); toast("Gmail : " + x.accepted + " nouveau(x) mail(s) gardé(s), " + x.ignored + " hors suivi"); canauxPage(); };
    if (go) go.onclick = async () => { if (!confirm("Déconnecter Gmail ? Le jeton est oublié ; les mails déjà gardés restent.")) return; await api("DELETE", "comm-lien/gmail"); toast("Gmail déconnecté"); canauxPage(); };
    const un = $('[data-a="waunlink"]');
    if (un) un.onclick = async () => { if (!confirm("Délier WhatsApp ? La session est oubliée ; il faudra scanner un nouveau QR code.")) return; await api("DELETE", "comm-lien/whatsapp"); toast("Délié"); canauxPage(); };
    const deb = (fn) => { let h; return () => { clearTimeout(h); h = setTimeout(fn, 250); }; };
    $("#cq").oninput = deb(() => { cs.chatsPage = 1; loadChats(); });
    $("#ccanal").onchange = $("#csuivi").onchange = () => { cs.chatsPage = 1; loadChats(); };
    $("#kq").oninput = deb(() => { cs.contactsPage = 1; loadContacts(); });
    $("#ksuivi").onchange = () => { cs.contactsPage = 1; loadContacts(); };
    $("#astat").onchange = () => { cs.alertes = $("#astat").value; loadAlertes(); };
    $("#df").onsubmit = async (e) => {
      e.preventDefault();
      const x = await api("POST", "comm-appareils", { nom: e.target.nom.value });
      e.target.reset();
      $("#dnew").innerHTML = '<p><b>Clé créée, affichée une seule fois.</b> Dans l\'appli : « Scanner le QR code », ou saisir l\'adresse ' + esc(x.url) + " et la clé :</p><input readonly value=\"" + esc(x.cle) + '" onclick="this.select()">' + qrSvg(x.qr);
      loadDevices();
    };
    loadChats(); loadContacts(); loadAlertes(); loadDevices();
  }

  const pager = (j, key, fn) => j.total > j.par_page ? '<div class="acts"><button type="button" data-pg="-1"' + (j.page <= 1 ? " disabled" : "") + '>‹</button><span class="meta">page ' + j.page + " / " + Math.ceil(j.total / j.par_page) + '</span><button type="button" data-pg="1"' + (j.page * j.par_page >= j.total ? " disabled" : "") + ">›</button></div>" : "";
  function wire(el, reload) {
    $$("[data-follow]", el).forEach((cb) => cb.onchange = async () => {
      const [kind, id] = cb.dataset.follow.split(":");
      await api("PUT", (kind === "contacts" ? "comm-contacts/" : "comm-chats/") + id, { suivi: cb.checked });
      toast(cb.checked ? "Suivi" : "N'est plus suivi"); reload();
    });
    $$("[data-edit]", el).forEach((b) => b.onclick = () => { const f = b.closest(".crow").querySelector("form"); f.hidden = !f.hidden; });
    // Fusion : premier clic = contact à garder, second clic = contact à absorber.
    $$("[data-merge]", el).forEach((b) => b.onclick = async () => {
      if (!cs.merge) { cs.merge = { id: b.dataset.merge, name: b.dataset.name }; toast("Garder « " + cs.merge.name + " » : clique ⇄ sur le contact à absorber"); return; }
      const keep = cs.merge; cs.merge = null;
      if (keep.id === b.dataset.merge) return;
      if (!confirm("Fusionner : garder « " + keep.name + " » et lui rattacher les identités et messages de « " + b.dataset.name + " » ?")) return;
      await api("POST", "comm-fusion", { garder: Number(keep.id), absorber: Number(b.dataset.merge) }); toast("Contacts fusionnés"); reload();
    });
    $$("form.cf", el).forEach((f) => f.onsubmit = async (e) => {
      e.preventDefault();
      const o = { consigne: f.consigne.value, priorite: f.priorite.value, projet_id: f.projet_id.value ? Number(f.projet_id.value) : null, groupe_id: f.groupe_id.value ? Number(f.groupe_id.value) : null };
      if (f.nom) o.nom = f.nom.value;
      await api("PUT", (f.dataset.kind === "contacts" ? "comm-contacts/" : "comm-chats/") + f.dataset.id, o);
      toast("Enregistré"); reload();
    });
  }
  async function loadChats() {
    const p = new URLSearchParams({ page: cs.chatsPage, q: $("#cq").value, canal: $("#ccanal").value, suivi: $("#csuivi").value });
    const j = await api("GET", "comm-chats?" + p), el = $("#clist");
    el.innerHTML = (j.chats.map((x) => row(x, "chats", esc(CH[x.channel] || x.channel) + " · " + esc(x.kind) + (x.members ? " · " + x.members + " membres" : "") + " · " + (x.last_message_at ? esc(x.last_message_at.slice(0, 10)) : "—") + (x.n_messages ? " · " + x.n_messages + " msg" : ""))).join("") || '<p class="empty">Aucune conversation découverte pour l\'instant.</p>') + pager(j);
    $$("[data-pg]", el).forEach((b) => b.onclick = () => { cs.chatsPage += Number(b.dataset.pg); loadChats(); });
    wire(el, loadChats);
  }
  async function loadContacts() {
    const p = new URLSearchParams({ page: cs.contactsPage, q: $("#kq").value, suivi: $("#ksuivi").value });
    const j = await api("GET", "comm-contacts?" + p), el = $("#klist");
    el.innerHTML = (j.contacts.map((x) => row(x, "contacts", (x.identites || []).map((i) => esc((CH[i.channel] || i.channel) + " " + i.address)).join(", ") + (x.dernier_message ? " · " + esc(x.dernier_message.slice(0, 10)) : ""))).join("") || '<p class="empty">Aucun contact.</p>') + pager(j);
    $$("[data-pg]", el).forEach((b) => b.onclick = () => { cs.contactsPage += Number(b.dataset.pg); loadContacts(); });
    wire(el, loadContacts);
  }
  async function loadAlertes() {
    const j = await api("GET", "comm-alertes?statut=" + cs.alertes), el = $("#alist");
    el.innerHTML = j.alertes.map((a) => '<div style="border-top:1px solid var(--bd);padding:8px 0"><div style="display:flex;gap:8px;align-items:center"><span class="badge">' + esc(a.level === "alerte" ? a.priority : a.level === "a_ranger" ? (a.memory_id ? "rangé" : "non rangé") : "échec") + "</span><b style=\"flex:1\">" + esc((CH[a.channel] || "") + " · " + (a.conversation || "")) + '</b><span class="meta">' + esc(a.created_at.slice(0, 16).replace("T", " ")) + "</span>" +
      (a.handled_at ? "" : '<button type="button" data-done="' + a.id + '">Traité</button>') + "</div><div>" + esc(a.summary) + '</div><div class="meta">' + esc(a.reason) + (a.event_date ? " · proposition : " + esc(a.event_title || "") + " le " + esc(a.event_date) + (a.event_time ? " " + esc(a.event_time) : "") : "") + (a.projet ? " · projet " + esc(a.projet) : "") + "</div>" +
      (a.message ? '<div class="meta" style="white-space:pre-wrap">« ' + esc(a.auteur || "") + " : " + esc(a.message) + " »</div>" : "") + "</div>").join("") || '<p class="empty">Aucune alerte.</p>';
    $$("[data-done]", el).forEach((b) => b.onclick = async () => { await api("PUT", "comm-alertes/" + b.dataset.done, { traitee: true }); toast("Traitée"); loadAlertes(); });
  }
  async function loadDevices() {
    const j = await api("GET", "comm-appareils"), el = $("#dlist");
    el.innerHTML = j.appareils.map((d) => '<div style="display:flex;gap:8px;align-items:center;border-top:1px solid var(--bd);padding:6px 0"><span style="flex:1">' + (d.muet ? "🔴 " : d.revoked_at ? "" : "🟢 ") + esc(d.name) + '</span><span class="meta">' + (d.revoked_at ? "révoquée" : "dernier envoi : " + esc(when(d.last_seen_at))) + "</span>" + (d.revoked_at ? "" : '<button type="button" class="d" data-revoke="' + d.id + '">Révoquer</button>') + "</div>").join("") || '<p class="empty">Aucun appareil.</p>';
    $$("[data-revoke]", el).forEach((b) => b.onclick = async () => { if (!confirm("Révoquer cette clé ? L'appli recevra un refus (401).")) return; await api("DELETE", "comm-appareils/" + b.dataset.revoke); toast("Clé révoquée"); loadDevices(); });
  }
  // Liaison : QR code rafraîchi toutes les 3 s, abandon après 2 min.
  async function waLink() {
    clearInterval(cs.poll);
    const box = $("#waqr");
    box.innerHTML = '<p class="meta">Démarrage du relais…</p>';
    const show = (x) => {
      if (x.status === "qr" && x.qr) box.innerHTML = '<p>Sur le téléphone : WhatsApp › Appareils connectés › Connecter un appareil, puis scanne :</p>' + qrSvg(x.qr);
      else if (x.status === "linked") { clearInterval(cs.poll); toast("WhatsApp lié"); canauxPage(); }
      else if (x.status !== "qr") { clearInterval(cs.poll); box.innerHTML = '<p style="color:var(--ko)">' + esc(x.error || x.status) + "</p>"; }
    };
    show(await api("POST", "comm-lien/whatsapp"));
    const t0 = Date.now();
    cs.poll = setInterval(async () => {
      if (!document.body.contains(box) || Date.now() - t0 > 130000) { clearInterval(cs.poll); return; }
      try { show(await api("GET", "comm-lien/whatsapp")); } catch (_) { clearInterval(cs.poll); }
    }, 3000);
  }
  window.canauxPage = canauxPage;
}
/* eslint-enable no-undef */

// Script inséré dans la page /admin.
// qrMatrix passe en paramètre : le nom ne dépend pas du renommage fait par le bundler.
export const COMM_SCRIPT = `(${commClient.toString()})(${qrMatrix.toString()});`;
