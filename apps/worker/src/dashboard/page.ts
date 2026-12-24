// Dashboard shell + script. No framework, no external requests; all text is set with textContent.
// Charts: one series per chart in one accessible hue (emerald #0f7b5a, ~5.4:1 on white), labels in text ink,
// native hover titles, and a table view under every chart. Provisional palette (navy/charcoal/emerald/amber/red):
// not the client's final brand. The logo is the supplied (watermarked) asset: private local development only.
// Themes (WO-104): Classic (owner-approved, the default) and Midnight (html[data-theme=midnight]); same markup, script
// and data, only colours differ. Midnight tokens: docs/design/analytics-midnight-theme.md. No dark logo was supplied,
// so Midnight shows a temporary "M_S" text mark instead of the black logo.

export const DASHBOARD_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>M_S Trading · Masterclass analytics</title><link rel="icon" href="/favicon.png">
<script src="/dashboard/theme.js"></script>
<style>
:root{--ink:#111827;--ink2:#374151;--muted:#5b6474;--line:#e3e6eb;--bg:#f4f5f7;--card:#fff;--navy:#0f1b2d;--navy2:#1b2a41;--accent:#0f7b5a;--track:#eef1f4;
--ok:#0f7b5a;--okbg:#e7f5ef;--warn:#9a5b00;--warnbg:#fff4e0;--bad:#b42318;--badbg:#fdecea;--focus:#2563eb;--r:10px}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Ethiopic",sans-serif;color:var(--ink);background:var(--bg);-webkit-font-smoothing:antialiased}
a{color:var(--accent)}:focus-visible{outline:2px solid var(--focus);outline-offset:2px;border-radius:4px}
button,select,input{font:inherit;color:inherit}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:.4rem;min-height:2.5rem;padding:0 1rem;border-radius:8px;border:1px solid var(--navy);background:var(--navy);color:#fff;cursor:pointer;text-decoration:none;font-weight:600;font-size:.9rem;white-space:nowrap}
.btn.ghost{background:#fff;color:var(--navy);border-color:#c9ced6}.btn:hover{filter:brightness(1.12)}
.shell{display:grid;grid-template-columns:240px minmax(0,1fr);min-height:100vh;background:linear-gradient(90deg,var(--navy) 240px,transparent 240px)}
.side{background:var(--navy);color:#dbe2ec;display:flex;flex-direction:column;position:sticky;top:0;height:100vh;padding:1.25rem .9rem}
.brand{display:flex;align-items:center;gap:.7rem;padding:0 .4rem 1.25rem;border-bottom:1px solid var(--navy2)}
.brand img{width:40px;height:40px;object-fit:contain;background:#fff;border-radius:8px;padding:3px}
.brand b{display:block;color:#fff;font-size:.98rem;letter-spacing:.01em}.brand span{font-size:.75rem;color:#9fb0c6}
.nav{display:flex;flex-direction:column;gap:2px;margin-top:1rem}
.nav a{display:flex;align-items:center;gap:.65rem;padding:.6rem .7rem;border-radius:8px;color:#c7d1de;text-decoration:none;font-size:.92rem;white-space:nowrap}
.nav a:hover{background:var(--navy2);color:#fff}.nav a[aria-current=page]{background:#fff;color:var(--navy);font-weight:600}
.nav svg{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.side-foot{margin-top:auto;display:flex;flex-direction:column;gap:.6rem;font-size:.78rem;color:#9fb0c6}
.side-foot form{margin:0}.side-foot .btn{width:100%;background:transparent;border-color:#3a4a63;color:#e6ebf2}
.envchip{display:inline-block;padding:.2rem .55rem;border-radius:999px;font-size:.72rem;font-weight:700;letter-spacing:.04em;background:var(--warnbg);color:var(--warn)}
.top{position:sticky;top:0;z-index:5;background:rgba(244,245,247,.94);backdrop-filter:blur(6px);border-bottom:1px solid var(--line)}
.top-row{display:flex;align-items:center;gap:1rem;padding:1rem 1.75rem .75rem;flex-wrap:wrap}
.top h1{font-size:1.35rem;margin:0;letter-spacing:-.01em;flex:1;min-width:12rem}
#loading{font-size:.82rem;color:var(--muted)}
.filters{display:flex;flex-wrap:wrap;gap:.6rem;align-items:flex-end;padding:0 1.75rem 1rem}
.filters label{display:flex;flex-direction:column;font-size:.75rem;font-weight:600;color:var(--muted);gap:.25rem;text-transform:uppercase;letter-spacing:.04em}
.filters select,.filters input{min-height:2.5rem;padding:0 .6rem;border:1px solid #c9ced6;border-radius:8px;background:#fff;font-size:.9rem;text-transform:none;letter-spacing:0;color:var(--ink);font-weight:400}
main{padding:1.5rem 1.75rem 3rem;max-width:1280px}
.lede{color:var(--muted);font-size:.9rem;margin:0 0 1.25rem;max-width:72ch}
h2.sec{font-size:.8rem;text-transform:uppercase;letter-spacing:.07em;color:var(--muted);margin:2rem 0 .75rem;font-weight:700}
h3{font-size:1rem;margin:0 0 .75rem}
.banner{display:flex;gap:.6rem;align-items:flex-start;background:var(--warnbg);color:#5c3b00;border:1px solid #f2d39b;border-radius:var(--r);padding:.75rem 1rem;margin:0 0 1.25rem;font-size:.9rem}
.banner.error{background:var(--badbg);color:#7a1a12;border-color:#f3b8b1}.banner .btn{margin-left:auto}
.grid{display:grid;gap:.9rem}.g4{grid-template-columns:repeat(4,minmax(0,1fr))}.g3{grid-template-columns:repeat(3,minmax(0,1fr))}.g2{grid-template-columns:repeat(2,minmax(0,1fr))}
.kpis{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:.9rem}
.panel,.kpi{background:var(--card);border:1px solid var(--line);border-radius:var(--r)}
.panel{padding:1.1rem 1.2rem}.kpi{padding:1rem 1.1rem;display:flex;flex-direction:column;gap:.3rem;min-width:0}
.kpi-label{font-size:.8rem;color:var(--muted);font-weight:600}
.kpi-value{font-size:1.6rem;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.15;overflow-wrap:anywhere}
.kpi-value>span{white-space:nowrap}.kpi.text .kpi-value{font-size:1.1rem;letter-spacing:0}.kpi-value small{font-size:.55em;font-weight:600;color:var(--muted);margin-left:.25em;letter-spacing:0}
.kpi-hint{font-size:.78rem;color:var(--muted)}
.kpi.hero{background:var(--navy);border-color:var(--navy);color:#fff}.kpi.hero .kpi-label,.kpi.hero .kpi-hint,.kpi.hero small{color:#b9c6d8}
.kpi.hero .kpi-value{font-size:2.1rem}@media (min-width:561px){.kpi.hero{grid-column:span 2}}
.source{display:flex;flex-direction:column;gap:.85rem}
.source-head{display:flex;justify-content:space-between;gap:.5rem;align-items:flex-start}
.source-name{font-weight:700;font-size:1rem}.tag{font-size:.72rem;font-weight:600;color:var(--muted);background:var(--track);border-radius:999px;padding:.15rem .55rem;white-space:nowrap}
.source dl{display:grid;grid-template-columns:1fr 1fr;gap:.6rem 1rem;margin:0}
.source dt{font-size:.75rem;color:var(--muted)}.source dd{margin:0;font-weight:700;font-variant-numeric:tabular-nums;font-size:1.05rem}
.source .big{font-size:1.9rem;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:-.02em;line-height:1}
.table-wrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:var(--r)}
table{border-collapse:collapse;width:100%;font-size:.88rem}
th,td{padding:.65rem .8rem;border-bottom:1px solid var(--line);text-align:left;white-space:nowrap}
tbody tr:last-child td{border-bottom:0}td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
thead th{font-size:.78rem;color:var(--muted);font-weight:700;background:#fafbfc}
caption{text-align:left;padding:.6rem .8rem;font-size:.8rem;color:var(--muted)}
.bars{display:flex;flex-direction:column;gap:.7rem}
.bar-row{display:grid;grid-template-columns:minmax(8rem,14rem) minmax(0,1fr) 8rem;gap:.8rem;align-items:center}
.bar-label{font-size:.88rem;color:var(--ink2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bar-track{height:12px;background:var(--track);border-radius:0 4px 4px 0;overflow:hidden}
.bar-fill{display:block;height:100%;background:var(--accent);border-radius:0 4px 4px 0;min-width:0}
.bar-value{font-size:.88rem;font-weight:700;font-variant-numeric:tabular-nums;text-align:right;min-width:4.5rem}
.bar-value small{display:block;font-weight:500;color:var(--muted);font-size:.75rem}
.chart svg{width:100%;height:auto;display:block}.chart text{font-size:12px;fill:#4b5563}
details{margin-top:.75rem}summary{cursor:pointer;color:var(--accent);font-size:.85rem;font-weight:600;padding:.25rem 0}details .table-wrap{margin-top:.5rem}
.pill{display:inline-flex;align-items:center;gap:.35rem;padding:.15rem .6rem;border-radius:999px;font-size:.78rem;font-weight:600;white-space:nowrap}
.pill::before{content:"";width:.5rem;height:.5rem;border-radius:50%;background:currentColor}
.ok{background:var(--okbg);color:var(--ok)}.warn{background:var(--warnbg);color:var(--warn)}.bad{background:var(--badbg);color:var(--bad)}.neutral{background:var(--track);color:var(--ink2)}
.status{display:flex;flex-direction:column}
.status-row{display:flex;gap:1rem;align-items:center;justify-content:space-between;padding:.8rem 0;border-bottom:1px solid var(--line)}
.status-row:last-child{border-bottom:0}.status-row b{display:block;font-size:.92rem}.status-row span.d{font-size:.8rem;color:var(--muted)}
.empty{padding:2rem 1rem;text-align:center;color:var(--muted);font-size:.9rem}
.skeleton{height:96px;border-radius:var(--r);background:linear-gradient(90deg,#eceef1,#f6f7f9,#eceef1);background-size:200% 100%}
.note{color:var(--muted);font-size:.85rem;margin:.75rem 0 0}
.theme{display:inline-flex;border:1px solid var(--line);border-radius:9px;padding:2px;background:var(--card)}
.theme button{border:0;background:transparent;min-height:2.25rem;padding:0 .8rem;border-radius:7px;cursor:pointer;font-size:.82rem;font-weight:600;color:var(--muted)}
.theme button[aria-pressed=true]{background:var(--navy);color:#fff}
.brand .mark{display:none}
.sup{display:grid;grid-template-columns:minmax(15rem,21rem) minmax(0,1fr);gap:1rem;align-items:start}
.sup input,.sup select,.sup textarea{min-height:2.5rem;padding:0 .6rem;border:1px solid #c9ced6;border-radius:8px;background:var(--card);font-size:.9rem;color:var(--ink)}
.sup textarea{width:100%;min-height:6rem;padding:.6rem;resize:vertical}.sup label{display:flex;flex-direction:column;gap:.25rem;font-size:.75rem;font-weight:600;color:var(--muted)}
.sup-tools{display:flex;gap:.5rem;flex-wrap:wrap;margin-bottom:.6rem}.sup-tools input{flex:1 1 9rem;min-width:0}
.tickets{display:flex;flex-direction:column;gap:2px;max-height:70vh;overflow:auto}
.tk{display:block;width:100%;text-align:left;border:0;background:transparent;border-radius:8px;padding:.6rem .7rem;cursor:pointer}
.tk:hover{background:var(--track)}.tk[aria-current=true]{background:var(--track);box-shadow:inset 3px 0 0 var(--accent)}
.tk-top{display:flex;justify-content:space-between;align-items:center;gap:.5rem;font-size:.86rem}.tk-top b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tk-prev{display:block;font-size:.8rem;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.unread{background:var(--navy);color:#fff;border-radius:999px;font-size:.72rem;font-weight:700;padding:0 .45rem;min-width:1.3rem;text-align:center}
.tk-head{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;justify-content:space-between;margin-bottom:.75rem}.tk-head h3{margin:0}
.ctx{display:grid;grid-template-columns:repeat(auto-fill,minmax(9rem,1fr));gap:.5rem 1rem;margin:0 0 1rem}.ctx dt{font-size:.75rem;color:var(--muted)}.ctx dd{margin:0;font-weight:600;font-size:.9rem}
.conv{display:flex;flex-direction:column;gap:.6rem;max-height:55vh;overflow:auto;padding:.25rem 0;margin-bottom:1rem}
.msg{max-width:82%;padding:.6rem .8rem;border-radius:10px;font-size:.9rem;white-space:pre-wrap;overflow-wrap:anywhere}
.msg.customer{align-self:flex-start;background:var(--track)}.msg.staff{align-self:flex-end;background:var(--okbg)}
.msg.note{align-self:stretch;max-width:none;background:var(--warnbg);border:1px dashed var(--warn)}
.msg-meta{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center;font-size:.72rem;color:var(--muted);margin-top:.35rem;white-space:normal}
.row{display:flex;gap:.5rem;flex-wrap:wrap;align-items:flex-end}
/* 022 Support desk: queue, workspace, merchant SMS, customers */
.tabs{display:flex;gap:.4rem;flex-wrap:wrap;margin:0 0 1rem}.tabs button{border:1px solid var(--line);background:var(--card);border-radius:8px;padding:.45rem .9rem;cursor:pointer;font-weight:600;font-size:.88rem;color:inherit}
.tabs button[aria-pressed=true]{background:var(--navy);border-color:var(--navy);color:#fff}
.desk-strip{display:flex;gap:.6rem;flex-wrap:wrap;align-items:center;margin:0 0 1rem}
tr.sel td{background:rgba(15,123,90,.08)}tr.prio-high td:first-child{box-shadow:inset 3px 0 0 #b7791f}tr.prio-critical td:first-child{box-shadow:inset 4px 0 0 #c0392b}
.ws{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:1rem;margin-top:1rem}.ws .panel{padding:1rem}.ws h3{margin:.2rem 0 .6rem}.ws dl{display:grid;grid-template-columns:auto 1fr;gap:.25rem .8rem;margin:0;font-size:.88rem}.ws dt{color:var(--muted)}.ws dd{margin:0;overflow-wrap:anywhere}
.ws form label{display:block;font-size:.82rem;margin:.45rem 0 .15rem}.ws form input:not([type=checkbox]),.ws form select,.ws form textarea{width:100%;min-height:2.3rem;padding:0 .5rem;border:1px solid #c9ced6;border-radius:8px;background:var(--card);color:var(--ink);font-size:.9rem}
.ws .row{display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.75rem}
.smstext{white-space:pre-wrap;overflow-wrap:anywhere;font:.85rem/1.45 ui-monospace,Consolas,monospace;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:.6rem;max-height:14rem;overflow:auto}
.receipt-img{max-width:100%;max-height:28rem;border:1px solid var(--line);border-radius:8px;margin-top:.5rem}
.btn.danger{background:#fff;color:#a5281b;border-color:#e0b4ae}
@media (max-width:900px){.ws{grid-template-columns:minmax(0,1fr)}}
/* 032D/F: three-area verification workspace, bounded evidence list, inline feedback, distinct disabled and busy buttons */
.mode-switch{display:inline-flex;flex-wrap:wrap;gap:.35rem;align-items:center}.mode-switch .btn[aria-pressed=true]{outline:2px solid currentColor;outline-offset:1px}
#desk.ws-mode>.tabs,#desk.ws-mode>#desk-body{display:none}.ws-top{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap;margin:.25rem 0 .5rem}
.ws3{grid-template-columns:minmax(0,1fr)}.ws3 .panel{min-width:0}
@media (min-width:1000px){.ws3{grid-template-columns:minmax(0,1.25fr) minmax(0,1fr)}}
@media (min-width:1200px){.ws3 .act{position:sticky;top:5.5rem;align-self:start;max-height:calc(100vh - 6.5rem);overflow:auto}}
.ws-search{display:grid;grid-template-columns:repeat(auto-fit,minmax(9rem,1fr));gap:.35rem .5rem;margin:.5rem 0}.ws-search label.f{display:flex;flex-direction:column;font-size:.78rem;color:var(--muted);gap:.15rem}
.ws-search input,.ws-search select{min-height:2.2rem;padding:0 .45rem;border:1px solid #c9ced6;border-radius:8px;background:var(--card);color:var(--ink);font-size:.86rem;width:100%}
.table-wrap:is([data-t=queue],[data-t=timedout]) td,.table-wrap:is([data-t=queue],[data-t=timedout]) th{white-space:normal;padding-left:.55rem;padding-right:.55rem}.table-wrap:is([data-t=queue],[data-t=timedout]) td .pill{white-space:nowrap}.table-wrap:is([data-t=queue],[data-t=timedout]) td[data-label=Notes]{min-width:8rem}
.ws-results{max-height:26rem;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:0 .7rem;margin-top:.5rem}.ws-results .status-row{align-items:flex-start}.ws-results .status-row.chosen{background:rgba(15,123,90,.08);margin:0 -.7rem;padding:.8rem .7rem}
.ws-results .sms-main{min-width:0}.ws-results .d{display:block}.ws-results .row{flex-wrap:nowrap}
.fb{margin:.6rem 0 0;font-size:.9rem;font-weight:600}.fb.ok{color:var(--accent)}.fb.error{color:#a5281b}.why{font-size:.84rem;color:var(--ink2);margin:.4rem 0 0}.why:empty{display:none}
.btn.grant,[data-theme=midnight] .btn.grant{background:#0f7b5a;border-color:#0f7b5a;color:#fff}.btn.deny,[data-theme=midnight] .btn.deny{background:#b42318;border-color:#b42318;color:#fff}.decide .row .btn{min-width:9rem;min-height:2.8rem;font-size:1rem}
.decide .banner{margin:.75rem 0 0}.adv{margin-top:1rem}.adv>summary{cursor:pointer;font-weight:600;padding:.6rem 0}.ev-row{padding:.5rem 0;border-top:1px solid var(--line);font-size:.88rem}.ev-row .btn{white-space:normal;text-align:center}.ev-list{margin:.4rem 0 0;padding-left:1.1rem;font-size:.88rem}.ev-list li{margin:.25rem 0}
dialog{width:min(34rem,calc(100vw - 2rem));max-height:calc(100vh - 2rem);overflow:auto;border:1px solid var(--line);border-radius:var(--r);padding:1.2rem;background:var(--card);color:var(--ink)}dialog::backdrop{background:rgba(0,0,0,.55)}dialog h3{margin:0 0 .6rem}dialog fieldset{border:0;margin:0;padding:0}dialog .opt{display:flex;gap:.6rem;align-items:center;min-height:2.4rem}dialog textarea{width:100%;border:1px solid #c9ced6;border-radius:8px;padding:.4rem .5rem;background:var(--card);color:var(--ink)}dialog .row{margin-top:1rem}
.btn:disabled,.btn:disabled:hover{background:var(--bg);color:var(--muted);border:1px dashed var(--muted);cursor:not-allowed;filter:none;opacity:.85}
.btn[aria-busy=true]{cursor:progress;opacity:.7}.panel.done{border-color:var(--accent);margin-top:.6rem}
@media (max-width:900px){.table-wrap:is([data-t=queue],[data-t=timedout]){overflow:visible;border:0;background:none}.table-wrap:is([data-t=queue],[data-t=timedout]) thead{display:none}.table-wrap:is([data-t=queue],[data-t=timedout]) caption{display:block;text-align:left;padding:0 0 .5rem}
.table-wrap:is([data-t=queue],[data-t=timedout]) table,.table-wrap:is([data-t=queue],[data-t=timedout]) tbody,.table-wrap:is([data-t=queue],[data-t=timedout]) tr,.table-wrap:is([data-t=queue],[data-t=timedout]) td{display:block;width:auto}
.table-wrap:is([data-t=queue],[data-t=timedout]) tr{background:var(--card);border:1px solid var(--line);border-radius:var(--r);margin:0 0 .6rem;padding:.35rem 0}.table-wrap:is([data-t=queue],[data-t=timedout]) td{border:0;padding:.2rem .8rem;white-space:normal}
.table-wrap:is([data-t=queue],[data-t=timedout]) td[data-label]:not([data-label=""])::before{content:attr(data-label);display:block;font-size:.72rem;color:var(--muted)}.ws-results .row{flex-wrap:wrap}}
@media (max-width:900px){.sup{grid-template-columns:1fr}.tickets{max-height:40vh}.msg{max-width:92%}}
html[data-theme=midnight]{color-scheme:dark;--ink:#e9ebee;--ink2:#c3c8d0;--muted:#8f97a3;--line:#262b33;--line2:#343a44;--bg:#0b0d10;--card:#14171c;--raise:#1b1f26;
--navy:#0f1216;--navy2:#1b1f26;--accent:#c0923a;--gold:#d6ac55;--track:#1f242c;--ok:#4cc38a;--okbg:#17261f;--warn:#e3a948;--warnbg:#2a2214;--bad:#f2817a;--badbg:#2d1b1a;--focus:#d6ac55}
[data-theme=midnight] a,[data-theme=midnight] summary{color:var(--gold)}
[data-theme=midnight] .btn{background:var(--gold);border-color:var(--gold);color:#15120a}
[data-theme=midnight] .btn.ghost,[data-theme=midnight] .side-foot .btn{background:transparent;color:var(--ink);border-color:var(--line2)}
[data-theme=midnight] .side{border-right:1px solid var(--line)}[data-theme=midnight] .brand{border-bottom-color:var(--line)}
[data-theme=midnight] .brand img{display:none}
[data-theme=midnight] .brand .mark{display:grid;place-items:center;flex:none;width:40px;height:40px;border-radius:8px;border:1px solid var(--gold);color:var(--gold);font-weight:800;font-size:.78rem;letter-spacing:.02em}
[data-theme=midnight] .brand span,[data-theme=midnight] .side-foot{color:var(--muted)}
[data-theme=midnight] .nav a{color:#aab2bd}[data-theme=midnight] .nav a:hover{background:var(--navy2);color:var(--ink)}
[data-theme=midnight] .nav a[aria-current=page]{background:var(--raise);color:var(--gold);box-shadow:inset 3px 0 0 var(--gold)}
[data-theme=midnight] .top{background:rgba(11,13,16,.92)}
[data-theme=midnight] .filters select,[data-theme=midnight] .filters input{background:var(--card);border-color:var(--line2)}
[data-theme=midnight] .btn:disabled,[data-theme=midnight] .btn:disabled:hover{background:transparent;color:var(--muted);border:1px dashed var(--muted)}[data-theme=midnight] .fb.error{color:var(--bad)}[data-theme=midnight] .fb.ok{color:var(--gold)}
[data-theme=midnight] .banner{color:var(--warn);border-color:#4a3a1c}[data-theme=midnight] .banner.error{color:var(--bad);border-color:#5a2a27}
[data-theme=midnight] .kpi.hero{background:linear-gradient(160deg,#1f1b12,var(--card) 70%);border-color:#4a3d22;color:var(--ink)}
[data-theme=midnight] .kpi.hero .kpi-label,[data-theme=midnight] .kpi.hero .kpi-hint,[data-theme=midnight] .kpi.hero small{color:#b8ab8c}
[data-theme=midnight] .kpi.hero .kpi-value{color:var(--gold)}
[data-theme=midnight] thead th{background:var(--raise)}
[data-theme=midnight] .chart text{fill:var(--muted)}[data-theme=midnight] .chart rect{fill:var(--accent)}[data-theme=midnight] .chart line{stroke:var(--line2)}
[data-theme=midnight] .skeleton{background:linear-gradient(90deg,#16191e,#1e2228,#16191e);background-size:200% 100%}
[data-theme=midnight] .theme button[aria-pressed=true]{background:var(--gold);color:#15120a}
@media (prefers-reduced-motion:no-preference){.skeleton{animation:sh 1.4s linear infinite}}@keyframes sh{to{background-position:-200% 0}}
@media (max-width:1100px){.g4{grid-template-columns:repeat(2,minmax(0,1fr))}.g3{grid-template-columns:1fr}}
@media (max-width:900px){
.shell{display:block;background:none}.side{position:sticky;top:0;z-index:10;height:auto;padding:.6rem .75rem 0;flex-direction:column}
.brand{padding:0 .1rem .6rem;border:0}.brand img{width:34px;height:34px}
.nav{flex-direction:row;overflow-x:auto;margin:0 -.75rem;padding:0 .75rem .6rem;gap:.25rem;scrollbar-width:none}.nav::-webkit-scrollbar{display:none}
.nav a{padding:.5rem .75rem;min-height:2.5rem}.nav svg{display:none}
.side-foot{position:absolute;top:.7rem;right:.75rem;flex-direction:row;align-items:center;margin:0}.side-foot .meta{display:none}.side-foot .btn{width:auto;min-height:2.25rem;padding:0 .75rem}
.top{position:static}.top-row{padding:1rem 1rem .5rem}.filters{padding:0 1rem 1rem}main{padding:1rem 1rem 2.5rem}
.filters label{flex:1 1 9rem;min-width:0}.filters select,.filters input{width:100%;min-width:0}.filters .btn{flex:1 1 8rem}
}
@media (max-width:560px){.g2,.g4{grid-template-columns:1fr}.kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:.6rem}
.kpi{padding:.8rem}.kpi-value{font-size:1.3rem}.kpi.hero{grid-column:1/-1}.kpi.hero .kpi-value{font-size:1.8rem}
.bar-row{grid-template-columns:minmax(0,1fr) 7rem;row-gap:.3rem}.bar-label{grid-column:1/-1}.bar-track{grid-column:1}
.top h1{font-size:1.15rem}.envchip{display:none}}
</style></head>
<body>
<div class="shell">
<aside class="side">
<div class="brand"><img src="/brand/logo.png" alt="M_S Trading logo"><span class="mark" aria-hidden="true">M_S</span><div><b>M_S Trading</b><span>Masterclass analytics</span></div></div>
<nav class="nav" aria-label="Dashboard pages">
<a href="#overview"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/></svg>Overview</a>
<a href="#marketing"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11v2a2 2 0 0 0 2 2h2l5 4V5L7 9H5a2 2 0 0 0-2 2z"/><path d="M16 8.5a5 5 0 0 1 0 7"/></svg>Marketing</a>
<a href="#funnel"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h18l-7 8v6l-4 2v-8z"/></svg>Enrollment funnel</a>
<a href="#financial"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M7 9.5v5M17 9.5v5"/></svg>Financial</a>
<a href="#operations"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12h4l2-6 4 12 2-6h6"/></svg>Operations</a>
<a href="#reports"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>Influencer reports</a>
<a href="#testing" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3"/></svg>Testing tools</a>
<a href="#desk" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>Support</a>
<a href="#support" hidden><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/></svg>Support tickets</a>
</nav>
<div class="side-foot"><span class="meta">Analytics are read-only. Every figure comes from the server.</span><span id="env" class="envchip meta" hidden>Includes test data</span>
<form method="post" action="/dashboard/logout"><button class="btn" type="submit">Sign out</button></form></div>
</aside>
<div>
<div class="top">
<div class="top-row"><h1 id="title">Overview</h1><span id="loading" role="status" aria-live="polite">Loading…</span>
<div class="theme" role="group" aria-label="Dashboard theme"><button type="button" data-theme-choice="classic" aria-pressed="true">Classic</button><button type="button" data-theme-choice="midnight" aria-pressed="false">Midnight</button></div></div>
<div class="filters" role="group" aria-label="Filters">
<label>Period<select id="range"><option value="today">Today</option><option value="yesterday">Yesterday</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option><option value="campaign" selected>Entire campaign</option><option value="custom">Custom range</option></select></label>
<label id="fromL" hidden>From<input type="date" id="from"></label><label id="toL" hidden>To<input type="date" id="to"></label>
<label>Marketing source<select id="source"><option value="">All sources</option></select></label>
<label>Payment provider<select id="provider"><option value="">All providers</option><option value="cbe">CBE</option><option value="telebirr">Telebirr</option></select></label>
<button id="apply" class="btn" type="button">Apply filters</button><a id="csv" class="btn ghost" href="#">Export CSV</a>
</div>
</div>
<main id="main">
<div id="msg"></div>
<div id="skel" class="kpis" aria-hidden="true"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>
<section id="overview"></section><section id="marketing"></section><section id="funnel"></section>
<section id="financial"></section><section id="operations"></section><section id="reports"></section>
<section id="support" hidden></section>
<section id="desk" hidden></section>
<section id="testing" hidden></section>
</main>
</div>
</div>
<script src="/dashboard/app.js"></script>
</body></html>`;

export const DASHBOARD_JS = String.raw`(() => {
'use strict';
const $ = (id) => document.getElementById(id);
// Theme switch (WO-104): only the html attribute changes; the choice is kept in this browser.
const setTheme = (t) => {
  const midnight = t === 'midnight';
  if (midnight) document.documentElement.dataset.theme = 'midnight'; else delete document.documentElement.dataset.theme;
  for (const b of document.querySelectorAll('[data-theme-choice]')) b.setAttribute('aria-pressed', String((b.dataset.themeChoice === 'midnight') === midnight));
  try { localStorage.setItem('ms-dashboard-theme', midnight ? 'midnight' : 'classic'); } catch (e) { /* storage blocked: theme lasts for this page only */ }
};
for (const b of document.querySelectorAll('[data-theme-choice]')) b.addEventListener('click', () => setTheme(b.dataset.themeChoice));
setTheme(document.documentElement.dataset.theme);
const el = (tag, attrs, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (k === 'class') n.className = v; else n.setAttribute(k, v); } for (const k of kids) if (k !== null && k !== undefined && k !== false) n.append(k instanceof Node ? k : document.createTextNode(String(k))); return n; };
const etb = (m) => { const s = m < 0 ? '-' : ''; m = Math.abs(m); return s + Math.trunc(m / 100).toLocaleString('en-US') + '.' + String(m % 100).padStart(2, '0') + ' ETB'; };
const money = (m) => { const t = etb(m); return el('span', {}, t.slice(0, -4), el('small', {}, 'ETB')); };
const pct = (v) => v === null || v === undefined ? 'n/a' : v + '%';
const when = (iso) => iso ? new Date(Date.parse(iso) + 3 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') + ' EAT' : 'never';
const PAGES = ['overview', 'marketing', 'funnel', 'financial', 'operations', 'reports', 'support', 'desk', 'testing'];
const TITLES = { overview: 'Overview', marketing: 'Marketing performance', funnel: 'Enrollment funnel', financial: 'Financial', operations: 'Operations', reports: 'Influencer reports', support: 'Support tickets', desk: 'Support', testing: 'Testing tools' };
let me = { analytics: true, support: false, customers: false, cbeReview: false, cbeSwitch: false, actor: '' }; // replaced by /dashboard/api/me; the server checks every route again
const allowed = (p) => p === 'support' ? me.support : p === 'desk' ? (me.customers || me.cbeReview) : p === 'testing' ? !!me.testing : me.analytics;
let labels = {};
const ACTIVE = ['influencer1_link', 'influencer2', 'client_ads'];
const METHOD = { influencer1_link: 'Affiliate link', influencer2: 'Self-reported', client_ads: 'Self-reported' };

function kpi(k, v, hint, cls) { return el('div', { class: 'kpi' + (cls ? ' ' + cls : '') }, el('div', { class: 'kpi-label' }, k), el('div', { class: 'kpi-value' }, v), hint ? el('div', { class: 'kpi-hint' }, hint) : null); }
const sec = (t) => el('h2', { class: 'sec' }, t);
function table(cols, rows, caption) {
  return el('div', { class: 'table-wrap' }, el('table', {}, caption ? el('caption', {}, caption) : null, el('thead', {}, el('tr', {}, ...cols.map((c) => el('th', { class: c.n ? 'n' : '', scope: 'col' }, c.h)))), el('tbody', {}, ...rows.map((r) => el('tr', {}, ...cols.map((c) => el('td', { class: c.n ? 'n' : '' }, c.f(r))))))));
}
// Horizontal bars, one series, zero baseline. Value text in ink; the bar carries no meaning beyond length.
function hbars(title, rows, fmt) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const list = el('div', { class: 'bars', role: 'img', 'aria-label': title + ': ' + rows.map((r) => r.label + ' ' + fmt(r.value)).join('; ') }, ...rows.map((r) => {
    const fill = el('span', { class: 'bar-fill' }); fill.style.width = (r.value > 0 ? Math.max(1, 100 * r.value / max) : 0) + '%';
    return el('div', { class: 'bar-row', title: r.label + ': ' + fmt(r.value) + (r.sub ? ' (' + r.sub + ')' : '') }, el('span', { class: 'bar-label' }, r.label), el('span', { class: 'bar-track' }, fill), el('span', { class: 'bar-value' }, fmt(r.value), r.sub ? el('small', {}, r.sub) : null));
  }));
  return el('div', { class: 'panel' }, el('h3', {}, title), list, el('details', {}, el('summary', {}, 'Table view'), table([{ h: 'Item', f: (r) => r.label }, { h: 'Value', n: 1, f: (r) => fmt(r.value) }], rows)));
}
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs, text) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); if (text !== undefined) n.textContent = text; return n; };
// Drawn at the panel's on-screen width so 12px text stays 12px on phones and desktops alike.
const chartWidth = () => Math.max(260, Math.min(1180, $('main').clientWidth - 60));
// Daily columns, one series, zero baseline, sparse date labels.
function columns(title, series, key, fmt) {
  const box = el('div', { class: 'panel' }, el('h3', {}, title));
  if (!series.some((d) => d[key] > 0)) { box.append(el('p', { class: 'empty' }, 'Nothing recorded in this period.')); return box; }
  const max = Math.max(1, ...series.map((d) => d[key])); const W = chartWidth(), H = 170, B = 24, T = 18, n = Math.max(series.length, 1), bw = (W - 20) / n, step = Math.max(1, Math.ceil(44 / bw), Math.ceil(series.length / 10));
  const s = svg('svg', { viewBox: '0 0 ' + W + ' ' + (H + B), role: 'img', 'aria-label': title + ', highest day ' + fmt(max) });
  s.append(svg('line', { x1: 10, x2: W - 10, y1: H, y2: H, stroke: '#d5d9df' }), svg('text', { x: 10, y: 12 }, 'max ' + fmt(max)));
  series.forEach((d, i) => {
    const h = (H - T) * d[key] / max, x = 10 + i * bw, w = Math.max(1, Math.min(28, bw * 0.62));
    const bar = svg('rect', { x: x + (bw - w) / 2, y: H - h, width: w, height: h, rx: Math.min(4, w / 2), fill: '#0f7b5a' });
    bar.append(svg('title', {}, d.date + ': ' + fmt(d[key])));
    s.append(bar);
    if ((series.length - 1 - i) % step === 0) s.append(svg('text', { x: x + bw / 2, y: H + 17, 'text-anchor': 'middle' }, d.date.slice(5)));
  });
  box.append(el('div', { class: 'chart' }, s), el('details', {}, el('summary', {}, 'Table view'), table([{ h: 'Date (Addis Ababa)', f: (d) => d.date }, { h: 'Value', n: 1, f: (d) => fmt(d[key]) }], series)));
  return box;
}
const pill = (text, cls) => el('span', { class: 'pill ' + cls }, text);

function params() {
  const p = new URLSearchParams({ range: $('range').value });
  if ($('range').value === 'custom') { p.set('from', $('from').value); p.set('to', $('to').value); }
  if ($('source').value) p.set('source', $('source').value);
  if ($('provider').value) p.set('provider', $('provider').value);
  return p.toString();
}
async function get(path) {
  const r = await fetch(path, { credentials: 'same-origin' });
  if (r.status === 401) { location.reload(); throw new Error('Signed out'); }
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || ('HTTP ' + r.status));
  return r.json();
}
const scope = (a) => a.range.startDate + ' to ' + a.range.endDateInclusive + ' (Addis Ababa)';

function renderOverview(a) {
  const x = a.activity, c = a.current, s = $('overview'); s.replaceChildren();
  s.append(el('p', { class: 'lede' }, a.campaign.name + ' · ' + scope(a) + '. Counts are events in the period unless marked "now".'));
  if (c.syntheticVerifiedPayments > 0) s.append(el('div', { class: 'banner', role: 'note' }, 'Test data: ' + c.syntheticVerifiedPayments + ' of the verified payments are test payments. These figures are not real revenue.'));
  s.append(el('div', { class: 'kpis' },
    kpi('Verified enrollment revenue', money(x.verifiedRevenueMinor), x.verifiedPayments + ' verified payments', 'hero'),
    kpi('Pending payments (now)', c.pendingClaims, etb(c.pendingValueMinor) + ' awaiting verification, not revenue'),
    kpi('Cohort conversion', pct(a.cohort.paymentRate), 'paid ÷ users first seen in the period'),
    kpi('Community admissions', x.admissions)));
  s.append(sec('Audience'), el('div', { class: 'kpis' },
    kpi('Unique bot users', c.totalUsers, 'all time, to the end of the period'), kpi('New bot users', x.newUsers), kpi('Not yet attributed', x.newUsersPending, 'started the bot, question not answered')));
  s.append(sec('Enrollment and payments'), el('div', { class: 'kpis' },
    kpi('Registrations started', x.registrationStarted), kpi('Registrations completed', x.registrationCompleted), kpi('Payment claims submitted', x.claimsSubmitted),
    kpi('Verified payments', x.verifiedPayments), kpi('Rejected payment claims', x.rejectedClaims), kpi('Discounts granted', money(x.discountMinor)),
    kpi('Conversion (verified ÷ registrations)', pct(a.conversion.verifiedPerRegistration), 'users first seen in the period')));
  s.append(sec('Affiliate commission'), commissionKpis(a));
}
const COMMISSION_NOTE = 'Kmoney earns 500 ETB for each payment verified in the period from their validated link. Earned is not paid: payouts are recorded outside this system. Pending, rejected, failed and duplicate payments earn nothing.';
function commissionKpis(a) {
  const f = a.affiliate, n = a.finance;
  return el('div', { class: 'kpis' },
    kpi('Kmoney commission earned', money(f.commissionMinor), f.verifiedPayments + ' verified link payment' + (f.verifiedPayments === 1 ? '' : 's') + ' × 500 ETB' + (f.commissionOnHoldMinor ? ' · ' + etb(f.commissionOnHoldMinor) + ' on hold (refund or reversal)' : '')),
    kpi('Kmoney link revenue', money(f.grossRevenueMinor), 'M_S Trading share ' + etb(f.companyShareMinor)),
    kpi('Verified revenue after commission', money(n.companyShareMinor), 'all sources, before other expenses; not profit'));
}
function renderMarketing(a) {
  const s = $('marketing'); s.replaceChildren();
  s.append(el('p', { class: 'lede' }, 'Acquisition cohort: users first seen ' + scope(a) + ', by first-touch source, and what they have done since. Each user is in exactly one source. Kmoney is counted only from their affiliate link. Bertemios and M_S Trading are the customer\'s own answer to the bot question (self-reported, not commission evidence).'));
  const rows = a.byCategory.filter((r) => ACTIVE.includes(r.category));
  s.append(el('div', { class: 'grid g3' }, ...rows.map((r) => el('div', { class: 'panel source' },
    el('div', { class: 'source-head' }, el('span', { class: 'source-name' }, (labels[r.category] || r.category).replace(/ \(.*\)$/, '')), el('span', { class: 'tag' }, METHOD[r.category])),
    el('div', {}, el('div', { class: 'big' }, r.users), el('div', { class: 'kpi-hint' }, 'acquired users')),
    el('dl', {}, el('div', {}, el('dt', {}, 'Verified paying'), el('dd', {}, r.verified)), el('div', {}, el('dt', {}, 'Conversion'), el('dd', {}, pct(r.conversion))),
      el('div', {}, el('dt', {}, 'Verified revenue'), el('dd', {}, etb(r.verifiedRevenueMinor))), el('div', {}, el('dt', {}, 'Discounts'), el('dd', {}, etb(r.discountMinor))))))));
  const cols = [
    { h: 'Source', f: (r) => labels[r.category] || r.category }, { h: 'Acquired', n: 1, f: (r) => r.users }, { h: 'Reg. started', n: 1, f: (r) => r.registrationStarted }, { h: 'Reg. completed', n: 1, f: (r) => r.registrationCompleted },
    { h: 'Payment claims', n: 1, f: (r) => r.paymentSubmitted }, { h: 'Verified paying', n: 1, f: (r) => r.verified }, { h: 'Verified revenue', n: 1, f: (r) => etb(r.verifiedRevenueMinor) }, { h: 'Discounts', n: 1, f: (r) => etb(r.discountMinor) }, { h: 'Admitted', n: 1, f: (r) => r.admitted }, { h: 'Conversion', n: 1, f: (r) => pct(r.conversion) },
  ];
  s.append(sec('Full breakdown'), table(cols, rows));
  const pending = a.byCategory.find((r) => r.category === 'pending');
  if (pending) s.append(el('p', { class: 'note' }, 'Not yet attributed: ' + pending.users + ' users started the bot in the period and have not answered the question. They are not counted as M_S Trading and cannot register until they answer.'));
  const legacy = a.byCategory.filter((r) => r.category.startsWith('legacy') && r.users > 0);
  if (legacy.length) s.append(sec('Legacy records (not active channels)'), table(cols, legacy, 'Recorded before the current two-answer question. Kept exactly as recorded; never moved into an active source.'));
  s.append(sec('Kmoney commission (payments verified ' + scope(a) + ')'), commissionKpis(a), el('p', { class: 'note' }, COMMISSION_NOTE + ' Bertemios earns no commission.'));
  s.append(sec('Comparison'), el('div', { class: 'grid g2' },
    hbars('Acquired users by source', rows.map((r) => ({ label: labels[r.category] || r.category, value: r.users })), String),
    hbars('Verified revenue by source', rows.map((r) => ({ label: labels[r.category] || r.category, value: r.verifiedRevenueMinor })), etb)));
}
const STAGE = { users: 'Bot started', sourceIdentified: 'Marketing source identified', registrationStarted: 'Registration started', registrationCompleted: 'Registration completed', paymentSubmitted: 'Payment submitted', verified: 'Payment verified', invited: 'Invitation issued', admitted: 'Community admitted' };
function renderFunnel(a) {
  const s = $('funnel'); s.replaceChildren();
  s.append(el('p', { class: 'lede' }, 'Users first seen ' + scope(a) + ' and the furthest stage each has reached so far. A user not at a stage may still progress; this is not confirmed abandonment.'));
  s.append(hbars('Users reaching each stage', a.funnel.map((f, i) => ({ label: STAGE[f.stage], value: f.count, sub: i ? pct(f.fromPrevious) + ' of previous' : null })), String));
  s.append(sec('Stage conversion'), table([{ h: 'Stage', f: (f) => STAGE[f.stage] }, { h: 'Users', n: 1, f: (f) => f.count }, { h: 'From previous stage', n: 1, f: (f) => pct(f.fromPrevious) }, { h: 'From bot start', n: 1, f: (f) => pct(f.fromStart) }], a.funnel));
}
function renderFinancial(a) {
  const x = a.activity, c = a.current, s = $('financial'); s.replaceChildren();
  const share = (cat) => (a.byCategory.find((r) => r.category === cat) || { verifiedRevenueMinor: 0 }).verifiedRevenueMinor;
  s.append(el('p', { class: 'lede' }, 'Verified revenue = enrollment prices of payments matched to the merchant account and approved ' + scope(a) + '. Unmatched credits and pending claims are never revenue. Access revocation is not a refund; net revenue subtracts only recorded refunds.'));
  s.append(el('div', { class: 'kpis' },
    kpi('Verified enrollment revenue', money(x.verifiedRevenueMinor), x.verifiedPayments + ' payments', 'hero'), kpi('Net verified revenue', money(x.netVerifiedRevenueMinor), 'after ' + x.refundsRecorded + ' recorded refund' + (x.refundsRecorded === 1 ? '' : 's')),
    kpi('Pending payment value (now)', money(c.pendingValueMinor), c.pendingClaims + ' claims, not revenue'), kpi('Discounts granted', money(x.discountMinor), x.discountedEnrollments + ' discounted enrollments')));
  s.append(sec('By provider and price'), el('div', { class: 'grid g2' },
    hbars('Verified revenue by provider', [{ label: 'CBE', value: x.providers.cbe.revenueMinor, sub: x.providers.cbe.count + ' payments' }, { label: 'Telebirr', value: x.providers.telebirr.revenueMinor, sub: x.providers.telebirr.count + ' payments' }], etb),
    el('div', { class: 'kpis' }, kpi('Regular-price enrollments', x.regularEnrollments), kpi('Discounted enrollments', x.discountedEnrollments), kpi('Refunds recorded', money(x.refundedMinor), x.refundsRecorded + ' refund' + (x.refundsRecorded === 1 ? '' : 's')), kpi('Reversed after approval (now)', c.reversedAllocatedCredits, 'needs a manual decision'))));
  s.append(sec('Affiliate commission'), commissionKpis(a), el('p', { class: 'note' }, COMMISSION_NOTE));
  s.append(sec('Revenue by acquisition source'), table([{ h: 'Source (users first seen in the period)', f: (r) => r.l }, { h: 'Verified revenue', n: 1, f: (r) => etb(r.v) }], [
    { l: labels.influencer1_link, v: share('influencer1_link') }, { l: labels.influencer2, v: share('influencer2') }, { l: labels.client_ads, v: share('client_ads') }, { l: 'Legacy records', v: a.byCategory.filter((r) => r.category.startsWith('legacy')).reduce((t, r) => t + r.verifiedRevenueMinor, 0) }]));
  s.append(sec('Daily'), el('div', { class: 'grid' }, columns('Verified revenue per day', a.series, 'revenueMinor', etb), columns('Verified payments per day', a.series, 'verifiedPayments', String)));
}
function renderOperations(o) {
  const s = $('operations'); s.replaceChildren();
  const recent = o.devices.filter((d) => d.contact === 'recent_contact');
  const rcp = o.receipts || { processorRecent: false, processorLastPollAt: null, staleMinutes: 2, waiting: 0 };
  const review = o.pendingReviews + o.creditsWithoutReference;
  const row = (title, detail, p) => el('div', { class: 'status-row' }, el('div', {}, el('b', {}, title), el('span', { class: 'd' }, detail)), p);
  s.append(el('p', { class: 'lede' }, 'A device or the receipt reader shows "recent contact" only if it reached the server recently (devices ' + o.staleDeviceMinutes + ' min, reader ' + rcp.staleMinutes + ' min). Older contact means its state is unknown, not that it is down or that nothing arrived.'));
  s.append(el('div', { class: 'panel status' },
    row('Merchant receiver', o.devices.length ? recent.length + ' of ' + o.devices.length + ' paired devices in recent contact' : 'No device is paired', !o.devices.length ? pill('Unpaired', 'bad') : recent.length ? pill('Recent contact', 'ok') : pill('No recent contact', 'warn')),
    row('Receipt reader', 'Last poll ' + when(rcp.processorLastPollAt) + ' · ' + rcp.waiting + ' receipts waiting', rcp.processorRecent ? pill('Recent contact', 'ok') : pill('Not polling', 'warn')),
    row('Manual review', o.pendingReviews + ' claims to review · ' + o.creditsWithoutReference + ' credits without a reference', review ? pill(review + ' need a reviewer', 'warn') : pill('Clear', 'ok')),
    row('Community access', o.outstandingInvites + ' invitations queued · ' + o.failedAccessOperations + ' failed operations', o.failedAccessOperations ? pill('Needs attention', 'bad') : pill('Clear', 'ok')),
    row('Influencer email', o.email.needsAttention + ' reports need attention · ' + o.email.queued + ' queued', o.email.needsAttention ? pill('Needs attention', 'bad') : pill(o.email.mode === 'mock' ? 'Simulated' : o.email.live ? 'Live' : 'Off', o.email.live ? 'ok' : 'neutral'))));
  s.append(sec('Merchant receiver devices'), o.devices.length ? table([{ h: 'Device', f: (d) => d.label }, { h: 'Contact', f: (d) => pill(d.contact.replace(/_/g, ' '), d.contact === 'recent_contact' ? 'ok' : d.contact === 'revoked' ? 'neutral' : 'warn') }, { h: 'Last contact', f: (d) => when(d.lastSeenAt) }, { h: 'Last credit', f: (d) => when(d.lastCreditAt) }, { h: 'SMS permission', f: (d) => d.smsPermission === null ? 'unknown' : d.smsPermission ? 'granted' : pill('missing', 'bad') }, { h: 'Queue', n: 1, f: (d) => d.queueDepth ?? '-' }, { h: 'App', f: (d) => d.appVersion || '-' }], o.devices) : el('div', { class: 'panel empty' }, 'No paired device. Pair the merchant phone from the bot with /pair.'));
  s.append(sec('Payments and access'), el('div', { class: 'kpis' }, kpi('Last recorded incoming credit', when(o.lastCreditAt), null, 'text'), kpi('Credits without reference', o.creditsWithoutReference, 'CBE receipt-link SMS awaiting a reviewer'), kpi('Pending manual reviews', o.pendingReviews), kpi('Claims awaiting a credit', o.pendingClaims),
    kpi('Outstanding invitation deliveries', o.outstandingInvites), kpi('Pending join requests', o.pendingJoinRequests === null ? 'n/a' : o.pendingJoinRequests, 'decided instantly by the bot'), kpi('Failed access operations', o.failedAccessOperations)));
  const e = o.email;
  s.append(sec('Influencer email report'), el('div', { class: 'kpis' }, kpi('Delivery mode', e.mode === 'mock' ? 'Simulated' : e.live ? (e.mode === 'gmail' ? 'Live (Gmail)' : 'Live (Resend)') : e.mode === 'resend' || e.mode === 'gmail' ? 'Live set up, off' : 'Disabled', e.mode === 'mock' ? 'mock transport: no email is sent' : null), kpi('Recipient configured', e.recipientConfigured ? 'Yes' : 'No'), kpi('Last completed period', e.lastCompletedPeriod ? when(e.lastCompletedPeriod).slice(0, 10) : 'none', null, 'text'),
    kpi('Last simulated delivery', when(e.lastSimulatedDelivery), null, 'text'), kpi('Last real delivery', when(e.lastRealDelivery), null, 'text'), kpi('Reports needing attention', e.needsAttention), kpi('Queued reports', e.queued)));
  s.append(sec('Safety flags'), el('div', { class: 'panel status' },
    row('Payment flow', 'Customers can submit payment claims (registration is open independently)', pill(o.flags.paymentFlow ? 'On' : 'Off', o.flags.paymentFlow ? 'warn' : 'ok')),
    row('Influencer program', 'Questionnaire, referral links, influencer price, commission and reports', pill(o.flags.influencerProgram ? 'On' : 'Off', 'neutral')),
    row('Test payment events', 'Messages from test senders', pill(o.flags.syntheticEventsAllowed ? 'Allowed (test)' : 'Refused', o.flags.syntheticEventsAllowed ? 'warn' : 'ok')),
    row('Automatic matching', 'CBE ' + (o.flags.autoMatch.cbe ? 'on' : 'off') + ' · Telebirr ' + (o.flags.autoMatch.telebirr ? 'on' : 'off'), pill(o.flags.autoMatch.cbe || o.flags.autoMatch.telebirr ? 'On' : 'Off', o.flags.autoMatch.cbe || o.flags.autoMatch.telebirr ? 'warn' : 'ok')),
    row('Telegram mode', 'How the bot talks to Telegram', pill(o.flags.telegramMode, 'neutral'))));
  if (o.missingConfig.length) s.append(el('div', { class: 'banner', role: 'note', style: 'margin-top:1rem' }, 'Missing configuration: ' + o.missingConfig.join(', ')));
}
function renderReports(r) {
  const s = $('reports'); s.replaceChildren();
  s.append(el('p', { class: 'lede' }, 'One report per Addis Ababa day, for Kmoney only. "Simulated" means the mock transport recorded it: no email was sent.'));
  if (!r.reports.length) { s.append(el('div', { class: 'panel empty' }, 'No reports generated yet. The first one is created after the first full Addis Ababa day.')); return; }
  const cls = (st) => st === 'sent' ? 'ok' : st === 'simulated' || st === 'pending' || st === 'skipped' ? 'warn' : 'bad';
  s.append(table([{ h: 'Report date', f: (x) => x.report_date }, { h: 'Delivery', f: (x) => pill(x.status, cls(x.status)) },
    { h: 'Delivered', f: (x) => x.delivered_at ? when(x.delivered_at) + (x.status === 'simulated' ? ' (simulated)' : '') : '-' }, { h: 'Attempts', n: 1, f: (x) => x.attempts }, { h: 'Failure', f: (x) => x.last_error || '-' },
    { h: 'Email', f: (x) => el('a', { href: '/dashboard/api/reports/' + encodeURIComponent(x.id) + '/preview', target: '_blank', rel: 'noopener' }, 'Preview') }, { h: 'Influencer', f: (x) => x.influencer_name },
    { h: 'Period (Addis Ababa)', f: (x) => when(x.period_start) + ' → ' + when(x.period_end) }, { h: 'Generated', f: (x) => when(x.generated_at) }, { h: 'Last attempt / next', f: (x) => when(x.next_attempt_at) }], r.reports));
}

// ---- Customer Support (007C WO-222): lightweight polling, every text set with textContent ----
const sup = { status: 'active', q: '', open: null, data: null, staff: [], key: null, timer: null };
async function post(path, data) {
  const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data || {}) });
  if (r.status === 401) { location.reload(); throw new Error('Signed out'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');
const ST = { open: ['Open', 'warn'], waiting_customer: ['Waiting for customer', 'neutral'], resolved: ['Resolved', 'ok'] };
const DELIVERY = { pending: ['Sending', 'neutral'], sent: ['Delivered to Telegram', 'ok'], failed: ['Not delivered', 'bad'], ambiguous: ['Delivery unknown', 'warn'], skipped: ['Not sent', 'bad'] };
const WROTE = { registration: 'Registering', payment: 'Paying', enrolled: 'Enrolled' };
const who = (t) => (t.display_name || 'Customer') + ' ··' + t.id_tail;
const supError = (e) => $('sup-msg').replaceChildren(el('div', { class: 'banner error', role: 'alert' }, 'Customer Support: ' + e.message));
function supShell() {
  if ($('sup-list')) return;
  const search = el('input', { type: 'search', id: 'sup-q', placeholder: 'Search name, message or ID', 'aria-label': 'Search tickets' });
  const status = el('select', { id: 'sup-status', 'aria-label': 'Ticket status' }, el('option', { value: 'active' }, 'Open and waiting'), el('option', { value: 'open' }, 'Open'), el('option', { value: 'waiting_customer' }, 'Waiting for customer'), el('option', { value: 'resolved' }, 'Resolved'), el('option', { value: 'all' }, 'All tickets'));
  let t; search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { sup.q = search.value.trim(); supList(); }, 300); });
  status.addEventListener('change', () => { sup.status = status.value; supList(); });
  $('support').append(el('div', { id: 'sup-msg' }), el('div', { class: 'sup' },
    el('div', { class: 'panel' }, el('div', { class: 'sup-tools' }, search, status), el('div', { id: 'sup-list', class: 'tickets', role: 'list' })),
    el('div', { class: 'panel', id: 'sup-detail' }, el('p', { class: 'empty' }, 'Select a ticket to read the conversation.'))));
}
async function supList() {
  try {
    const r = await get('/dashboard/api/support/tickets?' + new URLSearchParams({ status: sup.status, q: sup.q }));
    $('sup-msg').replaceChildren();
    const list = $('sup-list');
    if (!r.tickets.length) { list.replaceChildren(el('p', { class: 'empty' }, sup.q ? 'No ticket matches this search.' : 'No tickets here.')); return; }
    list.replaceChildren(...r.tickets.map((t) => {
      const b = el('button', { class: 'tk', type: 'button', role: 'listitem', 'aria-current': String(t.id === sup.open) },
        el('span', { class: 'tk-top' }, el('b', {}, who(t)), t.unread_staff ? el('span', { class: 'unread', 'aria-label': t.unread_staff + ' unread' }, t.unread_staff) : pill(ST[t.status][0], ST[t.status][1])),
        el('span', { class: 'tk-prev' }, (t.priority === 'high' ? 'High priority · ' : '') + (t.preview || '')), el('span', { class: 'tk-prev' }, when(t.updated_at)));
      b.addEventListener('click', () => supOpen(t.id));
      return b;
    }));
  } catch (e) { supError(e); }
}
async function supOpen(id) {
  if (sup.open !== id) sup.key = newKey();
  sup.open = id;
  try {
    sup.data = await get('/dashboard/api/support/tickets/' + encodeURIComponent(id));
    if (sup.data.ticket.unread_staff) await post('/dashboard/api/support/tickets/' + encodeURIComponent(id) + '/read');
    supList(); // unread count and the selected row
    supDetail();
  } catch (e) { supError(e); }
}
function supConv() {
  const d = sup.data, conv = $('sup-conv');
  conv.replaceChildren(...d.messages.map((m) => {
    const meta = el('span', { class: 'msg-meta' }, (m.author_kind === 'customer' ? 'Customer' : m.author_kind === 'note' ? 'Internal note · never sent to the customer · ' + m.author_id : 'Staff ' + m.author_id) + ' · ' + when(m.created_at));
    if (m.author_kind === 'staff') {
      const st = DELIVERY[m.delivery] || ['Unknown', 'warn']; meta.append(pill(st[0], st[1]));
      if (m.delivery === 'failed' || m.delivery === 'ambiguous') {
        const again = el('button', { class: 'btn ghost', type: 'button' }, 'Send again');
        again.addEventListener('click', async () => {
          if (m.delivery === 'ambiguous' && !confirm('Telegram may already have delivered this reply. Send it again? The customer could receive it twice.')) return;
          try { await post('/dashboard/api/support/messages/' + encodeURIComponent(m.id) + '/retry'); supOpen(sup.open); } catch (e) { supError(e); }
        });
        meta.append(again);
      }
    }
    return el('div', { class: 'msg ' + m.author_kind }, m.body, meta);
  }));
  conv.scrollTop = conv.scrollHeight;
}
function supDetail() {
  const d = sup.data, t = d.ticket, c = d.context, id = encodeURIComponent(t.id);
  const update = async (change) => { try { await post('/dashboard/api/support/tickets/' + id, change); await supOpen(t.id); } catch (e) { supError(e); } };
  const prio = el('select', { 'aria-label': 'Priority' }, ...['low', 'normal', 'high'].map((p) => el('option', { value: p }, p[0].toUpperCase() + p.slice(1) + ' priority')));
  prio.value = t.priority; prio.addEventListener('change', () => update({ priority: prio.value }));
  const assign = el('select', { 'aria-label': 'Assigned to' }, el('option', { value: '' }, 'Unassigned'), ...sup.staff.map((s) => el('option', { value: s }, 'Staff ' + s)));
  assign.value = t.assigned_to || ''; assign.addEventListener('change', () => update({ assignedTo: assign.value || null }));
  const resolved = t.status === 'resolved';
  const toggle = el('button', { class: 'btn ghost', type: 'button' }, resolved ? 'Reopen ticket' : 'Mark resolved');
  toggle.addEventListener('click', () => update({ status: resolved ? 'open' : 'resolved' }));
  const body = el('textarea', { id: 'sup-body', maxlength: '3500' });
  const send = el('button', { class: 'btn', type: 'button' }, 'Send reply'), note = el('button', { class: 'btn ghost', type: 'button' }, 'Add internal note');
  if (resolved) send.disabled = true;
  const submit = (kind) => async () => {
    if (!body.value.trim()) return body.focus();
    send.disabled = note.disabled = true;
    try { await post('/dashboard/api/support/tickets/' + id + '/' + kind, { body: body.value, key: sup.key }); sup.key = newKey(); body.value = ''; await supOpen(t.id); }
    catch (e) { supError(e); } // same key on the next press: a reply that did arrive is not stored twice
    finally { send.disabled = resolved; note.disabled = false; }
  };
  send.addEventListener('click', submit('reply')); note.addEventListener('click', submit('note'));
  const fee = c.enrollment ? etb(c.enrollment.feeMinor) : '-';
  $('sup-detail').replaceChildren(
    el('div', { class: 'tk-head' }, el('h3', {}, who(t)), pill(ST[t.status][0], ST[t.status][1])),
    el('dl', { class: 'ctx' },
      el('div', {}, el('dt', {}, 'Wrote while'), el('dd', {}, WROTE[t.stage] || '-')), el('div', {}, el('dt', {}, 'Language'), el('dd', {}, t.language === 'am' ? 'Amharic' : 'English')),
      el('div', {}, el('dt', {}, 'Enrollment'), el('dd', {}, c.enrollment ? c.enrollment.id + ' · ' + c.enrollment.status.replace('_', ' ') : 'Not registered')), el('div', {}, el('dt', {}, 'Fee'), el('dd', {}, fee)),
      el('div', {}, el('dt', {}, 'Latest payment claim'), el('dd', {}, c.latestClaim ? c.latestClaim.status : 'None')), el('div', {}, el('dt', {}, 'Community access'), el('dd', {}, c.access || 'None'))),
    el('div', { class: 'row' }, prio, assign, toggle),
    el('h2', { class: 'sec' }, 'Conversation'), el('div', { id: 'sup-conv', class: 'conv', 'aria-live': 'polite' }),
    el('label', { for: 'sup-body' }, 'Your message (replies are sent to the customer in Telegram; notes stay here)'), body,
    el('div', { class: 'row' }, send, note),
    resolved ? el('p', { class: 'note' }, 'Reopen the ticket to reply.') : null);
  supConv();
  body.focus();
}
async function supLoad() {
  supShell();
  if (!sup.staff.length) try { sup.staff = (await get('/dashboard/api/support/staff')).staff; } catch (e) { supError(e); }
  await supList();
  if (sup.open && !$('sup-body')) supOpen(sup.open);
}
// Every 20 s while the page is open and visible: the list, and the open conversation (the draft is kept).
setInterval(async () => {
  if (!me.support || $('support').hidden || document.hidden) return;
  await supList();
  if (sup.open && $('sup-conv')) try { sup.data = await get('/dashboard/api/support/tickets/' + encodeURIComponent(sup.open)); supConv(); } catch (e) { supError(e); }
}, 20000);

// ---- Support desk (MC-CBE-MANUAL-BACKUP-001): customers, manual CBE queue, merchant SMS, verification workspace ----
// Polls one consolidated endpoint every 3 s while visible (never overlapping; late answers dropped; ETag 304 when unchanged).
// Every text is set with textContent. A poll never re-renders the open workspace form, so a reviewer's typing is kept.
// 030: a poll never closes what the reviewer opened either: expanded SMS text stays, focus returns, the workspace shows live status.
const desk = { tab: 'queue', state: null, etag: null, seq: 0, inflight: false, lastOk: 0, offset: 0, open: null, detail: null, smsOpen: new Map(), cust: { q: '', source: '', provider: '', pay: '', page: 0 }, busy: false, done: null, find: { q: '', amount: '', from: '', to: '', device: '', account: '', state: 'eligible', page: 0 }, findSeq: 0, lookSeq: 0, lookup: null, signedOut: false };
const STATE_L = { queued: ['Queued', 'neutral'], waiting_evidence: ['Waiting for merchant evidence', 'warn'], ready_for_review: ['Ready for review', 'ok'], in_review: ['In review', 'neutral'], escalated: ['Escalated', 'bad'] };
const PRIO_L = { normal: ['Normal', 'neutral'], high: ['High priority', 'warn'], critical: ['Critical', 'bad'] };
// 033I: the text is deleted after the retention period; the parsed facts stay. Never shown as a missing or unknown SMS.
const EXPIRED_T = 'Text expired under the SMS retention policy. The parsed facts (amount, account, time) remain: verify with a fresh merchant statement ("Merchant SMS + merchant statement") or escalate to the owner.';
const SEL_L = { available: ['Available', 'ok'], reserved: ['Reserved', 'warn'], consumed: ['Used (read-only)', 'neutral'], disputed: ['Disputed / invalid', 'bad'] };
const age = (ms) => { ms = Math.max(0, ms); const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return (h ? h + 'h ' : '') + m + 'm ' + String(s % 60).padStart(2, '0') + 's'; };
// 032E: what a refusal means, in words. The code stays in the audit log (manual_verify_refused) for authorized diagnostics.
const ERR = {
  outcome_unknown: 'No answer from the server (the connection ended during the request): this action may or may not have been recorded. Do not repeat it; the case refreshes within seconds and shows what actually happened.',
  insufficient_amount: 'The credited amount is less than the required enrollment fee.',
  overpayment: 'The credited amount is more than the enrollment fee. Do not verify: escalate to the owner.',
  transaction_already_used: 'This transaction has already been used for another payment.',
  already_paid: 'This enrollment is already paid.',
  not_open: 'This case is no longer open. Another reviewer may have decided it.',
  not_manual: 'This is not a manual CBE case.',
  lease_required: 'Take this case first (your hold may have expired after 5 minutes).',
  confirmation_required: 'CBE refused automated access earlier: confirm that it has been resolved before choosing Automatic.',
  held_by_another_reviewer_or_closed: 'Another reviewer currently holds this case, or it is closed.',
  not_holder: 'You do not hold this case.',
  reference_invalid: 'Enter the FT reference exactly as printed on the official receipt or statement.',
  reference_mismatch: 'This FT reference differs from the customer\'s reference. Do not verify: request a clearer receipt or reference.',
  currency: 'Only ETB payments can be verified.',
  wrong_receiving_account: 'The receiving account is not one of our CBE accounts.',
  failed_payment: 'The transaction is not shown as successful, or it was reversed.',
  outside_payment_window: 'The transaction time is outside this enrollment\'s payment window.',
  competing_claim: 'Another open case claims the same reference. Find out who made this payment and deny the other case first, or escalate to the owner.',
  sms_required: 'Select the merchant SMS for this payment: no merchant-phone credit exists for it yet.',
  sms_not_available: 'This SMS is not available: it is used, disputed or reserved by another reviewer.',
  sms_already_used: 'This SMS has already been allocated to a payment.',
  sms_amount_mismatch: 'The amount differs from the selected merchant SMS.',
  sms_account_mismatch: 'The receiving account differs from the selected merchant SMS.',
  sms_time_mismatch: 'The transaction time is more than an hour away from the selected merchant SMS.',
  evidence_text_expired: 'This SMS text has expired: use "Merchant SMS + merchant statement" with a fresh statement, or escalate.',
  credit_mismatch: 'These details differ from the payment the merchant phone already recorded.',
  evidence_disputed: 'This transaction is disputed in the merchant records. Escalate to the owner.',
  reference_not_official: 'This is not an official CBE reference (FT…). Deny with "Incorrect transaction reference": the customer then sends the right one, without paying again.',
  price_changed: 'The enrollment fee changed after this payment was submitted. Escalate to the owner.',
  not_reopenable: 'This payment cannot be reopened now: the customer has a newer attempt, is already paid, or their enrollment fee changed.',
  allocation_refused: 'Nothing was recorded: the SMS, payment or case was used meanwhile.',
  source_check_required: 'Confirm that the merchant statement and evidence sources were checked first.',
  invalid_amount: 'Enter the amount as shown, for example 3,000.00.',
  invalid_request: 'Some fields are missing or invalid.',
  invalid_search: 'Check the search: an FT reference or SMS ID, an amount such as 3000, 4 account digits.',
  forbidden: 'Your role does not allow this action.',
  not_found: 'Not found: it may have been removed.',
};
const errText = (e) => ERR[e.message] || (e instanceof TypeError || /^HTTP 5/.test(e.message)
  ? 'The server could not be reached, so the result is unknown. Nothing is retried automatically: wait for the next refresh and check the case before trying again.'
  : 'The action was refused (' + e.message + ').');
// 030B: a refresh renders in one synchronous step; every scroll position is read just before and written back before the next paint.
// 032A: rows are now updated in place, so this mostly has nothing to do; it stays as the safety net for the rare rebuild.
function scrollKey(n, root) {
  const box = n.closest('[data-sms-text]'), base = box && root.contains(box) ? box : root, path = [];
  for (let x = n; x !== base; x = x.parentElement) path.unshift(Array.prototype.indexOf.call(x.parentElement.children, x));
  return (base === root ? '' : 'sms:' + box.dataset.smsText) + '/' + path.join('.');
}
function byScrollKey(root, key) {
  const [head, path] = key.split('/'), base = head ? root.querySelector('[data-sms-text="' + CSS.escape(head.slice(4)) + '"]') : root;
  let n = base;
  for (const i of path ? path.split('.') : []) n = n && n.children[Number(i)];
  return n || null;
}
function keepScroll(root, render) {
  if (!root) return render();
  const x = scrollX, y = scrollY, inner = [];
  for (const n of root.querySelectorAll('.table-wrap, .smstext, .ws-results')) if (n.scrollTop || n.scrollLeft) inner.push([scrollKey(n, root), n.scrollTop, n.scrollLeft]);
  const top = document.querySelector('.top'), edge = top ? top.getBoundingClientRect().bottom : 0;
  const first = Array.prototype.find.call(root.querySelectorAll('[data-row]'), (r) => r.getBoundingClientRect().bottom > edge);
  const anchor = first ? [first.dataset.row, first.getBoundingClientRect().top] : null;
  try { return render(); } finally {
    for (const [k, t, l] of inner) { const n = byScrollKey(root, k); if (n && (n.scrollTop !== t || n.scrollLeft !== l)) { n.scrollTop = t; n.scrollLeft = l; } }
    if (scrollX !== x || scrollY !== y) scrollTo(x, y);
    const again = anchor && root.querySelector('[data-row="' + CSS.escape(anchor[0]) + '"]');
    if (again && y > 0) { const d = again.getBoundingClientRect().top - anchor[1]; if (Math.abs(d) >= 1) scrollBy(0, d); }
  }
}
/**
 * 032A: a keyed table. Built once per view; each refresh changes only cells whose content changed (a signature per cell), inserts
 * new rows, removes rows no longer listed and moves a row only when the order changed. Unchanged rows, their buttons and open SMS
 * text keep the same DOM nodes. Cells are text or nodes built with textContent: nothing is parsed as HTML.
 */
function syncTable(host, id, cols, rows, keyOf, caption, rowClass) {
  let wrap = host.querySelector(':scope > .table-wrap[data-t="' + id + '"]');
  if (!wrap) { wrap = table(cols, [], caption); wrap.dataset.t = id; host.replaceChildren(wrap); }
  const tbody = wrap.querySelector('tbody'), have = new Map();
  for (const tr of tbody.children) have.set(tr.dataset.row, tr);
  let prev = null;
  for (const r of rows) {
    const k = keyOf(r);
    let tr = have.get(k);
    if (tr) have.delete(k); else tr = el('tr', { 'data-row': k }, ...cols.map((c) => el('td', { class: c.n ? 'n' : '', 'data-label': c.h })));
    cols.forEach((c, i) => {
      const td = tr.children[i], sig = c.sig ? c.sig(r) : String(c.f(r));
      if (td.dataset.sig === sig) return;
      td.dataset.sig = sig;
      const v = c.f(r);
      if (v instanceof Node) { if (v.parentNode !== td || td.childNodes.length !== 1) td.replaceChildren(v); } else td.textContent = String(v);
    });
    const cls = rowClass ? rowClass(r) : '';
    if (tr.className !== cls) tr.className = cls;
    const want = prev ? prev.nextSibling : tbody.firstChild;
    if (want !== tr) tbody.insertBefore(tr, want);
    prev = tr;
  }
  for (const tr of have.values()) tr.remove();
  return wrap;
}
/** 032A: the status strip, keyed: a pill changes only when its text or colour does; the switch button is created once. */
function syncStrip(strip, items) {
  const have = new Map([...strip.children].map((n) => [n.dataset.k, n]));
  let prev = null;
  for (const it of items) {
    let n = have.get(it.k);
    if (n) have.delete(it.k); else { n = it.node ? it.node() : el('span', {}); n.dataset.k = it.k; }
    if (!it.node) { const cls = 'pill ' + it.cls; if (n.className !== cls) n.className = cls; if (n.textContent !== it.text) n.textContent = it.text; }
    else if (it.text !== undefined && n.textContent !== it.text) n.textContent = it.text;
    const want = prev ? prev.nextSibling : strip.firstChild;
    if (want !== n) strip.insertBefore(n, want);
    prev = n;
  }
  for (const n of have.values()) n.remove();
}
const deskErr = (e) => $('desk-msg').replaceChildren(el('div', { class: 'banner error', role: 'alert' }, 'Connection problem (' + e.message + '): showing the last data received. Retrying every 3 seconds.'));
/**
 * 032I: the session ended (401) or this role may no longer review CBE (403). Everything sensitive is removed from the page (SMS text,
 * receipt images, the workspace), nothing is submitted again, and the reviewer signs in again with a fresh link.
 */
function deskSignedOut(why) {
  desk.signedOut = true; desk.state = null; desk.detail = null; desk.open = null; desk.smsOpen.clear();
  for (const id of ['desk-strip', 'desk-body', 'desk-ws']) if ($(id)) $(id).replaceChildren();
  $('desk').classList.remove('ws-mode');
  $('desk-msg').replaceChildren(el('div', { class: 'banner error', role: 'alert' }, el('span', {}, why + ' Merchant SMS and receipts were removed from this page and nothing was submitted. Open a new dashboard link from the bot (/dashboard) to sign in again.'), el('a', { class: 'btn', href: '/dashboard' }, 'Sign in')));
}
async function deskFetch(path, init) {
  let r;
  try { r = await fetch(path, { credentials: 'same-origin', ...(init || {}) }); }
  catch (e) { throw init && init.method === 'POST' ? new Error('outcome_unknown') : e; } // 033J: sent, but no answer came back
  // A 401/403 is the server refusing before doing anything: the action was not carried out.
  if (r.status === 401) { deskSignedOut('Your dashboard session has ended.'); throw new Error('signed_out'); }
  if (r.status === 403) { deskSignedOut('Your account can no longer review CBE payments.'); throw new Error('forbidden'); }
  return r;
}
async function deskGet(path) {
  const r = await deskFetch(path);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}
async function deskPost(path, data) {
  const r = await deskFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data || {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}
function deskShell() {
  if ($('desk-body')) return;
  if (!me.cbeReview) desk.tab = 'customers';
  const tabs = el('div', { class: 'tabs', role: 'group', 'aria-label': 'Support views' });
  for (const [k, t] of [['queue', 'CBE manual queue'], ['timedout', 'Timed out'], ['sms', 'Merchant SMS'], ['customers', 'All customers']]) {
    if ((k === 'customers' && !me.customers) || (k !== 'customers' && !me.cbeReview)) continue;
    const b = el('button', { type: 'button', 'aria-pressed': String(desk.tab === k) }, t);
    b.addEventListener('click', () => { desk.tab = k; for (const x of tabs.children) x.setAttribute('aria-pressed', String(x === b)); deskRender(); });
    tabs.append(b);
  }
  $('desk').append(el('div', { id: 'desk-expiry' }), el('div', { id: 'desk-msg' }), el('div', { id: 'desk-strip', class: 'desk-strip' }), tabs, el('div', { id: 'desk-body' }), el('div', { id: 'desk-ws' }));
}
async function deskPoll() {
  if (!me.cbeReview || desk.inflight || desk.signedOut) return;
  desk.inflight = true; const seq = ++desk.seq;
  try {
    const r = await deskFetch('/dashboard/api/cbe/state', { headers: desk.etag ? { 'if-none-match': desk.etag } : {} });
    if (seq !== desk.seq) return; // an older answer arriving late is dropped
    if (r.status === 304) { desk.lastOk = Date.now(); $('desk-msg').replaceChildren(); keepScroll($('desk'), deskStrip); return; }
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || ('HTTP ' + r.status));
    const st = await r.json();
    if (seq !== desk.seq) return;
    desk.etag = r.headers.get('etag'); desk.state = st; desk.lastOk = Date.now(); desk.offset = Date.now() - Date.parse(st.generatedAt);
    $('desk-msg').replaceChildren();
    if (desk.open && desk.lookup && !desk.lookup.invalid) wsLookup(desk.lookup.id); // a typed SMS ID follows the queue too
    deskRender();
    if (desk.open && !desk.done) wsFind(); // merchant evidence states follow the queue (only when something changed: not on a 304)
  } catch (e) { if (!desk.signedOut) { deskErr(e); deskStrip(); } } finally { desk.inflight = false; }
}
// 033F: one owner control, the mode in effect and why. Each press is one request; the server decides and audits it.
const MODE_L = { manual: 'Manual verification', manual_fallback: 'Manual fallback, Automatic requested', automatic_operational: 'Automatic verification, operational', automatic_validation_pending: 'Automatic configured, live validation pending', automatic_degraded: 'Automatic verification, needs attention' };
const HOLD_L = { policy_disabled: 'automatic CBE is disabled in the deployment', processor_disconnected: 'receipt processor disconnected', retrieval_not_configured: 'the processor runs no CBE retrieval', access_refused: 'CBE refused automated access', retrieval_failures: 'repeated retrieval failures' };
function modeSwitch(m) {
  const g = el('span', { class: 'mode-switch', role: 'group', 'aria-label': 'CBE verification mode' });
  const fb = el('span', { class: 'note', role: 'status' });
  for (const [mode, label] of [['automatic', 'Automatic verification'], ['manual', 'Manual verification']]) {
    const b = el('button', { class: 'btn ' + (m.requested === mode ? '' : 'ghost'), type: 'button', 'aria-pressed': String(m.requested === mode), 'data-mode': mode }, label);
    b.addEventListener('click', async () => {
      const s = desk.state, cm = s.cbeMode || m;
      let confirmed = false;
      if (mode === 'manual' && !confirm('New CBE payments will wait for a reviewer here (no time limit) and no new official-receipt retrieval starts. Telebirr stays automatic. ' + s.counts.waiting + ' open case(s) stay here. Continue?')) return;
      if (mode === 'automatic') {
        if (cm.confirmRequired) { if (!confirm('CBE REFUSED automated access earlier. Choose Automatic again only if that has been resolved with the bank. Confirm that it has been resolved?')) return; confirmed = true; }
        else if (!confirm('New CBE payments will be verified automatically from the official receipt once it is ready; if it is not ready, Manual stays in effect and the reason is shown. Open manual cases stay with reviewers. Continue?')) return;
      }
      for (const x of g.querySelectorAll('button')) x.disabled = true;
      fb.textContent = 'Working…';
      try {
        const r = await deskPost('/dashboard/api/cbe/mode', confirmed ? { mode, confirm: true } : { mode });
        const st = r.cbeMode || {};
        fb.textContent = st.effective === mode ? 'Done: ' + (MODE_L[st.status] || st.status) + '.' : 'Requested ' + mode + '; Manual stays in effect: ' + (HOLD_L[st.hold] || st.hold || 'not ready') + '.';
        desk.etag = null; deskPoll();
      } catch (e) { fb.textContent = errText(e); for (const x of g.querySelectorAll('button')) x.disabled = false; }
    });
    g.append(b);
  }
  g.append(fb);
  return g;
}
function deskStrip() {
  const st = desk.state, strip = $('desk-strip'); if (!strip || !me.cbeReview || desk.signedOut) return;
  const stale = !desk.lastOk || Date.now() - desk.lastOk > 10000;
  const items = [{ k: 'live', text: stale ? 'Stale: last refresh ' + (desk.lastOk ? new Date(desk.lastOk).toLocaleTimeString() : 'never') : 'Live · refreshed ' + new Date(desk.lastOk).toLocaleTimeString(), cls: stale ? 'bad' : 'ok' }];
  if (st) {
    const m = st.cbeMode || { requested: st.manualMode ? 'manual' : 'automatic', effective: st.manualMode ? 'manual' : 'automatic', status: st.manualMode ? 'manual' : 'automatic_validation_pending', hold: null, readiness: {} };
    items.push({ k: 'mode', text: 'CBE: ' + (MODE_L[m.status] || m.status) + (m.hold ? ' (' + (HOLD_L[m.hold] || m.hold) + ')' : ''), cls: m.status === 'automatic_operational' || m.status === 'manual' ? 'ok' : m.status === 'automatic_validation_pending' ? 'neutral' : 'warn' });
    if (m.effective === 'automatic') { const r = m.readiness || {}, issues = [r.processorConnected === false ? 'processor disconnected' : null, r.merchantPhoneConnected === false ? 'merchant phone unavailable' : null, r.recentFailures ? r.recentFailures + ' retrieval failure(s) in the last hour' : null, r.retrying ? r.retrying + ' receipt(s) being retried' : null].filter(Boolean); if (issues.length) items.push({ k: 'auto', text: 'Automatic CBE: ' + issues.join(' · '), cls: 'warn' }); }
    items.push({ k: 'count', text: st.counts.waiting + ' waiting · ' + st.counts.aged + ' over 5 min', cls: st.counts.aged ? 'warn' : 'neutral' });
    if (st.timedOut.length) items.push({ k: 'timedout', text: st.timedOut.length + ' in Timed out', cls: 'warn' });
    items.push({ k: 'proc', text: 'Receipt processor ' + (st.processor.recent ? 'in contact' : 'not polling'), cls: st.processor.recent ? 'ok' : 'warn' });
    for (const d of st.devices) { const ok = d.recentContact && d.smsPermission !== false && d.captureReady !== false; items.push({ k: 'dev:' + d.id, text: d.label + ': ' + (d.recentContact ? 'in contact' : 'no recent contact') + (d.smsPermission === false ? ' · SMS permission missing' : '') + (d.captureReady === false ? ' · capture not ready' : ''), cls: ok ? 'ok' : 'warn' }); }
    if (!st.devices.length) items.push({ k: 'nodev', text: 'No merchant phone paired', cls: 'warn' });
    if (me.cbeSwitch) items.push({ k: 'switch:' + m.requested + ':' + m.effective + ':' + (m.confirmRequired ? 'c' : ''), node: () => modeSwitch(m) });
  }
  syncStrip(strip, items);
}
function deskRender() { if (!desk.signedOut) keepScroll($('desk'), deskRender1); }
function deskRender1() {
  deskStrip();
  wsLive();
  const body = $('desk-body'); if (!body) return;
  if (desk.tab === 'customers') { if (!$('cust-list')) custShell(); return; }
  if ($('cust-list')) body.replaceChildren();
  const st = desk.state; if (!st) { if (!body.firstChild) body.replaceChildren(el('p', { class: 'empty' }, 'Loading…')); return; }
  // An open SMS text stays open only while that SMS is still listed with its text (retention: expired text is never kept here).
  for (const id of [...desk.smsOpen.keys()]) if (!st.sms.some((s) => s.id === id && s.has_text)) desk.smsOpen.delete(id);
  const focused = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.key : null;
  try { deskBody(body, st); } finally { if (focused && !body.contains(document.activeElement)) { const n = body.querySelector('[data-key="' + CSS.escape(focused) + '"]'); if (n) n.focus({ preventScroll: true }); } }
}
function deskBody(body, st) {
  if (desk.tab === 'timedout') {
    if (!st.timedOut.length) { body.replaceChildren(el('p', { class: 'empty panel' }, 'No unpaid customer has a timed-out CBE payment.')); return; }
    syncTable(body, 'timedout', [
      { h: 'Submitted', f: (q) => when(q.created_at) }, { h: 'Customer', f: (q) => (q.display_name || 'Customer') + ' · ' + q.telegram_user_id }, { h: 'Enrollment', f: (q) => q.enrollment_id }, { h: 'Fee', n: 1, f: (q) => etb(q.price_minor) }, { h: 'Reference (customer)', f: (q) => q.reference_norm },
      { h: 'Ended because', f: (q) => ({ merchant_sms_not_received: 'merchant SMS not received', payment_not_found: 'payment not found' })[q.review_reason] || 'verification timed out' },
      { h: '', sig: () => 'reopen', f: (q) => { const b = el('button', { class: 'btn ghost', type: 'button', 'data-key': 'reopen:' + q.id }, 'Reopen for review'); b.addEventListener('click', () => wsReopen(q.id, b)); return b; } }], st.timedOut, (q) => 'timedout:' + q.id,
      'CBE payments that ended without a decision about the money. Reopening approves nothing: it puts the payment in the review queue at its own fee, and the customer does not pay again.');
    return;
  }
  if (desk.tab === 'sms') {
    if (!st.sms.length) { body.replaceChildren(el('p', { class: 'empty panel' }, 'No CBE merchant SMS received yet.')); return; }
    syncTable(body, 'sms', [
      { h: 'Received (EAT)', f: (s) => when(s.occurred_at) }, { h: 'Amount', n: 1, f: (s) => s.amount_minor ? etb(s.amount_minor) : 'not parsed' }, { h: 'Account', f: (s) => s.account_ref ? '…' + String(s.account_ref).slice(-4) : '-' },
      { h: 'Reference in SMS', f: (s) => s.reference_norm || 'none: use the official receipt or statement' }, { h: 'State', sig: (s) => s.selection, f: (s) => pill(SEL_L[s.selection][0], SEL_L[s.selection][1]) },
      { h: 'Text', sig: (s) => desk.smsOpen.has(s.id) ? 'open' : s.has_text ? 'view' : 'expired', f: (s) => { if (desk.smsOpen.has(s.id)) return desk.smsOpen.get(s.id); if (!s.has_text) return el('span', { 'data-expired': s.id, title: EXPIRED_T }, pill('Text expired', 'warn')); const b = el('button', { class: 'btn ghost', type: 'button', 'data-key': 'sms:' + s.id }, 'View'); b.addEventListener('click', () => smsView(s.id, b.parentNode, true)); return b; } }], st.sms, (s) => 'sms:' + s.id);
    return;
  }
  const rows = st.queue;
  if (!rows.length) { body.replaceChildren(el('p', { class: 'empty panel' }, st.manualMode ? 'No CBE payment is waiting for review.' : 'Manual CBE verification is off. Open manual cases, if any, stay here until decided.')); return; }
  syncTable(body, 'queue', [
    { h: 'Waiting', sig: (q) => 'age:' + (q.queued_at || q.created_at), f: (q) => el('span', { 'data-age': q.queued_at || q.created_at }, age(q.ageMs)) }, { h: 'Priority', sig: (q) => q.priority, f: (q) => pill(PRIO_L[q.priority][0], PRIO_L[q.priority][1]) },
    { h: 'Status', sig: (q) => q.state, f: (q) => pill(STATE_L[q.state][0], STATE_L[q.state][1]) }, { h: 'Customer', f: (q) => (q.display_name || 'Customer') + ' · ' + q.telegram_user_id },
    { h: 'Fee', n: 1, f: (q) => etb(q.price_minor) }, { h: 'Reference (customer)', f: (q) => q.reference_norm }, { h: 'Reviewer', f: (q) => q.leased ? q.assigned_to : '-' },
    { h: 'Notes', f: (q) => [q.rivals ? 'Same reference claimed by another customer' : null, q.reopened_from ? 'Reopened case' : null, q.candidates ? q.candidates + ' SMS with this amount' : null].filter(Boolean).join(' · ') || '-' },
    { h: '', sig: () => 'review', f: (q) => { const b = el('button', { class: 'btn ghost', type: 'button', 'data-key': 'rev:' + q.id }, 'Review'); b.addEventListener('click', () => wsOpen(q.id)); return b; } }], rows, (q) => 'claim:' + q.id,
    'Oldest first. Waiting time counts from the first submission, including reopened cases.', (q) => 'prio-' + q.priority + (q.id === desk.open ? ' sel' : ''));
}
// Ages tick every second from server time; a refresh never resets them.
// 033J: the session lasts 8 hours from sign-in and is never extended here. Warn 15 minutes ahead; at the end, wipe the page.
function deskExpiry() {
  const box = $('desk-expiry'), end = Date.parse(me.sessionExpiresAt || ''); if (!box || !end || desk.signedOut || !desk.lastOk) return; // server time is known only after the first refresh (a wrong device clock must not end it)
  const left = end - (Date.now() - (desk.offset || 0));
  if (left <= 0) { box.replaceChildren(); deskSignedOut('Your dashboard session has ended (sessions last 8 hours).'); return; }
  const t = left > 15 * 60_000 ? '' : 'Your dashboard session ends at ' + new Date(end).toLocaleTimeString() + ' (in ' + Math.max(1, Math.ceil(left / 60_000)) + ' min). Finish or release your current case before then. Afterwards, open a new dashboard link from the bot (/dashboard): the session is not extended.';
  if ((box.textContent || '') !== t) box.replaceChildren(...(t ? [el('div', { class: 'banner', role: 'status', 'data-expiry': '1' }, t)] : []));
}
setInterval(() => { if ($('desk').hidden) return; deskExpiry(); if (desk.signedOut) return; for (const n of document.querySelectorAll('[data-age]')) { const t = age(Date.now() - desk.offset - Date.parse(n.dataset.age)); if (n.textContent !== t) n.textContent = t; } if (desk.lastOk) keepScroll($('desk'), deskStrip); }, 1000);
setInterval(() => { if (!$('desk').hidden && !document.hidden) { if (desk.tab === 'customers') custList(); else deskPoll(); } }, 3000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('desk').hidden) deskPoll(); });
async function smsView(id, where, keep) {
  try {
    const d = await deskGet('/dashboard/api/cbe/sms/' + encodeURIComponent(id));
    const box = el('div', { 'data-sms-text': id, ...(d.body ? {} : { 'data-empty': '1' }) }, el('div', { class: 'smstext' }, d.body || 'Text expired under the retention policy. Captured facts remain: use "Merchant SMS + merchant statement" with a fresh statement, or escalate to the owner.'));
    // The official receipt opens in its own tab; this page and its open cases stay as they are.
    if (d.officialReceiptUrl) box.append(el('a', { class: 'btn ghost', href: d.officialReceiptUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Open official receipt'));
    else box.append(el('p', { class: 'note' }, 'No official receipt link in this SMS: check the merchant statement. Never guess a reference.'));
    const hide = el('button', { class: 'btn ghost', type: 'button', 'data-key': 'hide:' + id }, 'Hide');
    hide.addEventListener('click', () => { desk.smsOpen.delete(id); if (keep) deskRender(); else box.remove(); });
    box.append(hide);
    if (keep && d.body) { desk.smsOpen.set(id, box); if (where.dataset) where.dataset.sig = 'open'; }
    where.replaceChildren(box);
  } catch (e) { if (!desk.signedOut) deskErr(e); }
}
// 033G: an open case gets the page to itself; the queue (with its tab, filters and scroll position) waits behind "Back to queue".
const WS_INPUTS = ['ws-ref', 'ws-amt', 'ws-acc', 'ws-st', 'ws-at', 'ws-note', 'ws-ok'];
const wsSnap = () => WS_INPUTS.map((i) => { const n = $(i); return n ? (n.type === 'checkbox' ? String(n.checked) : n.value) : ''; }).join('\u0001');
const backB = () => { const b = el('button', { class: 'btn ghost', type: 'button', 'data-back': '1' }, '← Back to queue'); b.addEventListener('click', wsBack); return b; };
function wsBack() {
  if (!desk.done && desk.wsInit != null && wsSnap() !== desk.wsInit && !confirm('Discard what you entered for this case? Nothing has been submitted.')) return false;
  desk.open = null; desk.done = null; desk.detail = null; desk.wsInit = null; desk.lookup = null; $('desk-ws').replaceChildren(); $('desk').classList.remove('ws-mode');
  deskRender(); scrollTo(0, desk.queueY || 0);
  return true;
}
async function wsOpen(id) {
  if (!desk.open) desk.queueY = scrollY;
  $('desk').classList.add('ws-mode');
  // Switching case: the previous case's form goes at once, so nothing can be typed into it while the next one loads.
  if (desk.open !== id && $('desk-ws')) { desk.detail = null; desk.wsInit = null; $('desk-ws').replaceChildren(el('div', { class: 'ws-top' }, backB()), el('p', { class: 'note', role: 'status' }, 'Loading case…')); $('desk').scrollIntoView({ block: 'start' }); }
  desk.open = id; desk.done = null; desk.find.page = 0;
  try {
    const d = await deskGet('/dashboard/api/cbe/claims/' + encodeURIComponent(id));
    if (desk.open !== id) return; // another case was opened meanwhile: this answer is stale
    desk.detail = d; wsRender(); deskRender(); wsFind();
  } catch (e) { if (!desk.signedOut) deskErr(e); }
}
// ---- MC-039A: Grant / Deny ----
const WARN_L = {
  claimed_by_another_customer: 'Another customer also submitted this reference. Make sure who made this payment before you grant.',
  no_merchant_evidence: 'No merchant SMS or bank record is tied to this reference. This does not prove that the payment failed: check the official receipt or the merchant statement yourself.',
  receipt_principal_mismatch: 'The amount read from the customer\'s receipt differs from the enrollment fee.',
  receipt_total_out_of_tolerance: 'The total read from the customer\'s receipt does not fit the enrollment fee.',
  receipt_status_not_completed: 'The customer\'s receipt does not show a completed transaction.',
  receipt_reference_differs: 'The reference read from the customer\'s receipt differs from the reference submitted.',
  receipt_account_differs: 'The receiving account read from the customer\'s receipt is not one of ours.',
  outside_payment_window: 'The payment time is outside this enrollment\'s payment window: make sure that it is not an older payment.',
};
const DENY = [['insufficient_amount', 'Incorrect payment amount'], ['merchant_sms_not_received', 'Merchant SMS not received'], ['payment_not_found', 'Payment not found'], ['incorrect_reference', 'Incorrect transaction reference'], ['wrong_receiving_account', 'Wrong receiving account'],
  ['resubmission_requested', 'Unclear or unreadable receipt'], ['failed_payment', 'Transaction pending or unsuccessful'], ['transaction_already_used', 'Transaction already used'], ['suspicious_receipt', 'Suspicious or manipulated receipt'], ['other', 'Other']];
const DENY_NOTE = {
  merchant_sms_not_received: 'A missing SMS does not prove that the payment failed. The customer is told that the check is delayed, not to pay again, and can submit the same reference again at once.',
  payment_not_found: 'Only after checking the merchant statement while the phone, SMS capture and bank access were all working. The customer is asked to wait 24 hours before submitting again. If only the SMS is missing, choose "Merchant SMS not received".',
};
/** A small modal inside the workspace, so signing out or leaving the case removes it too. True only for the confirm button. */
function ask(title, nodes, okText, okCls) {
  return new Promise((done) => {
    const ok = el('button', { class: 'btn ' + okCls, type: 'button', 'data-dialog': 'ok' }, okText), no = el('button', { class: 'btn ghost', type: 'button', autofocus: '', 'data-dialog': 'cancel' }, 'Cancel');
    const dlg = el('dialog', { 'aria-labelledby': 'ask-h' }, el('h3', { id: 'ask-h' }, title), ...nodes(ok), el('div', { class: 'row' }, ok, no));
    ok.addEventListener('click', () => dlg.close('ok')); no.addEventListener('click', () => dlg.close(''));
    dlg.addEventListener('close', () => { dlg.remove(); done(dlg.returnValue === 'ok'); });
    $('desk-ws').append(dlg); dlg.showModal();
  });
}
function wsDecide(d, c, act) {
  const e = d.evidence, who = c.display_name || 'Customer';
  const warn = () => e.warnings.length ? el('ul', { class: 'ev-list' }, ...e.warnings.map((w) => el('li', {}, WARN_L[w] || w))) : null;
  const grant = el('button', { class: 'btn grant', type: 'button', 'data-act': 'grant' }, 'Grant Access');
  grant.addEventListener('click', async () => {
    const ok = await ask('Grant access', () => [el('p', { class: 'note' }, who + ' · ' + c.reference_norm + ' · ' + etb(c.price_minor)), warn(),
      el('p', {}, 'I have independently confirmed that the correct payment was received in our designated account. Grant this customer access?')], 'Confirm Grant', 'grant');
    if (ok) await act(grant, '/grant', { confirmed: true }, 'Access granted. The invitation is sent automatically.', () => wsDone('Access granted.'));
  });
  const deny = el('button', { class: 'btn deny', type: 'button', 'data-act': 'deny' }, 'Deny');
  deny.addEventListener('click', async () => {
    let code = '';
    const note = el('textarea', { id: 'deny-note', maxlength: '500', rows: '2' }), noteBox = el('div', { hidden: '' }, el('label', { for: 'deny-note' }, 'Note for the team (optional, never sent to the customer)'), note), hint = el('p', { class: 'note', 'aria-live': 'polite' });
    const ok = await ask('Deny this payment', (okB) => {
      okB.disabled = true;
      return [el('fieldset', {}, el('legend', { class: 'note' }, 'Choose the reason. The customer is told automatically in their language.'), ...DENY.map(([v, t]) => {
        const r = el('input', { type: 'radio', name: 'deny', value: v });
        r.addEventListener('change', () => { code = v; okB.disabled = false; noteBox.hidden = v !== 'other'; hint.textContent = DENY_NOTE[v] || ''; });
        return el('label', { class: 'opt' }, r, t);
      })), noteBox, hint];
    }, 'Confirm Deny', 'deny');
    const label = (DENY.find((x) => x[0] === code) || [])[1];
    if (ok && code) await act(deny, '/deny', { code, ...(code === 'other' && note.value.trim() ? { note: note.value.trim() } : {}), ...(code === 'payment_not_found' ? { sourceHealthy: true } : {}) }, 'Denied: ' + label + '. The customer is told automatically.', () => wsDone('Denied: ' + label + '.'));
  });
  const again = el('button', { class: 'btn ghost', type: 'button' }, 'Check again');
  again.addEventListener('click', () => wsOpen(c.id));
  return el('div', { class: 'panel decide' },
    el('dl', {}, el('dt', {}, 'Customer'), el('dd', {}, who + ' · Telegram ' + c.telegram_user_id), el('dt', {}, 'Enrollment'), el('dd', {}, c.enrollment_id), el('dt', {}, 'Fee (exact, frozen)'), el('dd', {}, etb(c.price_minor)),
      el('dt', {}, 'Provider'), el('dd', {}, c.provider.toUpperCase()), el('dt', {}, 'Transaction reference'), el('dd', {}, c.reference_norm), el('dt', {}, 'Claim status'), el('dd', {}, (c.status === 'pending' ? 'awaiting your decision' : c.status) + (c.manual_state === 'escalated' ? ' · escalated' : '')),
      el('dt', {}, 'Waiting'), el('dd', {}, el('span', { 'data-age': c.queued_at || c.created_at }, ''))),
    e.blocked ? el('div', { class: 'banner error', role: 'note', id: 'ws-blocked' }, el('span', {}, 'Grant is blocked by recorded evidence. ' + (ERR[e.blocked] || e.blocked)), again) : null,
    el('div', { class: 'row' }, grant, deny), el('div', { id: 'ws-live', 'aria-live': 'polite' }), el('div', { id: 'ws-fb1' }), el('div', { id: 'ws-delivery', 'aria-live': 'polite' }));
}
/** What the merchant's phone, the bank and nobody has shown, each in its own box. Receipt links come from the merchant's SMS only. */
function wsEvidence(d, c) {
  const e = d.evidence, o = e.official;
  const smsRow = (s) => {
    const holder = el('div', {}), view = el('button', { class: 'btn ghost', type: 'button' }, 'View text');
    view.addEventListener('click', () => { if (holder.firstChild) holder.replaceChildren(); else smsView(s.id, holder, false); });
    return el('div', { class: 'ev-row' }, el('div', {}, when(s.occurred_at) + ' · ' + (s.amount_minor ? etb(s.amount_minor) : 'amount not read') + (s.account_ref ? ' · to …' + String(s.account_ref).slice(-4) : '') + (s.credit_id ? ' · used' : '')), view, holder);
  };
  const link = (s, main) => s.officialReceiptUrl ? el('div', { class: 'ev-row' }, el('a', { class: main ? 'btn' : 'btn ghost', href: s.officialReceiptUrl, target: '_blank', rel: 'noopener noreferrer', 'data-official': s.id }, main ? 'Open official bank receipt' : 'Open receipt of the SMS from ' + when(s.occurred_at)),
    s.official_reference && s.official_reference !== c.reference_norm ? el('div', { class: 'note' }, 'Already read: it shows ' + s.official_reference + ', a different payment.') : null) : null;
  const main = e.linked.map((s) => link(s, true)).filter(Boolean), maybe = e.suggested.map((s) => link(s, false)).filter(Boolean);
  const merchant = el('div', { class: 'panel', id: 'ws-merchant' }, el('h3', {}, 'Merchant-side evidence'),
    el('dl', {}, el('dt', {}, 'Merchant credit'), el('dd', {}, d.credit ? d.credit.status + ' · ' + etb(d.credit.amount_minor) + (d.credit.account_ref ? ' · to …' + d.credit.account_ref : '') : 'none recorded')),
    e.linked.length ? el('p', { class: 'note' }, 'SMS tied to this case:') : null, ...e.linked.map(smsRow),
    e.suggested.length ? el('p', { class: 'note' }, 'Possible SMS: same fee, closest in time. Not confirmed as this payment; compare the reference on the official receipt.') : null, ...e.suggested.map(smsRow),
    !e.linked.length && !e.suggested.length ? el('p', { class: 'note' }, 'No merchant SMS with this fee was received.') : null);
  const bank = el('div', { class: 'panel', id: 'ws-official' }, el('h3', {}, 'Official bank receipt'),
    o ? el('dl', {}, el('dt', {}, 'Amount'), el('dd', {}, o.amount_minor ? etb(o.amount_minor) : 'not read'), el('dt', {}, 'Receiving account'), el('dd', {}, o.receiver_suffix ? '…' + o.receiver_suffix : 'not read'), el('dt', {}, 'Status'), el('dd', {}, o.status_word || 'not read'), el('dt', {}, 'Time'), el('dd', {}, o.transaction_at ? when(o.transaction_at) : 'not read'), el('dt', {}, 'Agrees with the SMS'), el('dd', {}, o.verification_status === 'corroborated' ? 'yes' : o.verification_status))
      : el('p', { class: 'note' }, 'The system has not read an official receipt for this reference.'),
    ...main, ...(maybe.length ? [el('p', { class: 'note' }, 'Receipts of the possible SMS: grant only if the receipt shows ' + c.reference_norm + '.'), ...maybe] : []),
    !main.length && !maybe.length ? el('p', { class: 'note' }, 'No official link is available: check ' + c.reference_norm + ' in the merchant statement or the CBE app.') : null);
  const missing = [!c.receipt_job_id ? 'Customer receipt: none, the reference was typed.' : null, !e.linked.length ? 'Merchant SMS: none is tied to this reference.' : null, !o ? 'Official bank receipt: not read by the system.' : null,
    ...e.warnings.filter((w) => w !== 'no_merchant_evidence').map((w) => WARN_L[w] || w)].filter(Boolean);
  return [merchant, bank, el('div', { class: 'panel', id: 'ws-missing' }, el('h3', {}, 'Missing or unverified'), missing.length ? el('ul', { class: 'ev-list' }, ...missing.map((m) => el('li', {}, m))) : el('p', { class: 'note' }, 'Nothing: the recorded evidence is complete.'))];
}
/** A payment that timed out: a new case for reviewers, then the workspace. Nothing is approved here. */
async function wsReopen(id, btn) {
  if (desk.busy) return;
  desk.busy = true; btn.disabled = true;
  try { const r = await deskPost('/dashboard/api/cbe/claims/' + encodeURIComponent(id) + '/reopen', {}); desk.etag = null; await deskPoll(); desk.busy = false; await wsOpen(r.claimId); }
  catch (e) { if (!desk.signedOut) alert(errText(e)); } finally { desk.busy = false; btn.disabled = false; }
}
/** 032E: the result of an action, next to the buttons that caused it (also announced to screen readers). */
const wsFb = (text, kind, box) => { const n = $(box || 'ws-fb'); if (n) n.replaceChildren(el('div', { class: 'fb ' + (kind || ''), role: kind === 'error' ? 'alert' : 'status' }, text)); };
function wsRender() {
  const d = desk.detail, c = d.claim, id = encodeURIComponent(c.id), ws = $('desk-ws');
  // One action at a time; the buttons say so; success only after the server answered; nothing is retried automatically.
  const act = async (btn, path, data, okMsg, then) => {
    if (desk.busy || desk.done) return null;
    const box = btn.closest('.decide') ? 'ws-fb1' : 'ws-fb';
    desk.busy = true; const label = btn.textContent; btn.setAttribute('aria-busy', 'true'); btn.textContent = 'Working…'; wsLive(); wsFb('Working…', '', box);
    try {
      const r = await deskPost('/dashboard/api/cbe/claims/' + id + path, data);
      desk.etag = null; wsFb(okMsg, 'ok', box);
      if (then) then(r);
      return r;
    } catch (e) { if (!desk.signedOut) wsFb(errText(e), 'error', box); return null; }
    finally { desk.busy = false; btn.removeAttribute('aria-busy'); btn.textContent = label; if (!desk.signedOut) { await deskPoll(); wsLive(); } }
  };
  const read = [c.receipt_reference ? 'ref ' + c.receipt_reference : null, c.receipt_amount_minor ? etb(c.receipt_amount_minor) : null, c.receipt_receiver_suffix ? 'to …' + c.receipt_receiver_suffix : null, c.receipt_status, c.receipt_flags].filter(Boolean).join(' · ');
  // AREA 1: what the customer sent. Untrusted until matched to independent merchant evidence.
  const others = d.otherClaimsForReference.filter((x) => !x.own); // MC-039A: the customer's own earlier attempts are not a conflict
  const left = el('div', { class: 'panel' }, el('h3', {}, 'Customer-submitted evidence (not bank-verified)'),
    others.length ? el('div', { class: 'banner error', role: 'note' }, 'Same reference on other claims: ' + others.map((x) => x.id + ' ' + x.status).join(', ') + '. Never first-come: check the merchant evidence, escalate if unsure.') : null,
    el('dl', {}, el('dt', {}, 'Source'), el('dd', {}, d.label || '-'), el('dt', {}, 'Reference submitted'), el('dd', {}, c.reference_norm),
      el('dt', {}, 'Entry'), el('dd', {}, (c.entry_method || 'typed') + (c.receipt_kind ? ' (' + c.receipt_kind + ')' : '')), el('dt', {}, 'Receipt read'), el('dd', {}, read || 'nothing read'),
      el('dt', {}, 'Queued'), el('dd', {}, when(c.queued_at || c.created_at) + (c.reopened_from ? ' (reopened from ' + c.reopened_from + ')' : '')),
      el('dt', {}, 'Other claims, same reference'), el('dd', {}, d.otherClaimsForReference.length ? d.otherClaimsForReference.map((x) => x.id + ' ' + x.status + (x.own ? ' (this customer)' : '')).join(', ') : 'none')));
  // MC-037: a PDF is not shown as an image; MC-039A: it opens in its own tab.
  if (c.receipt_job_id && c.receipt_kind === 'pdf') left.append(el('a', { class: 'btn ghost', href: '/dashboard/api/cbe/claims/' + id + '/receipt', target: '_blank', rel: 'noopener noreferrer' }, 'Open customer PDF'));
  if (c.receipt_job_id && c.receipt_kind !== 'pdf') { const b = el('button', { class: 'btn ghost', type: 'button' }, 'Show receipt image'); b.addEventListener('click', () => b.replaceWith(el('img', { class: 'receipt-img', src: '/dashboard/api/cbe/claims/' + id + '/receipt', alt: 'Customer receipt image' }))); left.append(b); }
  // AREA 2: independent merchant evidence: search every SMS, paged on the server, in its own scrolling panel.
  const f2 = desk.find;
  const inp = (k, attrs) => { const n = el('input', { id: 'wsf-' + k, ...attrs }); n.value = f2[k]; n.addEventListener('change', () => { f2[k] = n.value.trim(); f2.page = 0; wsFind(); }); return n; };
  const stateSel = el('select', { id: 'wsf-state', 'aria-label': 'SMS state' }, ...[['eligible', 'Unused (available + reserved)'], ['available', 'Available'], ['reserved', 'Reserved'], ['consumed', 'Used'], ['disputed', 'Disputed'], ['all', 'All states']].map(([v, l]) => el('option', { value: v }, l)));
  stateSel.value = f2.state; stateSel.addEventListener('change', () => { f2.state = stateSel.value; f2.page = 0; wsFind(); });
  const devSel = el('select', { id: 'wsf-device', 'aria-label': 'Merchant phone' }, el('option', { value: '' }, 'Any phone'), ...((desk.state && desk.state.devices) || []).map((x) => el('option', { value: x.id }, x.label)));
  devSel.value = f2.device; devSel.addEventListener('change', () => { f2.device = devSel.value; f2.page = 0; wsFind(); });
  const lab = (t, n) => el('label', { class: 'f' }, el('span', {}, t), n);
  const clear = el('button', { class: 'btn ghost', type: 'button' }, 'Clear filters');
  clear.addEventListener('click', () => { Object.assign(f2, { q: '', amount: '', from: '', to: '', device: '', account: '', state: 'eligible', page: 0 }); for (const k of ['q', 'amount', 'from', 'to', 'account']) $('wsf-' + k).value = ''; stateSel.value = 'eligible'; devSel.value = ''; wsFind(); });
  const prevB = el('button', { class: 'btn ghost', type: 'button', id: 'wsf-prev' }, 'Previous'), nextB = el('button', { class: 'btn ghost', type: 'button', id: 'wsf-next' }, 'Next');
  prevB.addEventListener('click', () => { if (f2.page > 0) { f2.page--; wsFind(); } }); nextB.addEventListener('click', () => { f2.page++; wsFind(); });
  const mid = el('div', { class: 'panel' }, el('h3', {}, 'Search merchant SMS'),
    el('p', { class: 'note' }, 'Suggestions only: the exact fee closest in time to this submission comes first. Amount and time never prove a payment; most CBE SMS carry no FT reference (open the official receipt).'),
    el('div', { class: 'ws-search' }, lab('FT reference or SMS ID', inp('q', { placeholder: 'FT… or sc_…', autocomplete: 'off' })), lab('Amount (ETB)', inp('amount', { inputmode: 'decimal', placeholder: 'any' })),
      lab('From (EAT)', inp('from', { type: 'datetime-local' })), lab('To (EAT)', inp('to', { type: 'datetime-local' })), lab('Account (last 4)', inp('account', { inputmode: 'numeric', maxlength: '4' })), lab('Phone', devSel), lab('State', stateSel)),
    el('div', { class: 'row' }, clear, el('span', { id: 'wsf-count', class: 'note', 'aria-live': 'polite' })),
    el('div', { id: 'ws-results', class: 'ws-results', tabindex: '0', 'aria-label': 'Merchant SMS results' }),
    el('div', { class: 'row' }, prevB, nextB, el('span', { id: 'wsf-page', class: 'note' })));
  // AREA 3: the reviewer's reading of the independent evidence, then the decision. Kept within reach (sticky on wide screens).
  const f = el('form', { autocomplete: 'off' });
  f.addEventListener('submit', (e) => e.preventDefault());
  f.addEventListener('input', () => wsLive()); f.addEventListener('change', () => wsLive());
  const field = (lab, input) => { f.append(el('label', { for: input.id }, lab), input); return input; };
  field('Merchant SMS used (required unless the device credit already exists)', el('input', { id: 'ws-sms', placeholder: 'reserve one from the evidence list' }));
  f.append(el('p', { id: 'ws-chosen', class: 'note', 'aria-live': 'polite' }));
  field('Official FT reference (from the official receipt or statement)', el('input', { id: 'ws-ref' }));
  field('Amount credited, ETB (principal, not the customer total with fees)', el('input', { id: 'ws-amt', inputmode: 'decimal' }));
  f.append(el('label', {}, 'Currency'), el('p', { class: 'note', style: 'margin:0' }, 'ETB'));
  field('Receiving account (last 4 digits)', el('select', { id: 'ws-acc' }, el('option', { value: '' }, 'Select'), ...d.receivingSuffixes.map((x) => el('option', { value: x }, '…' + x))));
  field('Transaction status (as printed)', el('input', { id: 'ws-st', placeholder: 'e.g. Completed' }));
  field('Transaction time (Addis Ababa)', el('input', { id: 'ws-at', type: 'datetime-local' }));
  field('Evidence', el('select', { id: 'ws-src' }, el('option', { value: 'sms_and_official_receipt' }, 'Merchant SMS + official receipt'), el('option', { value: 'sms_and_statement' }, 'Merchant SMS + merchant statement'), el('option', { value: 'statement' }, 'Statement only (device credit already recorded)')));
  field('Note (optional)', el('textarea', { id: 'ws-note', maxlength: '500', rows: '2' }));
  const confirmBox = el('input', { id: 'ws-ok', type: 'checkbox' });
  f.append(el('label', {}, confirmBox, ' I confirmed these facts in independent merchant evidence, not the customer\'s screenshot.'));
  const take = el('button', { class: 'btn ghost', type: 'button', 'data-act': 'take' }, 'Take / renew this case');
  take.addEventListener('click', () => act(take, '/lease', { action: 'take' }, 'You hold this case for 5 minutes. Take / renew again while you work.'));
  const release = el('button', { class: 'btn ghost', type: 'button', 'data-act': 'release' }, 'Release case');
  release.addEventListener('click', () => act(release, '/lease', { action: 'release' }, 'Released: the case is back in the queue for any reviewer, with its reserved SMS.'));
  const verify = el('button', { class: 'btn', type: 'button', 'data-act': 'verify', 'aria-describedby': 'ws-why' }, 'Verify payment');
  verify.addEventListener('click', async () => {
    if (verify.disabled) return;
    const at = new Date(Date.parse($('ws-at').value + ':00+03:00')).toISOString();
    if (!confirm('Verify ' + etb(c.price_minor) + ' for ' + (c.display_name || 'this customer') + '? This grants access and cannot be undone here.')) return;
    await act(verify, '/verify', { smsCandidateId: $('ws-sms').value.trim() || null, reference: $('ws-ref').value.trim(), amount: $('ws-amt').value.trim(), currency: 'ETB', receiverSuffix: $('ws-acc').value, statusWord: $('ws-st').value.trim(), transactionAt: at, evidenceSource: $('ws-src').value, confirmIndependent: true, note: $('ws-note').value || undefined },
      'Verified: payment allocated. Invitation queued.', () => wsDone('Payment verified and allocated.'));
  });
  const decide = (code, label, cls) => {
    const b = el('button', { class: 'btn ' + cls, type: 'button', 'data-act': 'decide' }, label);
    b.addEventListener('click', async () => {
      let sourceHealthy;
      if (code === 'payment_not_found') { sourceHealthy = confirm('Did you check the merchant statement, and are the phone, SMS capture and bank access all working? Cancel if any source is down: the case must keep waiting or be escalated.'); if (!sourceHealthy) return; }
      else if (!confirm(label + '?')) return;
      await act(b, '/decision', { code, note: $('ws-note').value || undefined, sourceHealthy }, label + ': decision recorded. Customer notification queued.', () => wsDone(label + ': decision recorded.'));
    });
    return b;
  };
  const esc = el('button', { class: 'btn ghost', type: 'button', 'data-act': 'decide' }, 'Escalate');
  esc.addEventListener('click', () => { const note = prompt('Why escalate? (3+ characters)'); if (note && note.trim().length >= 3) act(esc, '/escalate', { note: note.trim() }, 'Escalated to the owner: the case stays in the queue, marked Escalated.'); });
  let reassign = null;
  if (me.cbeSwitch) { reassign = el('button', { class: 'btn ghost', type: 'button', 'data-act': 'reassign' }, 'Free case (owner)'); reassign.addEventListener('click', () => act(reassign, '/lease', { action: 'reassign' }, 'Case freed for another reviewer.')); }
  const closeB = el('button', { class: 'btn ghost', type: 'button', 'data-close': '1' }, 'Back to queue');
  closeB.addEventListener('click', wsBack);
  const actions = el('div', { class: 'panel act' }, el('h3', {}, 'Detailed verification'), f,
    el('div', { class: 'row' }, take, release, reassign, verify), el('p', { id: 'ws-why', class: 'why', 'aria-live': 'polite' }), el('div', { id: 'ws-fb' }),
    el('h3', {}, 'Other decisions'), el('div', { class: 'row' }, decide('resubmission_requested', 'Request clearer receipt or reference', 'ghost'), decide('transaction_already_used', 'Reject: transaction already used', 'danger'), decide('insufficient_amount', 'Reject: insufficient amount', 'danger'),
      decide('wrong_receiving_account', 'Reject: wrong receiving account', 'danger'), decide('failed_payment', 'Reject: failed, reversed or invalid', 'danger'), decide('payment_not_found', 'Reject: payment not found', 'danger'), esc),
    el('div', { class: 'row' }, closeB));
  // MC-039A: evidence and two buttons first; the detailed form stays one click away, and stays open for reviewers who use it.
  const adv = el('details', { class: 'adv', id: 'ws-adv' }, el('summary', {}, 'Advanced: detailed verification form and SMS search'), el('div', { class: 'ws ws3' }, mid, actions));
  try { adv.open = localStorage.getItem('ms-desk-advanced') === '1'; } catch (e) { /* storage blocked: closed */ }
  adv.addEventListener('toggle', () => { try { localStorage.setItem('ms-desk-advanced', adv.open ? '1' : '0'); } catch (e) { /* storage blocked */ } });
  ws.replaceChildren(el('div', { class: 'ws-top' }, backB(), el('h2', { class: 'sec', style: 'margin:0' }, 'Verification workspace · ' + c.id)), el('div', { class: 'ws', style: 'grid-template-columns:minmax(0,1fr)' }, wsDecide(d, c, act)), el('div', { class: 'ws' }, left, ...wsEvidence(d, c)), adv);
  desk.wsInit = wsSnap();
  wsLive();
}
/** 032C: one page of merchant SMS for this case, from the server. Late answers are dropped; rows are reconciled by id. */
async function wsFind() {
  const box = $('ws-results'); if (!box || !desk.open) return;
  const f2 = desk.find, seq = ++desk.findSeq;
  const t = (v) => v ? new Date(Date.parse(v + ':00+03:00')).toISOString() : '';
  try {
    const r = await deskGet('/dashboard/api/cbe/sms?' + new URLSearchParams({ claim: desk.open, q: f2.q, amount: f2.amount, from: t(f2.from), to: t(f2.to), device: f2.device, account: f2.account, state: f2.state, page: String(f2.page) }));
    if (seq !== desk.findSeq || !$('ws-results')) return;
    desk.found = r.results;
    keepScroll($('desk'), () => wsResults(box, r.results));
    $('wsf-count').textContent = r.results.length ? 'Showing ' + (f2.page * r.pageSize + 1) + '–' + (f2.page * r.pageSize + r.results.length) + (r.more ? ' (more on the next page)' : '') : 'No merchant SMS matches these filters.';
    $('wsf-page').textContent = 'Page ' + (f2.page + 1);
    $('wsf-prev').disabled = f2.page === 0; $('wsf-next').disabled = !r.more;
    wsLive();
  } catch (e) { if (seq === desk.findSeq && !desk.signedOut) $('wsf-count').textContent = errText(e); }
}
function wsResults(box, rows) {
  const have = new Map([...box.children].map((n) => [n.dataset.sms, n]));
  let prev = null;
  for (const s of rows) {
    let row = have.get(s.id);
    if (row) have.delete(s.id);
    else {
      const holder = el('div', { class: 'sms-holder' });
      const view = el('button', { class: 'btn ghost', type: 'button', 'data-view': s.id }, 'View text');
      view.addEventListener('click', () => { if (holder.firstChild) holder.replaceChildren(); else smsView(s.id, holder, false); });
      const use = el('button', { class: 'btn ghost', type: 'button', 'data-reserve': s.id }, 'Reserve for this case');
      use.addEventListener('click', () => wsReserve(s.id, use));
      row = el('div', { class: 'status-row', 'data-sms': s.id, 'data-row': 'find:' + s.id }, el('div', { class: 'sms-main' }, el('b', {}), el('span', { class: 'd' }), el('span', { class: 'd ref' }), holder), el('div', { class: 'row' }, view, use));
    }
    const head = when(s.occurred_at) + ' · ' + (s.amount_minor ? etb(s.amount_minor) : 'amount not parsed') + (s.matchesFee ? ' · exact fee' : '');
    const sub = (s.account_ref ? 'account …' + String(s.account_ref).slice(-4) + ' · ' : '') + SEL_L[s.selection][0] + (s.reservedForCase ? ' for this case' : s.reservedByMe ? ' by you' : s.selection === 'reserved' ? ' by another reviewer' : '') + ' · ' + s.id;
    const ref = !s.has_text ? 'Text expired (retention): verify with a fresh merchant statement or escalate.' : s.referenceInSms ? 'FT reference in this SMS: ' + s.reference_norm : 'No FT reference in this SMS: open the official receipt (View text) to read it.';
    const [b, d1, d2, holder] = row.firstChild.children;
    if (b.textContent !== head) b.textContent = head;
    if (d1.textContent !== sub) d1.textContent = sub;
    if (d2.textContent !== ref) d2.textContent = ref;
    if (!s.has_text && holder.querySelector('[data-sms-text]:not([data-empty])')) holder.replaceChildren(); // 30-day text retention: never kept here
    const cls = 'status-row' + (s.reservedForCase ? ' chosen' : '');
    if (row.className !== cls) row.className = cls;
    const want = prev ? prev.nextSibling : box.firstChild;
    if (want !== row) box.insertBefore(row, want);
    prev = row;
  }
  for (const n of have.values()) n.remove();
  const mine = rows.find((s) => s.reservedForCase);
  if (mine && $('ws-sms') && !$('ws-sms').value) $('ws-sms').value = mine.id;
}
async function wsReserve(smsId, btn) {
  if (desk.busy) return;
  const s = (desk.found || []).find((x) => x.id === smsId), release = !!(s && s.reservedForCase);
  desk.busy = true; btn.setAttribute('aria-busy', 'true'); const label = btn.textContent; btn.textContent = 'Working…'; wsLive();
  try {
    await deskPost('/dashboard/api/cbe/sms/' + encodeURIComponent(smsId) + '/reserve', { claimId: desk.open, action: release ? 'release' : 'reserve' });
    if (release) { if ($('ws-sms').value === smsId) $('ws-sms').value = ''; wsFb('SMS released: it is available to other reviewers again.', 'ok'); }
    else { $('ws-sms').value = smsId; wsFb('SMS reserved for this case for 5 minutes. It is selected below.', 'ok'); }
    desk.etag = null;
  } catch (e) { if (!desk.signedOut) wsFb(errText(e), 'error'); } finally { desk.busy = false; btn.removeAttribute('aria-busy'); btn.textContent = label; if (!desk.signedOut) { await deskPoll(); await wsFind(); } }
}
/** 033H: the exact status of a typed SMS ID, from the server (never its text). Debounced; a late answer for an older ID is dropped. */
function smsStatus(s, lk) {
  if (!s) return lk && lk.none ? (lk.invalid ? 'not a valid SMS ID' : 'not found') : 'looking up…';
  const st = s.selection === 'reserved' ? (s.reserved_by === me.actor && (s.reservedForCase || s.reserved_for === desk.open) ? 'reserved for this case' : 'reserved for another case') : s.selection === 'consumed' ? 'used' : s.selection === 'disputed' ? 'disputed' : 'available';
  return st + (s.has_text ? '' : ' · text expired (facts kept)');
}
let lookT;
function wsLookup(id) {
  const prev = desk.lookup && desk.lookup.id === id ? desk.lookup : null; // a refresh keeps showing the last answer until the new one
  desk.lookup = { id, sms: prev ? prev.sms : null, none: prev ? prev.none : false };
  clearTimeout(lookT);
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) { desk.lookup.none = true; desk.lookup.invalid = true; return; }
  const seq = ++desk.lookSeq;
  lookT = setTimeout(async () => {
    try {
      const r = await deskGet('/dashboard/api/cbe/sms?' + new URLSearchParams({ claim: desk.open, q: id, state: 'all' }));
      if (seq !== desk.lookSeq || !desk.lookup || desk.lookup.id !== id) return;
      const hit = r.results.find((x) => x.id === id);
      desk.lookup = { id, sms: hit || null, none: !hit };
    } catch (e) { if (seq === desk.lookSeq && desk.lookup && desk.lookup.id === id) desk.lookup = { id, sms: null, none: true, invalid: e.message === 'invalid_search' }; }
    wsLive();
  }, 300);
}
/** 032E/H: the case was decided here. The workspace stays as a summary; the customer messages are followed until Telegram answers. */
function wsDone(summary) {
  desk.done = { summary, at: Date.now() };
  for (const b of $('desk-ws').querySelectorAll('button[data-act], button[data-reserve]')) b.disabled = true;
  wsDelivery();
}
const DELIVERY_L = { pending: 'queued', sent: 'accepted by Telegram (this does not prove the customer has read it)', failed: 'delivery failed', ambiguous: 'outcome unknown: Telegram may or may not have delivered it; it is not sent again automatically', skipped: 'not sent: no longer applicable' };
async function wsDelivery() {
  if (!desk.done || !desk.open || desk.signedOut) return;
  try {
    const r = await deskGet('/dashboard/api/cbe/claims/' + encodeURIComponent(desk.open) + '/delivery');
    if (!desk.done || !$('ws-delivery')) return;
    const lines = r.messages.map((m) => (m.what === 'invitation' ? 'Invitation' : 'Customer notification') + ': ' + (DELIVERY_L[m.status] || m.status) + (m.status === 'pending' && m.attempts ? ' (retrying)' : '') + (m.status === 'pending' && r.telegramPaused ? ' · Telegram asked us to wait; it is sent after the pause' : ''));
    $('ws-delivery').replaceChildren(el('div', { class: 'panel done' }, el('b', {}, desk.done.summary + ' Claim status: ' + r.claimStatus + (r.reason ? ' (' + r.reason + ')' : '') + '.'), ...lines.map((l) => el('div', { class: 'note', style: 'margin:.25rem 0 0' }, l))));
    if (r.messages.some((m) => m.status === 'pending') && Date.now() - desk.done.at < 10 * 60_000) setTimeout(wsDelivery, 3000);
  } catch (e) { if (!desk.signedOut) wsFb(errText(e), 'error', 'ws-fb1'); }
}
/**
 * 030/032F: the open case's live status from each poll. A button is enabled only when the server would accept its action now, and
 * Verify says why it is not; the server checks every action again (lease, SMS, amounts, reference, account, time window).
 */
function wsLive() {
  const st = desk.state, live = $('ws-live'), ws = $('desk-ws'); if (!st || !desk.open || !live) return;
  const q = st.queue.find((x) => x.id === desk.open);
  const taken = (s) => s.selection === 'consumed' || s.selection === 'disputed' || (s.selection === 'reserved' && s.reserved_by !== me.actor);
  const chosen = $('ws-sms') ? $('ws-sms').value.trim() : '';
  const lk = desk.lookup && desk.lookup.id === chosen ? desk.lookup : null;
  const sms = chosen ? (st.sms.find((x) => x.id === chosen) || (desk.found || []).find((x) => x.id === chosen) || (lk && lk.sms) || null) : null;
  if (chosen && !sms && !lk) wsLookup(chosen);
  const gone = !q && !desk.done, other = !!q && q.leased && q.assigned_to !== me.actor, mine = !!q && q.leased && q.assigned_to === me.actor, smsBad = !!sms && taken(sms);
  const text = desk.done ? 'Decided on this page: ' + desk.done.summary
    : gone ? 'This case is no longer open: it was verified, decided or removed, possibly by another reviewer. Its actions are disabled.'
    : other ? 'Another reviewer holds this case (' + q.assigned_to + '). Actions are disabled until it is released.'
    : smsBad ? 'The merchant SMS entered in the detailed form is ' + SEL_L[sms.selection][0].toLowerCase() + (sms.selection === 'reserved' ? ' by another reviewer' : '') + '. Choose another; it cannot verify this case.'
    : q.leased ? 'You hold this case. Live: updates every 3 seconds.' : 'Not taken yet: Grant and Deny take the case for you; the detailed form needs "Take" first. Live: updates every 3 seconds.';
  const cls = desk.done ? 'banner' : gone || other || smsBad ? 'banner error' : 'note';
  const cur = live.firstChild;
  if (!cur || cur.className !== cls || cur.textContent !== text) live.replaceChildren(el(cls === 'note' ? 'p' : 'div', { class: cls, role: 'status' }, text));
  const v = (id) => ($(id) ? $(id).value.trim() : '');
  const credit = desk.detail && desk.detail.credit;
  const why = desk.done ? '' : gone ? 'This case is closed.' : other ? 'Another reviewer currently holds this case.' : !mine ? 'Take this case before verifying.'
    : chosen && !sms ? (lk && lk.none ? 'No merchant SMS has this ID: check it, or reserve one from the evidence list.' : 'Looking up this SMS ID…')
    : smsBad ? (sms.selection === 'consumed' ? 'This transaction has already been used: choose another SMS.' : 'This SMS is ' + SEL_L[sms.selection][0].toLowerCase() + (sms.selection === 'reserved' ? ' by another reviewer' : '') + ': choose another.')
    : credit && credit.status === 'allocated' ? 'This transaction has already been used.'
    : !chosen && !(credit && credit.status === 'available') ? 'Select valid merchant evidence: reserve the SMS for this payment.'
    : !v('ws-ref') || !v('ws-amt') || !v('ws-acc') || !v('ws-st') || !v('ws-at') ? 'Complete the required verification fields.'
    : !($('ws-ok') && $('ws-ok').checked) ? 'Confirm the independently checked evidence.' : '';
  for (const b of ws.querySelectorAll('button[data-act]')) {
    const a = b.dataset.act;
    const off = desk.busy || !!desk.done || gone || (a === 'grant' ? other || !!desk.detail.evidence.blocked : a === 'deny' ? other : a === 'take' ? false : a === 'reassign' ? !q || !q.leased : !mine) || (a === 'verify' && !!why);
    if (b.disabled !== off) b.disabled = off;
  }
  if ($('ws-why')) { const t = why ? 'Verify is unavailable: ' + why : ''; if ($('ws-why').textContent !== t) $('ws-why').textContent = t; }
  if ($('ws-chosen')) { const t = chosen ? 'Selected SMS: ' + chosen + ' · ' + smsStatus(sms, lk) + (sms && sms.amount_minor ? ' · ' + etb(sms.amount_minor) : '') : 'No SMS selected yet.'; if ($('ws-chosen').textContent !== t) $('ws-chosen').textContent = t; }
  for (const row of ws.querySelectorAll('[data-sms]')) {
    const s = (desk.found || []).find((x) => x.id === row.dataset.sms) || st.sms.find((x) => x.id === row.dataset.sms), b = row.querySelector('button[data-reserve]');
    if (!s || !b || b.getAttribute('aria-busy')) continue;
    const forCase = s.selection === 'reserved' && s.reserved_by === me.actor && (s.reservedForCase || s.reserved_for === desk.open);
    const label = forCase ? 'Release SMS' : taken(s) ? SEL_L[s.selection][0] : 'Reserve for this case';
    const off = !!desk.done || gone || desk.busy || !mine || (taken(s) && !forCase);
    if (b.textContent !== label) b.textContent = label;
    if (b.disabled !== off) b.disabled = off;
  }
}
function custShell() {
  const q = el('input', { type: 'search', id: 'cust-q', placeholder: 'Telegram ID, enrollment ID, reference or name', 'aria-label': 'Search customers' });
  let t; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { desk.cust.q = q.value.trim(); desk.cust.page = 0; custList(); }, 300); });
  const sel = (key, label, opts) => { const s = el('select', { 'aria-label': label }, ...opts.map(([v, l]) => el('option', { value: v }, l))); s.addEventListener('change', () => { desk.cust[key] = s.value; desk.cust.page = 0; custList(); }); return s; };
  $('desk-body').replaceChildren(el('div', { class: 'sup', style: 'display:flex;gap:.5rem;flex-wrap:wrap;margin-bottom:.75rem' }, q,
    sel('source', 'Source', [['', 'All sources'], ...ACTIVE.map((k) => [k, labels[k] || k])]),
    sel('provider', 'Provider', [['', 'Any provider'], ['cbe', 'CBE'], ['telebirr', 'Telebirr']]),
    sel('pay', 'Payment', [['', 'Any payment status'], ['pending_payment', 'Awaiting payment'], ['paid', 'Paid'], ['refunded', 'Refunded']])), el('div', { id: 'cust-list' }), el('div', { class: 'row', id: 'cust-pages' }));
  custList();
}
async function custList() {
  if (!$('cust-list')) return;
  try {
    const p = desk.cust, r = await get('/dashboard/api/customers?' + new URLSearchParams({ q: p.q, source: p.source, provider: p.provider, pay: p.pay, page: String(p.page) }));
    if (!$('cust-list')) return; // the tab changed while this answer was on its way
    keepScroll($('desk'), () => { if (!r.customers.length) { $('cust-list').replaceChildren(el('p', { class: 'empty panel' }, 'No customer matches.')); return; }
      syncTable($('cust-list'), 'cust', [
      { h: 'Customer', f: (x) => (x.display_name || '(no Telegram name)') + ' · ' + x.telegram_user_id }, { h: 'Enrollment', f: (x) => x.enrollment_id }, { h: 'Source', f: (x) => r.labels[x.pricing_basis] || x.pricing_basis || '-' },
      { h: 'Fee', n: 1, f: (x) => etb(x.price_minor) }, { h: 'Provider', f: (x) => x.provider ? x.provider.toUpperCase() : '-' }, { h: 'Payment', f: (x) => x.enrollment_status.replace('_', ' ') + (x.claim_status ? ' · claim ' + x.claim_status + (x.route === 'manual' ? ' (manual)' : '') : '') },
      { h: 'Invitation delivered', f: (x) => x.invite_delivered_at ? when(x.invite_delivered_at) : '-' }, { h: 'Joined', f: (x) => x.joined_at ? when(x.joined_at) : '-' }], r.customers, (x) => 'enr:' + x.enrollment_id); });
    const pages = $('cust-pages');
    if (pages.dataset.sig !== p.page + ':' + r.more) { // 032A: rebuilt only when the page or "more" changed, so a focused button stays
      pages.dataset.sig = p.page + ':' + r.more; pages.replaceChildren();
      if (p.page > 0) { const b = el('button', { class: 'btn ghost', type: 'button' }, 'Previous'); b.addEventListener('click', () => { p.page--; custList(); }); pages.append(b); }
      if (r.more) { const b = el('button', { class: 'btn ghost', type: 'button' }, 'Next'); b.addEventListener('click', () => { p.page++; custList(); }); pages.append(b); }
    }
  } catch (e) { deskErr(e); }
}
// ---- 034A Testing tools (owner, test environment only). The server re-checks every gate on every call; this page only mirrors them. ----
const TEST_KIND = { new: 'not registered yet', reselect: 'unpaid enrollment (re-priced on the next registration)', replay: 'paid: conversation replay only, payment and access kept', busy: 'skipped: a claim or receipt is being verified' };
async function testCall(path, data) {
  const r = await fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  if (r.status === 401) { location.reload(); throw new Error('Signed out'); }
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function testLoad() {
  const box = $('testing');
  box.replaceChildren(el('p', { class: 'note' }, 'Loading…'));
  let g;
  try { g = await get('/dashboard/api/testing'); } catch (e) { box.replaceChildren(el('div', { class: 'banner error', role: 'alert' }, 'Could not load the testing tools: ' + e.message)); return; }
  const gates = el('ul', { class: 'gates' }, ...g.gates.map((x) => el('li', { 'data-gate': x.id }, (x.ok ? '✓ ' : '✗ ') + x.text)));
  const out = el('div', { id: 'test-out', role: 'status', 'aria-live': 'polite' });
  const tg = el('input', { id: 'test-tg', inputmode: 'numeric', autocomplete: 'off', placeholder: 'Telegram user ID' });
  const one = el('button', { class: 'btn', type: 'button', 'data-test': 'one' }, 'Preview reset of this account');
  const all = el('button', { class: 'btn ghost', type: 'button', 'data-test': 'all' }, 'Preview reset of all eligible test accounts');
  for (const b of [one, all]) if (!g.available) b.disabled = true;
  const run = async (scope) => {
    const data = scope === 'one' ? { scope, telegramUserId: tg.value.trim() } : { scope };
    out.replaceChildren(el('p', { class: 'note' }, 'Checking…'));
    const p = await testCall('/dashboard/api/testing/preview', data);
    if (p.status !== 200) { out.replaceChildren(el('p', { class: 'banner error' }, 'Not available: ' + (p.body.failed || [p.body.error]).join(', '))); return; }
    const c = p.body.counts;
    const lines = Object.keys(TEST_KIND).filter((k) => c[k]).map((k) => c[k] + ' × ' + TEST_KIND[k]);
    const msg = 'Reset ' + p.body.thisBatch + ' account(s)?' + (p.body.more ? ' (first ' + p.body.thisBatch + ' of ' + p.body.eligible + '; run again for the rest)' : '') + '\n\n' + (lines.join('\n') || 'Nothing to reset.') + '\n\nOnly conversation and registration choices are cleared. Payments, claims, invitations, commissions, merchant SMS and devices are kept. Nothing is sent to customers.';
    if (!p.body.eligible) { out.replaceChildren(el('p', { class: 'note' }, lines.join(' · ') || 'No matching account.')); return; }
    if (!confirm(msg)) { out.replaceChildren(el('p', { class: 'note' }, 'Cancelled. Nothing was changed.')); return; }
    const r = await testCall('/dashboard/api/testing/reset', Object.assign({}, data, { confirm: true, expectEligible: p.body.eligible }));
    if (r.status === 409) { out.replaceChildren(el('p', { class: 'banner warn' }, 'Something changed since the preview (for example a claim started). Nothing was changed. Preview again.')); return; }
    if (r.status !== 200) { out.replaceChildren(el('p', { class: 'banner error' }, 'Not done: ' + (r.body.failed || [r.body.error]).join(', '))); return; }
    const d = r.body.done;
    out.replaceChildren(el('p', { class: 'banner ok', 'data-test-done': '1' }, 'Done: ' + (d.new + d.reselect + d.replay) + ' reset' + (d.busy ? ', ' + d.busy + ' skipped (verification started meanwhile)' : '') + (r.body.more ? '. More remain: preview again.' : '.')));
  };
  one.addEventListener('click', () => { if (/^[0-9]{1,20}$/.test(tg.value.trim())) run('one'); else out.replaceChildren(el('p', { class: 'banner error' }, 'Enter a numeric Telegram user ID.')); });
  all.addEventListener('click', () => run('all'));
  // 034B: full reset of testing activity. Devices, pairing, merchant account links, prices, affiliates and settings stay.
  const wipeOut = el('div', { id: 'wipe-out', role: 'status', 'aria-live': 'polite' });
  const lastAt = el('p', { class: 'note', id: 'wipe-last' }, 'Last full reset: ' + (g.lastResetAt ? when(g.lastResetAt) : 'never'));
  const wipe = el('button', { class: 'btn', type: 'button', 'data-test': 'wipe' }, 'Reset all testing data');
  if (!g.available) wipe.disabled = true;
  wipe.addEventListener('click', async () => {
    wipeOut.replaceChildren(el('p', { class: 'note' }, 'Counting…'));
    const p = await testCall('/dashboard/api/testing/wipe/preview', {});
    if (p.status !== 200) { wipeOut.replaceChildren(el('p', { class: 'banner error' }, 'Not available: ' + (p.body.failed || [p.body.error]).join(', '))); return; }
    const lines = Object.keys(p.body.counts).filter((k) => p.body.counts[k]).map((k) => k.replace(/_/g, ' ') + ': ' + p.body.counts[k]);
    const msg = 'Delete ALL testing activity on this database?\n\n' + (lines.join('\n') || 'Nothing recorded yet.') + '\n\nKept: merchant phone pairing, merchant account links, administrators, prices, affiliates and settings. Merchant SMS received before now will be refused if the phone sends them again. Telegram group members are NOT removed. Nothing is sent to customers.\n\nThis cannot be undone.';
    if (!confirm(msg)) { wipeOut.replaceChildren(el('p', { class: 'note' }, 'Cancelled. Nothing was changed.')); return; }
    const r = await testCall('/dashboard/api/testing/wipe', { confirm: true, phrase: 'RESET' });
    if (r.status !== 200) { wipeOut.replaceChildren(el('p', { class: 'banner error' }, 'Not done: ' + (r.body.failed || [r.body.error || 'error ' + r.status]).join(', '))); return; }
    lastAt.textContent = 'Last full reset: ' + when(r.body.at);
    wipeOut.replaceChildren(el('p', { class: 'banner ok', 'data-wipe-done': '1' }, 'Done. All testing activity was cleared. Open the bot and press /start to begin a new registration; use a new transfer for each payment test.'));
  });
  box.replaceChildren(el('div', { class: 'panel' }, el('h2', {}, 'Reset all testing data'),
    el('p', { class: 'note' }, 'Clears every registration, payment claim, receipt, merchant SMS, credit, invitation, commission, support case and pending notification, so testing starts from an empty journey. The merchant phone stays paired and linked.'),
    lastAt, el('div', { class: 'row' }, wipe), wipeOut),
  el('div', { class: 'panel' }, el('h2', {}, 'Reset test enrollments'),
    el('p', { class: 'note' }, 'Lets you repeat the registration journey with existing test accounts. Paid accounts are only replayed. Accounts with a claim or receipt being verified are skipped.'),
    el('p', {}, g.available ? 'Available on this deployment.' : 'Unavailable: every condition below must be met.'), gates,
    el('div', { class: 'row' }, tg, one), el('div', { class: 'row' }, all), out));
}

async function deskLoad() { deskShell(); deskRender(); if (me.cbeReview) await deskPoll(); }

function show() {
  const want = location.hash.slice(1);
  const page = PAGES.includes(want) && allowed(want) ? want : PAGES.find(allowed) || 'overview';
  for (const p of PAGES) $(p).hidden = p !== page;
  document.querySelector('.filters').hidden = page === 'support' || page === 'desk' || page === 'testing';
  if (page === 'testing') testLoad();
  if (page === 'support') supLoad();
  if (page === 'desk') deskLoad();
  $('title').textContent = TITLES[page]; document.title = TITLES[page] + ' · M_S Trading analytics';
  for (const a of document.querySelectorAll('.nav a')) { if (a.getAttribute('href') === '#' + page) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
}
async function load() {
  $('loading').textContent = 'Loading…'; $('msg').replaceChildren();
  $('csv').href = '/dashboard/api/export.csv?' + params();
  try {
    const [a, o, r] = await Promise.all([get('/dashboard/api/analytics?' + params()), get('/dashboard/api/operations'), get('/dashboard/api/reports')]);
    labels = a.labels;
    if ($('source').options.length === 1) for (const [k, v] of Object.entries(labels)) $('source').append(el('option', { value: k }, v));
    renderOverview(a); renderMarketing(a); renderFunnel(a); renderFinancial(a); renderOperations(o); renderReports(r);
    $('env').hidden = !(a.current.syntheticVerifiedPayments > 0); // only when recorded payments really are test payments; the setting itself is shown under Operations
    $('loading').textContent = 'Updated ' + when(a.generatedAt);
  } catch (e) {
    $('loading').textContent = '';
    const retry = el('button', { class: 'btn ghost', type: 'button' }, 'Try again'); retry.addEventListener('click', load);
    $('msg').replaceChildren(el('div', { class: 'banner error', role: 'alert' }, el('span', {}, 'Could not load the dashboard: ' + e.message + '. Check the filters and try again.'), retry));
  } finally { $('skel').hidden = true; }
}
$('range').addEventListener('change', () => { const c = $('range').value === 'custom'; $('fromL').hidden = !c; $('toL').hidden = !c; });
$('apply').addEventListener('click', load);
addEventListener('hashchange', () => { show(); scrollTo(0, 0); });
// Charts are sized in pixels: redraw on a real width change only (phone URL bars resize the height constantly).
let rw, lastW = innerWidth; addEventListener('resize', () => { clearTimeout(rw); rw = setTimeout(() => { if (Math.abs(innerWidth - lastW) > 40 && me.analytics) { lastW = innerWidth; load(); } }, 300); });
get('/dashboard/api/me').then((m) => { me = m; }, () => { /* older Worker: analytics only */ }).finally(() => {
  for (const a of document.querySelectorAll('.nav a')) a.hidden = !allowed(a.getAttribute('href').slice(1));
  show();
  if (me.analytics) load(); else { $('skel').hidden = true; $('loading').textContent = ''; }
});
})();`;

/** Runs in <head> before first paint so a saved Midnight choice does not flash the Classic colours. */
export const DASHBOARD_THEME_JS = "try{if(localStorage.getItem('ms-dashboard-theme')==='midnight')document.documentElement.dataset.theme='midnight'}catch(e){}";
