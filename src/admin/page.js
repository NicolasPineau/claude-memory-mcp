import { COMM_NAV, COMM_SCRIPT } from "./comm-page.js";
import { CALLS_NAV, CALLS_SCRIPT } from "./calls-page.js";
import { MAX_BYTES } from "../config.js";

// ------------------------------------------------------------------ page d'administration
export const PAGE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

export const escHtml = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function adminPage(email) {
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Mémoire — administration</title>
<script>try{const t=localStorage.getItem("mem-theme");if(t)document.documentElement.dataset.theme=t}catch(_){}</script>
<style>
:root{color-scheme:light dark;
--bg:#f7f7f5;--bg2:#efeeea;--card:#ffffff;--txt:#1a1a19;--mut:#6f6e69;--faint:#a3a29c;--bd:#e6e4df;--bd2:#d6d4cd;
--acc:#d0643f;--acc2:#e98a5f;--accs:rgba(208,100,63,.10);--accr:rgba(208,100,63,.28);--ko:#d1453b;--ok:#2f8a57;
--sh1:0 1px 2px rgba(20,20,18,.05);--sh2:0 1px 2px rgba(20,20,18,.04),0 6px 20px -6px rgba(20,20,18,.10);--sh3:0 24px 60px -12px rgba(20,20,18,.30);
--r:14px;--r2:10px;--ease:cubic-bezier(.2,.7,.2,1);--glass:rgba(255,255,255,.72)}
@media(prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#0f0f10;--bg2:#18181a;--card:#161618;--txt:#ececea;--mut:#9d9c97;--faint:#6b6a66;--bd:#26262a;--bd2:#33333a;
--acc:#e8795a;--acc2:#f29a76;--accs:rgba(232,121,90,.13);--accr:rgba(232,121,90,.35);--ko:#f06b5f;--ok:#4cc38a;
--sh1:0 1px 0 rgba(255,255,255,.03) inset;--sh2:0 1px 0 rgba(255,255,255,.04) inset,0 8px 24px -8px rgba(0,0,0,.6);--sh3:0 30px 80px -10px rgba(0,0,0,.75);--glass:rgba(15,15,16,.72)}}
:root[data-theme=dark]{color-scheme:dark;--bg:#0f0f10;--bg2:#18181a;--card:#161618;--txt:#ececea;--mut:#9d9c97;--faint:#6b6a66;--bd:#26262a;--bd2:#33333a;
--acc:#e8795a;--acc2:#f29a76;--accs:rgba(232,121,90,.13);--accr:rgba(232,121,90,.35);--ko:#f06b5f;--ok:#4cc38a;
--sh1:0 1px 0 rgba(255,255,255,.03) inset;--sh2:0 1px 0 rgba(255,255,255,.04) inset,0 8px 24px -8px rgba(0,0,0,.6);--sh3:0 30px 80px -10px rgba(0,0,0,.75);--glass:rgba(15,15,16,.72)}
:root[data-theme=light]{color-scheme:light}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font:14.5px/1.55 "Inter var","Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;font-feature-settings:"cv11","ss01","tnum";
background:radial-gradient(1200px 500px at 85% -10%,var(--accs),transparent 60%),var(--bg);background-attachment:fixed;color:var(--txt);-webkit-font-smoothing:antialiased;letter-spacing:-.006em}
::selection{background:var(--accr)}
:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
::-webkit-scrollbar{width:10px;height:10px}::-webkit-scrollbar-thumb{background:var(--bd2);border-radius:99px;border:3px solid transparent;background-clip:padding-box}::-webkit-scrollbar-track{background:transparent}

