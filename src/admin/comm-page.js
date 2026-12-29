import { qrMatrix } from "./qr.js";

// ------------------------------------------------------------------ page « Canaux » de /admin (module Communications, V2)
// Code client sérialisé (`.toString()`) dans la page : il utilise les fonctions globales de la page ($, $$, api, esc, toast,
// state, groupOpts, projOpts, renderList). Pas de « ${ » dans ce code (il traverse un gabarit).
// Onglets : Fiches (liste des personnes et groupes les plus actifs, fiche), Alertes, Ménage (carnet Google, désinscriptions),
// Réglages (tableau libellé / valeur), Connexions (WhatsApp, Google, appareils, coût).
export const COMM_NAV = `<button type="button" id="ncanaux" data-v="canaux"><svg viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/></svg>Canaux</button>`;

/* eslint-disable no-undef */
function commClient(qrMatrix) {
  const CH = { tel: "Téléphone", whatsapp: "WhatsApp", gmail: "Gmail", sms: "SMS", call: "Appels manqués", notification: "Notifications Android", telegram: "Telegram", signal: "Signal" };
  const ST = { connecte: "connecté", deconnecte: "déconnecté", expire: "session expirée", erreur: "erreur" };
  // Pastilles : rouge critique, violet important, bleu normal, gris coupé. Les mêmes partout.
  const COL = { maximale: "#7f1d1d", critique: "#d1453b", important: "#8b5cf6", normal: "#3b82f6", coupe: "#9ca3af" };
  const PRI = [["maximale", "Maximale"], ["critique", "Critique"], ["important", "Important"], ["normal", "Normal"]];
  // Rythmes, en minutes (FREQS dans src/comm/settings.js).
  const RY = { 5: "5 minutes", 15: "15 minutes", 30: "30 minutes", 45: "45 minutes", 60: "1 heure", 120: "2 heures", 240: "4 heures", 480: "8 heures", 1440: "1 fois par jour", 2880: "tous les 2 jours", 4320: "tous les 3 jours", 7200: "tous les 5 jours", 10080: "1 fois par semaine", 21600: "2 fois par mois", 43200: "1 fois par mois" };
  const MODE = [["auto", "Auto"], ["toujours", "Toujours"], ["jamais", "Jamais"]];
  const SW = [["whatsapp", "WhatsApp"], ["gmail", "Gmail"], ["tel", "Téléphone"]];
  const cs = { tab: "fiches", q: "", canal: "", tout: false, alertes: "ouvertes", poll: null, j: null };
  const when = (s) => (s ? new Date(s).toLocaleString("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "jamais");
  const date = (s) => (s ? new Date(s).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" }) : "?");
  const eur = (x) => Number(x || 0).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
  const status = (f) => (f.mode === "jamais" ? "coupe" : f.priority);
  const dot = (st, title) => '<span class="pd" title="' + esc(title || st) + '" style="background:' + (COL[st] || COL.normal) + '"></span>';
  const badge = (f) => {
    const st = status(f), label = f.mode === "jamais" ? "Coupé" : f.mode === "auto" ? "Auto" : (PRI.find((p) => p[0] === f.priority) || [0, ""])[1];
    return '<span class="cb" style="color:' + COL[st] + ";border-color:" + COL[st] + '">' + dot(st) + esc(label) + "</span>";
  };
  // Icônes des canaux (SVG en ligne, sans dépendance).
  const SVG = {
    whatsapp: '<path d="M20 11.5a8 8 0 0 1-11.8 7L4 20l1.5-4.1A8 8 0 1 1 20 11.5Z"/>',
    gmail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    tel: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
    groupe: '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 19a6 6 0 0 1 12 0M14 19a4.5 4.5 0 0 1 7 0"/>',
  };
  const icon = (k, title) => '<svg class="ci" viewBox="0 0 24 24" aria-label="' + esc(title || k) + '"><title>' + esc(title || k) + "</title>" + (SVG[k] || SVG.whatsapp) + "</svg>";
  const initials = (n) => (String(n || "?").replace(/[^A-Za-zÀ-ÿ0-9 ]/g, " ").trim().split(" ").filter(Boolean).slice(0, 2).map((w) => w[0]).join("") || "#").toUpperCase();
  const hue = (n) => { let h = 0; for (const c of String(n || "")) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
  const avatar = (f) => '<span class="av" style="background:hsl(' + hue(f.name) + ' 45% 52%)">' + (f.type === "g" ? icon("groupe", "Groupe") : esc(initials(f.name))) + "</span>";
  const qrSvg = (text) => {
    const m = qrMatrix(text), n = m.length + 8;
    let p = "";
    m.forEach((row, y) => row.forEach((on, x) => { if (on) p += "M" + (x + 4) + " " + (y + 4) + "h1v1h-1z"; }));
    return '<svg viewBox="0 0 ' + n + " " + n + '" width="240" height="240" style="background:#fff;border-radius:8px"><path d="' + p + '" fill="#000"/></svg>';
  };
  window.commQrSvg = qrSvg;
  const busy = async (b, fn) => { b.disabled = true; try { await fn(); } catch (_) { /* toast déjà affiché */ } finally { b.disabled = false; } };
  const seg = (name, list, cur) => '<div class="sg" role="radiogroup">' + list.map((x) => '<label><input type="radio" name="' + name + '" value="' + x[0] + '"' + (x[0] === cur ? " checked" : "") + '><span>' + (name === "priorite" ? dot(x[0]) : "") + esc(x[1]) + "</span></label>").join("") + "</div>";

  const CSS = "<style>#cn .ko{color:var(--ko)}#cn .tabs{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 12px}#cn .tabs button.on{background:var(--acc);color:#fff;border-color:var(--acc)}" +
    "#cn .pd{display:inline-block;width:10px;height:10px;border-radius:99px;margin-right:6px;vertical-align:-1px;flex:none}" +
    "#cn .cb{display:inline-flex;align-items:center;font-size:.74rem;font-weight:620;padding:2px 9px;border-radius:99px;border:1px solid;white-space:nowrap}" +
    "#cn .fr{display:flex;align-items:center;gap:10px;padding:9px 4px;border-top:1px solid var(--bd);cursor:pointer}#cn .fr:hover{background:var(--bg2)}" +
    "#cn .av{display:grid;place-items:center;width:38px;height:38px;border-radius:99px;color:#fff;font-weight:650;font-size:.85rem;flex:none}#cn .av .ci{stroke:#fff;width:20px;height:20px}" +
    "#cn .fn{flex:1;min-width:0}#cn .fn b{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#cn .ics{display:flex;gap:4px;align-items:center;margin-top:3px}" +
    "#cn .ci{width:15px;height:15px;fill:none;stroke:var(--mut);stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}#cn .ci.off{opacity:.35}" +
    "#cn .vb{height:5px;border-radius:3px;background:var(--bd);flex:1;max-width:120px;margin-left:6px}#cn .vb i{display:block;height:5px;border-radius:3px;background:var(--acc)}" +
    "#cn .sg{display:inline-flex;border:1px solid var(--bd2);border-radius:10px;overflow:hidden;flex-wrap:wrap}#cn .sg input{display:none}#cn .sg span{display:inline-flex;align-items:center;padding:7px 12px;cursor:pointer}" +
    "#cn .sg input:checked+span{background:var(--accs);color:var(--acc);font-weight:620}#cn .blk{border-top:1px solid var(--bd);padding:10px 0}#cn .blk>label:first-child,#cn .blk>b{display:block;margin-bottom:6px}" +
    "#cn .idr{display:flex;gap:8px;align-items:center;padding:5px 0}#cn .idr span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}" +
    "#cn .msg{padding:6px 0;border-top:1px dashed var(--bd)}#cn .msg .meta{display:block}#cn table.rg{width:100%;border-collapse:collapse}#cn table.rg td{padding:8px 6px;border-top:1px solid var(--bd);vertical-align:middle}" +
    "#cn table.rg td:first-child{width:60%}#cn table.rg th{text-align:left;padding:14px 6px 4px;font-size:.8rem;color:var(--mut)}#cn table.rg select,#cn table.rg input{width:100%}" +
    "#cn .kpi{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}#cn .kpi div{border:1px solid var(--bd);border-radius:10px;padding:10px}#cn .kpi b{display:block;font-size:1.4rem}" +
    "#cn .duo{display:grid;grid-template-columns:1fr 1fr;gap:10px}#cn .duo>div{border:1px solid var(--bd);border-radius:10px;padding:10px}" +
    "#cn .chan{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;border-top:1px solid var(--bd);padding:8px 0}#cn .chan b{min-width:9em}#cn .steps{list-style:none;padding:0;margin:8px 0 0}#cn .steps li{padding:5px 0}" +
    "@media(max-width:640px){#cn .duo{grid-template-columns:1fr}#cn table.rg td:first-child{width:55%}}@media(hover:none){#cn .ib{width:40px;height:40px}#cn .acts button{padding:9px 14px}}</style>";

  // ------------------------------------------------------------ cadre commun : onglets, pannes
  async function canauxPage(tab) {
    if (tab) cs.tab = tab;
    setRoute("canaux/" + cs.tab);
    state.cur = null; renderList();
    clearInterval(cs.poll);
    $("#main").innerHTML = '<section class="card"><p class="meta">Chargement des canaux…</p></section>';
    try { cs.j = await api("GET", "comm"); } catch (e) {
      $("#main").innerHTML = '<section class="card"><p class="ko">Impossible de charger les canaux : ' + esc(e.message || "erreur") + '</p><div class="acts"><button type="button" class="p" id="cretry">Réessayer</button></div></section>';
      $("#cretry").onclick = () => canauxPage();
      return;
    }
    const j = cs.j;
    const T = [["fiches", "Fiches"], ["alertes", "Alertes" + (j.alertes_ouvertes ? " (" + j.alertes_ouvertes + ")" : "")], ["mails", "Mails"], ["menage", "Ménage"], ["reglages", "Réglages"], ["connexions", "Connexions"]];
    const pannes = (j.pannes || []).length ? '<section class="card" style="border-color:var(--ko)"><b>À vérifier</b><ul>' + j.pannes.map((p) => "<li>" + esc(p.replace(" (/admin › Canaux)", "")) + "</li>").join("") + "</ul></section>" : "";
    $("#main").innerHTML = CSS + '<div id="cn"><div class="tabs">' + T.map((t) => '<button type="button" data-tab="' + t[0] + '"' + (t[0] === cs.tab ? ' class="on"' : "") + ">" + esc(t[1]) + "</button>").join("") + "</div>" +
      (j.reglages.comm_api_suspendue === "1" ? '<section class="card" style="border-color:var(--ko)"><b>Analyse suspendue</b> : l\'API Claude a refusé la clé (401/403). Vérifie le secret ANTHROPIC_API_KEY, puis <button type="button" id="apion">Réactiver</button></section>' : "") +
      pannes + '<div id="ctab"></div></div>';
    $$("[data-tab]").forEach((b) => b.onclick = () => canauxPage(b.dataset.tab));
    const on = $("#apion");
    if (on) on.onclick = async () => { await api("PUT", "comm-reglages", { comm_api_suspendue: false }); toast("Analyse réactivée"); canauxPage(); };
    ({ fiches: fichesTab, alertes: alertesTab, mails: mailsTab, menage: menageTab, reglages: reglagesTab, connexions: connexionsTab })[cs.tab]();
  }

  // ------------------------------------------------------------ Mails : recherche directe dans toute la boîte Gmail
  async function mailsTab() {
    const el = $("#ctab");
    el.innerHTML = '<section class="card"><form id="mf2" class="tb"><input id="mq2" type="search" placeholder="Chercher dans Gmail : from:edf facture, after:2026/11/01…" value="' + esc(cs.mq || "") + '" style="flex:1;min-width:10em"><button class="p">Chercher</button></form>' +
      '<p class="meta">Toute la boîte, avec la syntaxe de la barre de recherche Gmail (from:, to:, subject:, after:, before:, has:attachment…). Rien n\'est enregistré.</p><div id="mres"></div></section>';
    $("#mf2").onsubmit = (e) => { e.preventDefault(); cs.mq = $("#mq2").value.trim(); if (cs.mq) loadMails(); };
    if (cs.mq) loadMails(); else $("#mq2").focus();
  }
  async function loadMails() {
    const el = $("#mres");
    el.innerHTML = '<p class="meta">Recherche…</p>';
    let j;
    try { j = await api("GET", "comm-mails?" + new URLSearchParams({ q: cs.mq, n: "20" })); } catch (e) { el.innerHTML = '<p class="ko">' + esc(e.message || "Erreur") + "</p>"; return; }
    el.innerHTML = (j.rows.length ? j.rows.map((m) => '<div class="msg" data-mid="' + esc(m.id) + '" style="cursor:pointer"><span class="meta">' + esc(date(m.date) + " · " + m.from) + "</span><b>" + esc(m.subject) + "</b>" +
      (m.snippet ? '<div class="meta">' + esc(m.snippet) + "</div>" : "") + "</div>").join("") : '<p class="meta">Aucun mail.</p>') +
      (j.estimate > j.rows.length ? '<p class="meta">Environ ' + j.estimate + " résultats : affine la recherche.</p>" : "");
    $$("[data-mid]", el).forEach((d) => d.onclick = () => openMail(d.dataset.mid));
  }
  async function openMail(id) {
    const el = $("#mres");
    el.innerHTML = '<p class="meta">Ouverture…</p>';
    let m;
    try { m = await api("GET", "comm-mails/" + encodeURIComponent(id)); } catch (e) { el.innerHTML = '<p class="ko">' + esc(e.message || "Erreur") + "</p>"; return; }
    el.innerHTML = '<div class="tb"><button type="button" id="mback">‹ Résultats</button><span class="sp"></span><a href="https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(m.id) + '" target="_blank" rel="noopener">Ouvrir dans Gmail</a></div>' +
      "<h3>" + esc(m.subject) + '</h3><p class="meta">' + esc(date(m.date) + " · " + m.from) + '</p><pre style="white-space:pre-wrap;font:inherit;margin:0">' + esc(m.text || "(pas de texte)") + "</pre>";
    $("#mback").onclick = () => loadMails();
  }

  // ------------------------------------------------------------ Fiches : liste
  async function fichesTab() {
    setRoute("canaux/fiches");
    const el = $("#ctab");
    el.innerHTML = '<section class="card"><div class="tb"><input id="fq" type="search" placeholder="Nom, numéro, adresse…" value="' + esc(cs.q) + '" style="flex:1;min-width:10em"><span class="sp"></span>' +
      seg("fcanal", [["", "Tous"]].concat(SW), cs.canal) + '</div><p class="meta">Suivi automatique : les personnes et groupes actifs dans les 30 jours sont suivis sans rien régler. ⚙ ou un appui : la fiche.</p><div id="flist"></div></section>';
    let h;
    $("#fq").oninput = () => { clearTimeout(h); h = setTimeout(() => { cs.q = $("#fq").value; cs.tout = false; loadFiches(); }, 250); };
    $("#fq").onkeydown = (e) => { if (e.key === "Enter") { const first = $("#flist [data-ref]"); if (first) ficheView(first.dataset.ref); } };
    $$('input[name="fcanal"]').forEach((r) => r.onchange = () => { cs.canal = r.value; cs.tout = false; loadFiches(); });
    loadFiches();
  }
  // Période des volumes : « sur 30 jours », ou depuis le début du comptage s'il est plus récent.
  function periode(since) {
    if (!since) return "sur 30 jours";
    const h = (Date.now() - Date.parse(since)) / 3600e3;
    if (h < 1) return "depuis moins d'une heure";
    if (h < 24) return "depuis " + Math.floor(h) + " h";
    const d = Math.floor(h / 24);
    return "depuis " + d + (d > 1 ? " jours" : " jour");
  }
  async function loadFiches() {
    const p = new URLSearchParams({ q: cs.q, canal: cs.canal, tout: cs.tout ? "1" : "" });
    const j = await api("GET", "comm-fiches?" + p), el = $("#flist");
    if (!el) return;
    const max = Math.max(1, ...j.fiches.map((f) => f.volume));
    el.innerHTML = (j.fiches.map((f) => '<div class="fr" data-ref="' + f.ref + '">' + avatar(f) + '<div class="fn"><b>' + esc(f.name || "(sans nom)") + '</b><div class="ics">' +
      (f.type === "g" ? icon("groupe", "Groupe WhatsApp") : "") + f.channels.map((c) => '<span title="' + esc(CH[c] || c) + (f.off.includes(c) ? " (coupé)" : "") + '">' + icon(c, CH[c]).replace('class="ci"', 'class="ci' + (f.off.includes(c) ? " off" : "") + '"') + "</span>").join("") +
      '<span class="vb" title="' + f.volume + ' messages ' + periode(j.since) + '"><i style="width:' + Math.round((f.volume / max) * 100) + '%"></i></span><span class="meta" style="margin-left:6px">' + f.volume + "</span></div></div>" +
      badge(f) + '<button type="button" class="ib" title="Réglages de la fiche">⚙</button></div>').join("") || '<p class="empty">Aucune fiche' + (cs.q ? " pour cette recherche" : " : elles apparaissent après la première synchro") + ".</p>") +
      (j.autres ? '<div class="acts"><button type="button" id="fmore">Voir les ' + j.autres + " autres</button></div>" : "") +
      (j.rattrapage ? '<p class="meta">' + esc(j.rattrapage) + "</p>" : "");
    $$("[data-ref]", el).forEach((r) => r.onclick = () => ficheView(r.dataset.ref));
    const more = $("#fmore");
    if (more) more.onclick = () => { cs.tout = true; loadFiches(); };
  }

  // ------------------------------------------------------------ Fiche : blocs dans l'ordre (suivi, priorité, consigne, projet,
  // groupe, canaux, identités, réponses attendues et derniers messages)
  async function ficheView(ref) {
    setRoute("canaux/fiche/" + ref);
    const j = await api("GET", "comm-fiches/" + ref), f = j.fiche, el = $("#ctab");
    const person = f.type === "p", r = cs.j.reglages;
    const ids = person ? f.identities : [];
    const has = person ? SW.filter((s) => ids.some((i) => (i.channel === "notification" ? "tel" : i.channel) === s[0])) : [];
    const msgs = (list) => list.map((m) => '<div class="msg"><span class="meta">' + esc((CH[m.channel] || m.channel) + " · " + (m.chat || "") + " · " + m.author + " · " + when(m.sent_at)) + "</span>« " + esc(m.text) + " »</div>").join("");
    el.innerHTML = '<section class="card"><div class="tb"><button type="button" id="fback">‹ Fiches</button><span class="sp"></span>' + badge(f) + "</div>" +
      '<div style="display:flex;gap:12px;align-items:center;margin:10px 0">' + avatar(f) + "<div><h2 style=\"margin:0\">" + esc(f.name || "(sans nom)") + '</h2><span class="meta">' +
      (person ? (f.google ? "Contact Google : " + esc(f.google.name || "(sans nom)") : "Absent du carnet Google") : "Groupe WhatsApp" + (f.members ? " · " + f.members + " membres" : "")) +
      " · actif " + esc(when(f.last)) + " · " + f.volume.reduce((s, v) => s + v.n, 0) + " message(s) " + periode(j.since) + "</span></div></div>" +
      '<form id="ff">' +
      '<div class="blk"><b>Suivi</b>' + seg("mode", MODE, f.mode) + '<p class="meta">Auto : suivi modéré tant que ' + (person ? "la personne" : "le groupe") + " est actif dans les 30 jours ; Toujours : la consigne décide ; Jamais : rien n'est gardé.</p></div>" +
      '<div class="blk"><b>Priorité (tous ses canaux)</b>' + seg("priorite", PRI, f.priority) + "</div>" +
      '<div class="blk"><label>Vérification</label><select name="frequence"><option value="0">selon la priorité (' + esc(RY[r["comm_freq_" + f.priority]] || r["comm_freq_" + f.priority] + " min") + ")</option>" + Object.keys(RY).map((k) => '<option value="' + k + '"' + (Number(k) === f.freq ? " selected" : "") + ">" + RY[k] + "</option>").join("") + "</select></div>" +
      '<div class="blk"><label>Consigne (s\'ajoute à la consigne par défaut : « ' + esc(r.comm_consigne_defaut) + ' »)</label><textarea name="consigne" placeholder="ex. seulement les dates des matchs">' + esc(f.instruction) + "</textarea></div>" +
      '<div class="blk"><label>Projet Memory</label><select name="projet_id">' + projOpts(f.project_id).replace("— aucun projet —", "auto (l'IA choisit, info par info)") + "</select></div>" +
      '<div class="blk"><label>Groupe Memory</label><select name="groupe_id">' + groupOpts(f.group_id) + "</select></div>" +
      (person ? '<div class="blk"><b>Canaux de cette personne</b>' + (has.length ? has.map((s) => '<label style="display:inline-flex;gap:6px;align-items:center;margin-right:14px"><input type="checkbox" name="canal_' + s[0] + '"' + (f.off.includes(s[0]) ? "" : " checked") + ">" + icon(s[0], s[1]) + esc(s[1]) + "</label>").join("") : '<span class="meta">aucun</span>') + "</div>" +
        '<div class="blk"><label>Nom donné dans Memory (vide : nom du carnet Google, sinon nom vu sur WhatsApp)</label><input name="nom" value="' + esc(f.memory_name) + '" placeholder="' + esc(f.google_name || f.seen_name || "") + '"></div>' : "") +
      '<div class="acts"><button class="p">Enregistrer</button></div></form>' +
      (person ? '<div class="blk"><b>Identités liées</b>' + ids.map((i) => '<div class="idr">' + icon(i.channel === "notification" ? "tel" : i.channel, CH[i.channel]) + "<span>" + esc(i.key || i.address) + (i.label ? ' <span class="meta">(' + esc(i.label) + ")</span>" : "") + (i.in_google ? ' <span class="meta">· dans Google</span>' : "") + "</span>" +
        (ids.length > 1 ? '<button type="button" data-split="' + i.id + '">Séparer</button>' : "") + "</div>").join("") +
        '<div class="tb" style="margin-top:6px"><input id="lq" type="search" placeholder="Lier une identité : nom, numéro, adresse…" style="flex:1"></div><div id="lres"></div>' +
        (f.google ? "" : '<div class="acts"><button type="button" id="gadd">Ajouter au carnet Google</button></div>') + "</div>" : "") +
      (person && f.probables && f.probables.length ? '<div class="blk" id="fprob"><b>Contact probable</b>' + f.probables.map((p) => probRow(f.id, p)).join("") + "</div>" : "") +
      '<div class="blk"><b>Réponses attendues</b>' + (msgs(f.replies) || '<span class="meta">aucune</span>') + "</div>" +
      '<div class="blk"><b>Derniers messages gardés</b>' + (msgs(f.recent) || '<span class="meta">aucun</span>') + "</div></section>";
    $("#fback").onclick = () => fichesTab();
    if ($("#fprob")) probButtons($("#fprob"), (to) => ficheView(to || ref));
    $("#ff").onsubmit = async (e) => {
      e.preventDefault();
      const x = e.target, o = { mode: x.mode.value, priorite: x.priorite.value, frequence: x.frequence.value, consigne: x.consigne.value, projet_id: x.projet_id.value ? Number(x.projet_id.value) : null, groupe_id: Number(x.groupe_id.value) };
      if (person) { o.canaux_coupes = has.filter((s) => !x["canal_" + s[0]].checked).map((s) => s[0]); o.nom = x.nom.value; }
      await api("PUT", "comm-fiches/" + ref, o); toast("Fiche enregistrée"); ficheView(ref);
    };
    $$("[data-split]", el).forEach((b) => b.onclick = () => busy(b, async () => {
      if (!confirm("Séparer cette identité dans une nouvelle fiche ? Elle est aussi retirée du contact Google.")) return;
      const x = await api("POST", "comm-separer/" + b.dataset.split); toast("Identité séparée"); ficheView(ref); void x;
    }));
    const lq = $("#lq");
    if (lq) {
      let h;
      lq.oninput = () => { clearTimeout(h); h = setTimeout(async () => {
        if (lq.value.trim().length < 2) { $("#lres").innerHTML = ""; return; }
        const x = await api("GET", "comm-identites?" + new URLSearchParams({ q: lq.value, sauf: f.id }));
        $("#lres").innerHTML = x.identites.map((i) => '<div class="idr">' + icon(i.channel === "notification" ? "tel" : i.channel, CH[i.channel]) + "<span>" + esc(i.key || i.address) + ' <span class="meta">fiche ' + esc(i.name) + '</span></span><button type="button" data-link="' + i.id + '">Lier</button></div>').join("") || '<p class="meta">Aucune identité.</p>';
        $$("[data-link]").forEach((b) => b.onclick = () => busy(b, async () => {
          const y = await api("POST", "comm-lier/" + f.id, { identite: Number(b.dataset.link) });
          toast("Identité liée" + (y.google ? " · " + y.google : "")); ficheView(ref);
        }));
      }, 250); };
    }
    const ga = $("#gadd");
    if (ga) ga.onclick = () => busy(ga, async () => { await api("POST", "comm-google-ajout/" + f.id); toast("Ajouté au carnet Google"); ficheView(ref); });
  }

  // ------------------------------------------------------------ Alertes et réponses en attente
  function alertesTab() {
    const r = cs.j.reglages;
    $("#ctab").innerHTML = '<section class="card"><div class="tb"><h3>Alertes</h3><span class="sp"></span><select id="astat"><option value="ouvertes">Ouvertes</option><option value="traitees">Traitées</option><option value="toutes">Toutes</option></select><button type="button" id="aall">Tout traiter</button></div><div id="alist"></div></section>' +
      '<section class="card"><h3>Réponses en attente</h3><p class="meta">Messages qui attendent ta réponse depuis plus de ' + esc(r.comm_delai_reponse_h) + " h. « Répondu » les retire (utile quand tu as répondu par un autre moyen : SMS, appel).</p><div id=\"rlist\"></div></section>" +
      '<section class="card"><h3>Suivis temporaires</h3><p class="meta">Expéditeurs suivis jusqu\'à une date (ex. une commande en cours) : leurs mails sont gardés et analysés, même envoyés par un robot. On les ajoute depuis Claude (outil comm_watch).</p><div id="wlist"></div></section>';
    $("#astat").value = cs.alertes;
    $("#astat").onchange = () => { cs.alertes = $("#astat").value; loadAlertes(); };
    $("#aall").onclick = async () => { if (!confirm("Marquer toutes les alertes ouvertes comme traitées ?")) return; const x = await api("PUT", "comm-alertes", { toutes: true }); toast(x.traitees + " alerte(s) traitée(s)"); loadAlertes(); loadReplies(); };
    loadAlertes(); loadReplies(); loadWatches();
  }
  async function loadWatches() {
    const j = await api("GET", "comm-suivis"), el = $("#wlist");
    if (!el) return;
    el.innerHTML = j.suivis.map((w) => '<div class="idr"><span><b>' + esc(w.target) + '</b> <span class="meta">jusqu\'au ' + esc(w.until) + " · " + esc(w.priority) + (w.instruction ? " · " + esc(w.instruction) : "") + '</span></span><button type="button" data-wstop="' + w.id + '">Arrêter</button></div>').join("") || '<p class="meta">Aucun.</p>';
    $$("[data-wstop]", el).forEach((b) => b.onclick = () => busy(b, async () => { await api("DELETE", "comm-suivis/" + b.dataset.wstop); toast("Suivi arrêté"); loadWatches(); }));
  }
  async function loadAlertes() {
    const j = await api("GET", "comm-alertes?statut=" + cs.alertes), el = $("#alist");
    el.innerHTML = j.alertes.map((a) => '<div style="border-top:1px solid var(--bd);padding:8px 0"><div style="display:flex;gap:8px;align-items:center">' + (a.level === "alerte" ? dot(a.priority) : '<span class="badge">' + esc(a.level === "a_ranger" ? (a.memory_id ? "rangé" : "non rangé") : "échec") + "</span>") + "<b style=\"flex:1\">" + esc((CH[a.channel] || "") + " · " + (a.conversation || "")) + '</b><span class="meta">' + esc(when(a.created_at)) + "</span>" +
      (a.handled_at ? "" : '<button type="button" data-done="' + a.id + '">Traité</button>') + "</div><div>" + esc(a.summary) + '</div><div class="meta">' + esc(a.reason) + (a.event_date ? " · proposition : " + esc(a.event_title || "") + " le " + esc(a.event_date) + (a.event_time ? " " + esc(a.event_time) : "") : "") + (a.projet ? " · projet " + esc(a.projet) : "") + "</div>" +
      (a.message ? '<div class="meta" style="white-space:pre-wrap">« ' + esc(a.auteur || "") + " : " + esc(a.message) + " »</div>" : "") + "</div>").join("") || '<p class="empty">Aucune alerte.</p>';
    $$("[data-done]", el).forEach((b) => b.onclick = async () => { await api("PUT", "comm-alertes/" + b.dataset.done, { traitee: true }); toast("Traitée"); loadAlertes(); loadReplies(); });
  }
  async function loadReplies() {
    const j = await api("GET", "comm-attentes"), el = $("#rlist");
    el.innerHTML = j.attentes.map((x) => '<div style="border-top:1px solid var(--bd);padding:8px 0"><div style="display:flex;gap:8px;align-items:center"><b style="flex:1">' + esc((CH[x.channel] || x.channel) + " · " + (x.conversation || "") + (x.auteur && x.auteur !== x.conversation ? " · " + x.auteur : "")) + '</b><span class="meta">' + esc(when(x.sent_at)) + '</span><button type="button" data-rep="' + x.id + '">Répondu</button></div><div class="meta" style="white-space:pre-wrap">« ' + esc(x.message) + " »</div></div>").join("") || '<p class="empty">Aucune réponse en attente.</p>';
    $$("[data-rep]", el).forEach((b) => b.onclick = async () => { await api("PUT", "comm-attentes/" + b.dataset.rep, { repondu: true }); toast("Retiré"); loadReplies(); });
  }

  // ------------------------------------------------------------ Ménage du carnet Google et désinscriptions
  async function menageTab() {
    const el = $("#ctab");
    el.innerHTML = '<section class="card"><p class="meta">Chargement du carnet…</p></section>';
    const j = await api("GET", "comm-menage"), k = j.indicateurs;
    if (!j.etat.droit) {
      el.innerHTML = '<section class="card"><h3>Ménage des contacts Google</h3><p>Le droit sur les contacts manque : reconnecte Google (onglet Connexions, « Reconnecter Google »). Active aussi « People API » dans la console Google Cloud.</p></section>' + '<div id="xp"></div>';
      return loadSenders();
    }
    const kp = (n, label) => "<div><b>" + n + "</b><span class=\"meta\">" + esc(label) + "</span></div>";
    el.innerHTML = '<section class="card"><h3>Ménage des contacts Google</h3><div class="kpi">' + kp(k.contacts, "contacts") + kp(k.doublons_surs + k.doublons_douteux, "doublons probables") + kp(k.sans_activite === null ? "—" : k.sans_activite, "sans activité depuis 2 ans") + kp(k.sans_nom, "sans nom") + "</div>" +
      '<p class="meta">L\'activité n\'est connue que par les canaux suivis, depuis le ' + esc(date(k.activite_connue_depuis)) + " : un contact « sans activité » a pu écrire avant, ou ailleurs (appel non manqué, autre messagerie).</p></section>" +
      '<section class="card"><h3>Doublons</h3>' + (k.doublons_surs ? '<p>' + k.doublons_surs + ' doublon(s) sûr(s) : même numéro ou adresse et même nom.</p><div class="acts"><button type="button" class="p" id="msure">Fusionner les ' + k.doublons_surs + " doublons sûrs</button></div>" : '<p class="meta">Aucun doublon sûr.</p>') + '<div id="dbt"></div></section>' +
      '<section class="card"><h3>Contacts probables</h3><p class="meta">Fiches récentes absentes du carnet (souvent une adresse mail seule) dont le nom ressemble à un contact. « C\'est lui/elle » ajoute ses numéros et adresses au contact Google et rattache la fiche ; « Non » ne le propose plus.</p><div id="prob"></div></section>' +
      '<section class="card"><h3>Sans activité depuis 2 ans</h3><div id="ina"></div></section>' +
      '<section class="card"><h3>Sans nom</h3><div id="nn"></div></section>' +
      '<section class="card"><h3>Expéditeurs qui inondent la boîte</h3><div id="xp"></div></section>' +
      '<section class="card"><h3>Historique</h3>' + (j.historique.map((h) => '<div class="idr"><span>' + esc(h.summary) + ' <span class="meta">' + esc(when(h.created_at)) + "</span></span>" + (h.undone_at ? '<span class="meta">annulé</span>' : '<button type="button" data-undo="' + h.id + '">Annuler</button>') + "</div>").join("") || '<p class="meta">Rien pour l\'instant.</p>') + "</section>";
    const ms = $("#msure");
    if (ms) ms.onclick = () => busy(ms, async () => { const x = await api("POST", "comm-menage/surs"); toast(x.merged + " fusion(s) ; annulables dans l'historique"); menageTab(); });
    $$("[data-undo]").forEach((b) => b.onclick = () => busy(b, async () => { await api("POST", "comm-menage/annuler", { id: Number(b.dataset.undo) }); toast("Annulé"); menageTab(); }));
    loadDoubtful(); loadProbables(); loadInactive(); loadNameless(); loadSenders();
  }
  // Ligne d'un contact probable (fiche id, candidat) avec ses deux boutons ; `after` : rechargement après un clic.
  const probRow = (id, p) => '<div class="idr"><span>' + esc(p.name) + ' <span class="meta">' + (p.type === "google" ? "contact Google" : "fiche") + " · en commun : " + esc(p.common.join(", ")) +
    '</span></span><button type="button" class="p" data-pok="' + id + '" data-cand="' + esc(p.ref) + '">C\'est lui/elle</button><button type="button" data-pno="' + id + '" data-cand="' + esc(p.ref) + '">Non</button></div>';
  function probButtons(el, after) {
    $$("[data-pok]", el).forEach((b) => b.onclick = () => busy(b, async () => { const x = await api("POST", "comm-rattacher/" + b.dataset.pok, { candidat: b.dataset.cand }); toast("Fiche rattachée"); after(x.ref); }));
    $$("[data-pno]", el).forEach((b) => b.onclick = () => busy(b, async () => { await api("POST", "comm-pas-lui/" + b.dataset.pno, { candidat: b.dataset.cand }); toast("Ne sera plus proposé"); after(null); }));
  }
  async function loadProbables() {
    const j = await api("GET", "comm-probables"), el = $("#prob");
    if (!el) return;
    el.innerHTML = j.fiches.map((f) => '<div class="blk"><b>' + esc(f.name) + "</b>" + f.probables.map((p) => probRow(f.id, p)).join("") + "</div>").join("") || '<p class="meta">Aucun.</p>';
    probButtons(el, () => loadProbables());
  }
  const keysOf = (c) => c.phones.concat(c.emails).map((x) => x.key || x.value).filter(Boolean);
  async function loadDoubtful() {
    const d = await api("GET", "comm-menage/douteux"), el = $("#dbt");
    if (!d.reste) { el.innerHTML = '<p class="meta">Aucun doublon douteux à examiner.</p>'; return; }
    const side = (c) => "<div><b>" + esc(c.name || "(sans nom)") + "</b>" + keysOf(c).map((x) => '<div class="meta">' + esc(x) + "</div>").join("") + "</div>";
    el.innerHTML = '<p>Doublon douteux (' + d.reste + " à examiner)" + (d.communs.length ? " : en commun " + esc(d.communs.join(", ")) : " : même nom") + '</p><div class="duo">' + side(d.a) + side(d.b) + "</div>" +
      '<label>Nom à garder</label><input id="dname" value="' + esc(d.proposition) + '"><div class="acts"><button type="button" class="p" data-dec="fusionner">Fusionner</button><button type="button" data-dec="distinct">Pas la même personne</button><button type="button" data-dec="plus_tard">Plus tard</button></div>';
    $$("[data-dec]", el).forEach((b) => b.onclick = () => busy(b, async () => { await api("POST", "comm-menage/decision", { a: d.a.resource, b: d.b.resource, decision: b.dataset.dec, nom: $("#dname").value }); toast("Enregistré"); loadDoubtful(); }));
  }
  async function loadInactive() {
    const j = await api("GET", "comm-menage/inactifs"), el = $("#ina");
    if (!j.fiable_le || j.fiable_le > new Date().toISOString()) { el.innerHTML = '<p class="meta">Pas encore fiable : l\'activité n\'est connue que par les canaux. Liste disponible à partir du ' + esc(new Date(j.fiable_le || Date.now()).toLocaleDateString("fr-FR")) + ".</p>"; return; }
    el.innerHTML = (j.contacts.length ? '<p class="meta">Coche ceux à supprimer (corbeille de Google Contacts, récupérables 30 jours) ou à garder (ils sortent de la liste).</p>' : "") +
      (j.contacts.map((c) => '<label class="idr"><input type="checkbox" value="' + esc(c.resource) + '"><span>' + esc(c.name || "(sans nom)") + ' <span class="meta">' + esc(keysOf(c).join(", ")) + "</span></span></label>").join("") || '<p class="meta">Aucun.</p>') +
      (j.contacts.length ? '<div class="acts"><button type="button" class="d" id="idel">Supprimer la sélection</button><button type="button" id="ikeep">À garder</button></div>' : "");
    const sel = () => $$("#ina input:checked").map((x) => x.value);
    const del = $("#idel"), keep = $("#ikeep");
    if (del) del.onclick = () => busy(del, async () => { const l = sel(); if (!l.length || !confirm("Supprimer " + l.length + " contact(s) du carnet Google ? (corbeille Google, annulable ici)")) return; await api("POST", "comm-menage/supprimer", { contacts: l }); toast(l.length + " supprimé(s)"); menageTab(); });
    if (keep) keep.onclick = () => busy(keep, async () => { const l = sel(); if (!l.length) return; await api("POST", "comm-menage/garder", { contacts: l }); toast("Gardé(s)"); loadInactive(); });
  }
  async function loadNameless() {
    const j = await api("GET", "comm-menage/sans-nom"), el = $("#nn");
    el.innerHTML = j.contacts.map((c, i) => '<div class="idr"><span>' + esc(keysOf(c).join(", ")) + '</span><input data-nn="' + i + '" value="' + esc(c.proposition || "") + '" placeholder="Nom" style="max-width:12em"><button type="button" data-nap="' + i + '">Appliquer</button></div>').join("") || '<p class="meta">Aucun.</p>';
    $$("[data-nap]", el).forEach((b) => b.onclick = () => busy(b, async () => { const c = j.contacts[Number(b.dataset.nap)]; await api("POST", "comm-menage/nom", { contact: c.resource, nom: $('[data-nn="' + b.dataset.nap + '"]').value }); toast("Nom appliqué"); loadNameless(); }));
  }
  async function loadSenders() {
    const j = await api("GET", "comm-expediteurs"), el = $("#xp");
    if (!el) return;
    el.innerHTML = '<p class="meta">Gmail reste en lecture seule : la désinscription se fait en un clic quand l\'expéditeur le permet, sinon le lien s\'ouvre et tu finis toi-même.</p>' +
      (j.expediteurs.map((s) => '<div class="idr"><span><b>' + esc(s.name || s.address) + '</b> <span class="meta">' + esc(s.address) + " · " + s.n + " mail(s) en 30 j" + (s.unsubscribed_at ? " · désinscrit" : "") + "</span></span>" +
        (s.moyen === "aucun" || s.unsubscribed_at ? "" : '<button type="button" data-uns="' + esc(s.address) + '">' + (s.moyen === "un_clic" ? "Se désinscrire" : "Lien de désinscription") + "</button>") + "</div>").join("") || '<p class="meta">Aucun expéditeur noté pour l\'instant.</p>');
    $$("[data-uns]", el).forEach((b) => b.onclick = () => busy(b, async () => {
      const x = await api("POST", "comm-expediteurs/desinscrire", { expediteur: b.dataset.uns });
      if (x.status === "fait") { toast("Désinscrit"); loadSenders(); }
      else if (x.lien) { window.open(x.lien, "_blank", "noopener"); toast(x.status === "echec" ? "Échec du clic : le lien s'ouvre" : "Le lien s'ouvre : termine la désinscription"); }
      else toast("Pas de lien de désinscription", true);
    }));
  }

  // ------------------------------------------------------------ Réglages : tableau libellé détaillé / valeur
  function reglagesTab() {
    const j = cs.j, r = j.reglages;
    // Tarifs et coût du plafond recalculés à l'écran dès qu'on change le modèle ou le plafond (même formule que capCost :
    // 90 % d'entrée, 10 % de sortie).
    const tarifs = (mod) => { const t = j.modeles[mod] || { entree: 0, sortie: 0 }; return "Tarifs : " + eur(t.entree * j.taux.valeur) + " / " + eur(t.sortie * j.taux.valeur) + " par million de tokens (entrée / sortie)"; };
    const plafond = (mod, tokens) => { const t = j.modeles[mod] || { entree: 0, sortie: 0 }, d = ((Number(tokens) || 0) * (0.9 * t.entree + 0.1 * t.sortie) / 1e6) * j.taux.valeur; return "Coût s'il est entièrement consommé : " + eur(d) + " par jour, " + eur(d * 30) + " par mois"; };
    const extra = (k) => k === "comm_modele" ? '<div class="meta" id="x-tarifs">' + tarifs(r.comm_modele) + "</div>"
      : k === "comm_tokens_jour" ? '<div class="meta" id="x-plafond">' + plafond(r.comm_modele, r.comm_tokens_jour) + "</div>"
      : k === "comm_budget_eur" ? '<div class="meta">Ce mois-ci : ' + eur(j.budget.spent) + ", fin de mois estimée " + eur(j.budget.estimate) + "</div>"
      : k === "comm_taux_repli" ? '<div class="meta">Taux utilisé : ' + String(j.taux.valeur).replace(".", ",") + " € pour 1 $" + (j.taux.date ? " (BCE, " + date(j.taux.date) + ")" : " (repli)") + "</div>" : "";
    const ctrl = (m) => {
      const v = r[m.key];
      if (m.type === "bool") return '<input type="checkbox" name="' + m.key + '"' + (v === "1" ? " checked" : "") + ' style="width:22px;height:22px">';
      if (m.type === "text") return '<textarea name="' + m.key + '" rows="3">' + esc(v) + "</textarea>";
      if (m.choices) {
        const list = m.choices.includes(v) ? m.choices : m.choices.concat([v]);
        return '<select name="' + m.key + '">' + list.map((c) => '<option value="' + esc(c) + '"' + (c === v ? " selected" : "") + ">" + esc(pri[m.key] && RY[c] ? RY[c] : m.key === "comm_modele" ? (j.modeles[c] ? j.modeles[c].label : c) : Number.isFinite(Number(c)) && c.length > 4 ? Number(c).toLocaleString("fr-FR") : c) + (m.unit && !(pri[m.key] && RY[c]) ? " " + esc(m.unit) : "") + "</option>").join("") + "</select>";
      }
      return '<input name="' + m.key + '" value="' + esc(v) + '" inputmode="decimal">' + (m.unit ? ' <span class="meta">' + esc(m.unit) + "</span>" : "");
    };
    const pri = { comm_freq_maximale: "maximale", comm_freq_critique: "critique", comm_freq_important: "important", comm_freq_normal: "normal" };
    let sec = "";
    $("#ctab").innerHTML = '<section class="card"><h2>Réglages du module</h2><form id="crf"><table class="rg">' + j.meta.map((m) => {
      const head = m.section !== sec ? '<tr><th colspan="2">' + esc(m.section) + "</th></tr>" : "";
      sec = m.section;
      return head + "<tr><td>" + (pri[m.key] ? dot(pri[m.key]) : "") + esc(m.label) + extra(m.key) + "</td><td>" + ctrl(m) + "</td></tr>";
    }).join("") + '</table><div class="acts"><button class="p">Enregistrer</button></div></form></section>';
    const live = () => { const f = $("#crf"), mod = f.comm_modele ? f.comm_modele.value : r.comm_modele, tok = f.comm_tokens_jour ? f.comm_tokens_jour.value : r.comm_tokens_jour;
      if ($("#x-tarifs")) $("#x-tarifs").textContent = tarifs(mod);
      if ($("#x-plafond")) $("#x-plafond").textContent = plafond(mod, tok); };
    ["comm_modele", "comm_tokens_jour"].forEach((k) => { const x = $("#crf")[k]; if (x) { x.onchange = live; x.oninput = live; } });
    $("#crf").onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target, o = {};
      j.meta.forEach((m) => { const x = f[m.key]; if (x) o[m.key] = x.type === "checkbox" ? x.checked : x.value; });
      await api("PUT", "comm-reglages", o); toast("Réglages enregistrés"); canauxPage("reglages");
    };
  }

  // ------------------------------------------------------------ Connexions : mise en route, comptes, WhatsApp, Google, appareils
  function setupHtml(j) {
    const r = j.reglages, wa = j.whatsapp || {}, gc = j.contacts_google || {};
    const steps = [
      [j.cle_api, "Clé de l'API Claude (secret ANTHROPIC_API_KEY sur le Worker) : sans elle, aucun message n'est analysé, donc aucune alerte."],
      [j.ntfy, "Alertes sur le téléphone : secret NTFY_TOPIC sur le Worker et appli ntfy abonnée au même sujet."],
      [!!r.comm_profil, "Profil : décris-toi en deux ou trois lignes (onglet Réglages) ; l'IA trie mieux ce qui te concerne."],
    ];
    if (j.relais_configure) steps.push([!!wa.linked, "WhatsApp : bouton « Lier », QR code à scanner avec le téléphone (ouvre cette page sur un ordinateur)."]);
    if (j.gmail_configure) steps.push([j.canaux.some((a) => a.channel === "gmail" && a.status !== "deconnecte"), "Google : bouton « Connecter Google » (Gmail en lecture seule et contacts)."]);
    if (j.gmail_configure) steps.push([!!gc.droit, "Contacts Google : active « People API » dans la console Google Cloud, puis reconnecte Google une fois."]);
    steps.push([j.appareils_actifs > 0, "SMS, appels et notifications : crée une clé d'appareil (section Appareils) et colle-la dans l'appli Android."]);
    if (steps.every((s) => s[0])) return "";
    return '<section class="card"><h2>Mise en route</h2><ol class="steps">' + steps.map((s) => "<li>" + (s[0] ? "✅ <span class=\"meta\">" : "⬜ <span>") + esc(s[1]) + "</span></li>").join("") + "</ol></section>";
  }
  function costHtml(j) {
    const b = j.budget, c = j.compteurs || {}, r = j.reglages;
    const pct = (v, max) => (max > 0 ? Math.min(100, Math.round((v / max) * 100)) : 0);
    const bar = (v, max) => '<div style="height:6px;border-radius:3px;background:var(--bd);margin:2px 0 8px"><div style="height:6px;border-radius:3px;width:' + pct(v, max) + '%;background:' + (v >= max ? "var(--ko)" : v >= 0.8 * max ? "#b26a00" : "var(--acc)") + '"></div></div>';
    const tok = (c.tokens_in || 0) + (c.tokens_out || 0), cmin = Math.round((c.container_seconds || 0) / 60);
    const d1 = j.d1 || {}, d1l = (k, label) => (d1[k] ? " · " + label + " " + Number(d1[k].valeur).toLocaleString("fr-FR") + " / " + Number(d1[k].limite).toLocaleString("fr-FR") : "");
    return '<div class="row"><div><b>API Claude ce mois-ci : ' + eur(b.spent) + " / " + eur(b.budget) + '</b><span class="meta"> · fin de mois estimée ' + eur(b.estimate) + "</span>" + bar(b.spent, b.budget) + "</div>" +
      "<div><b>Tokens aujourd'hui : " + tok.toLocaleString("fr-FR") + " / " + Number(r.comm_tokens_jour).toLocaleString("fr-FR") + "</b>" + bar(tok, Number(r.comm_tokens_jour)) + '<span class="meta">plafond : ' + eur(j.cout_plafond.jour) + " par jour, " + eur(j.cout_plafond.mois) + " par mois</span></div>" +
      "<div><b>Container aujourd'hui : " + cmin + " / " + r.comm_container_min_jour + " min</b>" + bar(cmin, Number(r.comm_container_min_jour)) + "</div></div>" +
      '<p class="meta">Aujourd\'hui : ' + (c.messages || 0) + " message(s) gardé(s), " + (c.alerts || 0) + " alerte(s)" + d1l("d1_reads_day", "lignes D1 lues") + d1l("d1_writes_day", "écrites") + ". Au-delà d'un plafond, tout s'arrête jusqu'à minuit UTC (le budget, jusqu'au 1er du mois).</p>";
  }
  function googleHtml(j) {
    const g = j.canaux.find((a) => a.channel === "gmail") || {}, gc = j.contacts_google || {};
    if (!j.gmail_configure) return '<section class="card"><h3>Google (Gmail et contacts)</h3><p class="meta">Non configuré : GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET (client OAuth de l\'agenda) sur le Worker.</p></section>';
    const on = g.status === "connecte" || g.status === "erreur";
    return '<section class="card"><h3>Google (Gmail et contacts)</h3><p class="meta">' + (on ? "Connecté. Gmail en lecture seule : seul l'onglet Principale est suivi d'office." : g.status === "expire" ? "Autorisation expirée : reconnecte." : "Non connecté.") + "</p>" +
      (on && !gc.droit ? '<p class="ko">Contacts : droit manquant. Active « People API » dans la console Google Cloud, puis « Reconnecter Google ».</p>' : "") +
      (on && gc.droit ? '<p class="meta">Contacts : ' + gc.contacts + " dans le carnet · synchro " + esc(when(gc.derniere_synchro)) + (gc.erreur ? ' · <span class="ko">' + esc(gc.erreur) + "</span>" : "") + "</p>" : "") +
      '<div class="acts">' + (on ? '<button type="button" data-a="gmsync">Synchroniser Gmail</button>' + (gc.droit ? '<button type="button" data-a="gcsync">Synchroniser les contacts</button>' : "") + '<a href="/admin/gmail/connect"><button type="button"' + (gc.droit ? "" : ' class="p"') + '>Reconnecter Google</button></a><button type="button" class="d" data-a="gmoff">Déconnecter</button>' : '<a href="/admin/gmail/connect"><button type="button" class="p">Connecter Google</button></a>') + "</div></section>";
  }
  function connexionsTab() {
    const j = cs.j, wa = j.whatsapp || {};
    const chan = (a) => '<div class="chan"><b>' + esc(CH[a.channel] || a.channel) + '</b><span' + (a.status === "expire" || a.status === "erreur" ? ' class="ko"' : "") + ">" + esc(ST[a.status] || a.status) + (a.fail_count ? " · " + a.fail_count + " échec(s)" : "") + '</span><span class="meta">synchro ' + esc(when(a.last_sync)) + " · " + a.n_messages + " msg gardés</span>" +
      '<label class="meta" style="display:flex;gap:6px;align-items:center;margin:0">Groupe des nouveautés <select data-cgroup="' + a.channel + '" style="width:auto">' + groupOpts(a.group_id, "— par défaut —") + "</select></label>" +
      (a.last_error && a.last_error !== ST[a.status] ? '<div class="ko" style="flex-basis:100%">' + esc(a.last_error) + "</div>" : "") + "</div>";
    $("#ctab").innerHTML = setupHtml(j) + '<section class="card"><h2>Coût et comptes</h2>' + costHtml(j) + j.canaux.map(chan).join("") + "</section>" +
      '<section class="card"><h3>WhatsApp</h3><p class="meta">' + (!j.relais_configure ? "Relais non configuré sur le Worker." : wa.linked ? "Lié." : "Non lié. Le QR code se scanne avec le téléphone : ouvre cette page sur un ordinateur.") + (wa.pending ? " Un lot attend d'être stocké." : "") + (wa.erreur ? " " + esc(wa.erreur) : "") + "</p>" +
      (j.relais_configure ? '<div class="acts"><button type="button" class="p" data-a="walink">' + (wa.linked ? "Relier" : "Lier") + ' (QR code)</button>' + (wa.linked ? '<button type="button" data-a="wasync">Synchroniser maintenant</button><button type="button" class="d" data-a="waunlink">Délier</button>' : "") + "</div>" : "") + '<div id="waqr"></div></section>' +
      googleHtml(j) +
      '<section class="card"><h3>Appareils (appli Android)</h3><p class="meta">SMS, appels manqués et notifications envoyés par le téléphone. Installation : dossier android/ du dépôt.</p><div id="dlist"></div><form id="df" class="row"><div><label>Nouvel appareil</label><input name="nom" placeholder="ex. Mon téléphone" required></div><div style="align-self:end"><button class="p">Créer une clé</button></div></form><div id="dnew"></div></section>' +
      '<section class="card" id="fb"><h3>Sonnerie de Coach (Firebase)</h3><p class="meta">Pour que ton téléphone sonne. Dépose les deux fichiers de la console Firebase, dans n\'importe quel ordre : google-services.json et la clé privée du compte de service. La clé est chiffrée et ne ressort plus.</p><p id="fbs"></p><input type="file" id="fbf" accept=".json,application/json" multiple><div class="acts"><button type="button" class="d" id="fbd" hidden>Retirer Firebase</button></div></section>';
    $$("[data-cgroup]").forEach((s) => s.onchange = async () => { await api("PUT", "comm-canaux/" + s.dataset.cgroup, { groupe_id: s.value ? Number(s.value) : null }); toast("Enregistré"); });
    const wl = $('[data-a="walink"]');
    if (wl) wl.onclick = waLink;
    const ws = $('[data-a="wasync"]');
    if (ws) ws.onclick = () => busy(ws, async () => { toast("Synchro en cours (jusqu'à 2 min)…"); const x = await api("POST", "comm-synchro/whatsapp"); toast("WhatsApp : " + x.accepted + " nouveau(x) message(s) gardé(s)"); canauxPage(); });
    const gs = $('[data-a="gmsync"]'), gcs = $('[data-a="gcsync"]'), go = $('[data-a="gmoff"]');
    if (gs) gs.onclick = () => busy(gs, async () => { toast("Synchro Gmail…"); const x = await api("POST", "comm-synchro/gmail"); toast("Gmail : " + x.accepted + " nouveau(x) mail(s) gardé(s)"); canauxPage(); });
    if (gcs) gcs.onclick = () => busy(gcs, async () => { toast("Synchro des contacts…"); const x = await api("POST", "comm-synchro/contacts"); toast("Contacts : " + (x.contacts || 0) + " lu(s), " + (x.merged || 0) + " fiche(s) fusionnée(s)"); canauxPage(); });
    if (go) go.onclick = async () => { if (!confirm("Déconnecter Google ? Le jeton est oublié ; les mails déjà gardés restent.")) return; await api("DELETE", "comm-lien/gmail"); toast("Google déconnecté"); canauxPage(); };
    const un = $('[data-a="waunlink"]');
    if (un) un.onclick = async () => { if (!confirm("Délier WhatsApp ? La session est oubliée ; il faudra scanner un nouveau QR code.")) return; await api("DELETE", "comm-lien/whatsapp"); toast("Délié"); canauxPage(); };
    const fbShow = (s) => {
      $("#fbs").textContent = (s.appli ? "✓ Appli" : "○ google-services.json attendu") + "  ·  " + (s.compte ? "✓ Clé privée" : "○ clé privée attendue") + "  ·  " + (s.appareils ? "✓ Téléphone relié" : s.appli && s.compte ? "○ ouvre Coach sur le téléphone, puis Réglages › Vérifier la connexion" : "○ téléphone pas encore relié");
      $("#fbd").hidden = !(s.appli || s.compte);
    };
    api("GET", "comm-firebase").then(fbShow);
    $("#fbf").onchange = async (e) => {
      for (const f of e.target.files) { try { fbShow(await api("POST", "comm-firebase", { fichier: await f.text() })); toast(f.name + " : bien reçu"); } catch (_) { /* message déjà affiché */ } }
      e.target.value = "";
    };
    $("#fbd").onclick = async () => { if (confirm("Retirer Firebase ? Coach ne sonnera plus, ntfy reprendra.")) { await api("DELETE", "comm-firebase"); fbShow(await api("GET", "comm-firebase")); } };
    $("#df").onsubmit = async (e) => {
      e.preventDefault();
      const x = await api("POST", "comm-appareils", { nom: e.target.nom.value });
      e.target.reset();
      $("#dnew").innerHTML = '<p><b>Clé créée, affichée une seule fois.</b> Sur ce téléphone : « Copier la configuration », puis dans l\'appli « Coller la configuration ». Depuis un ordinateur : dans l\'appli, « Scanner le QR code ».</p>' +
        '<div class="acts"><button type="button" class="p" id="dcopy">Copier la configuration</button></div>' + qrSvg(x.qr) +
        '<details><summary>Saisie à la main</summary><p class="meta">Adresse : ' + esc(x.url) + '</p><input readonly value="' + esc(x.cle) + '" onclick="this.select()"></details>';
      $("#dcopy").onclick = async () => {
        try { await navigator.clipboard.writeText(x.qr); toast("Configuration copiée : colle-la dans l'appli"); } catch (_) { toast("Copie impossible : utilise la saisie à la main", true); }
      };
      loadDevices();
    };
    loadDevices();
  }
  async function loadDevices() {
    const j = await api("GET", "comm-appareils"), el = $("#dlist");
    el.innerHTML = j.appareils.map((d) => '<div style="display:flex;gap:8px;align-items:center;border-top:1px solid var(--bd);padding:6px 0"><span style="flex:1">' + (d.muet ? "🔴 " : d.revoked_at ? "" : "🟢 ") + esc(d.name) + '</span><span class="meta">' + (d.revoked_at ? "révoquée" : "dernier envoi : " + esc(when(d.last_seen_at))) + "</span>" + (d.revoked_at ? "" : '<label style="margin:0"><input type="checkbox" data-coach="' + d.id + '"' + (d.coach ? " checked" : "") + '> Coach</label>' + (d.coach && (d.envoi || d.envoi_attente) ? '<label style="margin:0"><input type="checkbox" data-envoi="' + d.id + '"' + (d.envoi && !d.envoi_attente ? " checked" : "") + '> Envoi</label>' : "") + '<button type="button" class="d" data-revoke="' + d.id + '">Révoquer</button>') + "</div>").join("") || '<p class="empty">Aucun appareil.</p>';
    $$("[data-coach]", el).forEach((b) => b.onchange = async () => { if (b.checked && !confirm("Autoriser ce téléphone à lire tes tâches, tes alertes et tes messages à valider, et à agir dessus ?")) { b.checked = false; return; } await api("PUT", "comm-appareils/" + b.dataset.coach, { coach: b.checked }); toast(b.checked ? "Coach autorisé sur cet appareil" : "Coach coupé sur cet appareil"); });
    $$("[data-envoi]", el).forEach((b) => b.onchange = async () => { if (b.checked && !confirm("Autoriser ce téléphone à envoyer les messages WhatsApp que tu valides avec ton empreinte, directement dans Coach ?")) { b.checked = false; return; } await api("PUT", "comm-appareils/" + b.dataset.envoi, { envoi: b.checked }); toast(b.checked ? "Envoi autorisé dans Coach" : "Envoi coupé dans Coach"); });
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
  window.commFiche = ficheView;
}
/* eslint-enable no-undef */

// Script inséré dans la page /admin.
// qrMatrix passe en paramètre : le nom ne dépend pas du renommage fait par le bundler.
// Le bundler de wrangler (keepNames) insère des appels à __name() dans le code des fonctions :
// sérialisées dans la page, elles planteraient au chargement sans ce substitut local.
export const COMM_SCRIPT = `(()=>{const __name=(f)=>f;(${commClient.toString()})(${qrMatrix.toString()});})();`;