/* --- coquille : barre latérale pleine hauteur */
.app{display:grid;grid-template-columns:var(--sbw,268px) minmax(0,1fr);min-height:100vh}
#sb{position:sticky;top:0;height:100vh;display:flex;flex-direction:column;gap:2px;padding:12px 10px 10px;border-right:1px solid var(--bd);
background:color-mix(in srgb,var(--bg2) 55%,var(--bg));overflow:hidden}
.brand{display:flex;align-items:center;gap:4px;padding:2px 2px 8px}
.brandb{flex:1;display:flex;align-items:center;gap:10px;height:38px;padding:0 6px;border:0;background:none;box-shadow:none;font-weight:680;font-size:.98rem;letter-spacing:-.02em;color:var(--txt)}
.brandb:hover{background:var(--bg2)}
.logo{display:grid;place-items:center;width:26px;height:26px;border-radius:8px;font-size:14px;background:linear-gradient(135deg,var(--acc2),var(--acc));box-shadow:0 4px 12px -4px var(--accr),inset 0 1px 0 rgba(255,255,255,.35)}
.sbsearch{position:relative;margin:0 2px 8px}
.sbsearch input{height:34px;padding-left:32px;padding-right:30px;font-size:.86rem;background:var(--card) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='15' height='15' fill='none' stroke='%23999' stroke-width='2' stroke-linecap='round'%3E%3Ccircle cx='6.5' cy='6.5' r='4.8'/%3E%3Cpath d='m10.2 10.2 3.4 3.4'/%3E%3C/svg%3E") no-repeat 10px 50%}
.sbsearch .kbd{position:absolute;right:8px;top:50%;transform:translateY(-50%);pointer-events:none}
.sbsearch input:focus+.kbd{display:none}
.sbnav{display:flex;flex-direction:column;gap:1px}
.sbnav a.nlien{text-decoration:none}
.sbnav button,.sbnav a.nlien{display:flex;align-items:center;gap:10px;height:32px;padding:0 8px;border:0;background:none;box-shadow:none;border-radius:8px;color:var(--mut);font-weight:520;font-size:.87rem;text-align:left}
.sbnav button svg,.sbnav a.nlien svg{width:16px;height:16px;flex:0 0 auto;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;opacity:.85}
.sbnav button .kbd{margin-left:auto;font-size:.62rem}
.sbnav button:hover,.sbnav a.nlien:hover{background:var(--bg2);color:var(--txt)}
.sbnav button.on{background:var(--card);color:var(--txt);box-shadow:var(--sh1),0 0 0 1px var(--bd)}
.sbsec{display:flex;align-items:center;gap:2px;margin:14px 4px 4px 8px;font-size:.68rem;font-weight:650;text-transform:uppercase;letter-spacing:.08em;color:var(--faint)}
.sbsec span{flex:1}
.ib.sm{width:24px;height:24px;border-radius:6px}.ib.sm svg,.ib svg{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
#pfilter{height:30px;margin:2px 2px 6px;font-size:.82rem}
#plist{flex:1;overflow:auto;margin:0 -4px;padding:0 4px 8px;scrollbar-width:thin}
.sbfoot{border-top:1px solid var(--bd);padding-top:8px;margin-top:4px}
.me{display:flex;align-items:center;gap:9px;padding:8px 8px 2px;font-size:.78rem;color:var(--mut);min-width:0}
.me .av{flex:0 0 auto;display:grid;place-items:center;width:26px;height:26px;border-radius:99px;background:linear-gradient(135deg,var(--bd2),var(--bg2));color:var(--txt);font-weight:700;font-size:.72rem;text-transform:uppercase;border:1px solid var(--bd)}
.me .em{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.me .out{margin-left:auto;flex:0 0 auto;display:grid;place-items:center;width:28px;height:28px;border-radius:8px;color:var(--mut)}.me .out:hover{background:var(--bg2);color:var(--ko)}.me .out svg{width:15px;height:15px}

/* --- arbre des projets */
.grp{margin-top:2px}
.gh{display:flex;align-items:center;gap:6px;width:100%;height:28px;padding:0 6px;border:0;background:none;box-shadow:none;border-radius:7px;color:var(--mut);font-size:.8rem;font-weight:620;text-align:left}
.gh:hover{background:var(--bg2);color:var(--txt)}
.gh .chev{width:12px;height:12px;flex:0 0 auto;transition:transform .18s var(--ease);opacity:.7}
.grp.closed>.gh .chev{transform:rotate(-90deg)}
.gh .gn{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gh .n{opacity:0;transition:opacity .15s}.gh:hover .n,.grp.closed>.gh .n{opacity:1}
.grp.closed>ul,.grp.closed>.grp{display:none}
.grp .grp{margin-left:12px}
#plist ul{list-style:none;margin:0 0 2px 12px;padding:0 0 0 6px;border-left:1px solid var(--bd)}
#plist li{position:relative;display:flex;align-items:center;gap:8px;height:30px;padding:0 8px;margin:1px 0;border-radius:7px;cursor:pointer;font-size:.86rem;color:var(--txt);transition:background .12s}
#plist li>span:first-child{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#plist li:hover{background:var(--bg2)}
#plist li.sel{background:var(--card);box-shadow:var(--sh1),0 0 0 1px var(--bd);font-weight:600}
#plist li.sel::before{content:"";position:absolute;left:-7px;top:7px;bottom:7px;width:2px;border-radius:2px;background:var(--acc)}
#plist li.sub{margin-left:14px}#plist li.sub::after{content:"";position:absolute;left:-9px;top:50%;width:7px;border-top:1px solid var(--bd)}
#plist li.orph{color:var(--mut);font-style:italic}
#plist li.arch{opacity:.55}#plist li.empty{cursor:default;color:var(--faint);font-size:.78rem;height:24px}#plist li.empty:hover{background:none}
#plist .dot{width:7px;height:7px;border-radius:99px;flex:0 0 auto;background:hsl(var(--h) 60% 55%)}
#plist li .n{opacity:.0;transition:opacity .12s}#plist li:hover .n,#plist li.sel .n{opacity:1}
.n{color:var(--faint);font-size:.72rem;white-space:nowrap;font-variant-numeric:tabular-nums}

/* --- contenu */
.content{min-width:0;display:flex;flex-direction:column}
main#main{width:100%;max-width:1060px;margin:0 auto;padding:34px 40px 80px}
.mtop{display:none}
#banner{margin:16px 40px 0;border-radius:12px;padding:11px 16px;font-weight:600;font-size:.88rem;box-shadow:var(--sh2)}
#scrim{display:none}
@media(max-width:1100px){main#main{padding:28px 28px 70px}}
@media(max-width:820px){.app{grid-template-columns:1fr}
#sb{position:fixed;z-index:40;left:0;top:0;width:min(300px,86vw);transform:translateX(-102%);transition:transform .25s var(--ease);box-shadow:var(--sh3);background:var(--bg)}
body.nav #sb{transform:none}body.nav #scrim{display:block;position:fixed;inset:0;z-index:39;background:rgba(0,0,0,.35)}
.mtop{display:flex;align-items:center;gap:8px;position:sticky;top:0;z-index:5;height:52px;padding:0 10px;background:var(--glass);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);border-bottom:1px solid var(--bd);font-weight:650}
main#main{padding:20px 16px 60px}#banner{margin:12px 16px 0}}

/* --- cartes */
section.card,.item{background:var(--card);border:1px solid var(--bd);border-radius:var(--r);box-shadow:var(--sh1)}
section.card{padding:22px 24px;margin-bottom:20px;animation:rise .35s var(--ease) both}
section.card:hover{box-shadow:var(--sh2)}
@keyframes rise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
h2{font-size:1.3rem;font-weight:680;letter-spacing:-.025em;margin:0 0 14px}
h3{font-size:.98rem;font-weight:650;letter-spacing:-.01em;margin:24px 0 10px}
.item{padding:14px 16px;margin:10px 0;border-radius:var(--r2);transition:border-color .15s,box-shadow .2s var(--ease),transform .2s var(--ease)}
.item:hover{border-color:var(--bd2);box-shadow:var(--sh2)}
.item .t{font-weight:620;letter-spacing:-.01em}
.meta{color:var(--mut);font-size:.79rem}
.item pre{white-space:pre-wrap;word-break:break-word;font:inherit;margin:8px 0 0;color:var(--txt);opacity:.92}
.item pre.clamp{max-height:220px;overflow-y:auto;mask-image:linear-gradient(#000 85%,transparent);-webkit-mask-image:linear-gradient(#000 85%,transparent)}
.item pre.clamp:hover{mask-image:none;-webkit-mask-image:none}
.empty{color:var(--faint);font-style:normal;font-size:.88rem}

/* --- formulaires */
label{display:block;font-size:.76rem;font-weight:560;color:var(--mut);margin:12px 0 5px;letter-spacing:.01em}
input,select,textarea{width:100%;font:inherit;padding:8px 11px;border:1px solid var(--bd);border-radius:9px;background:var(--card);color:var(--txt);
transition:border-color .15s,box-shadow .15s,background .15s;box-shadow:var(--sh1)}
input:hover,select:hover,textarea:hover{border-color:var(--bd2)}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--acc);box-shadow:0 0 0 3.5px var(--accs)}
input[type=checkbox],input[type=radio]{width:auto;box-shadow:none;accent-color:var(--acc)}
input[type=file]{padding:7px}input[type=file]::file-selector-button{font:inherit;border:1px solid var(--bd);background:var(--bg2);color:var(--txt);border-radius:7px;padding:4px 10px;margin-right:10px;cursor:pointer}
select{appearance:none;-webkit-appearance:none;padding-right:30px;background:var(--card) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' fill='none' stroke='%23999' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m3 4.5 3 3 3-3'/%3E%3C/svg%3E") no-repeat right 11px center}
textarea{min-height:96px;resize:vertical;line-height:1.55}textarea.big{min-height:170px}
fieldset{border:1px solid var(--bd)!important;border-radius:var(--r2)!important;background:var(--bg)}legend{padding:0 6px}
details summary{cursor:pointer;color:var(--acc);font-weight:600;margin:4px 0;list-style:none;display:flex;align-items:center;gap:6px;padding:4px 0}
details summary::-webkit-details-marker{display:none}
details summary::before{content:"";width:6px;height:6px;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(-45deg);transition:transform .2s var(--ease)}
details[open] summary::before{transform:rotate(45deg)}
progress{width:100%;margin-top:10px;display:none;height:6px;border:0;border-radius:99px;overflow:hidden;background:var(--bg2);accent-color:var(--acc)}

/* --- boutons */
button{font:inherit;font-size:.88rem;font-weight:540;padding:7px 14px;border:1px solid var(--bd);border-radius:9px;background:var(--card);color:var(--txt);cursor:pointer;white-space:nowrap;
box-shadow:var(--sh1);transition:background .15s,border-color .15s,box-shadow .15s,transform .1s}
button:hover{background:var(--bg2);border-color:var(--bd2)}
button:active{transform:translateY(1px)}
button.p{background:linear-gradient(180deg,var(--acc2),var(--acc));border-color:transparent;color:#fff;font-weight:620;
box-shadow:0 1px 0 rgba(255,255,255,.25) inset,0 4px 12px -4px var(--accr)}
button.p:hover{filter:brightness(1.06);background:linear-gradient(180deg,var(--acc2),var(--acc))}
button.d{color:var(--ko)}button.d:hover{background:color-mix(in srgb,var(--ko) 9%,transparent);border-color:color-mix(in srgb,var(--ko) 35%,transparent)}
button:disabled{opacity:.45;cursor:not-allowed;transform:none}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.row>*{flex:1}.row>button{flex:0}
.acts{display:flex;gap:6px;margin-top:10px;flex-wrap:wrap}.acts button{padding:5px 11px;font-size:.82rem}
.pen{padding:4px 7px;border:0;background:none;box-shadow:none;font-size:.9rem;line-height:1;opacity:.45;flex:0 0 auto;border-radius:7px}.pen:hover{opacity:1;background:var(--bg2)}

/* --- étiquettes, liens, tableaux */
.tag{display:inline-flex;align-items:center;font-size:.72rem;font-weight:560;padding:2px 9px;border-radius:99px;background:var(--bg2);color:var(--mut);border:1px solid var(--bd);margin:3px 4px 0 0;cursor:pointer;transition:all .15s}
.tag::before{content:"#";opacity:.5;margin-right:1px}
.tag:hover{background:var(--accs);border-color:var(--accr);color:var(--acc)}
.tsug{display:inline-flex;font-size:.72rem;padding:2px 9px;border-radius:99px;background:var(--accs);color:var(--acc);border:1px dashed var(--accr);margin:5px 4px 0 0;cursor:pointer}
.tsug:hover{border-style:solid}
a{color:var(--acc);text-decoration:none;text-underline-offset:3px}a:hover{text-decoration:underline}
mark{background:color-mix(in srgb,#f5c542 55%,transparent);color:inherit;border-radius:4px;padding:0 2px}
table{border-collapse:separate!important;border-spacing:0;font-size:.88rem}
th{font-size:.7rem;font-weight:650;text-transform:uppercase;letter-spacing:.06em;color:var(--faint);padding:8px 10px;border-bottom:1px solid var(--bd)}
td{padding:9px 10px;border-bottom:1px solid var(--bd);font-variant-numeric:tabular-nums}
tr:last-child td{border-bottom:0}tbody tr:hover td,tr:hover>td{background:var(--bg)}
code,kbd{font:.85em ui-monospace,"SF Mono",Menlo,monospace;background:var(--bg2);border:1px solid var(--bd);border-radius:5px;padding:1px 5px}

/* --- notifications */
#toast{position:fixed;bottom:24px;left:50%;transform:translateX(-50%);padding:11px 18px;border-radius:12px;background:var(--txt);color:var(--bg);display:none;z-index:20;
font-weight:560;font-size:.88rem;box-shadow:var(--sh3);animation:toast .3s var(--ease)}
@keyframes toast{from{opacity:0;transform:translate(-50%,10px) scale(.97)}to{opacity:1;transform:translate(-50%,0)}}

/* --- recherche rapide (Shift-Shift) */
#qs{position:fixed;inset:0;z-index:30;background:color-mix(in srgb,var(--bg) 40%,rgba(0,0,0,.45));-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);display:none;align-items:flex-start;justify-content:center;padding-top:13vh}
#qs .box{width:min(680px,92vw);max-height:70vh;display:flex;flex-direction:column;background:var(--card);border:1px solid var(--bd2);border-radius:16px;box-shadow:var(--sh3);overflow:hidden;animation:pop .22s var(--ease)}
@keyframes pop{from{opacity:0;transform:translateY(-8px) scale(.98)}to{opacity:1;transform:none}}
#qs input{border:0;border-bottom:1px solid var(--bd);border-radius:0;padding:18px 20px;font-size:1.08rem;background:var(--card);box-shadow:none}#qs input:focus{outline:none;box-shadow:none}
#qs .res{overflow:auto;padding:6px 8px 10px}#qs h4{font-size:.66rem;font-weight:650;text-transform:uppercase;letter-spacing:.08em;color:var(--faint);margin:12px 10px 4px}
#qs .r{padding:8px 12px;border-radius:9px;cursor:pointer;transition:background .1s}#qs .r:hover{background:var(--bg)}#qs .r.on{background:var(--accs);outline:0;box-shadow:inset 2px 0 0 var(--acc)}#qs .r .meta{display:block}
#qs .chips{display:flex;gap:6px;padding:10px 14px;border-bottom:1px solid var(--bd);background:var(--bg)}
#qs .chip{font-size:.76rem;padding:3px 11px;border-radius:99px;border:1px solid var(--bd);background:var(--card);color:var(--mut);box-shadow:none}
#qs .chip.on{background:var(--acc);border-color:var(--acc);color:#fff}
#qs .hint{padding:8px 18px;font-size:.72rem;color:var(--faint);border-top:1px solid var(--bd);background:var(--bg)}#qs .hint.ko{color:var(--ko)}

/* --- composants */
.sp{flex:1}
.ib{display:inline-grid;place-items:center;width:30px;height:30px;padding:0;border:0;background:none;box-shadow:none;color:var(--mut);border-radius:8px}
.ib:hover{background:var(--bg2);color:var(--txt)}.ib.d:hover{color:var(--ko);background:color-mix(in srgb,var(--ko) 10%,transparent)}
.ib svg{width:16px;height:16px}
section.card.hero{padding:0 0 24px;margin-bottom:26px;background:none;border:0;border-bottom:1px solid var(--bd);border-radius:0;box-shadow:none;animation:none}section.card.hero:hover{box-shadow:none}
.hero h2{font-size:1.85rem;letter-spacing:-.035em}
.crumbs{font-size:.78rem;color:var(--faint);margin-bottom:6px;display:flex;gap:6px;align-items:center;flex-wrap:wrap}.crumbs a{color:var(--mut)}
.hrow{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.hrow h2{margin:0;font-size:1.6rem}
.badge{display:inline-flex;align-items:center;gap:6px;font-size:.72rem;font-weight:620;padding:3px 10px;border-radius:99px;background:var(--bg2);color:var(--mut);border:1px solid var(--bd)}
.badge::before{content:"";width:6px;height:6px;border-radius:99px;background:currentColor}
.st-actif{color:var(--ok);background:color-mix(in srgb,var(--ok) 10%,transparent);border-color:color-mix(in srgb,var(--ok) 25%,transparent)}
.st-en-pause{color:#c48a12;background:color-mix(in srgb,#c48a12 10%,transparent);border-color:color-mix(in srgb,#c48a12 25%,transparent)}
.desc{margin:14px 0 0;white-space:pre-wrap;color:var(--txt);opacity:.9;max-width:78ch;line-height:1.6}
.stats{display:flex;gap:18px;flex-wrap:wrap;margin-top:16px;padding-top:14px;border-top:1px solid var(--bd);font-size:.82rem;color:var(--mut)}.stats b{color:var(--txt);font-weight:650}
.panel{margin-top:18px;padding:16px 18px;border:1px solid var(--bd);border-radius:var(--r2);background:var(--bg);animation:rise .25s var(--ease)}
section.panel{background:var(--card)}
.tb{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px}.tb h3{margin:0}
.tb input[type=search]{width:220px;height:32px;font-size:.84rem}
#ms{width:auto;height:32px;padding-top:0;padding-bottom:0;font-size:.84rem}
.cnt{display:inline-grid;place-items:center;min-width:22px;height:20px;padding:0 6px;margin-left:6px;border-radius:99px;background:var(--bg2);color:var(--mut);font-size:.72rem;font-weight:650;vertical-align:2px}
.seg{display:inline-flex;padding:3px;border-radius:10px;background:var(--bg2);gap:2px;flex-wrap:wrap}
.seg button{height:26px;padding:0 10px;font-size:.78rem;border:0;background:none;box-shadow:none;color:var(--mut);border-radius:7px}
.seg button.on{background:var(--card);color:var(--txt);box-shadow:var(--sh1),0 0 0 1px var(--bd)}
.kind{--h:20;display:inline-flex;align-items:center;font-size:.68rem;font-weight:650;letter-spacing:.02em;padding:2px 8px;border-radius:6px;flex:0 0 auto;
color:hsl(var(--h) 55% 40%);background:hsl(var(--h) 70% 50% / .11)}
:root[data-theme=dark] .kind{color:hsl(var(--h) 70% 72%)}@media(prefers-color-scheme:dark){:root:not([data-theme=light]) .kind{color:hsl(var(--h) 70% 72%)}}
.mem .mh{display:flex;align-items:center;gap:10px}.mem .mh .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.mem .ia{display:flex;gap:2px;opacity:0;transition:opacity .15s}.mem:hover .ia,.mem:focus-within .ia{opacity:1}
@media(hover:none){.mem .ia{opacity:1}}
@media(max-width:600px){.mem .mh{flex-wrap:wrap}.mem .mh{row-gap:4px}.mem .mh .meta{flex:1 0 60%;white-space:nowrap}.mem .mh .t{order:1;flex:1 1 140px}.mem .ia{order:2}}
.mem .tags{margin-top:6px}
.task{display:inline-flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px;font-size:.78rem;color:var(--mut);padding:4px 10px;border-radius:8px;background:var(--bg);border:1px solid var(--bd)}
.task.late{color:var(--ko);border-color:color-mix(in srgb,var(--ko) 30%,transparent)}
.fgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px}.fgrid .item{margin:0}.fgrid .item:has(form){grid-column:1/-1}
.file{display:flex;gap:12px;align-items:flex-start}.file .ext{flex:0 0 auto;display:grid;place-items:center;width:40px;height:46px;border-radius:8px;font-size:.62rem;font-weight:750;text-transform:uppercase;letter-spacing:.03em;
color:hsl(var(--h) 55% 42%);background:hsl(var(--h) 70% 50% / .12);border:1px solid hsl(var(--h) 60% 50% / .2)}
.file .fn{font-weight:600;word-break:break-all}.file .ia{display:flex;gap:2px;margin-left:auto}
.dz{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:26px;border:1.5px dashed var(--bd2);border-radius:var(--r2);background:var(--card);color:var(--mut);cursor:pointer;text-align:center;transition:all .15s}
.dz:hover,.dz.on{border-color:var(--acc);background:var(--accs);color:var(--acc)}.dz b{color:var(--txt)}.dz input{position:absolute;opacity:0;width:1px;height:1px;pointer-events:none}
#drop{position:fixed;inset:0;z-index:25;display:none;place-items:center;background:color-mix(in srgb,var(--acc) 12%,rgba(0,0,0,.25));-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);pointer-events:none}
#drop div{padding:26px 34px;border-radius:18px;background:var(--card);border:2px dashed var(--acc);color:var(--acc);font-weight:650;font-size:1.05rem;box-shadow:var(--sh3)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-top:18px}
.tile{padding:14px 16px;border-radius:var(--r2);background:var(--bg);border:1px solid var(--bd)}.tile b{display:block;font-size:1.55rem;font-weight:700;letter-spacing:-.03em;font-variant-numeric:tabular-nums}.tile span{font-size:.78rem;color:var(--mut)}
.pgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.pcard{padding:14px 16px;border:1px solid var(--bd);border-radius:var(--r2);background:var(--card);cursor:pointer;transition:all .2s var(--ease)}
.pcard:hover{border-color:var(--accr);box-shadow:var(--sh2);transform:translateY(-1px)}.pcard .t{font-weight:620}.pcard .meta{margin-top:4px}
.meter{padding:12px 0;border-bottom:1px solid var(--bd)}.meter:last-of-type{border-bottom:0}
.meter .l{display:flex;align-items:baseline;gap:8px;font-size:.88rem}.meter .v{margin-left:auto;font-variant-numeric:tabular-nums;font-weight:600}
.bar{position:relative;height:6px;margin-top:8px;border-radius:99px;background:var(--bg2);overflow:hidden}
.bar i{position:absolute;inset:0 auto 0 0;border-radius:99px;background:linear-gradient(90deg,var(--acc2),var(--acc));min-width:3px;transition:width .6s var(--ease)}
.bar.warn i{background:linear-gradient(90deg,#f0b23e,#d58a12)}.bar.ko i{background:var(--ko)}
.bar.acct{height:3px;margin-top:4px}.bar.acct i{background:var(--faint);opacity:.6}
.kbd{font:600 .7rem ui-monospace,Menlo,monospace;padding:1px 5px;border-radius:5px;border:1px solid var(--bd2);background:var(--card);color:var(--mut)}

/* --- alerte et listes d'administration */
#banner{background:color-mix(in srgb,var(--tone,var(--acc)) 10%,var(--card));color:color-mix(in srgb,var(--tone,var(--acc)) 80%,var(--txt));border:1px solid color-mix(in srgb,var(--tone,var(--acc)) 30%,transparent);border-left:3px solid var(--tone,var(--acc));box-shadow:var(--sh1)}
.item:has(>.acts){display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:14px;align-items:center}
.item:has(>.acts)>*{grid-column:1}
.item:has(>.acts)>.acts{grid-column:2;grid-row:1/span 6;margin:0;align-self:center}
.item>.acts button{background:none;box-shadow:none;border-color:transparent;color:var(--mut)}
.item>.acts button:hover{background:var(--bg2);border-color:var(--bd);color:var(--txt)}
.item>.acts button.d{color:var(--ko);opacity:.75}.item>.acts button.d:hover{opacity:1}
.item:has(>form){display:block}
@media(max-width:640px){.item:has(>.acts){display:block}.item>.acts{margin-top:8px}}

/* --- galaxie 3D */
main#main.full{max-width:none;padding:0;height:100vh;position:relative;overflow:hidden;background:#05060a}
@media(max-width:820px){main#main.full{height:calc(100vh - 52px)}}
#gx{position:absolute;inset:0}
.gxui{position:absolute;z-index:2;color:#e9e9ef}
.gxtop{top:18px;left:20px;right:20px;display:flex;gap:10px;align-items:center;pointer-events:none}
.gxtop>*{pointer-events:auto}
.gxtop h2{margin:0;font-size:1.15rem;letter-spacing:-.02em;color:#fff;text-shadow:0 2px 12px rgba(0,0,0,.6)}
.gxglass{background:rgba(18,18,28,.55);-webkit-backdrop-filter:blur(14px) saturate(160%);backdrop-filter:blur(14px) saturate(160%);border:1px solid rgba(255,255,255,.1);border-radius:12px;box-shadow:0 10px 40px -10px rgba(0,0,0,.7)}
.gxtop input{width:260px;height:36px;color:#fff;background:rgba(18,18,28,.55);border-color:rgba(255,255,255,.12);-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
.gxtop input::placeholder{color:rgba(255,255,255,.45)}
.gxtop button{height:36px;color:#e9e9ef;background:rgba(18,18,28,.55);border-color:rgba(255,255,255,.12);box-shadow:none;-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px)}
.gxtop button:hover{background:rgba(40,40,60,.7);border-color:rgba(255,255,255,.25)}
.gxtop button.on{border-color:var(--acc2);color:#fff}
.gxsug{position:absolute;top:58px;left:0;width:320px;max-height:50vh;overflow:auto;padding:6px}
.gxsug div{padding:7px 10px;border-radius:8px;cursor:pointer;font-size:.86rem}.gxsug div:hover,.gxsug div.on{background:rgba(255,255,255,.1)}.gxsug small{display:block;opacity:.55}
.gxcard{right:20px;bottom:20px;width:320px;padding:18px 18px 16px;animation:pop .25s var(--ease)}
.gxcard .k{font-size:.68rem;font-weight:650;text-transform:uppercase;letter-spacing:.08em;opacity:.6}
.gxcard h3{margin:4px 0 6px;font-size:1.15rem;color:#fff}
.gxcard p{margin:0 0 10px;font-size:.84rem;opacity:.75;line-height:1.5;max-height:7.5em;overflow:hidden}
.gxcard .st{display:flex;gap:14px;font-size:.8rem;opacity:.8;margin-bottom:12px}.gxcard .st b{color:#fff}
.gxcard .x{position:absolute;top:10px;right:10px;color:#fff;opacity:.6}.gxcard .x:hover{opacity:1;background:rgba(255,255,255,.1)}
.gxleg{left:20px;bottom:20px;padding:10px 14px;font-size:.76rem;display:flex;flex-direction:column;gap:5px;max-width:260px}
.gxleg span{display:flex;align-items:center;gap:8px;opacity:.85}.gxleg i{width:9px;height:9px;border-radius:99px;flex:0 0 auto;box-shadow:0 0 10px currentColor}
.gxhelp{opacity:.55;margin-top:4px}
.gxleg span.gxhelp{display:block;line-height:1.75}
.gxhelp kbd{display:inline-block;min-width:1.6em;padding:0 4px;margin:0 1px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.22);border-bottom-width:2px;border-radius:4px;font-family:inherit;font-size:.7rem;font-weight:600;line-height:1.4;text-align:center;color:#fff}
.gxload{inset:0;display:grid;place-items:center;font-size:.9rem;opacity:.7}
.scene-tooltip{font:600 .8rem/1.3 "Inter",system-ui,sans-serif!important;padding:6px 10px!important;border-radius:8px!important;background:rgba(18,18,28,.85)!important;border:1px solid rgba(255,255,255,.12)}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}
</style></head><body>
<div class="app">
<aside id="sb">
<div class="brand"><button type="button" id="home" class="brandb"><span class="logo">🧠</span><span>Mémoire</span></button><button type="button" id="theme" class="ib" title="Thème"></button></div>
<form id="sf" class="sbsearch"><input id="sq" type="search" placeholder="Rechercher…" autocomplete="off"><span class="kbd">/</span></form>
<nav class="sbnav" id="sbnav">
<button type="button" id="nhome" data-v="home"><svg viewBox="0 0 24 24"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1Z"/></svg>Accueil</button>
<button type="button" id="nqs" data-v="qs"><svg viewBox="0 0 24 24"><path d="M7 17 17 7M8 7h9v9"/></svg>Aller à…<span class="kbd">⇧⇧</span></button>
<button type="button" id="ntaches" data-v="taches"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>Tâches</button>
<button type="button" id="ngalaxie" data-v="galaxie"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="2.2"/><ellipse cx="12" cy="12" rx="10" ry="4.2" transform="rotate(-25 12 12)"/><circle cx="19.5" cy="6.5" r="1"/></svg>Galaxie</button>
${COMM_NAV}
${CALLS_NAV}
<a class="nlien" href="/admin/editeur"><svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16ZM13.5 6.5l4 4"/></svg>Éditeur</a>
<button type="button" id="nfichiers" data-v="fichiers"><svg viewBox="0 0 24 24"><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8Z"/><path d="M14 3v5h5"/></svg>Fichiers</button>
</nav>
<div class="sbsec"><span>Projets</span><button type="button" id="pfbtn" class="ib sm" title="Filtrer les projets"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/></svg></button><button type="button" id="newp" class="ib sm" title="Nouveau projet"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button></div>
<input id="pfilter" type="search" placeholder="Filtrer les projets…" autocomplete="off" hidden>
<div id="plist"></div>
<div class="sbfoot">
<nav class="sbnav sm">
<button type="button" id="ngroupes" data-v="groupes"><svg viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>Groupes</button>
<button type="button" id="ntypes" data-v="types"><svg viewBox="0 0 24 24"><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z"/><circle cx="7.5" cy="7.5" r="1.2"/></svg>Types</button>
<button type="button" id="ncles" data-v="cles"><svg viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 9.2-9.2M17 6l3 3M15 8l2 2"/></svg>Clés d'accès</button>
</nav>
<div class="me"><span class="av">${escHtml(String(email || "?").trim().charAt(0))}</span><span class="em">${escHtml(email)}</span><a class="out" href="/cdn-cgi/access/logout" title="Se déconnecter" aria-label="Se déconnecter"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg></a></div>
</div>
</aside>
<div class="content">
<div class="mtop"><button type="button" id="menu" class="ib" aria-label="Menu"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button><span>🧠 Mémoire</span></div>
<div id="banner" style="display:none"></div>
<main id="main"></main>
</div>
</div>
<div id="scrim"></div>
<div id="toast"></div><div id="drop"><div>Dépose tes fichiers pour les joindre</div></div>
<div id="qs"><div class="box"><input id="qsi" type="search" placeholder="Filtrer… (regex acceptées)" autocomplete="off" spellcheck="false"><div class="chips" id="qsc"><button type="button" class="chip" data-f="p">Projets</button><button type="button" class="chip" data-f="g">Groupes</button><button type="button" class="chip" data-f="m">Souvenirs</button></div><div class="res" id="qsr"></div><div class="hint" id="qsh">↑ ↓ choisir · Entrée ouvrir · Alt+1/2/3 filtres · Échap fermer</div></div></div>
<script>
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=(s)=>String(s??"").replace(/[&<>"']/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const STATUTS=["actif","en pause","termine","archive"],MAX=${MAX_BYTES};
const fmt=(n)=>n<1024?n+" o":n<1048576?Math.round(n/1024)+" Ko":(n/1048576).toFixed(1)+" Mo";
const day=(s)=>(s||"").slice(0,10);
let state={projets:[],sans:[],groupes:[],cur:null,types:[]};
// Types de souvenir (administrables) ; un type inconnu (ancien souvenir) reste proposé.
const kindNames=(cur)=>{const l=state.types.map((t)=>t.name);return cur&&!l.includes(cur)?[...l,cur]:l};
const gpath=(id)=>(state.groupes.find((g)=>g.id===id)||{}).chemin||"?";
function toast(m,ko){const t=$("#toast");t.textContent=(ko?"⚠ ":"✓ ")+m;t.style.background=ko?"var(--ko)":"";t.style.color=ko?"#fff":"";t.style.display="none";void t.offsetWidth;t.style.display="block";clearTimeout(t._h);t._h=setTimeout(()=>t.style.display="none",ko?5000:2200)}
$(".out").onclick=async(e)=>{e.preventDefault();try{await fetch("/admin/entree/sortir",{method:"POST"})}finally{location.href="/cdn-cgi/access/logout"}};
async function api(method,path,body){const o={method,headers:{}};if(body instanceof FormData)o.body=body;else if(body!==undefined){o.headers["Content-Type"]="application/json";o.body=JSON.stringify(body)}
const r=await fetch("/admin/api/"+path,o);let j;try{j=await r.json()}catch(_){j={ok:false,erreur:"Réponse inattendue ("+r.status+"). Session expirée ? Recharge la page."}}
if(r.status===401&&confirm("Administration verrouillée. Recharger la page pour valider avec ton empreinte ?\\nUn texte non enregistré sera perdu."))location.reload();
if(!r.ok||j.ok===false){toast(j.erreur||"Erreur",true);throw new Error(j.erreur)}return j}
const opts=(list,cur)=>list.map((v)=>'<option'+(v===cur?" selected":"")+">"+esc(v)+"</option>").join("");
const projOpts=(cur)=>'<option value="">— aucun projet —</option>'+state.projets.map((p)=>'<option value="'+p.id+'"'+(p.id===cur?" selected":"")+">"+esc(p.name)+" ("+esc(gpath(p.group_id))+")</option>").join("");
const pname=(id)=>(state.projets.find((p)=>p.id===id)||{}).name;
const parentOpts=(self,cur)=>'<option value="">— aucun (projet principal) —</option>'+state.projets.filter((p)=>!p.parent_id&&(!self||p.id!==self.id)).map((p)=>'<option value="'+p.id+'"'+(p.id===cur?" selected":"")+">"+esc(p.name)+" ("+esc(gpath(p.group_id))+")</option>").join("");
const groupOpts=(cur,empty)=>(empty?'<option value="">'+esc(empty)+"</option>":"")+state.groupes.map((g)=>'<option value="'+g.id+'"'+(g.id===cur?" selected":"")+">"+esc(g.chemin)+"</option>").join("");

async function loadProjets(){const [g,j,tc,ty,tg]=await Promise.all([api("GET","groupes"),api("GET","projets"),api("GET","taches-config"),api("GET","types-souvenirs"),api("GET","tags")]);state.tconf=tc;state.types=ty.types;state.tags=tg.tags;state.groupes=g.groupes;state.maxDepth=g.profondeur_max;state.projets=j.projets;state.sans=j.sans_projet;renderList()}
// Recherche sans accents ni majuscules.
const norm=(x)=>String(x??"").normalize("NFD").replace(/[\\u0300-\\u036f]/g,"").toLowerCase();
function renderList(){state.drop=null;if(GX&&state.view!=="galaxie"||GX&&state.cur){GX._destructor()}if(state.view!=="galaxie"||state.cur)$("#main").classList.remove("full");markNav();const f=norm(state.filter||"").trim(),hit=(p)=>!f||norm(p.name).includes(f)||norm(gpath(p.group_id)).includes(f);
const act=state.projets.filter((p)=>p.status!=="archive"&&hit(p)),arc=state.projets.filter((p)=>p.status==="archive"&&hit(p));
const cnt=(p)=>'<span class="n">'+p.n_souvenirs+(p.n_fichiers?" · "+p.n_fichiers+"📎":"")+"</span>";
const li=(p,cls,lab)=>'<li data-k="p:'+p.id+'" class="'+(state.cur==="p:"+p.id?"sel ":"")+(p.status==="archive"?"arch ":"")+(cls||"")+'" title="'+esc(p.name+" — "+gpath(p.group_id))+'"><span>'+esc(lab||p.name)+"</span>"+cnt(p)+"</li>";
const ids=new Set(act.map((p)=>p.id)),kids=(p)=>act.filter((c)=>c.parent_id===p.id);
const closed=new Set(JSON.parse(localStorage.getItem("mem-closed")||"[]")),chev='<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
const curG=(()=>{const p=state.cur&&state.cur.startsWith("p:")&&state.projets.find((x)=>"p:"+x.id===state.cur);return p?p.group_id:state.cur&&state.cur.startsWith("o:")?Number(state.cur.slice(2)):null})();
const has=(g)=>act.some((p)=>p.group_id===g.id)||(!f&&state.sans.some((x)=>x.group_id===g.id))||state.groupes.some((c)=>c.parent_id===g.id&&has(c));
const total=(g)=>act.filter((p)=>p.group_id===g.id).length+state.groupes.filter((c)=>c.parent_id===g.id).reduce((n,c)=>n+total(c),0);
const ancestors=(id)=>{const out=new Set();let g=state.groupes.find((x)=>x.id===id);while(g){out.add(g.id);g=state.groupes.find((x)=>x.id===g.parent_id)}return out},open=curG?ancestors(curG):new Set();
const grp=(g)=>{if(f&&!has(g))return"";const ps=act.filter((p)=>p.group_id===g.id&&!(p.parent_id&&ids.has(p.parent_id))),o=f?null:state.sans.find((x)=>x.group_id===g.id);
const isClosed=!f&&closed.has(g.id)&&!open.has(g.id);
return '<div class="grp'+(isClosed?" closed":"")+'" data-g="'+g.id+'"><button type="button" class="gh" title="'+esc(g.chemin)+'">'+chev+'<span class="dot" style="--h:'+hue(g.chemin)+'"></span><span class="gn">'+esc(g.nom)+'</span><span class="n">'+total(g)+"</span></button>"+
(ps.length||o?"<ul>"+ps.map((p)=>li(p)+kids(p).map((c)=>li(c,"sub")).join("")).join("")+(o?'<li data-k="o:'+g.id+'" class="orph'+(state.cur==="o:"+g.id?" sel":"")+'"><span>Sans projet</span><span class="n">'+o.n_souvenirs+"</span></li>":"")+"</ul>":"")+
state.groupes.filter((c)=>c.parent_id===g.id).map(grp).join("")+"</div>"};
let h=state.groupes.filter((g)=>!g.parent_id).map(grp).join("");
if(arc.length)h+='<div class="grp'+(f||closed.has("arch")?"":" closed")+(f?"":"")+'" data-g="arch"><button type="button" class="gh">'+chev+'<span class="gn">Archivés</span><span class="n">'+arc.length+"</span></button><ul>"+arc.map((p)=>li(p)).join("")+"</ul></div>";
if(f&&!h)h='<p class="empty" style="padding:8px">Aucun projet.</p>';$("#plist").innerHTML=h;
$$("#plist .gh").forEach((b)=>b.onclick=()=>{const d=b.parentElement,k=d.dataset.g==="arch"?"arch":Number(d.dataset.g);d.classList.toggle("closed");
const c=new Set(JSON.parse(localStorage.getItem("mem-closed")||"[]"));if(k==="arch")(d.classList.contains("closed")?c.delete(k):c.add(k));else(d.classList.contains("closed")?c.add(k):c.delete(k));localStorage.setItem("mem-closed",JSON.stringify([...c]))});
$$("#plist li[data-k]").forEach((l)=>l.onclick=()=>{document.body.classList.remove("nav");const [t,id]=l.dataset.k.split(":");t==="p"?openProjet(Number(id)):openOrphans(Number(id))})}

// Suggestions de tags : pendant la saisie, les tags existants qui correspondent ; champ vide, les plus utilisés du projet.
function bindTagSuggest(root){$$('input[name="tags"]',root).forEach((inp)=>{const box=inp.nextElementSibling;if(!box||!box.hasAttribute("data-tagsug"))return;let list=[];
const parts=()=>inp.value.split(","),cur=()=>norm(parts().pop().trim());
const render=()=>{const ps=parts(),c=cur(),have=new Set(ps.slice(0,-1).map((x)=>norm(x.trim())));let lab;
if(c){list=(state.tags||[]).filter((t)=>norm(t.name).includes(c)&&!have.has(norm(t.name))&&norm(t.name)!==c).sort((a,b)=>(norm(b.name).startsWith(c)-norm(a.name).startsWith(c))||b.n-a.n).slice(0,8);lab="Suggestions"}
else{const pt=(state.projTags||[]).filter((t)=>!have.has(norm(t.name)));list=(pt.length?pt:(state.tags||[]).filter((t)=>!have.has(norm(t.name)))).slice(0,8);lab=pt.length?"Fréquents dans ce projet":"Les plus utilisés"}
box.innerHTML=list.length?'<span class="meta">'+lab+" : </span>"+list.map((t)=>'<span class="tsug" data-sug="'+esc(t.name)+'">'+esc(t.name)+"</span>").join(""):""};
const pick=(name)=>{const ps=parts();ps[ps.length-1]=name;inp.value=ps.map((x)=>x.trim()).filter(Boolean).join(", ")+", ";inp.focus();render()};
box.onmousedown=(e)=>{const c=e.target.closest("[data-sug]");if(c){e.preventDefault();pick(c.dataset.sug)}};
inp.addEventListener("input",render);inp.addEventListener("focus",render);
inp.addEventListener("keydown",(e)=>{if((e.key==="Enter"||e.key==="Tab")&&cur()&&list.length){e.preventDefault();pick(list[0].name)}});render()})}
function taskFields(t){t=t||{};const c=state.tconf||{niveaux:[],types:[]},dl=c.niveaux.find((l)=>l.is_default),dt=c.types.find((x)=>x.is_default);
const sel=(n,list,cur)=>'<select name="'+n+'">'+list.map((x)=>"<option"+(x.name===cur?" selected":"")+">"+esc(x.name)+"</option>").join("")+"</select>";
return '<fieldset data-task style="border:1px solid var(--bd);border-radius:8px;margin-top:10px;padding:4px 12px 10px"><legend class="meta">Tâche</legend><div class="row"><div><label>Date</label><input name="t_date" type="date" value="'+esc(t.date||"")+'"></div><div><label>Heure (facultative)</label><input name="t_heure" type="time" value="'+esc(t.heure||"")+'"></div><div><label>Criticité</label>'+sel("t_crit",c.niveaux,t.criticite||(dl&&dl.name))+"</div></div>"+
'<div class="row"><div><label>Type</label>'+sel("t_type",c.types,t.type||(dt&&dt.name))+'</div><div><label>Statut</label><select name="t_statut">'+Object.keys(TSTAT).map((k)=>'<option value="'+k+'"'+((t.statut||"a_faire")===k?" selected":"")+">"+TSTAT[k]+"</option>").join("")+'</select></div><div><label>Récurrence (ex. 1 mois)</label><input name="t_rec" value="'+esc(t.recurrence||"")+'"></div></div></fieldset>'}
function memForm(m,pid,gid){m=m||{};return '<label>Titre</label><input name="titre" value="'+esc(m.title)+'" required><label>Contenu</label><textarea name="contenu" class="big" required>'+esc(m.content)+'</textarea>'+
'<div class="row"><div><label>Tags (séparés par des virgules)</label><input name="tags" autocomplete="off" value="'+esc((m.tags||[]).join(", "))+'"><div data-tagsug></div></div><div><label>Type</label><select name="type">'+opts(kindNames(m.kind||"note"),m.kind||"note")+'</select></div></div>'+
'<div class="row"><div><label>Projet</label><select name="projet_id">'+projOpts(pid)+'</select></div><div><label>Groupe (si aucun projet)</label><select name="groupe_id">'+groupOpts(gid)+"</select></div></div>"+taskFields(m.tache)}
const memData=(f)=>{const o={titre:f.titre.value,contenu:f.contenu.value,type:f.type.value,projet_id:f.projet_id.value?Number(f.projet_id.value):null,groupe_id:Number(f.groupe_id.value),tags:f.tags.value.split(",").map((s)=>s.trim()).filter(Boolean)};
if(o.type==="tache")o.tache={echeance:f.t_date.value?f.t_date.value+(f.t_heure.value?" "+f.t_heure.value:""):"",criticite:f.t_crit.value,type:f.t_type.value,statut:f.t_statut.value,recurrence:f.t_rec.value};return o};
// Les champs de tâche ne s'affichent que pour le type « tache ».
function bindTaskToggle(root){$$("form",root).concat(root.tagName==="FORM"?[root]:[]).forEach((f)=>{if(!f.type||!f.type.options)return;const fs=$("[data-task]",f);if(!fs)return;const upd=()=>fs.style.display=f.type.value==="tache"?"":"none";f.type.addEventListener("change",upd);upd()})}

const TSTAT={a_faire:"à faire",silencieux:"silencieuse",fait:"faite",annule:"annulée"};
const frDate=(d)=>d?d.slice(8,10)+"/"+d.slice(5,7)+"/"+d.slice(0,4):"";
function taskMeta(t){return '<div class="meta">⏰ '+(t.date?esc(frDate(t.date)+(t.heure?" "+t.heure:"")):"sans échéance")+" · "+esc(t.criticite)+" · "+esc(t.type)+" · "+esc(TSTAT[t.statut]||t.statut)+(t.recurrence?" · ↻ "+esc(t.recurrence):"")+(t.synchro?" · 📅 Google":"")+"</div>"}

const IC={open:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6v18h12V7Z"/><path d="M9 12h6M9 16h6"/></svg>',edit:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
del:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>',
dl:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
gear:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>',
sun:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
moon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>',
auto:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor"/></svg>'};
const hue=(k)=>{let h=0;for(const c of String(k||""))h=(h*31+c.charCodeAt(0))%360;return h};
const ago=(x)=>{const t=Date.parse(String(x||"").replace(" ","T"));if(!t)return day(x);const d=(Date.now()-t)/1000;
return d<60?"à l'instant":d<3600?"il y a "+Math.floor(d/60)+" min":d<86400?"il y a "+Math.floor(d/3600)+" h":d<86400*2?"hier":d<86400*30?"il y a "+Math.floor(d/86400)+" j":frDate(day(x))};
const kindTag=(k)=>'<span class="kind" style="--h:'+hue(k)+'">'+esc(k)+"</span>";
function taskPill(t){const late=t.date&&t.statut==="a_faire"&&t.date<new Date().toISOString().slice(0,10);
return '<div class="task'+(late?" late":"")+'">⏰ '+(t.date?esc(frDate(t.date)+(t.heure?" "+t.heure:"")):"sans échéance")+" · "+esc(t.criticite)+" · "+esc(t.type)+" · "+esc(TSTAT[t.statut]||t.statut)+(t.recurrence?" · ↻ "+esc(t.recurrence):"")+(t.synchro?" · 📅 Google":"")+"</div>"}
// Tris des souvenirs d'un projet ; le choix est retenu sur l'appareil. À égalité, l'ordre du serveur (dernière modification) reste.
const byTxt=(k)=>(a,b)=>String(a[k]||"").localeCompare(String(b[k]||"")),byTitle=(a,b)=>String(a.title||"").localeCompare(String(b.title||""),"fr",{numeric:true}),bySize=(a,b)=>(a.content||"").length-(b.content||"").length,rev=(f)=>(a,b)=>f(b,a);
const MTRI={maj:["Modifiés récemment",rev(byTxt("updated_at"))],"maj-asc":["Modifiés il y a longtemps",byTxt("updated_at")],cree:["Créés récemment",rev(byTxt("created_at"))],"cree-asc":["Créés il y a longtemps",byTxt("created_at")],
taille:["Les plus longs",rev(bySize)],"taille-asc":["Les plus courts",bySize],titre:["Titre A → Z",byTitle],"titre-desc":["Titre Z → A",rev(byTitle)]};
const memTri=(l,k)=>[...l].sort((MTRI[k]||MTRI.maj)[1]);
const triLu=()=>{try{const k=localStorage.getItem("mem-tri");return MTRI[k]?k:"maj"}catch(_){return "maj"}};
function memItem(s){return '<div class="item mem" data-mid="'+s.id+'" data-kind="'+esc(s.kind)+'" data-q="'+esc(norm(s.title+" "+s.content+" "+s.tags.join(" ")))+'"><div class="mh">'+kindTag(s.kind)+'<span class="t">'+esc(s.title)+'</span>'+
'<span class="meta" title="#'+s.id+" · modifié le "+esc(String(s.updated_at||"").slice(0,16).replace("T"," "))+(s.source?" · "+esc(s.source):"")+'">'+esc(ago(s.updated_at))+" · "+(s.content||"").length.toLocaleString("fr-FR")+' car.</span>'+
'<span class="ia"><a class="ib" href="/admin/editeur#s-'+s.id+'" title="Ouvrir dans l&#39;éditeur" aria-label="Ouvrir dans l&#39;éditeur">'+IC.open+'</a><button type="button" class="ib" data-a="fold" title="Tout déployer" aria-label="Tout déployer" hidden>⤢</button><button type="button" class="ib" data-a="edit" title="Modifier" aria-label="Modifier">'+IC.edit+'</button><button type="button" class="ib d" data-a="del" title="Supprimer" aria-label="Supprimer">'+IC.del+"</button></span></div>"+
(s.tache?taskPill(s.tache):"")+(s.tags.length?'<div class="tags">'+s.tags.map((t)=>'<span class="tag" data-tag="'+esc(t)+'">'+esc(t)+"</span>").join("")+"</div>":"")+
'<pre class="clamp">'+esc(s.content)+"</pre></div>"}

function fileItem(f){const ext=(String(f.filename).split(".").pop()||"?").slice(0,4),u="/admin/fichiers/"+encodeURIComponent(f.id);
return '<div class="item" data-fid="'+esc(f.id)+'"><div class="file"><span class="ext" style="--h:'+hue(ext)+'">'+esc(ext)+'</span><div style="min-width:0;flex:1"><a class="fn" href="'+u+'?voir" target="_blank" rel="noopener">'+esc(f.filename)+'</a>'+
'<div class="meta">'+fmt(f.size)+" · "+esc(ago(f.created_at))+(f.memory_id?" · souvenir #"+f.memory_id:"")+"</div>"+(f.description?'<div class="meta">'+esc(f.description)+"</div>":"")+"</div>"+
'<span class="ia">'+(/\\.(md|markdown|txt)$/i.test(f.filename)?'<a class="ib" href="/admin/editeur#f-'+esc(f.id)+'" title="Ouvrir dans l&#39;éditeur" aria-label="Ouvrir dans l&#39;éditeur">'+IC.open+"</a>":"")+'<a class="ib" href="'+u+'" title="Télécharger" aria-label="Télécharger">'+IC.dl+'</a><button type="button" class="ib" data-a="fedit" title="Modifier" aria-label="Modifier">'+IC.edit+'</button><button type="button" class="ib d" data-a="fdel" title="Supprimer" aria-label="Supprimer">'+IC.del+"</button></span></div></div>"}

const openProjet=(pid)=>openView("p:"+pid,"projets/"+pid);
const openOrphans=(gid)=>openView("o:"+gid,"projets/0?groupe="+gid);
async function openView(key,path){setRoute(key.startsWith("p:")?"projet/"+key.slice(2):"sans-projet/"+key.slice(2));state.cur=key;renderList();const j=await api("GET",path);const p=j.projet,gid=j.groupe_id,reload=()=>openView(key,path);
const kids=p?state.projets.filter((c)=>c.parent_id===p.id):[],nm=j.souvenirs.length,nfi=j.fichiers.length;
let h='<section class="card hero">';
const acts='<span class="sp"></span><button type="button" class="p" data-open="mf">+ Souvenir</button><button type="button" data-open="ff">+ Fichier</button>';
if(p){h+='<div class="crumbs">'+esc(gpath(p.group_id))+(p.parent_id?' <span>›</span> <a href="#" id="pparent">'+esc(pname(p.parent_id))+"</a>":"")+"</div>"+
'<div class="hrow"><h2>'+esc(p.name)+'</h2><span class="badge st-'+esc(String(p.status).replace(/ /g,"-"))+'">'+esc(p.status)+"</span>"+acts+'<button type="button" class="ib" data-open="pf" title="Modifier le projet" aria-label="Modifier le projet">'+IC.gear+"</button></div>"+
'<div class="desc">'+(p.description?esc(p.description):'<span class="empty">Pas encore de description. Elle est lue en premier par Claude : clique sur ⚙ pour l\\'écrire.</span>')+"</div>"+
'<div class="stats"><span><b>'+nm+"</b> souvenir"+(nm>1?"s":"")+"</span><span><b>"+nfi+"</b> fichier"+(nfi>1?"s":"")+"</span>"+(kids.length?"<span>Sous-projets : "+kids.map((c)=>'<a href="#" data-sp="'+c.id+'">'+esc(c.name)+"</a>").join(", ")+"</span>":"")+
'<span class="sp"></span><span>Créé le '+esc(frDate(day(p.created_at)))+" · actif "+esc(ago(p.updated_at))+"</span></div>"+
'<div class="panel" id="ppf" hidden><form id="pf"><div class="row"><div><label>Nom</label><input name="nom" value="'+esc(p.name)+'" required></div><div><label>Statut</label><select name="statut">'+opts(STATUTS,p.status)+'</select></div><div><label>Groupe</label><select name="groupe_id">'+groupOpts(p.group_id)+'</select></div></div>'+
(kids.length?"":'<label>Projet parent (en fait un sous-projet ; il prend le groupe du parent)</label><select name="parent_id">'+parentOpts(p,p.parent_id)+"</select>")+
'<label>Description (résumé vivant du projet, lu en premier par Claude)</label><textarea name="description" class="big">'+esc(p.description)+'</textarea>'+
'<div class="acts"><button class="p">Enregistrer</button><button type="button" data-close="pf">Annuler</button><span class="sp"></span><button type="button" id="pdel" class="d">Supprimer le projet</button></div></form></div>'}
else h+='<div class="crumbs">'+esc(gpath(gid))+'</div><div class="hrow"><h2>Sans projet</h2>'+acts+'</div><p class="meta" style="margin:8px 0 0">Souvenirs et fichiers de ce groupe rattachés à aucun projet.</p>';
h+='</section><section class="card panel" id="pmf" hidden><div class="tb"><h3>Nouveau souvenir</h3><span class="sp"></span><button type="button" class="ib" data-close="mf" title="Fermer (Échap)">✕</button></div><form id="mf">'+memForm(null,p?p.id:null,gid)+'<div class="acts"><button class="p">Ajouter</button><button type="button" data-close="mf">Annuler</button></div></form></section>'+
'<section class="card panel" id="pff" hidden><div class="tb"><h3>Joindre des fichiers</h3><span class="sp"></span><button type="button" class="ib" data-close="ff" title="Fermer (Échap)">✕</button></div><form id="ff"><label class="dz"><input type="file" name="fichier" multiple required><b>Glisse des fichiers ici</b><span>ou clique pour choisir · '+(MAX/1048576)+' Mo max chacun</span><span class="meta" data-names></span></label><label>Description</label><input name="description" placeholder="Facultatif"><div class="acts"><button class="p">Envoyer</button><button type="button" data-close="ff">Annuler</button></div><progress max="100" value="0"></progress></form></section>'+
'<section class="card"><div class="tb"><h3>Souvenirs<span class="cnt" id="mcnt">'+nm+'</span></h3><span class="sp"></span>'+(nm>3?'<input id="mq" type="search" placeholder="Filtrer…" autocomplete="off">':"")+
(nm>1?'<select id="ms" aria-label="Trier les souvenirs" title="Trier les souvenirs">'+Object.keys(MTRI).map((k)=>'<option value="'+k+'"'+(k===triLu()?" selected":"")+">"+MTRI[k][0]+"</option>").join("")+"</select>":"")+
([...new Set(j.souvenirs.map((x)=>x.kind))].length>1?'<div class="seg" id="mk"><button type="button" class="on" data-k="">Tous</button>'+[...new Set(j.souvenirs.map((x)=>x.kind))].map((k)=>'<button type="button" data-k="'+esc(k)+'">'+esc(k)+"</button>").join("")+"</div>":"")+
'</div><div id="mems">'+(memTri(j.souvenirs,triLu()).map(memItem).join("")||'<p class="empty">Aucun souvenir pour l\\'instant. Appuie sur <span class="kbd">n</span> pour en ajouter un.</p>')+'</div><p class="empty" id="mnone" hidden>Aucun souvenir ne correspond.</p></section>'+
'<section class="card"><div class="tb"><h3>Fichiers<span class="cnt">'+nfi+'</span></h3></div><div id="files" class="fgrid">'+(j.fichiers.map(fileItem).join("")||'<p class="empty">Aucun fichier. Glisse-en un n\\'importe où sur la page.</p>')+"</div></section>";
const cnt={};for(const x of j.souvenirs)for(const t of x.tags)cnt[t]=(cnt[t]||0)+1;state.projTags=Object.entries(cnt).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([name,n])=>({name,n}));
$("#main").innerHTML=h;bindTaskToggle($("#main"));bindTagSuggest($("#main"));if($("#pparent"))$("#pparent").onclick=(e)=>{e.preventDefault();openProjet(p.parent_id)};const mems=Object.fromEntries(j.souvenirs.map((s)=>[s.id,s])),files=Object.fromEntries(j.fichiers.map((f)=>[f.id,f]));
$$("#main [data-sp]").forEach((a)=>a.onclick=(e)=>{e.preventDefault();openProjet(Number(a.dataset.sp))});
$$("#main [data-open]").forEach((b)=>b.onclick=()=>togglePanel(b.dataset.open));$$("#main [data-close]").forEach((b)=>b.onclick=()=>togglePanel(b.dataset.close,false));
const mq=$("#mq"),mk=$("#mk"),filt=()=>{const q=norm(mq?mq.value:"").trim(),k=mk?$(".on",mk).dataset.k:"";let n=0;
$$("#mems [data-mid]").forEach((el)=>{const v=(!q||el.dataset.q.includes(q))&&(!k||el.dataset.kind===k);el.hidden=!v;n+=v});$("#mcnt").textContent=n;$("#mnone").hidden=!!n||!j.souvenirs.length};
const ms=$("#ms");if(ms)ms.onchange=()=>{try{localStorage.setItem("mem-tri",ms.value)}catch(_){}const box=$("#mems"),els=Object.fromEntries($$("[data-mid]",box).map((el)=>[el.dataset.mid,el]));for(const s of memTri(j.souvenirs,ms.value))if(els[s.id])box.append(els[s.id])};
if(mq)mq.oninput=filt;if(mk)$$("button",mk).forEach((b)=>b.onclick=()=>{$$("button",mk).forEach((x)=>x.classList.toggle("on",x===b));filt()});
const fin=$('#ff input[type=file]'),dz=$("#ff .dz");fin.onchange=()=>{$("[data-names]",dz).textContent=[...fin.files].map((x)=>x.name).join(", ")};
dz.ondragover=(e)=>{e.preventDefault();dz.classList.add("on")};dz.ondragleave=()=>dz.classList.remove("on");
state.drop=(files)=>{fin.files=files;fin.onchange();togglePanel("ff",true);$("#ff").requestSubmit()};
if(p){
$("#pf").onsubmit=async(e)=>{e.preventDefault();const f=e.target,np=f.parent_id?(f.parent_id.value?Number(f.parent_id.value):null):undefined;
const ng=np?(state.projets.find((x)=>x.id===np)||{}).group_id:Number(f.groupe_id.value);
if(ng!==p.group_id&&!confirm("Déplacer « "+p.name+" » vers "+gpath(ng)+" ?\\nSes souvenirs et fichiers suivent. Les clés qui n'ont pas accès à ce groupe ne le verront plus."))return;
const body={nom:f.nom.value,statut:f.statut.value,description:f.description.value,groupe_id:ng};if(np!==undefined)body.parent_id=np;await api("PATCH","projets/"+p.id,body);toast("Projet enregistré");await loadProjets();reload()};
$("#pdel").onclick=async()=>{if(!confirm("Supprimer le projet « "+p.name+" » ?\\nSes souvenirs et fichiers sont conservés, sans projet, dans le même groupe."))return;await api("DELETE","projets/"+p.id);toast("Projet supprimé");await loadProjets();openOrphans(p.group_id)}}
$("#mf").onsubmit=async(e)=>{e.preventDefault();await api("POST","souvenirs",memData(e.target));toast("Souvenir ajouté");await loadProjets();reload()};
$("#ff").onsubmit=(e)=>{e.preventDefault();const f=e.target,fd=new FormData();const list=[...f.fichier.files];
for(const x of list)if(x.size>MAX)return toast("« "+x.name+" » dépasse "+(MAX/1048576)+" Mo",true);
list.forEach((x)=>fd.append("fichier",x));fd.append("description",f.description.value);if(p)fd.append("projet_id",p.id);else fd.append("groupe_id",gid);
const pg=$("progress",f),bt=$("button",f);pg.style.display="block";bt.disabled=true;const x=new XMLHttpRequest();x.open("POST","/admin/api/fichiers");
x.upload.onprogress=(ev)=>ev.lengthComputable&&(pg.value=ev.loaded/ev.total*100);
x.onload=async()=>{bt.disabled=false;let r;try{r=JSON.parse(x.responseText)}catch(_){r={ok:false,erreur:"Réponse inattendue ("+x.status+")"}}
if(!r.ok)return toast(r.erreur,true);toast(r.fichiers.length+" fichier(s) envoyé(s)");await loadProjets();reload()};
x.onerror=()=>{bt.disabled=false;toast("Erreur réseau",true)};x.send(fd)};
bindItems(mems,files,reload)}

function bindItems(mems,files,reload){
$$("#main [data-mid]").forEach((el)=>{const s=mems[el.dataset.mid];if(!s)return;
$('[data-a="edit"]',el)&&($('[data-a="edit"]',el).onclick=()=>{el.innerHTML='<form>'+memForm(s,s.project_id,s.group_id)+'<div class="acts"><button class="p">Enregistrer</button><button type="button" data-a="cancel">Annuler</button></div></form>';
bindTaskToggle(el);bindTagSuggest(el);$("form",el).onsubmit=async(e)=>{e.preventDefault();await api("PATCH","souvenirs/"+s.id,memData(e.target));toast("Souvenir modifié");await loadProjets();reload()};$('[data-a="cancel"]',el).onclick=reload});
$('[data-a="del"]',el)&&($('[data-a="del"]',el).onclick=async()=>{if(!confirm("Supprimer définitivement « "+s.title+" » ?"))return;await api("DELETE","souvenirs/"+s.id);toast("Souvenir supprimé");await loadProjets();reload()})});
$$("#main [data-fid]").forEach((el)=>{const f=files[el.dataset.fid];if(!f)return;
$('[data-a="fedit"]',el).onclick=()=>{el.innerHTML='<form><div class="row"><div><label>Nom</label><input name="nom" value="'+esc(f.filename)+'"></div><div><label>Projet</label><select name="projet_id">'+projOpts(f.project_id)+'</select></div><div><label>Groupe (si aucun projet)</label><select name="groupe_id">'+groupOpts(f.group_id)+'</select></div></div><label>Description</label><input name="description" value="'+esc(f.description)+'"><div class="acts"><button class="p">Enregistrer</button><button type="button" data-a="cancel">Annuler</button></div></form>';
$("form",el).onsubmit=async(e)=>{e.preventDefault();const t=e.target;await api("PATCH","fichiers/"+encodeURIComponent(f.id),{nom:t.nom.value,description:t.description.value,projet_id:t.projet_id.value?Number(t.projet_id.value):null,groupe_id:Number(t.groupe_id.value)});toast("Fichier modifié");await loadProjets();reload()};$('[data-a="cancel"]',el).onclick=reload};
$('[data-a="fdel"]',el).onclick=async()=>{if(!confirm("Supprimer définitivement « "+f.filename+" » ?"))return;await api("DELETE","fichiers/"+encodeURIComponent(f.id));toast("Fichier supprimé");await loadProjets();reload()}});
$$("#main .tag").forEach((t)=>t.onclick=()=>search("",t.dataset.tag))}

const hl=(s)=>esc(s).replace(/\\u0001/g,"<mark>").replace(/\\u0002/g,"</mark>");
async function search(q,tag){setRoute(tag?"tag/"+encodeURIComponent(tag):"recherche/"+encodeURIComponent(q||""));state.cur=null;state.view=null;state.projTags=[];renderList();const qs=new URLSearchParams();if(q)qs.set("q",q);if(tag)qs.set("tag",tag);
const j=await api("GET","recherche?"+qs);
let h='<section class="card"><h2>Recherche : '+esc(q||"")+(tag?' <span class="tag">'+esc(tag)+"</span>":"")+"</h2>";
if(j.projets.length)h+="<h3>Projets ("+j.projets.length+")</h3>"+j.projets.map((p)=>'<div class="item"><a href="#" data-p="'+p.id+'" class="t">'+esc(p.name)+'</a> <span class="meta">'+esc(p.status)+" · "+esc(gpath(p.group_id))+"</span>"+(p.description?'<div class="meta">'+esc(p.description.slice(0,200))+"</div>":"")+"</div>").join("");
h+="<h3>Souvenirs ("+j.souvenirs.length+")</h3>"+(j.souvenirs.map((s)=>'<div class="item"><div class="t">'+esc(s.title)+'</div><div class="meta">#'+s.id+" · "+esc(s.kind)+" · "+day(s.updated_at)+" · "+esc(gpath(s.group_id))+" · "+(s.project_id?'<a href="#" data-p="'+s.project_id+'">'+esc(s.projet)+"</a>":'<a href="#" data-o="'+s.group_id+'">sans projet</a>')+"</div>"+
(s.tags.length?"<div>"+s.tags.map((t)=>'<span class="tag" data-tag="'+esc(t)+'">'+esc(t)+"</span>").join("")+"</div>":"")+"<pre>"+hl(s.extrait)+"</pre></div>").join("")||'<p class="empty">Aucun souvenir.</p>');
if(j.fichiers.length)h+="<h3>Fichiers ("+j.fichiers.length+")</h3>"+j.fichiers.map((f)=>'<div class="item"><a href="/admin/fichiers/'+encodeURIComponent(f.id)+'">'+esc(f.filename)+'</a> <span class="meta">'+fmt(f.size)+" · "+esc(gpath(f.group_id))+" · "+(f.project_id?'<a href="#" data-p="'+f.project_id+'">'+esc(f.projet)+"</a>":'<a href="#" data-o="'+f.group_id+'">sans projet</a>')+"</span>"+(f.description?'<div class="meta">'+esc(f.description)+"</div>":"")+"</div>").join("");
$("#main").innerHTML=h+"</section>";$$("#main [data-p]").forEach((a)=>a.onclick=(e)=>{e.preventDefault();openProjet(Number(a.dataset.p))});$$("#main [data-o]").forEach((a)=>a.onclick=(e)=>{e.preventDefault();openOrphans(Number(a.dataset.o))});$$("#main .tag[data-tag]").forEach((t)=>t.onclick=()=>search("",t.dataset.tag))}

// --- ménage des fichiers
const KINDS={image:"Images",pdf:"PDF",doc:"Documents bureautiques",texte:"Texte et code",media:"Audio et vidéo",autre:"Autres"};
function kind(f){const m=f.mime||"",n=(f.filename||"").toLowerCase();if(m.startsWith("image/"))return"image";if(m==="application/pdf")return"pdf";
if(/word|excel|powerpoint|opendocument|officedocument|msword|rtf/.test(m)||/\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf)$/.test(n))return"doc";
if(m.startsWith("text/")||/json|xml|javascript/.test(m))return"texte";if(m.startsWith("audio/")||m.startsWith("video/"))return"media";return"autre"}
let fstate={tri:"taille",ordre:"desc",q:"",groupe:"",projet:"",type:"",sel:new Set()};
async function fichiersPage(){setRoute("fichiers");state.cur=null;renderList();const j=await api("GET","fichiers");const all=j.fichiers;fstate.sel=new Set([...fstate.sel].filter((id)=>all.some((f)=>f.id===id)));
const sub=(gid)=>{const out=new Set([gid]);let grew=true;while(grew){grew=false;for(const g of state.groupes)if(out.has(g.parent_id)&&!out.has(g.id)){out.add(g.id);grew=true}}return out};
const total=all.reduce((n,f)=>n+f.size,0),inD1=all.filter((f)=>f.storage!=="r2");
$("#main").innerHTML='<section class="card"><h2>Fichiers</h2><p class="meta">'+all.length+" fichier(s), "+fmt(total)+" au total"+(inD1.length?" · <b>"+inD1.length+" encore dans D1</b> ("+fmt(inD1.reduce((n,f)=>n+f.size,0))+") : lance le workflow « Migrer les fichiers vers R2 »":" · tous dans R2")+"</p>"+
'<div class="row"><div><label>Recherche (nom, description)</label><input id="fq" type="search" value="'+esc(fstate.q)+'"></div><div><label>Groupe</label><select id="fg">'+groupOpts(fstate.groupe?Number(fstate.groupe):null,"Tous les groupes")+'</select></div></div>'+
'<div class="row"><div><label>Projet</label><select id="fp"><option value="">Tous les projets</option><option value="0"'+(fstate.projet==="0"?" selected":"")+'>— sans projet —</option>'+state.projets.map((p)=>'<option value="'+p.id+'"'+(String(p.id)===fstate.projet?" selected":"")+">"+esc(p.name)+"</option>").join("")+'</select></div><div><label>Type</label><select id="ft"><option value="">Tous les types</option>'+Object.entries(KINDS).map(([k,v])=>'<option value="'+k+'"'+(fstate.type===k?" selected":"")+">"+v+"</option>").join("")+'</select></div><div><label>Tri</label><select id="fs">'+[["taille","Taille"],["date","Date"],["nom","Nom"]].map(([k,v])=>'<option value="'+k+'"'+(fstate.tri===k?" selected":"")+">"+v+"</option>").join("")+'</select></div><div><label>Ordre</label><select id="fo"><option value="desc"'+(fstate.ordre==="desc"?" selected":"")+'>Décroissant</option><option value="asc"'+(fstate.ordre==="asc"?" selected":"")+">Croissant</option></select></div></div>"+
'<div class="acts" style="margin-top:12px;align-items:center"><button id="fdelsel" class="d">Supprimer la sélection</button><span class="meta" id="fsum"></span></div></section><section class="card" id="flist"></section>';
const render=()=>{const q=fstate.q.trim().toLowerCase(),gs=fstate.groupe?sub(Number(fstate.groupe)):null;
let list=all.filter((f)=>(!q||(f.filename+" "+(f.description||"")).toLowerCase().includes(q))&&(!gs||gs.has(f.group_id))&&(fstate.projet===""||(fstate.projet==="0"?!f.project_id:String(f.project_id)===fstate.projet))&&(!fstate.type||kind(f)===fstate.type));
const cmp={taille:(a,b)=>a.size-b.size,date:(a,b)=>a.created_at.localeCompare(b.created_at),nom:(a,b)=>a.filename.localeCompare(b.filename,"fr")}[fstate.tri];
list.sort((a,b)=>fstate.ordre==="asc"?cmp(a,b):cmp(b,a));
const shown=list.reduce((n,f)=>n+f.size,0),selected=all.filter((f)=>fstate.sel.has(f.id));
$("#fsum").textContent=list.length+" affiché(s) ("+fmt(shown)+") · "+selected.length+" sélectionné(s) ("+fmt(selected.reduce((n,f)=>n+f.size,0))+")";
$("#fdelsel").disabled=!selected.length;
$("#flist").innerHTML=list.length?'<table style="width:100%;border-collapse:collapse"><tr><th><input type="checkbox" id="fall" title="Tout sélectionner"'+(list.every((f)=>fstate.sel.has(f.id))?" checked":"")+'></th><th align="left">Nom</th><th align="right">Taille</th><th align="left">Type</th><th align="left">Rangement</th><th align="left">Ajouté</th><th></th></tr>'+
list.map((f)=>'<tr data-fid="'+esc(f.id)+'" style="border-top:1px solid var(--bd)"><td><input type="checkbox" data-sel'+(fstate.sel.has(f.id)?" checked":"")+'></td><td style="padding:6px 4px"><a href="/admin/fichiers/'+encodeURIComponent(f.id)+'?voir" target="_blank" rel="noopener">'+esc(f.filename)+"</a>"+(f.description?'<div class="meta">'+esc(f.description.slice(0,120))+(f.description.length>120?"…":"")+"</div>":"")+'</td><td align="right" style="white-space:nowrap"><b>'+fmt(f.size)+'</b></td><td class="meta">'+KINDS[kind(f)]+(f.storage!=="r2"?" · D1":"")+'</td><td class="meta">'+esc(gpath(f.group_id))+(f.projet?" › "+esc(f.projet):"")+(f.memory_id?" · souvenir #"+f.memory_id:"")+'</td><td class="meta" style="white-space:nowrap">'+day(f.created_at)+'</td><td style="white-space:nowrap"><a href="/admin/fichiers/'+encodeURIComponent(f.id)+'" title="Télécharger">⬇</a> <button data-a="del" class="d" style="padding:2px 8px">Supprimer</button></td></tr>').join("")+"</table>":'<p class="empty">Aucun fichier ne correspond.</p>';
$$("#flist [data-sel]").forEach((c)=>c.onchange=()=>{const id=c.closest("tr").dataset.fid;c.checked?fstate.sel.add(id):fstate.sel.delete(id);render()});
$("#fall")&&($("#fall").onchange=(e)=>{list.forEach((f)=>e.target.checked?fstate.sel.add(f.id):fstate.sel.delete(f.id));render()});
$$('#flist [data-a="del"]').forEach((b)=>b.onclick=async()=>{const f=all.find((x)=>x.id===b.closest("tr").dataset.fid);if(!confirm("Supprimer définitivement « "+f.filename+" » ("+fmt(f.size)+") ?"))return;await api("DELETE","fichiers/"+encodeURIComponent(f.id));fstate.sel.delete(f.id);toast("Fichier supprimé ("+fmt(f.size)+" libérés)");await loadProjets();fichiersPage()})};
$("#fq").oninput=(e)=>{fstate.q=e.target.value;render()};
$("#fg").onchange=(e)=>{fstate.groupe=e.target.value;render()};$("#fp").onchange=(e)=>{fstate.projet=e.target.value;render()};$("#ft").onchange=(e)=>{fstate.type=e.target.value;render()};
$("#fs").onchange=(e)=>{fstate.tri=e.target.value;render()};$("#fo").onchange=(e)=>{fstate.ordre=e.target.value;render()};
$("#fdelsel").onclick=async()=>{const ids=[...fstate.sel],size=all.filter((f)=>fstate.sel.has(f.id)).reduce((n,f)=>n+f.size,0);if(!ids.length)return;
if(!confirm("Supprimer définitivement "+ids.length+" fichier(s) ("+fmt(size)+") ?\\nIrréversible."))return;const r=await api("POST","fichiers/supprimer",{ids});fstate.sel.clear();toast(r.supprimes+" fichier(s) supprimé(s), "+fmt(r.octets)+" libérés");await loadProjets();fichiersPage()};
render()}

// --- groupes
function groupesPage(){setRoute("groupes");state.cur=null;renderList();const G=state.groupes;
const parents=(self)=>'<option value="">— racine —</option>'+G.filter((g)=>g.niveau<state.maxDepth&&(!self||!(g.chemin===self.chemin||g.chemin.startsWith(self.chemin+" › ")))).map((g)=>'<option value="'+g.id+'"'+(self&&self.parent_id===g.id?" selected":"")+">"+esc(g.chemin)+"</option>").join("");
let h='<section class="card"><h2>Groupes</h2><p class="meta">Arbre de '+state.maxDepth+' niveaux maximum. Chaque projet appartient à un groupe ; les clés d\\'accès donnent des droits par groupe, hérités par les sous-groupes.</p>'+
G.map((g)=>'<div class="item" data-gid="'+g.id+'" style="margin-left:'+(g.niveau-1)*20+'px"><div class="t">'+esc(g.nom)+' <span class="meta">'+esc(g.chemin)+'</span></div><div class="meta">'+g.n_projets+" projet(s) · "+g.n_souvenirs+" souvenir(s) · "+g.n_fichiers+" fichier(s)"+(g.n_enfants?" · "+g.n_enfants+" sous-groupe(s)":"")+"</div>"+(g.description?'<div class="meta">'+esc(g.description)+"</div>":"")+
'<div class="acts"><button data-a="gedit">Modifier</button><button data-a="gdel" class="d">Supprimer</button></div></div>').join("")+
'</section><section class="card"><h3 style="margin-top:0">Nouveau groupe</h3><form id="gf"><div class="row"><div><label>Nom</label><input name="nom" required></div><div><label>Sous</label><select name="parent_id">'+parents(null)+'</select></div></div><label>Description</label><input name="description" placeholder="Facultatif"><div class="acts"><button class="p">Créer</button></div></form></section>';
$("#main").innerHTML=h;
$("#gf").onsubmit=async(e)=>{e.preventDefault();const f=e.target;await api("POST","groupes",{nom:f.nom.value,parent_id:f.parent_id.value?Number(f.parent_id.value):null,description:f.description.value});toast("Groupe créé");await loadProjets();groupesPage()};
$$("#main [data-gid]").forEach((el)=>{const g=G.find((x)=>x.id===Number(el.dataset.gid));
$('[data-a="gedit"]',el).onclick=()=>{el.innerHTML='<form><div class="row"><div><label>Nom</label><input name="nom" value="'+esc(g.nom)+'" required></div><div><label>Sous</label><select name="parent_id">'+parents(g)+'</select></div></div><label>Description</label><input name="description" value="'+esc(g.description)+'"><div class="acts"><button class="p">Enregistrer</button><button type="button" data-a="cancel">Annuler</button></div></form>';
$("form",el).onsubmit=async(e)=>{e.preventDefault();const f=e.target;await api("PATCH","groupes/"+g.id,{nom:f.nom.value,parent_id:f.parent_id.value?Number(f.parent_id.value):null,description:f.description.value});toast("Groupe modifié");await loadProjets();groupesPage()};$('[data-a="cancel"]',el).onclick=groupesPage};
$('[data-a="gdel"]',el).onclick=async()=>{if(!confirm("Supprimer le groupe « "+g.chemin+" » ?"))return;await api("DELETE","groupes/"+g.id);toast("Groupe supprimé");await loadProjets();groupesPage()}})}

// --- clés d'accès
const RIGHTS={rw:"lecture-écriture",ro:"lecture seule",none:"aucun accès"};
function effective(rules){const out={};for(const g of state.groupes){let r="none";const chain=[];for(let x=g;x;x=state.groupes.find((y)=>y.id===x.parent_id))chain.push(x.id);for(const id of chain)if(rules[id]){r=rules[id];break}out[g.id]=r}return out}
function rulesEditor(rules){return '<table style="width:100%;border-collapse:collapse"><tr><th align="left">Groupe</th><th align="left">Règle</th><th align="left">Droit effectif</th></tr>'+
state.groupes.map((g)=>'<tr><td style="padding:4px 0 4px '+(g.niveau-1)*16+'px">'+esc(g.nom)+'</td><td><select data-rule="'+g.id+'"><option value="">'+(g.parent_id?"hérité":"— (aucun accès)")+"</option>"+["rw","ro","none"].map((r)=>'<option value="'+r+'"'+(rules[g.id]===r?" selected":"")+">"+RIGHTS[r]+"</option>").join("")+'</select></td><td class="meta" data-eff="'+g.id+'"></td></tr>').join("")+"</table>"}
function bindRules(root){const upd=()=>{const r=readRules(root),e=effective(r);$$("[data-eff]",root).forEach((td)=>td.textContent=RIGHTS[e[td.dataset.eff]])};$$("[data-rule]",root).forEach((s)=>s.onchange=upd);upd()}
const readRules=(root)=>Object.fromEntries($$("[data-rule]",root).filter((s)=>s.value).map((s)=>[s.dataset.rule,s.value]));
function keyForm(k){k=k||{regles:{}};return '<label>Nom (ex. « Claude perso »)</label><input name="nom" value="'+esc(k.name||"")+'" required><label>Groupe par défaut (souvenirs sans projet ; doit être en lecture-écriture)</label><select name="defaut">'+groupOpts(k.default_group_id)+'</select><label style="display:flex;gap:8px;align-items:center;color:var(--txt)"><input type="checkbox" name="rappels" style="width:auto"'+(k.show_reminders===0?"":" checked")+'> Affiche les rappels de tâches en début de conversation</label><label style="display:flex;gap:8px;align-items:center;color:var(--txt)"><input type="checkbox" name="creer_groupes" style="width:auto"'+(k.can_create_groups===1?" checked":"")+'> Peut créer des groupes et sous-groupes (sous-groupes seulement dans ses groupes en lecture-écriture)</label><label style="display:flex;gap:8px;align-items:center;color:var(--txt)"><input type="checkbox" name="envoyer" style="width:auto"'+(k.can_send===1?" checked":"")+'> Peut envoyer des messages WhatsApp en ton nom (chaque envoi validé par empreinte) : seulement pour ta clé personnelle</label><label>Droits</label>'+rulesEditor(k.regles)}
async function clesPage(created){setRoute("cles");state.cur=null;renderList();const j=await api("GET","cles"),fp=(await api("GET","empreintes")).empreintes,cx=(await api("GET","connexions")).connexions;
let h=created?'<section class="card" style="border-color:var(--acc)"><h2>Clé créée</h2><p>Relie le compte avec l\\'adresse sans secret (voir « Comptes Claude reliés »), puis coupe l\\'ancienne adresse de cette clé. Si un autre client a besoin de l\\'ancienne adresse, la voici. <b>Elle ne sera plus jamais affichée.</b></p><input readonly value="'+esc(created.url)+'" onclick="this.select()"></section>':"";
h+='<section class="card" id="fpc"><h2>Empreintes</h2><p class="meta">Appareils qui ouvrent cette page, relient un compte Claude et valident les envois WhatsApp.</p>'+
(fp.map((k)=>'<div class="item" data-fp="'+k.id+'"><div class="t">'+esc(k.name)+'</div><div class="meta">Ajouté '+day(k.created_at)+" · dernière validation "+(k.last_used_at?day(k.last_used_at):"jamais")+'</div><div class="acts"><button class="d">Retirer</button></div></div>').join("")||'<p class="empty">Aucun appareil.</p>')+
'<form id="fpf"><label>Nom de cet appareil</label><input name="nom" maxlength="60" required placeholder="Téléphone, Mac…"><div class="acts"><button class="p">Ajouter cet appareil</button><button type="button" id="fpcode">Code pour un autre appareil</button></div></form><p id="fpout" class="meta"></p></section><section class="card"><h2>Comptes Claude reliés</h2><p class="meta">Adresse du connecteur, sans secret : <code>'+esc(location.origin)+'/mcp</code>. À relier de nouveau tous les 30 jours.</p>'+
(cx.map((c)=>'<div class="item" data-cx="'+c.id+'"><div class="t">'+esc(c.name)+'</div><div class="meta">Relié '+day(c.created_at)+" · dernière utilisation "+(c.last_used_at?day(c.last_used_at):"jamais")+" · jusqu'au "+day(new Date(c.expires_at).toISOString())+'</div><div class="acts"><button class="d">Couper</button></div></div>').join("")||'<p class="empty">Aucun compte relié.</p>')+"</section>";
h+='<section class="card"><h2>Clés d\\'accès</h2><p class="meta">Une clé fixe les droits d\\'un compte Claude. Relie le compte avec l\\'adresse sans secret ci-dessus, puis coupe ici son ancienne adresse (<code>/&lt;clé&gt;/mcp</code>) : qui la possède peut tout lire. Clé maîtresse (accès à tout) : <b>'+(j.cle_maitresse_active?"active":"désactivée")+"</b>"+"</p>"+(j.cle_maitresse_variable?'<div class="acts"><button id="kmaster"'+(j.cle_maitresse_active?' class="d">Couper la clé maîtresse':">Réactiver la clé maîtresse")+"</button></div>":"")+
(j.cles.map((k)=>{const e=effective(k.regles),vis=state.groupes.filter((g)=>e[g.id]!=="none").map((g)=>esc(g.chemin)+(e[g.id]==="ro"?" (lecture)":""));
return '<div class="item" data-kid="'+k.id+'"'+(k.revoked_at?' style="opacity:.55"':"")+'><div class="t">'+esc(k.name)+(k.revoked_at?" — révoquée le "+day(k.revoked_at):"")+'</div><div class="meta">Défaut : '+esc(gpath(k.default_group_id))+" · créée "+day(k.created_at)+" · dernière utilisation "+(k.last_used_at?day(k.last_used_at):"jamais")+(k.show_reminders===0?" · sans rappels":"")+(k.can_send?" · prépare des messages WhatsApp":"")+(k.url_off?" · ancienne adresse coupée":" · ancienne adresse ouverte")+(k.can_create_groups===1?" · crée des groupes":"")+'</div><div class="meta">Accès : '+(vis.join(", ")||"aucun")+"</div>"+
(k.revoked_at?"":'<div class="acts"><button data-a="kedit">Modifier</button><button data-a="kurl">'+(k.url_off?"Rouvrir l'ancienne adresse":"Couper l'ancienne adresse")+'</button><button data-a="kdel" class="d">Révoquer</button></div>')+"</div>"}).join("")||'<p class="empty">Aucune clé.</p>')+
'</section><section class="card"><h3 style="margin-top:0">Nouvelle clé</h3><form id="kf">'+keyForm(null)+'<div class="acts"><button class="p">Créer la clé</button></div></form></section>';
$("#main").innerHTML=h;bindRules($("#kf"));
$("#fpf").onsubmit=async(e)=>{e.preventDefault();const nom=e.target.nom.value.trim();
const dec=(x)=>Uint8Array.from(atob(x.replace(/-/g,"+").replace(/_/g,"/")),(c)=>c.charCodeAt(0)),enc=(x)=>btoa(String.fromCharCode(...new Uint8Array(x))).replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");
if(!window.PublicKeyCredential)return toast("Ce navigateur ne gère pas les clés d'accès : essaie avec Chrome.");
const o=await api("POST","empreintes/defi",{});let c;
try{c=await navigator.credentials.create({publicKey:{challenge:dec(o.defi),rp:{id:location.hostname,name:"Memory"},user:{id:crypto.getRandomValues(new Uint8Array(16)),name:nom,displayName:nom},pubKeyCredParams:[{type:"public-key",alg:-7},{type:"public-key",alg:-257}],authenticatorSelection:{authenticatorAttachment:"platform",userVerification:"required",residentKey:"discouraged"},attestation:"none",timeout:120000,excludeCredentials:o.connues.map((i)=>({type:"public-key",id:dec(i)}))}})}
catch(x){return toast(x.name==="InvalidStateError"?"Cet appareil est déjà enregistré.":x.name==="NotAllowedError"?"Empreinte non validée.":"Impossible : "+x.message)}
const r=c.response;await api("POST","empreintes",{nom,id:c.id,alg:r.getPublicKeyAlgorithm(),publicKey:enc(r.getPublicKey()),clientDataJSON:enc(r.clientDataJSON),authenticatorData:enc(r.getAuthenticatorData())});if(!fp.length){alert("Appareil ajouté. L'administration est maintenant verrouillée par empreinte.");location.reload();return}toast("Appareil ajouté");clesPage()};
$("#fpcode").onclick=async()=>{const r=await api("POST","empreintes/code",{});$("#fpout").textContent="Code : "+r.code.slice(0,4)+" "+r.code.slice(4)+". Sur l'autre appareil, ouvre /admin puis « Ajouter cet appareil ». Valable 10 minutes, une seule fois."};
$$("#main [data-cx] button").forEach((b)=>b.onclick=async()=>{if(!confirm("Couper ce compte ? Il perdra tout de suite l'accès à ta mémoire."))return;await api("DELETE","connexions/"+b.closest("[data-cx]").dataset.cx);toast("Compte coupé");clesPage()});
if($("#kmaster"))$("#kmaster").onclick=async()=>{const on=!j.cle_maitresse_active;if(!confirm(on?"Réactiver la clé maîtresse ? Son adresse donne accès à tout.":"Couper la clé maîtresse ? Vérifie d'abord qu'aucun compte Claude ne s'en sert encore."))return;await api("PATCH","cle-maitresse",{active:on});toast(on?"Clé maîtresse active":"Clé maîtresse coupée");clesPage()};
$$("#main [data-fp] button").forEach((b)=>b.onclick=async()=>{if(!confirm("Retirer cet appareil ? Il ne pourra plus valider d'envoi."))return;await api("DELETE","empreintes/"+b.closest("[data-fp]").dataset.fp);toast("Appareil retiré");clesPage()});
$("#kf").onsubmit=async(e)=>{e.preventDefault();const f=e.target;const r=await api("POST","cles",{nom:f.nom.value,groupe_defaut_id:Number(f.defaut.value),rappels:f.rappels.checked,creer_groupes:f.creer_groupes.checked,envoyer:f.envoyer.checked,regles:readRules(f)});toast("Clé créée");clesPage(r)};
$$("#main [data-kid]").forEach((el)=>{const k=j.cles.find((x)=>x.id===Number(el.dataset.kid));if(k.revoked_at)return;
$('[data-a="kedit"]',el).onclick=()=>{el.innerHTML='<form>'+keyForm(k)+'<div class="acts"><button class="p">Enregistrer</button><button type="button" data-a="cancel">Annuler</button></div></form>';const f=$("form",el);bindRules(f);
f.onsubmit=async(e)=>{e.preventDefault();await api("PATCH","cles/"+k.id,{nom:f.nom.value,groupe_defaut_id:Number(f.defaut.value),rappels:f.rappels.checked,creer_groupes:f.creer_groupes.checked,envoyer:f.envoyer.checked,regles:readRules(f)});toast("Clé modifiée");clesPage()};$('[data-a="cancel"]',el).onclick=()=>clesPage()};
$('[data-a="kurl"]',el).onclick=async()=>{if(!k.url_off&&!confirm("Couper l'ancienne adresse de « "+k.name+" » ?\\nVérifie d'abord que ce compte est relié avec la nouvelle adresse."))return;await api("PATCH","cles/"+k.id,{adresse_coupee:!k.url_off});toast(k.url_off?"Ancienne adresse rouverte":"Ancienne adresse coupée");clesPage()};
$('[data-a="kdel"]',el).onclick=async()=>{if(!confirm("Révoquer la clé « "+k.name+" » ?\\nLe connecteur qui l'utilise cessera immédiatement de fonctionner."))return;await api("DELETE","cles/"+k.id);toast("Clé révoquée");clesPage()}})}

// --- tâches : types, niveaux de criticité, réglages
const ALERT_LAB={aucune:"Aucune",notification:"Notification",alarme:"Alarme"};
function confRow(kind,x,j){const lv=kind==="niveaux";x=x||{};
const f=(n,lab,v,t,extra)=>'<div><label>'+lab+'</label><input name="'+n+'" type="'+(t||"text")+'" value="'+esc(v??"")+'"'+(extra||"")+"></div>";
return '<form class="item" data-kind="'+kind+'" data-id="'+(x.id||"")+'"><div class="row">'+f("nom","Nom",x.name)+f("position","Ordre",x.position??0,"number",' min="0" style="max-width:90px"')+
(lv?f("marqueur","Marqueur",x.marker,"text",' maxlength="4" style="max-width:90px"')+f("horizon_jours","Visible (jours avant)",x.horizon_days??0,"number",' min="0"'):
'<div><label>Synchro</label><select name="synchro"><option value="">Aucune</option><option value="google"'+(x.sync==="google"?" selected":"")+">Google Agenda</option></select></div>")+"</div>"+
(lv?'<div class="row"><div><label>Alerte</label><select name="alerte">'+j.alertes.map((a)=>'<option value="'+a+'"'+((x.alert||"aucune")===a?" selected":"")+">"+ALERT_LAB[a]+"</option>").join("")+"</select></div>"+f("plage_debut","Plage : début",x.alert_from||"07:00","time")+f("plage_fin","Plage : fin (24:00 = minuit)",x.alert_to||"24:00","text",' placeholder="HH:MM"')+f("relance_minutes","Relance (min, 0 = jamais)",x.repeat_minutes??0,"number",' min="0"')+"</div>":"")+
'<label style="display:flex;gap:8px;align-items:center;color:var(--txt)"><input type="checkbox" name="par_defaut" style="width:auto"'+(x.is_default?" checked":"")+"> Par défaut</label>"+
'<div class="acts"><button class="p">'+(x.id?"Enregistrer":"Ajouter")+"</button>"+(x.id?'<button type="button" class="d" data-a="del">Supprimer</button><span class="meta">'+x.n_taches+" tâche(s)</span>":"")+"</div></form>"}
const confData=(f)=>{const o={nom:f.nom.value,position:Number(f.position.value),par_defaut:f.par_defaut.checked};
if(f.dataset.kind==="niveaux")Object.assign(o,{marqueur:f.marqueur.value,horizon_jours:Number(f.horizon_jours.value),alerte:f.alerte.value,plage_debut:f.plage_debut.value,plage_fin:f.plage_fin.value,relance_minutes:Number(f.relance_minutes.value)});else o.synchro=f.synchro.value;return o};
async function tachesPage(){setRoute("taches");state.cur=null;renderList();const j=await api("GET","taches-config");
const sec=(kind,title,list,help)=>'<section class="card"><h2>'+title+'</h2><p class="meta">'+help+"</p>"+list.map((x)=>confRow(kind,x,j)).join("")+"<h3>Ajouter</h3>"+confRow(kind,null,j)+"</section>";
$("#main").innerHTML=sec("niveaux","Niveaux de criticité",j.niveaux,"Ordre 1 = le plus critique. « Visible » : combien de jours avant l'échéance la tâche apparaît dans les rappels de début de conversation. Alerte : notification ou alarme ntfy, envoyée seulement dans la plage horaire (sinon au début de la suivante), puis relancée toutes les N minutes tant qu'elle n'est ni « Vu » ni faite (0 = jamais).")+
sec("types-taches","Types de tâche",j.types,"Le type décide de la synchronisation (Google Agenda pour les rendez-vous).")+
'<section class="card"><h2>Réglages</h2><form id="regf"><label>Rappels affichés au maximum en début de conversation</label><input name="rappels_max" type="number" min="1" max="50" value="'+esc(j.reglages.rappels_max)+'" style="max-width:120px">'+
'<label>Heure des alertes pour les tâches sans heure</label><input name="alerte_matin" type="time" value="'+esc(j.reglages.alerte_matin)+'" style="max-width:140px">'+
'<label>Choix du bouton « Repousser » : une ligne « Libellé=règle ». Règles : +1h, +30m (à partir de maintenant), 18:00 (prochaine fois qu\\'il est 18 h), +1j, +7j 08:00 (dans N jours)</label><textarea name="reports">'+esc(j.reglages.reports)+'</textarea>'+
'<div class="acts"><button class="p">Enregistrer</button></div></form></section>';
$("#main").insertAdjacentHTML("beforeend",'<section class="card" id="gsec"><h2>Google Agenda</h2><div class="empty">Chargement…</div></section>');googleSection(j);
$("#regf").onsubmit=async(e)=>{e.preventDefault();const f=e.target;await api("PATCH","reglages",{rappels_max:Number(f.rappels_max.value),alerte_matin:f.alerte_matin.value,reports:f.reports.value});toast("Réglages enregistrés")};
$$("#main form[data-kind]").forEach((f)=>{const kind=f.dataset.kind,id=f.dataset.id;
f.onsubmit=async(e)=>{e.preventDefault();await api(id?"PATCH":"POST",kind+(id?"/"+id:""),confData(f));toast(id?"Enregistré":"Ajouté");tachesPage()};
const del=$('[data-a="del"]',f);if(del)del.onclick=async()=>{const list=kind==="niveaux"?j.niveaux:j.types,x=list.find((y)=>y.id===Number(id)),others=list.filter((y)=>y.id!==x.id);
if(!others.length){toast("Il en faut au moins un.",true);return}let vers="";
if(x.n_taches||x.is_default){const c=prompt((x.n_taches?x.n_taches+" tâche(s) utilisent « "+x.name+" ». ":"")+"Vers quoi basculer ? Tape le nom :\\n"+others.map((y)=>"- "+y.name).join("\\n"));if(c===null)return;
const t=others.find((y)=>y.name.toLowerCase()===c.trim().toLowerCase());if(!t){toast("Nom inconnu.",true);return}vers="?vers="+t.id}
else if(!confirm("Supprimer « "+x.name+" » ?"))return;
const r=await api("DELETE",kind+"/"+id+vers);toast("Supprimé"+(r.basculees?" ("+r.basculees+" tâche(s) basculée(s))":""));tachesPage()}})}

// --- Google Agenda : connexion, agenda dédié, rangement des RDV créés dans Google
async function googleSection(conf){const g=await api("GET","google"),el=$("#gsec");
if(!g.configure){el.innerHTML="<h2>Google Agenda</h2><p class='meta'>Non configuré : ajoute la variable GOOGLE_CLIENT_ID et le secret GOOGLE_CLIENT_SECRET sur le Worker.</p>";return}
if(!g.connecte){el.innerHTML="<h2>Google Agenda</h2><p>Les tâches de type à synchro « Google Agenda » (rendez-vous) seront synchronisées dans les deux sens, toutes les 15 minutes.</p>"+(g.erreur?'<p style="color:var(--ko)">'+esc(g.erreur)+"</p>":"")+'<div class="acts"><a href="/admin/google/connect"><button class="p">Connecter Google</button></a></div>';return}
let ag=[];try{ag=(await api("GET","google/agendas")).agendas}catch(_){}
const lv=conf.niveaux;
el.innerHTML="<h2>Google Agenda</h2><p class='meta'>Connecté. Dernière synchro : "+(g.derniere_synchro?esc(g.derniere_synchro.slice(0,16).replace("T"," "))+" UTC":"jamais")+"</p>"+(g.erreur?'<p style="color:var(--ko)">'+esc(g.erreur)+"</p>":"")+
'<form id="gf"><label>Agenda dédié</label><select name="agenda"><option value="">— choisir —</option>'+ag.map((a)=>'<option value="'+esc(a.id)+'"'+(a.id===g.agenda_id?" selected":"")+">"+esc(a.nom)+(a.principal?" (principal)":"")+"</option>").join("")+(g.agenda_id&&!ag.some((a)=>a.id===g.agenda_id)?'<option value="'+esc(g.agenda_id)+'" selected>'+esc(g.agenda_nom||g.agenda_id)+"</option>":"")+"</select>"+
'<p class="meta">RDV créés directement dans Google :</p><div class="row"><div><label>Groupe</label><select name="groupe_id">'+groupOpts(g.groupe_id,"— groupe par défaut —")+'</select></div><div><label>Projet</label><select name="projet_id">'+projOpts(g.projet_id)+'</select></div><div><label>Criticité</label><select name="niveau_id"><option value="">— par défaut —</option>'+lv.map((l)=>'<option value="'+l.id+'"'+(l.id===g.niveau_id?" selected":"")+">"+esc(l.name)+"</option>").join("")+"</select></div></div>"+
'<label>Durée des RDV envoyés à Google (minutes)</label><input name="duree" type="number" min="5" max="1440" value="'+esc(g.duree_minutes)+'" style="max-width:120px">'+
'<div class="acts"><button class="p">Enregistrer</button><button type="button" data-a="gsync">Synchroniser maintenant</button><button type="button" class="d" data-a="gdisc">Déconnecter</button></div></form>';
const f=$("#gf");f.onsubmit=async(e)=>{e.preventDefault();const o=f.agenda.selectedOptions[0];
if(g.agenda_id&&f.agenda.value!==g.agenda_id&&!confirm("Changer d'agenda ? Les rendez-vous ouverts y seront recréés ; l'ancien agenda n'est pas vidé."))return;
await api("PATCH","google",{agenda_id:f.agenda.value,agenda_nom:o?o.textContent:"",groupe_id:f.groupe_id.value?Number(f.groupe_id.value):null,projet_id:f.projet_id.value?Number(f.projet_id.value):null,niveau_id:f.niveau_id.value?Number(f.niveau_id.value):null,duree_minutes:Number(f.duree.value)});toast("Enregistré");googleSection(conf)};
$('[data-a="gsync"]',f).onclick=async()=>{const r=await api("POST","google/synchro");toast("Synchro : "+r.pulled+" reçu(s), "+r.pushed+" envoyé(s)");googleSection(conf)};
$('[data-a="gdisc"]',f).onclick=async()=>{if(!confirm("Déconnecter Google ? La synchro s'arrête ; rien n'est supprimé."))return;await api("DELETE","google");toast("Déconnecté");googleSection(conf)}}

// --- consommation (garde-fous) et sauvegardes
const nf=(n)=>Number(n).toLocaleString("fr-FR",{maximumFractionDigits:2});
const PER={day:"aujourd'hui",month:"ce mois-ci"};
function banner(c){const b=$("#banner");let m="",bg="";
if(c.bloque.length){m="⛔ Quota atteint ("+c.metriques.filter((r)=>c.bloque.includes(r.metric)).map((r)=>r.label).join(", ")+") : les écritures et le connecteur sont bloqués jusqu'à la remise à zéro.";bg="var(--ko)"}
else if(c.metriques.some((r)=>r.ratio>=0.8)){m="⚠️ Consommation au-delà de 80 % d'un seuil : "+c.metriques.filter((r)=>r.ratio>=0.8).map((r)=>r.label+" "+Math.round(r.ratio*100)+" %").join(", ");bg="#b26a00"}
else if(c.metriques.some((r)=>r.base==="memory"&&r.ratio_compte>=0.8)){m="ℹ️ Compte Cloudflare au-delà de 80 % d'un seuil (autres Workers, Memory n'est pas bridé) : "+c.metriques.filter((r)=>r.base==="memory"&&r.ratio_compte>=0.8).map((r)=>r.label+" "+Math.round(r.ratio_compte*100)+" %").join(", ");bg="#4a5a70"}
else if(!c.configure)m="⚠️ Garde-fous inactifs : configure CF_ACCOUNT_ID et CF_API_TOKEN sur le Worker.",bg="#b26a00";
else if(c.erreur)m="⚠️ Consommation non vérifiée"+(c.verifie_le?" depuis "+c.verifie_le.slice(11,16)+" UTC":"")+" : "+c.erreur,bg="#b26a00";
b.textContent=m;b.style.display=m?"block":"none";b.style.setProperty("--tone",bg||"var(--acc)")}
function consoHtml(c){const cls=(r)=>r.ratio>=1?" ko":r.ratio>=0.8?" warn":"",pct=(x)=>Math.min(100,x*100).toFixed(1)+"%";
return '<section class="card"><div class="tb"><h3>Consommation</h3><span class="badge">'+(c.offre==="paid"?"offre payante":"offre gratuite")+'</span><span class="sp"></span><span class="meta">'+(c.configure?(c.verifie_le?"vérifiée "+esc(ago(c.verifie_le))+" · toutes les 5 min":"pas encore vérifiée"):"API Analytics non configurée")+"</span></div>"+
'<p class="meta" style="margin:0 0 4px">'+(c.offre==="paid"?"Les seuils s'appliquent à Memory seule ; la fine barre grise montre le compte Cloudflare entier.":"Les seuils s'appliquent au compte entier : un dépassement bloque tous ses Workers.")+(c.erreur_memory?" ⚠️ Consommation propre à Memory non mesurée : "+esc(c.erreur_memory):"")+"</p>"+
c.metriques.map((r)=>{const acct=r.base==="memory";return '<div class="meter"><div class="l"><span>'+esc(r.label)+'</span><span class="meta">'+(r.period?PER[r.period]:"")+'</span><span class="v">'+nf(r.value)+esc(r.unit)+' <span class="meta">/ '+nf(r.limit)+esc(r.unit)+" · "+Math.round(r.ratio*100)+" %</span></span></div>"+
'<div class="bar'+cls(r)+'"><i style="width:'+pct(r.ratio)+'"></i></div>'+(acct?'<div class="bar acct" title="Compte entier : '+nf(r.compte)+esc(r.unit)+'"><i style="width:'+pct(r.ratio_compte)+'"></i></div><div class="meta" style="margin-top:3px">compte : '+nf(r.compte)+esc(r.unit)+"</div>":"")+"</div>"}).join("")+
'<h3>Sauvegardes</h3>'+(c.sauvegardes===null?'<p class="meta">'+(c.bloque.length?"Consultation suspendue : quota atteint.":"Bucket R2 non lié (binding BACKUPS).")+"</p>":c.sauvegardes.length?'<div class="fgrid">'+c.sauvegardes.map((x)=>'<div class="item"><div class="file"><span class="ext" style="--h:150">sql</span><div><a class="fn" href="/admin/sauvegardes/'+encodeURIComponent(x.nom)+'">'+esc(x.nom.slice(x.nom.indexOf("/")+1))+'</a><div class="meta">'+fmt(x.taille)+" · "+esc(ago(x.date))+"</div></div></div></div>").join("")+"</div>":'<p class="empty">Aucune sauvegarde pour l\\'instant.</p>')+"</section>"}
async function home(){setRoute("accueil");state.cur=null;renderList();const [t,c]=await Promise.all([api("GET","tags"),api("GET","conso")]);banner(c);
const act=state.projets.filter((p)=>p.status!=="archive"),sum=(k)=>state.projets.reduce((n,p)=>n+(p[k]||0),0)+state.sans.reduce((n,o)=>n+(o[k]||0),0);
const hr=new Date().getHours(),hello=hr<5?"Bonne nuit":hr<18?"Bonjour":"Bonsoir";
const recent=[...act].sort((a,b)=>String(b.updated_at||"").localeCompare(String(a.updated_at||""))).slice(0,6);
const tile=(n,l)=>'<div class="tile"><b>'+nf(n)+"</b><span>"+l+"</span></div>";
$("#main").innerHTML='<section class="card hero"><h2>'+hello+' 👋</h2><p class="meta" style="margin:0">Choisis un projet à gauche, cherche avec <span class="kbd">/</span>, ou ouvre la recherche rapide avec <span class="kbd">⇧</span> <span class="kbd">⇧</span>.</p>'+
'<div class="tiles">'+tile(act.length,"projets actifs")+tile(sum("n_souvenirs"),"souvenirs")+tile(sum("n_fichiers"),"fichiers")+tile(t.tags.length,"tags")+"</div></section>"+
(recent.length?'<section class="card"><div class="tb"><h3>Projets récents</h3></div><div class="pgrid">'+recent.map((p)=>'<div class="pcard" data-p="'+p.id+'" tabindex="0"><div class="t">'+esc(p.name)+'</div><div class="meta">'+esc(gpath(p.group_id))+'</div><div class="meta">'+p.n_souvenirs+" souvenir"+(p.n_souvenirs>1?"s":"")+(p.n_fichiers?" · "+p.n_fichiers+" fichier"+(p.n_fichiers>1?"s":""):"")+(p.updated_at?" · "+esc(ago(p.updated_at)):"")+"</div></div>").join("")+"</div></section>":"")+
'<section class="card"><div class="tb"><h3>Tags<span class="cnt">'+t.tags.length+"</span></h3></div><div>"+(t.tags.map((x)=>'<span class="tag" data-tag="'+esc(x.name)+'">'+esc(x.name)+' <span style="opacity:.55;margin-left:4px">'+x.n+"</span></span>").join("")||'<span class="empty">Aucun tag.</span>')+"</div></section>"+consoHtml(c);
$$("#main .pcard").forEach((x)=>{x.onclick=()=>openProjet(Number(x.dataset.p));x.onkeydown=(e)=>{if(e.key==="Enter")x.click()}});
$$("#main .tag").forEach((x)=>x.onclick=()=>search("",x.dataset.tag))}

// --- types de souvenir
async function typesPage(){setRoute("types");state.cur=null;renderList();const j=await api("GET","types-souvenirs");state.types=j.types;
const row=(t)=>'<div class="item" data-kind="'+esc(t.name)+'"><div class="t">'+esc(t.name)+(t.fixe?' <span class="meta">(lié aux tâches)</span>':"")+'</div><div class="meta">'+t.n_souvenirs+" souvenir(s) · ordre "+t.position+(t.description?" · "+esc(t.description):"")+'</div><div class="acts"><button data-a="kedit">Modifier</button>'+(t.fixe?"":'<button data-a="kdel" class="d">Supprimer</button>')+"</div></div>";
$("#main").innerHTML='<section class="card"><h2>Types de souvenir</h2><p class="meta">Claude voit la liste et les descriptions dans ses outils (à jour à la prochaine connexion du connecteur). Nom court sans espace ; renommer un type renomme ses souvenirs.</p>'+j.types.map(row).join("")+
'</section><section class="card"><h3 style="margin-top:0">Nouveau type</h3><form id="kf"><div class="row"><div><label>Nom (ex. « recette »)</label><input name="nom" required maxlength="30"></div><div style="max-width:120px"><label>Ordre</label><input name="position" type="number" min="0" max="999" placeholder="auto"></div></div><label>Description (aide Claude à choisir)</label><input name="description" placeholder="Facultatif"><div class="acts"><button class="p">Créer</button></div></form></section>';
$("#kf").onsubmit=async(e)=>{e.preventDefault();const f=e.target;await api("POST","types-souvenirs",{nom:f.nom.value,description:f.description.value,position:f.position.value===""?undefined:Number(f.position.value)});toast("Type créé");typesPage()};
$$("#main [data-kind]").forEach((el)=>{const t=j.types.find((x)=>x.name===el.dataset.kind),u="types-souvenirs/"+encodeURIComponent(t.name);
$('[data-a="kedit"]',el).onclick=()=>{el.innerHTML='<form><div class="row"><div><label>Nom</label><input name="nom" value="'+esc(t.name)+'"'+(t.fixe?" readonly":"")+' required></div><div style="max-width:120px"><label>Ordre</label><input name="position" type="number" min="0" max="999" value="'+t.position+'"></div></div><label>Description</label><input name="description" value="'+esc(t.description)+'"><div class="acts"><button class="p">Enregistrer</button><button type="button" data-a="cancel">Annuler</button></div></form>';
$("form",el).onsubmit=async(e)=>{e.preventDefault();const f=e.target;await api("PATCH",u,{nom:f.nom.value,description:f.description.value,position:Number(f.position.value)});toast("Type modifié");typesPage()};$('[data-a="cancel"]',el).onclick=typesPage};
const del=$('[data-a="kdel"]',el);if(del)del.onclick=async()=>{let vers="note";if(t.n_souvenirs){vers=prompt(t.n_souvenirs+" souvenir(s) de type « "+t.name+" ». Vers quel type les passer ?\\nTypes : "+j.types.filter((x)=>x.name!==t.name&&!x.fixe).map((x)=>x.name).join(", "),"note");if(!vers)return}
else if(!confirm("Supprimer le type « "+t.name+" » ?"))return;const r=await api("DELETE",u+"?vers="+encodeURIComponent(vers));toast("Type supprimé"+(r.deplaces?" ("+r.deplaces+" souvenir(s) → "+vers+")":""));typesPage()}})}

// Texte des souvenirs limité en hauteur (barre de défilement) ; l'icône ⤢ / ⤡ le déploie ou le replie.
// L'icône n'apparaît que si le texte dépasse.
function foldIcons(){$$("#main [data-mid]").forEach((it)=>{const pre=$("pre",it),b=$('[data-a="fold"]',it);if(!pre||!b)return;
const open=!pre.classList.contains("clamp");b.hidden=!open&&pre.scrollHeight<=pre.clientHeight+2;b.textContent=open?"⤡":"⤢";b.title=b.ariaLabel=open?"Replier":"Tout déployer"})}
new MutationObserver(()=>requestAnimationFrame(foldIcons)).observe($("#main"),{childList:true,subtree:true});
addEventListener("resize",()=>requestAnimationFrame(foldIcons));
document.addEventListener("click",(e)=>{const b=e.target.closest('[data-a="fold"]');if(!b)return;const pre=$("pre",b.closest(".item"));if(pre){pre.classList.toggle("clamp");foldIcons()}});
// Crayon en haut d'un souvenir : même action que son bouton « Modifier ».
document.addEventListener("click",(e)=>{const b=e.target.closest('[data-a="pen"]');if(!b)return;const it=b.closest(".item"),ed=it&&$('[data-a="edit"]',it);if(ed)ed.click()});

// --- recherche rapide : Shift deux fois de suite ouvre une popin qui filtre projets et groupes en direct (regex, surlignage).
const QS={sel:0,items:[],last:0,mem:null,f:(()=>{try{return JSON.parse(localStorage.getItem("qsf"))||{p:1,g:1,m:1}}catch(_){return {p:1,g:1,m:1}}})()};
const QS_HINT="↑ ↓ choisir · Entrée ouvrir · Alt+1/2/3 filtres · Échap fermer";
// Index des souvenirs, chargé à l'ouverture de la popin quand le filtre « Souvenirs » est actif.
async function qsLoadMem(){if(!QS.f.m||QS.mem)return;QS.mem=[];try{QS.mem=(await api("GET","souvenirs-index")).souvenirs}catch(_){QS.mem=null}qsRender()}
function qsToggle(k){QS.f[k]=QS.f[k]?0:1;localStorage.setItem("qsf",JSON.stringify(QS.f));QS.sel=0;qsLoadMem();qsRender()}
// Extrait du texte autour de la première correspondance.
function qsSnip(text,re){text=String(text??"").replace(/\\s+/g," ");if(!re)return text.slice(0,120);re.lastIndex=0;const m=re.exec(text);if(!m)return text.slice(0,120);
const a=Math.max(0,m.index-50),b=Math.min(text.length,m.index+m[0].length+70);return (a?"…":"")+text.slice(a,b)+(b<text.length?"…":"")}
// Regex insensible à la casse ; si l'expression est invalide, recherche littérale.
function qsRegex(q){try{return {re:new RegExp(q,"gi"),ok:true}}catch(_){return {re:new RegExp(q.replace(/[^\\w\\s]/g,(c)=>"\\\\"+c),"gi"),ok:false}}}
// Échappe le texte et entoure chaque correspondance de <mark>.
function qsHl(text,re){text=String(text??"");if(!re)return esc(text);let out="",i=0,m;re.lastIndex=0;
while((m=re.exec(text))){if(!m[0].length){re.lastIndex++;continue}out+=esc(text.slice(i,m.index))+"<mark>"+esc(m[0])+"</mark>";i=m.index+m[0].length}return out+esc(text.slice(i))}
const qsHit=(re,...f)=>f.some((x)=>{re.lastIndex=0;return re.test(String(x??""))});
function qsRender(){const q=$("#qsi").value,h=$("#qsh");let re=null;if(!q){h.textContent=QS_HINT;h.className="hint"}
if(q){const r=qsRegex(q);re=r.re;h.textContent=r.ok?QS_HINT:"Regex invalide : recherche du texte tel quel.";h.className="hint"+(r.ok?"":" ko")}
$$("#qsc .chip").forEach((c)=>c.classList.toggle("on",!!QS.f[c.dataset.f]));
const ps=QS.f.p?state.projets.filter((p)=>!re||qsHit(re,p.name,p.description,gpath(p.group_id),pname(p.parent_id))):[],gs=QS.f.g?state.groupes.filter((g)=>!re||qsHit(re,g.chemin,g.description)):[];
const ms=QS.f.m&&re&&QS.mem?QS.mem.filter((m)=>qsHit(re,m.title,m.content)).slice(0,50):[];
QS.items=[...ps.map((p)=>({t:"p",id:p.id})),...gs.map((g)=>({t:"g",id:g.id})),...ms.map((m)=>({t:"m",id:m.id,pid:m.project_id,gid:m.group_id}))];QS.sel=Math.min(QS.sel,Math.max(QS.items.length-1,0));let k=0;
const row=(html)=>'<div class="r'+(k===QS.sel?" on":"")+'" data-i="'+k+++'">'+html+"</div>";
$("#qsr").innerHTML=(ps.length?"<h4>Projets ("+ps.length+")</h4>"+ps.map((p)=>row((p.parent_id?'<span class="meta" style="display:inline">'+qsHl(pname(p.parent_id),re)+" › </span>":"")+qsHl(p.name,re)+(p.status!=="actif"?' <span class="meta" style="display:inline">('+esc(p.status)+")</span>":"")+'<span class="meta">'+qsHl(gpath(p.group_id),re)+(p.description?" · "+qsHl(p.description,re):"")+"</span>")).join(""):"")+
(gs.length?"<h4>Groupes ("+gs.length+")</h4>"+gs.map((g)=>row(qsHl(g.chemin,re)+(g.description?'<span class="meta">'+qsHl(g.description,re)+"</span>":""))).join(""):"")+
(ms.length?"<h4>Souvenirs ("+ms.length+(ms.length===50?"+":"")+")</h4>"+ms.map((m)=>row(qsHl(m.title,re)+'<span class="meta">'+esc(m.project_id?pname(m.project_id)||"":gpath(m.group_id)+" · sans projet")+" · "+qsHl(qsSnip(m.content,re),re)+"</span>")).join(""):"")+
(QS.f.m&&!q?'<p class="meta" style="padding:4px 8px">Tape quelque chose pour chercher aussi dans les souvenirs.</p>':"")+(QS.f.m&&q&&QS.mem&&!QS.mem.length?'<p class="meta" style="padding:4px 8px">Chargement des souvenirs…</p>':"")+
(QS.items.length||(!QS.f.p&&!QS.f.g&&!QS.f.m)?"":'<p class="empty" style="padding:8px">Aucun résultat.</p>')+(!QS.f.p&&!QS.f.g&&!QS.f.m?'<p class="empty" style="padding:8px">Active au moins un filtre.</p>':"");
$$("#qsr .r").forEach((el)=>{el.onclick=()=>{QS.sel=Number(el.dataset.i);qsOpen()};el.onmousemove=()=>{if(QS.sel!==Number(el.dataset.i)){QS.sel=Number(el.dataset.i);$$("#qsr .r").forEach((x)=>x.classList.toggle("on",x===el))}}});
const on=$("#qsr .r.on");if(on)on.scrollIntoView({block:"nearest"})}
function qsShow(){const b=$("#qs");b.style.display="flex";const i=$("#qsi");i.select();i.focus();QS.mem=null;qsRender();qsLoadMem()}
function qsHide(){$("#qs").style.display="none"}
async function qsOpen(){const it=QS.items[QS.sel];if(!it)return;qsHide();
if(it.t==="p")return openProjet(it.id);
if(it.t==="m"){await (it.pid?openProjet(it.pid):openOrphans(it.gid));const el=$('#main [data-mid="'+it.id+'"]');if(el){el.scrollIntoView({block:"center"});el.style.outline="2px solid var(--acc)";setTimeout(()=>el.style.outline="",1800)}return}groupesPage();const el=$('#main [data-gid="'+it.id+'"]');if(el){el.scrollIntoView({block:"center"});el.style.outline="2px solid var(--acc)";setTimeout(()=>el.style.outline="",1800)}}
$("#qsi").oninput=()=>{QS.sel=0;qsRender()};
$("#qsi").onkeydown=(e)=>{if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();const n=QS.items.length;if(n){QS.sel=(QS.sel+(e.key==="ArrowDown"?1:n-1))%n;qsRender()}}else if(e.key==="Enter"){e.preventDefault();qsOpen()}else if(e.key==="Escape")qsHide();else if(e.altKey&&/^(Digit|Numpad)[123]$/.test(e.code)){e.preventDefault();qsToggle("pgm"[Number(e.code.slice(-1))-1])}};
$$("#qsc .chip").forEach((c)=>{c.onmousedown=(e)=>e.preventDefault();c.onclick=()=>{qsToggle(c.dataset.f);$("#qsi").focus()}});
$("#qs").onclick=(e)=>{if(e.target.id==="qs")qsHide()};
document.addEventListener("keydown",(e)=>{if(e.key!=="Shift"){QS.last=0;return}if(e.repeat)return;const t=Date.now();if(t-QS.last<400){QS.last=0;$("#qs").style.display==="flex"?qsHide():qsShow()}else QS.last=t});


// --- panneaux de la vue projet (souvenir, fichier, réglages du projet)
function togglePanel(k,show){const el=$("#p"+k);if(!el)return;el.hidden=show===undefined?!el.hidden:!show;
if(!el.hidden){const i=$("input:not([type=file]),textarea",el);if(i)setTimeout(()=>i.focus(),30);el.scrollIntoView({block:"nearest",behavior:"smooth"})}}
// --- glisser-déposer de fichiers n'importe où sur une vue projet
let dragN=0;const dropEl=()=>$("#drop");
document.addEventListener("dragenter",(e)=>{if(!state.drop||![...(e.dataTransfer?.types||[])].includes("Files"))return;dragN++;dropEl().style.display="grid"});
document.addEventListener("dragleave",()=>{if(--dragN<=0){dragN=0;dropEl().style.display="none"}});
document.addEventListener("dragover",(e)=>{if(state.drop)e.preventDefault()});
document.addEventListener("drop",(e)=>{dragN=0;dropEl().style.display="none";if(!state.drop||!e.dataTransfer?.files?.length)return;e.preventDefault();state.drop(e.dataTransfer.files)});
// --- thème : auto, clair, sombre
const THEMES=["auto","light","dark"],TLAB={auto:"Thème : automatique",light:"Thème : clair",dark:"Thème : sombre"};
function paintTheme(){const t=document.documentElement.dataset.theme||"auto",b=$("#theme");b.innerHTML=IC[t==="light"?"sun":t==="dark"?"moon":"auto"];b.title=b.ariaLabel=TLAB[t]}
$("#theme").onclick=()=>{const cur=document.documentElement.dataset.theme||"auto",n=THEMES[(THEMES.indexOf(cur)+1)%3];
if(n==="auto"){delete document.documentElement.dataset.theme;try{localStorage.removeItem("mem-theme")}catch(_){}}else{document.documentElement.dataset.theme=n;try{localStorage.setItem("mem-theme",n)}catch(_){}}paintTheme();toast(TLAB[n])};
paintTheme();
// --- raccourcis : / cherche, n nouveau souvenir, Échap ferme les panneaux
document.addEventListener("keydown",(e)=>{const tg=e.target,typing=tg&&(tg.isContentEditable||/^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName));
if(e.key==="Escape"&&document.body.classList.contains("nav")){document.body.classList.remove("nav");return}
if(e.key==="Escape"){const open=$$("#main .panel:not([hidden])");if(open.length){open.forEach((x)=>x.hidden=true);if(typing)tg.blur()}return}
if(typing||e.metaKey||e.ctrlKey||e.altKey)return;
if(e.key==="/"){e.preventDefault();$("#sq").focus()}else if(e.key==="n"&&$("#pmf")){e.preventDefault();togglePanel("mf",true)}});

// --- galaxie 3D : groupes = soleils, projets = planètes, sous-projets = lunes (3d-force-graph, chargé à la demande)
let GX=null;
function loadGalaxie(){return window.Galaxie?Promise.resolve():new Promise((ok,ko)=>{const sc=document.createElement("script");sc.src="/admin/vendor/galaxie.js";sc.onload=ok;sc.onerror=()=>ko(new Error("Bibliothèque 3D introuvable"));document.head.appendChild(sc)})}
async function galaxiePage(){setRoute("galaxie");if(GX)GX._destructor();state.cur=null;renderList();const m=$("#main");m.classList.add("full");
m.innerHTML='<div id="gx"></div><div class="gxui gxload">Chargement de la galaxie…</div>';
try{await loadGalaxie()}catch(e){m.innerHTML='<div class="gxui gxload">'+esc(e.message)+"</div>";return}
if(!$("#gx"))return; // l'utilisateur est parti entre-temps
$(".gxload")?.remove();
const {ForceGraph3D,SpriteText,THREE:T,UnrealBloomPass}=window.Galaxie;
const col=(g)=>new T.Color().setHSL(hue(g.chemin)/360,.75,.62),colHex=(g)=>"#"+col(g).getHexString();
const nodes=[{id:"core",type:"core",name:"Mémoire",val:3}],links=[];
for(const g of state.groupes){nodes.push({id:"g"+g.id,type:"group",name:g.nom,path:g.chemin,g,val:6});links.push({source:g.parent_id?"g"+g.parent_id:"core",target:"g"+g.id,kind:"g"})}
for(const p of state.projets){const g=state.groupes.find((x)=>x.id===p.group_id)||{chemin:"?"};
nodes.push({id:"p"+p.id,type:p.parent_id?"moon":"planet",name:p.name,p,g,arch:p.status==="archive",val:1+Math.sqrt(p.n_souvenirs||0)});
links.push({source:p.parent_id&&state.projets.some((x)=>x.id===p.parent_id)?"p"+p.parent_id:"g"+p.group_id,target:"p"+p.id,kind:"p"})}
const byId=new Map(nodes.map((n)=>[n.id,n]));
m.insertAdjacentHTML("beforeend",'<div class="gxui gxtop"><h2>Galaxie</h2><span class="sp"></span><div style="position:relative"><input id="gxq" type="search" placeholder="Trouver un projet ou un groupe…" autocomplete="off"><div class="gxui gxglass gxsug" id="gxs" hidden></div></div><button type="button" id="gxrot" class="on" title="Rotation automatique">↻ Rotation</button><button type="button" id="gxhome" title="Vue d\\'ensemble">⌂ Vue d\\'ensemble</button></div>'+
'<div class="gxui gxglass gxleg">'+state.groupes.filter((g)=>!g.parent_id).map((g)=>'<span><i style="background:'+colHex(g)+';color:'+colHex(g)+'"></i>'+esc(g.nom)+"</span>").join("")+'<span class="gxhelp">Souris : glisser pour tourner, molette pour zoomer, clic pour s\\'approcher</span><span class="gxhelp">Clavier : <kbd>Z</kbd><kbd>Q</kbd><kbd>S</kbd><kbd>D</kbd> ou flèches · <kbd>R</kbd>/<kbd>F</kbd> monter/descendre · <kbd>+</kbd>/<kbd>−</kbd> zoom · <kbd>Maj</kbd> plus vite · <kbd>0</kbd> vue d\\'ensemble</span></div>');
const el=$("#gx"),G=new ForceGraph3D(el,{controlType:"orbit"}).width(el.clientWidth).height(el.clientHeight).backgroundColor("#05060a").showNavInfo(false)
.graphData({nodes,links}).nodeLabel((n)=>n.type==="core"?"":esc(n.name)+(n.type==="group"?" · groupe":" · "+(n.p.n_souvenirs||0)+" souvenir(s)"))
.nodeThreeObject((n)=>{const big=n.type==="core"||n.type==="group",s=new SpriteText(n.name,n.type==="core"?16:n.type==="group"?9:n.type==="moon"?4:5+Math.sqrt(n.p.n_souvenirs||0)*.5,n.type==="core"?"#ffe2bf":colHex(n.g||{chemin:""}));
s.fontFace="Inter,system-ui,sans-serif";s.fontWeight=big?"700":"500";s.material.depthWrite=false;
if(n.type==="group"){s.backgroundColor="rgba(10,12,22,.72)";s.borderColor=colHex(n.g);s.borderWidth=.5;s.borderRadius=5;s.padding=[4,2]}
if(n.arch)s.material.opacity=.35;return s})
.linkColor((l)=>l.kind==="g"?"rgba(255,220,180,0.35)":"rgba(160,180,255,0.18)").linkWidth((l)=>l.kind==="g"?.6:.25).linkOpacity(.5)
.linkDirectionalParticles((l)=>l.kind==="g"?2:1).linkDirectionalParticleWidth(.9).linkDirectionalParticleSpeed(.004).linkDirectionalParticleColor(()=>"#ffe3c4")
.onNodeClick((n)=>focus(n)).onBackgroundClick(()=>card(null)).onNodeHover((n)=>{el.style.cursor=n?"pointer":""});
G.d3Force("link").distance((l)=>l.kind==="g"?(l.source.type==="core"||l.source.id==="core"?160:110):l.target.type==="moon"?26:55);
G.d3Force("charge").strength((n)=>n.type==="core"?-400:n.type==="group"?-260:-40);
// champ d'étoiles lointaines
const N=2200,pos=new Float32Array(N*3);for(let i=0;i<N;i++){const r=1600+Math.random()*1800,t=Math.random()*Math.PI*2,u=Math.acos(2*Math.random()-1);pos.set([r*Math.sin(u)*Math.cos(t),r*Math.sin(u)*Math.sin(t),r*Math.cos(u)],i*3)}
const sg=new T.BufferGeometry();sg.setAttribute("position",new T.Float32BufferAttribute(pos,3));G.scene().add(new T.Points(sg,new T.PointsMaterial({color:0xffffff,size:2.2,sizeAttenuation:false,transparent:true,opacity:.75,depthWrite:false})));
try{G.postProcessingComposer().addPass(new UnrealBloomPass(new T.Vector2(el.clientWidth,el.clientHeight),.55,.5,.45))}catch(_){}
const ctl=G.controls();ctl.autoRotate=true;ctl.autoRotateSpeed=.55;ctl.enableDamping=true;
G.cameraPosition({x:0,y:140,z:520});
// met en avant l'objet visé et ses voisins directs, estompe le reste
function dim(n){const keep=new Set(n?[n.id]:[]);if(n)for(const l of links){const a=l.source.id??l.source,b=l.target.id??l.target;if(a===n.id)keep.add(b);if(b===n.id)keep.add(a)}
for(const x of nodes){const o=x.__threeObj;if(o&&o.material)o.material.opacity=(x.arch?.35:1)*(!n||keep.has(x.id)?1:.15)}}
function card(n){$("#gxc")?.remove();if(!n)dim(null);if(!n||n.type==="core")return;
const p=n.p,g=n.g,kids=p?state.projets.filter((c)=>c.parent_id===p.id):state.projets.filter((x)=>x.group_id===g.id);
m.insertAdjacentHTML("beforeend",'<div class="gxui gxglass gxcard" id="gxc"><button type="button" class="ib x" title="Fermer">✕</button><div class="k" style="color:'+colHex(g)+'">'+(p?(p.parent_id?"Sous-projet · ":"Projet · ")+esc(gpath(p.group_id)):"Groupe"+(g.parent_id?" · "+esc(gpath(g.parent_id)):""))+"</div><h3>"+esc(n.name)+"</h3>"+
(p?(p.description?"<p>"+esc(p.description)+"</p>":"")+'<div class="st"><span><b>'+(p.n_souvenirs||0)+"</b> souvenirs</span><span><b>"+(p.n_fichiers||0)+"</b> fichiers</span>"+(p.updated_at?"<span>"+esc(ago(p.updated_at))+"</span>":"")+"</div>"
:'<div class="st"><span><b>'+kids.length+"</b> projet"+(kids.length>1?"s":"")+"</span></div>")+
'<div class="acts" style="margin:0"><button type="button" class="p" id="gxo">'+(p?"Ouvrir le projet":"Voir dans la liste")+"</button></div></div>");
$("#gxc .x").onclick=()=>card(null);$("#gxo").onclick=()=>{GX&&GX._destructor&&GX._destructor();if(p)openProjet(p.id);else{const c=new Set(JSON.parse(localStorage.getItem("mem-closed")||"[]"));c.delete(g.id);localStorage.setItem("mem-closed",JSON.stringify([...c]));home()}}}
function focus(n){if(!n)return;ctl.autoRotate=false;$("#gxrot").classList.remove("on");const d=n.type==="group"?320:n.type==="moon"?120:180,par=links.find((l)=>(l.target.id??l.target)===n.id)?.source,o=par&&typeof par==="object"?par:{x:0,y:0,z:0},ex=n.x-o.x,ey=n.y-o.y,ez=n.z-o.z,L=Math.hypot(ex,ey,ez)||1,rx=ex/L,ry=ey/L,rz=ez/L,pl=Math.hypot(rx,rz)||1;
// caméra décalée sur le côté du lien vers le parent : le parent ne se retrouve pas derrière l'objet visé
const vx=.55*rx-.75*rz/pl,vy=.55*ry+.35,vz=.55*rz+.75*rx/pl,vl=Math.hypot(vx,vy,vz);
dim(n);G.cameraPosition({x:n.x+d*vx/vl,y:n.y+d*vy/vl,z:n.z+d*vz/vl},n,1600);setTimeout(()=>card(n),900)}
$("#gxrot").onclick=(e)=>{ctl.autoRotate=!ctl.autoRotate;e.currentTarget.classList.toggle("on",ctl.autoRotate)};
$("#gxhome").onclick=()=>{card(null);G.zoomToFit(1200,60)};
const q=$("#gxq"),sug=$("#gxs");let hits=[],sel=0;
const draw=()=>{sug.hidden=!hits.length;sug.innerHTML=hits.map((n,i)=>'<div data-i="'+i+'" class="'+(i===sel?"on":"")+'">'+esc(n.name)+"<small>"+(n.type==="group"?"groupe · "+esc(n.path):esc(gpath(n.p.group_id)))+"</small></div>").join("")};
q.oninput=()=>{const v=norm(q.value).trim();sel=0;hits=v?nodes.filter((n)=>n.type!=="core"&&norm(n.name).includes(v)).slice(0,8):[];draw()};
q.onkeydown=(e)=>{if(e.key==="ArrowDown"){sel=Math.min(sel+1,hits.length-1);draw();e.preventDefault()}else if(e.key==="ArrowUp"){sel=Math.max(sel-1,0);draw();e.preventDefault()}else if(e.key==="Enter"&&hits[sel]){focus(hits[sel]);hits=[];draw();q.blur()}else if(e.key==="Escape"){q.value="";hits=[];draw()}};
sug.onmousedown=(e)=>{const d=e.target.closest("[data-i]");if(d){e.preventDefault();focus(hits[Number(d.dataset.i)]);hits=[];draw();q.blur()}};
const ro=new ResizeObserver(()=>{if(el.isConnected)G.width(el.clientWidth).height(el.clientHeight)});ro.observe(el);
// déplacement au clavier (touches physiques : ZQSD en AZERTY, WASD en QWERTY, ou flèches) ; R/F monter/descendre, +/- avancer/reculer vers le centre visé, Maj accélère
const held=new Set(),MOVE={KeyW:[0,0,1],ArrowUp:[0,0,1],KeyS:[0,0,-1],ArrowDown:[0,0,-1],KeyA:[-1,0,0],ArrowLeft:[-1,0,0],KeyD:[1,0,0],ArrowRight:[1,0,0],KeyR:[0,1,0],KeyF:[0,-1,0]};
let raf=0,fast=false;
const typing=(e)=>/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)||e.target.isContentEditable;
const step=()=>{raf=0;if(!held.size||!el.isConnected)return;const cam=G.camera(),t=ctl.target;let fx=t.x-cam.position.x,fy=t.y-cam.position.y,fz=t.z-cam.position.z;const fl=Math.hypot(fx,fy,fz)||1;fx/=fl;fy/=fl;fz/=fl;
const rl=Math.hypot(fz,fx)||1,rx=-fz/rl,rz=fx/rl,v=(fast?9:3)*Math.max(.6,Math.min(4,fl/150));let dx=0,dy=0,dz=0;
for(const k of held){const [r,u,f]=MOVE[k];dx+=rx*r+fx*f;dy+=u+fy*f;dz+=rz*r+fz*f}
for(const o of [cam.position,t]){o.x+=dx*v;o.y+=dy*v;o.z+=dz*v}raf=requestAnimationFrame(step)};
const kd=(e)=>{if(typing(e)||e.ctrlKey||e.metaKey||e.altKey)return;fast=e.shiftKey;
if(MOVE[e.code]){e.preventDefault();if(ctl.autoRotate){ctl.autoRotate=false;$("#gxrot").classList.remove("on")}held.add(e.code);if(!raf)raf=requestAnimationFrame(step)}
else if(e.key==="+"||e.key==="-"){e.preventDefault();const cam=G.camera(),t=ctl.target,k=e.key==="+"?.8:1.25;for(const a of ["x","y","z"])cam.position[a]=t[a]+(cam.position[a]-t[a])*k}
else if(e.key==="Escape"){card(null)}
else if(e.key==="0"){card(null);G.zoomToFit(1200,60)}};
const ku=(e)=>{held.delete(e.code);fast=e.shiftKey};
const blur=()=>held.clear();
addEventListener("keydown",kd);addEventListener("keyup",ku);addEventListener("blur",blur);
GX=G;GX._destructor=()=>{removeEventListener("keydown",kd);removeEventListener("keyup",ku);removeEventListener("blur",blur);cancelAnimationFrame(raf);ro.disconnect();try{G._destructor()}catch(_){}GX=null};
setTimeout(()=>{if(GX===G)G.zoomToFit(1500,80)},2200)}

// --- routeur : chaque écran inscrit sa route dans l'ancre de l'URL (#taches, #projet/12, #canaux/fiche/p3…), ce qui
// fait marcher les boutons Précédent / Suivant du navigateur et les liens directs. Pendant un routage, la route est
// remplacée (pas d'entrée d'historique en plus).
let routing=false;
function setRoute(h){if(decodeURIComponent(location.hash.slice(1))===decodeURIComponent(h))return;history[routing?"replaceState":"pushState"](null,"","#"+h)}
const ROUTE_VIEWS={accueil:"home",taches:"taches",appels:"appels",galaxie:"galaxie",fichiers:"fichiers",groupes:"groupes",types:"types",cles:"cles"};
async function route(){const [a,b,c]=location.hash.slice(1).split("/");routing=true;document.body.classList.remove("nav");
try{if(a==="projet"&&b){state.view=null;await openProjet(Number(b))}
else if(a==="sans-projet"&&b){state.view=null;await openOrphans(Number(b))}
else if(a==="recherche"&&b)await search(decodeURIComponent(b));
else if(a==="tag"&&b)await search("",decodeURIComponent(b));
else if(a==="canaux"&&window.canauxPage){state.view="canaux";if(b==="fiche"&&c){await window.canauxPage("fiches");await window.commFiche(c)}else await window.canauxPage(b||undefined)}
else{const v=ROUTE_VIEWS[a]||"home",btn=$('#sb [data-v="'+v+'"]');if(btn)btn.click();else{state.view="home";await home()}}}
catch(_){}finally{routing=false}}
addEventListener("popstate",route);

// --- navigation de la barre latérale : bouton actif, menu mobile
function markNav(){const v=state.cur?null:state.view;$$("#sb [data-v]").forEach((b)=>b.classList.toggle("on",b.dataset.v===v))}
const go=(v,fn)=>()=>{state.view=v;document.body.classList.remove("nav");fn()};
$("#menu").onclick=()=>document.body.classList.add("nav");$("#scrim").onclick=()=>document.body.classList.remove("nav");
$("#pfbtn").onclick=()=>{const i=$("#pfilter");i.hidden=!i.hidden;if(!i.hidden)i.focus();else{i.value="";state.filter="";renderList()}};
$("#nqs").onclick=()=>{document.body.classList.remove("nav");qsShow()};
$("#sf").onsubmit=(e)=>{e.preventDefault();const q=$("#sq").value.trim();if(q)search(q)};
$("#pfilter").oninput=(e)=>{state.filter=e.target.value;renderList()};
$("#pfilter").onkeydown=(e)=>{if(e.key==="Escape"){e.target.value="";state.filter="";e.target.hidden=true;renderList()}else if(e.key==="Enter"){const l=$$("#plist li[data-k]");if(l.length===1)l[0].click()}};
$("#home").onclick=go("home",home);$("#nhome").onclick=go("home",home);$("#nfichiers").onclick=go("fichiers",()=>fichiersPage());$("#ngroupes").onclick=go("groupes",groupesPage);$("#ncles").onclick=go("cles",()=>clesPage());$("#ntaches").onclick=go("taches",tachesPage);$("#ntypes").onclick=go("types",typesPage);$("#ngalaxie").onclick=go("galaxie",galaxiePage);$("#ncanaux").onclick=go("canaux",()=>canauxPage());$("#nappels").onclick=go("appels",()=>appelsPage());state.view="home";
$("#newp").onclick=()=>{state.cur=null;renderList();$("#main").innerHTML='<section class="card"><h2>Nouveau projet</h2><form id="np"><label>Nom</label><input name="nom" required><div class="row"><div><label>Groupe</label><select name="groupe_id" required>'+groupOpts(null,"— choisir —")+'</select></div><div><label>Projet parent</label><select name="parent_id">'+parentOpts(null,null)+'</select></div><div><label>Statut</label><select name="statut">'+opts(STATUTS,"actif")+'</select></div></div><label>Description</label><textarea name="description" class="big"></textarea><div class="acts"><button class="p">Créer</button></div></form></section>';
$("#np").onsubmit=async(e)=>{e.preventDefault();const f=e.target;const r=await api("POST","projets",{nom:f.nom.value,groupe_id:Number(f.groupe_id.value),parent_id:f.parent_id.value?Number(f.parent_id.value):null,statut:f.statut.value,description:f.description.value});toast("Projet créé");await loadProjets();openProjet(r.id)}};
const gq=new URLSearchParams(location.search).get("google"),gmq=new URLSearchParams(location.search).get("gmail"),vq=new URLSearchParams(location.search).get("vue");
loadProjets().then(()=>{if(gmq!==null){history.replaceState(null,"","/admin");toast(gmq==="ok"?"Gmail connecté : la découverte des expéditeurs se fait au prochain passage.":gmq,gmq!=="ok");state.view="canaux";canauxPage()}else if(vq==="canaux"){history.replaceState(null,"","/admin");state.view="canaux";canauxPage()}else if(gq!==null){history.replaceState(null,"","/admin");toast(gq==="ok"?"Google connecté : choisis l'agenda dédié.":gq,gq!=="ok");tachesPage()}else if(location.hash.length>1)route();else{routing=true;home().finally(()=>{routing=false})}}).catch(()=>{});
${COMM_SCRIPT}
${CALLS_SCRIPT}
</script></body></html>`;
}
