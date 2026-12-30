import type { UiResource } from "./protocol";

/**
 * docs/26 slice 6 — the page behind review_change: the app's form, inside ChatGPT, Claude or any app that shows MCP
 * Apps views. One self-contained file: no library, no request to anywhere; it only talks to the chat app it sits in
 * (JSON-RPC over postMessage, MCP Apps 2026-01-26). It draws the `form` review.ts made, and Save calls the action's own
 * tool with the person's corrections. All text is set as text, never as HTML: names and notes are the shop's data.
 */
const CSS = `
:root{--bg:#fff;--soft:#F4F7FC;--line:#D5DEEA;--ink:#121C2E;--dim:#5B6882;--brand:#0B3D91;--accent:#1A5FE0;--tint:#E8F0FD;--stop:#C62828;--stop-bg:#FBEAEA;--ok:#17663A;--ok-bg:#E7F5EC}
:root[data-theme=dark]{--bg:#161B24;--soft:#1E2531;--line:#364155;--ink:#EDF2FA;--dim:#A3B0C6;--brand:#8DB6FF;--accent:#2F6FEA;--tint:#22314C;--stop:#FF9A94;--stop-bg:#43201F;--ok:#8FDCAC;--ok-bg:#1B3A28}
*{box-sizing:border-box}html{color-scheme:light}html[data-theme=dark]{color-scheme:dark}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.4 var(--font-sans,"IBM Plex Sans",system-ui,sans-serif);font-variant-numeric:tabular-nums}
#app{padding:14px;max-width:860px}h1{font-size:17px;margin:0;color:var(--brand)}.sub{color:var(--dim);margin:2px 0 12px;font-size:13px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,200px),1fr));gap:10px 12px}.wide{grid-column:1/-1}
.f{display:flex;flex-direction:column;gap:3px;min-width:0}.f>label,.lab{font-size:12.5px;color:var(--dim)}.req::after{content:" *";color:var(--stop)}
input,select,textarea{font:inherit;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:0 9px;height:36px;width:100%;min-width:0}
textarea{height:60px;padding:7px 9px;resize:vertical}input[type=checkbox]{width:18px;height:18px;padding:0;accent-color:var(--accent);flex:none}
:is(input,select,textarea,button,summary):focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.bad{border-color:var(--stop)}.err{color:var(--stop);font-size:12.5px}.was{font-size:12.5px;color:var(--dim)}.new{border-color:var(--accent);background:var(--tint)}
.fixed{min-height:36px;display:flex;align-items:center;font-weight:600;overflow-wrap:anywhere}.check{flex-direction:row;align-items:center;gap:8px;min-height:36px}.check>label{color:var(--ink);font-size:14px;order:1}
.chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.chip{background:var(--tint);border-radius:14px;padding:3px 4px 3px 10px;display:inline-flex;align-items:center;gap:2px}.chips input{flex:1 1 110px;width:auto}
button{font:inherit;font-weight:600;border:1px solid var(--line);background:var(--bg);color:var(--ink);border-radius:8px;height:36px;padding:0 14px;cursor:pointer}button:disabled{opacity:.55;cursor:default}
.go{background:var(--accent);border-color:var(--accent);color:#fff;min-width:120px}.x{border:0;background:none;height:28px;width:28px;padding:0;color:var(--dim);font-size:16px;flex:none}
section{margin-top:14px}section>h2,.row h3{font-size:14px;margin:0 0 6px}.card{border:1px solid var(--line);border-radius:10px;padding:10px;margin-bottom:8px}.top{display:flex;justify-content:space-between;align-items:center}
.scroll{overflow-x:auto;border:1px solid var(--line);border-radius:10px}table{border-collapse:collapse;width:100%}th{text-align:left;font-weight:600;font-size:12.5px;color:var(--dim);background:var(--soft);padding:7px 8px;white-space:nowrap}td{padding:6px 8px;border-top:1px solid var(--line);vertical-align:top}
td input,td select{min-width:92px}td .fixed{min-width:130px}td.num input{text-align:right}.sum{display:flex;justify-content:flex-end;gap:10px;padding:8px 2px 0;font-weight:600}.sum span{font-weight:400;color:var(--dim)}
.note{border-radius:8px;padding:9px 11px;margin:0 0 12px}.note.stop{background:var(--stop-bg);color:var(--stop)}.note.ok{background:var(--ok-bg);color:var(--ok)}.note ul{margin:4px 0 0;padding-left:18px}
details{margin-top:12px}summary{cursor:pointer;color:var(--accent);font-weight:600;padding:4px 0}:root[data-theme=dark] summary{color:var(--brand)}details .grid{margin-top:8px}
.foot{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:16px;align-items:center}.foot .say{flex:1;color:var(--dim);font-size:13px;min-width:140px}.hits{border:1px solid var(--line);border-radius:8px;margin-top:4px;overflow:hidden}.hits button{display:block;width:100%;height:auto;text-align:left;border:0;border-radius:0;padding:8px 10px;font-weight:400}.hits button+button{border-top:1px solid var(--line)}
@media(max-width:560px){table,tbody,tr,td{display:block}thead{display:none}tr{border-top:1px solid var(--line);padding:8px}tr:first-child{border-top:0}td{border:0;padding:4px 0}td::before{content:attr(data-l);display:block;font-size:12.5px;color:var(--dim)}td.num input{text-align:left}.foot button{flex:1}}
`;

// plain JavaScript, kept to what every web view runs; no template literals inside, as this file is one
const JS = String.raw`
(function(){
"use strict";
var app=document.getElementById("app"),form=null,state="wait",busy=false,seq=0,waiting={},ready=false,said="",oldBridge=window.openai;
function h(tag,attrs){var e=document.createElement(tag),i;for(var k in attrs||{}){var v=attrs[k];if(v==null||v===false)continue;if(k.slice(0,2)==="on")e.addEventListener(k.slice(2),v);else if(k==="text")e.textContent=v;else if(k==="value")e.value=v;else if(k==="checked")e.checked=v;else e.setAttribute(k,v===true?"":v)}for(i=2;i<arguments.length;i++){var c=arguments[i];if(Array.isArray(c))c.forEach(function(x){if(x)e.appendChild(x)});else if(c)e.appendChild(typeof c==="string"?document.createTextNode(c):c)}return e}
function fill(el,list){el.replaceChildren.apply(el,list.filter(Boolean))}
// ---- the chat app (MCP Apps over postMessage)
function post(m){window.parent.postMessage(m,"*")}
function ask(method,params,ms){return new Promise(function(ok,no){var id=++seq,t=setTimeout(function(){delete waiting[id];no({timeout:true,message:"No answer from the chat app."})},ms||30000);waiting[id]={ok:ok,no:no,t:t};post({jsonrpc:"2.0",id:id,method:method,params:params})})}
function tell(method,params){post({jsonrpc:"2.0",method:method,params:params||{}})}
window.addEventListener("message",function(ev){
  if(ev.source!==window.parent)return;var m=ev.data;if(!m||m.jsonrpc!=="2.0")return;
  if(m.id!=null&&!m.method){var w=waiting[m.id];if(!w)return;delete waiting[m.id];clearTimeout(w.t);if(m.error)w.no(m.error);else w.ok(m.result);return}
  if(m.method==="ui/notifications/tool-result")got(m.params);
  else if(m.method==="ui/notifications/tool-cancelled"&&!form){app.textContent="Stopped. Nothing was saved."}
  else if(m.method==="ui/notifications/host-context-changed")look(m.params);
  else if(m.method==="ui/resource-teardown"||m.method==="ping")post({jsonrpc:"2.0",id:m.id,result:{}});
});
function look(c){if(c&&c.theme)document.documentElement.dataset.theme=c.theme;var f=c&&c.styles&&c.styles.variables&&c.styles.variables["--font-sans"];if(f)document.documentElement.style.setProperty("--font-sans",f)}
function size(){if(ready)tell("ui/notifications/size-changed",{width:Math.ceil(document.documentElement.clientWidth),height:Math.ceil(app.getBoundingClientRect().height)})}
if(window.ResizeObserver)new ResizeObserver(size).observe(app);
ask("ui/initialize",{appInfo:{name:"billing-review-form",version:"1.0.0"},appCapabilities:{},protocolVersion:"2026-01-26"}).then(function(r){look(r&&r.hostContext);ready=true;tell("ui/notifications/initialized");size()},function(){});
// ChatGPT's own bridge, for a version that hands the result over this way
function fromBridge(){oldBridge=window.openai;if(!oldBridge)return;look({theme:oldBridge.theme});if(oldBridge.toolOutput&&!form)got({structuredContent:oldBridge.toolOutput})}
window.addEventListener("openai:set_globals",fromBridge);fromBridge();
function textOf(r){return((r&&r.content)||[]).map(function(c){return c.text||""}).join("\n")}
function got(r){
  var f=r&&r.structuredContent&&r.structuredContent.form;
  if(!f){if(!form)app.replaceChildren(h("div",{"class":"note stop",text:(textOf(r)||"The form could not be made.").slice(0,600)}));return}
  if(form&&form.review_id===f.review_id)return;
  form=f;state="edit";said="";
  var kept=oldBridge&&oldBridge.widgetState;if(kept&&kept.saved===f.review_id){state="done";done=kept.done||{}}
  else if(Date.now()-f.issued>36e5)state="old";
  draw();
}
var done={};
// ---- the form's values: corrections are laid over the input as the assistant gave it
function dig(o,p){return p.split(".").reduce(function(x,k){return x==null?undefined:x[k]},o)}
function put(o,p,v){var ks=p.split("."),i;for(i=0;i<ks.length-1;i++){if(o[ks[i]]==null||typeof o[ks[i]]!=="object")o[ks[i]]={};o=o[ks[i]]}o[ks[ks.length-1]]=v}
function clone(x){return x===undefined?undefined:JSON.parse(JSON.stringify(x))}
function out(nodes,base,problems){
  var o=clone(base)||{};
  nodes.forEach(function(n){
    if(n.t==="list"){
      var src=dig(base,n.p)||[],keep=n.rows.filter(function(r){return!r.gone}).map(function(r){return out(r,r.at==null?{}:src[r.at],problems)});
      n.bad="";
      if(n.req&&!keep.length){n.bad="Add at least one";problems.push(n)}
      if(keep.length||src.length)put(o,n.p,keep);return;
    }
    n.bad="";
    var v=n.now===undefined?n.v:n.now,none=v===""||v==null||(Array.isArray(v)&&!v.length);
    if(n.req&&none&&n.t!=="bool"&&!(n.t==="contact"&&n.text&&n.now===undefined)&&!(n.t==="fixed"&&n.text)){n.bad="Needed";problems.push(n)}
    if((n.t==="number"||n.t==="money")&&!none&&!isFinite(Number(v))){n.bad="A number, please";problems.push(n)}
    if(n.now===undefined)return;
    if(n.t==="number"||n.t==="money")v=none?null:(typeof dig(base,n.p)==="string"?String(v):Number(v));
    else if(n.t==="select"&&none)v=null;
    put(o,n.p,v);
  });
  return o;
}
function prep(nodes){nodes.forEach(function(n){if(n.t!=="list")return;n.rows.forEach(function(r,i){r.at=i;prep(r)});if(n.blank)n.empty=JSON.stringify(n.blank)})}
function money(x){return form.currency+Number(x).toLocaleString(undefined,{minimumFractionDigits:form.decimals,maximumFractionDigits:form.decimals})}
function val(n){return n.now===undefined?n.v:n.now}
var uid=0;
function control(n){
  var id="f"+(++uid),bad=n.bad||(n.now===undefined&&n.err),cls=(bad?"bad ":"")+(n.was!=null&&n.t!=="fixed"?"new":""),v=val(n),el;
  function set(x){n.now=x;if(n.bad){n.bad=""}total()}
  var a={id:id,"class":cls,"aria-invalid":bad?"true":null,"aria-describedby":bad?id+"e":null,disabled:busy};
  if(n.t==="fixed")el=h("div",{"class":"fixed",text:n.text==null||n.text===""?String(v==null?"":v)||"Not given":n.text});
  else if(n.t==="bool"){a.type="checkbox";a.checked=v===true||v==="true";a.onchange=function(e){set(e.target.checked)};el=h("input",a)}
  else if(n.t==="select"){a.onchange=function(e){var o=n.o[e.target.selectedIndex-(blank?1:0)];set(o?o.v:"")};var hit=n.o.some(function(o){return String(o.v)===String(v)}),blank=!n.req||!hit;
    el=h("select",a,[blank?h("option",{value:"",text:n.req?"Choose…":"—"}):null].concat(n.o.map(function(o){return h("option",{value:String(o.v),text:o.l})})));el.value=hit?String(v):""}
  else if(n.t==="long"){a.oninput=function(e){set(e.target.value)};a.value=v;el=h("textarea",a)}
  else if(n.t==="chips")el=chips(n,id,set);
  else if(n.t==="contact")el=contact(n,id);
  else{a.type=n.t==="date"?"date":n.t==="datetime"?"datetime-local":"text";if(n.t==="number"||n.t==="money"){a.inputmode="decimal";a.autocomplete="off"}a.value=v==null?"":v;a.oninput=function(e){set(e.target.value)};el=h("input",a)}
  return{id:id,el:el,bad:bad};
}
function unit(n){return n.t==="money"&&form.currency?" ("+form.currency+")":""}
function extra(n,c){return[n.hint?h("div",{"class":"was",text:n.hint}):null,n.was!=null?h("div",{"class":"was",text:"Now: "+(n.t==="money"&&n.was!=="—"?money(n.was):n.was)}):null,c.bad?h("div",{"class":"err",id:c.id+"e",text:c.bad}):null]}
function field(n){var c=control(n),lab=h("label",{"for":c.id,"class":n.req&&n.t!=="fixed"?"req":"",text:n.label+unit(n)});if(n.t==="bool")return h("div",{"class":"f"},h("div",{"class":"f check"},c.el,lab),extra(n,c));return h("div",{"class":"f"+(n.t==="long"||n.t==="chips"?" wide":"")},lab,c.el,extra(n,c))}
function chips(n,id,set){
  var list=(val(n)||[]).slice(),box=h("div",{"class":"chips"}),inp=h("input",{id:id,placeholder:"Add…",disabled:busy,onkeydown:function(e){if(e.key==="Enter"){e.preventDefault();add()}},onblur:function(){add()}});
  function add(){var x=inp.value.trim();if(!x)return;inp.value="";if(list.indexOf(x)<0){list.push(x);set(list.slice());show()}}
  function show(){box.replaceChildren.apply(box,list.map(function(x,i){return h("span",{"class":"chip"},x,h("button",{"class":"x",type:"button","aria-label":"Remove "+x,text:"×",onclick:function(){list.splice(i,1);set(list.slice());show()}}))}).concat([inp]))}
  show();return box;
}
function contact(n,id){
  var name=h("div",{"class":"fixed",text:n.text||"Not chosen"}),hits=h("div"),inp=h("input",{id:id,placeholder:"Name or mobile",hidden:true}),t,turn=0,
  btn=h("button",{type:"button",text:"Change",disabled:busy,onclick:function(){inp.hidden=!inp.hidden;hits.replaceChildren();if(!inp.hidden)inp.focus()}});
  inp.addEventListener("input",function(){clearTimeout(t);var q=inp.value.trim();if(q.length<2)return;t=setTimeout(function(){var me=++turn;
    call("search",{query:q,types:n.find}).then(function(r){if(me!==turn)return;var j={};try{j=JSON.parse(textOf(r))}catch(e){}
      var list=(j.results||[]).slice(0,8);hits.className="hits";hits.replaceChildren.apply(hits,list.length?list.map(function(x){return h("button",{type:"button",text:x.title+(x.text?" · "+x.text:""),onclick:function(){n.now=Number(x.id.split(":")[1]);n.text=x.title;n.bad="";draw()}})}):[h("div",{"class":"note",text:"Nobody found"})])},
      function(){hits.replaceChildren(h("div",{"class":"err",text:"Search isn't available here. Tell the assistant who it is."}))})},300)});
  return h("div",{},h("div",{"class":"top"},name,btn),inp,hits);
}
function tableOf(n,live){
  var heads=[],seen={};live.forEach(function(r){r.forEach(function(x){if(!x.more&&!seen[x.p]){seen[x.p]=1;heads.push(x)}})});
  return h("div",{"class":"scroll"},h("table",{},h("thead",{},h("tr",{},heads.map(function(x){return h("th",{text:x.label+unit(x)})}),h("th",{}))),
    h("tbody",{},live.map(function(r){return h("tr",{},heads.map(function(hd){var x=r.filter(function(y){return y.p===hd.p})[0];if(!x)return h("td",{"data-l":hd.label},"—");
      var c=control(x);if(c.el.setAttribute&&x.t!=="fixed")c.el.setAttribute("aria-label",x.label);return h("td",{"data-l":x.label,"class":x.t==="money"||x.t==="number"?"num":""},c.el,extra(x,c))}),
      h("td",{},gone(n,r)))}))));
}
function gone(n,r){return h("button",{"class":"x",type:"button",title:"Leave this out","aria-label":"Leave this row out",text:"×",disabled:busy,onclick:function(){r.gone=true;draw()}})}
var sums=[];
function listOf(n){
  var live=n.rows.filter(function(r){return!r.gone}),bad=n.bad||n.err,sum=n.sum?h("div",{"class":"sum"}):null;
  if(sum)sums.push(function(){var t=0;live.forEach(function(r){var g=function(k){var x=r.filter(function(y){return y.p===k})[0];return x?Number(val(x))||0:0};t+=n.sum==="amount"?g("amount"):(g("quantity")||g("qty"))*g("unitPrice")});sum.replaceChildren(h("span",{text:n.sum==="amount"?"Total":"Total before discount and any tax on top"}),document.createTextNode(money(t)));sum.hidden=!live.length});
  return h("section",{},h("h2",{text:n.label+(live.length>1?" ("+live.length+")":"")}),bad?h("div",{"class":"err",text:bad}):null,
    !live.length?null:n.layout==="table"?tableOf(n,live):live.map(function(r,i){return h("div",{"class":"card row"},h("div",{"class":"top"},h("h3",{text:live.length>1?String(i+1):""}),live.length>1?gone(n,r):null),body(r))}),sum,
    n.blank?h("button",{type:"button",text:"+ Add "+n.label.toLowerCase().replace(/^(payments|charges|items|rows)$/,function(x){return x.slice(0,-1)}),disabled:busy,onclick:function(){var r=JSON.parse(n.empty);n.rows.push(r);draw()}}):null);
}
function body(nodes){
  var main=nodes.filter(function(n){return n.t!=="list"&&!n.more}),more=nodes.filter(function(n){return n.more}),lists=nodes.filter(function(n){return n.t==="list"});
  var d=more.length?h("details",{open:nodes.open?true:null,ontoggle:function(e){nodes.open=e.target.open}},h("summary",{text:"More details"}),h("div",{"class":"grid"},more.map(field))):null;
  return h("div",{},h("div",{"class":"grid"},main.map(field)),lists.map(listOf),d);
}
function total(){sums.forEach(function(f){f()})}
function draw(){
  if(!form)return;sums=[];if(!form.set){prep(form.nodes);form.set=true}
  var y=window.scrollY;
  if(state==="done"||state==="cancel"){
    fill(app,[h("h1",{text:form.title}),h("div",{"class":"note "+(state==="done"?"ok":""),role:"status",style:"margin-top:10px",text:state==="done"?"Saved"+(done.no?" — "+done.no:"")+".":"Not saved. Nothing was changed."}),
      done.url?h("div",{"class":"foot"},h("button",{type:"button",text:"Open in the app",onclick:function(){ask("ui/open-link",{url:done.url}).catch(function(){if(oldBridge&&oldBridge.openExternal)oldBridge.openExternal({href:done.url})})}})):null]);size();return}
  var closed=state==="old";
  fill(app,[h("h1",{text:form.title}),h("p",{"class":"sub",text:"Check it, correct anything, then save. Nothing is saved yet."}),
    form.problems.length?h("div",{"class":"note stop"},h("b",{text:"To fix first"}),h("ul",{},form.problems.map(function(p){return h("li",{text:p})}))):null,
    body(form.nodes),
    said?h("div",{"class":"note stop",role:"alert",style:"margin:14px 0 0",text:said}):null,
    h("div",{"class":"foot"},h("div",{"class":"say",role:"status",text:closed?"This form is too old to save. Ask for it again.":busy?"Saving…":""}),
      closed?null:h("button",{type:"button",text:"Cancel",disabled:busy,onclick:cancel}),
      again?h("button",{type:"button",text:"Make it a second time",disabled:busy,onclick:function(){save(true)}}):null,
      closed?null:h("button",{type:"button","class":"go",text:form.button,disabled:busy,onclick:function(){save(false)}}))]);
  total();window.scrollTo(0,y);size();
}
var again=false;
function call(name,args){if(!ready&&oldBridge&&oldBridge.callTool)return oldBridge.callTool(name,args);return ask("tools/call",{name:name,arguments:args},120000)}
function context(t){return ask("ui/update-model-context",{content:[{type:"text",text:t}]}).catch(function(){})}
function cancel(){state="cancel";done={};draw();context("The user pressed Cancel on the form \""+form.title+"\" (review_id "+form.review_id+"). Nothing was saved. Don't make this change.")}
function save(twice){
  if(busy)return;said="";again=false;var bad=[],input=out(form.nodes,form.input,bad);
  if(bad.length){if(form.nodes.some(function(n){return n.more&&n.bad}))form.nodes.open=true;said="Fill in what is marked in red.";draw();var e=app.querySelector("[aria-invalid]");if(e)e.focus();return}
  busy=true;draw();
  input.confirmed=true;input.review_id=form.review_id;if(twice)input.repeat=true;
  call(form.tool,input).then(function(r){
    busy=false;var t=textOf(r),j=null;try{j=JSON.parse(t)}catch(e){}
    if(r&&r.isError||!j||!j.done){
      if(/already saved/.test(t)){done={};state="done";draw();return}
      again=/already succeeded/.test(t);
      said=again?"The same change was already made a few minutes ago. Save it a second time only if you really want two.":(j&&j.error?j.error:t||"It could not be saved.").replace(/^Not saved — fix these and ask again: /,"Not saved. ").slice(0,500);
      var fe=(j&&j.field_errors)||{};mark(form.nodes,"",fe);draw();return}
    done={no:j.docNo||j.jobNo||(j.jobNos&&j.jobNos.join(", "))||j.rentNo||(j.saved!=null?j.saved+" prices":j.rows!=null&&typeof j.rows!=="object"?j.rows+" prices":"")||"",url:/^https:\/\//.test(j.url||"")?j.url:""};
    state="done";if(oldBridge&&oldBridge.setWidgetState)try{oldBridge.setWidgetState({saved:form.review_id,done:done})}catch(e){}
    draw();context("The user checked the form \""+form.title+"\" and pressed "+form.button+". "+form.tool+" is DONE (review_id "+form.review_id+"); don't call it again. Result: "+t.slice(0,1500));
  },function(e){busy=false;said=e&&e.timeout?"No answer yet. Don't save again: look in the app first whether it was made.":"The chat app didn't let the form save"+(e&&e.message?" ("+String(e.message).slice(0,140)+")":"")+". Nothing was changed. You can say yes in the chat instead.";
    if(!(e&&e.timeout)){context("The form's button could not call "+form.tool+". If the user now says yes in the chat, call it with confirmed: true and exactly this input: "+JSON.stringify(input).slice(0,20000))}draw()});
}
function mark(nodes,at,fe){nodes.forEach(function(n){if(n.t==="list"){if(fe[at+n.p])n.bad=[].concat(fe[at+n.p]).join(", ");n.rows.filter(function(r){return!r.gone}).forEach(function(r,i){mark(r,at+n.p+"."+i+".",fe)})}else if(fe[at+n.p]||fe[n.p])n.bad=[].concat(fe[at+n.p]||fe[n.p]).join(", ")})}
})();
`;

const HTML = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Check before saving</title><style>${CSS}</style></head><body><main id="app">Filling in the form…</main><script>${JS}</script></body></html>`;

/** Chat apps keep the page by its address, so the address changes whenever the page does. */
function version(text: string) { let h = 5381; for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0; return h.toString(36); }
export const REVIEW_URI = `ui://billing/review-${version(HTML)}.html`;
export const reviewResource = (): UiResource => ({ uri: REVIEW_URI, name: "Check before saving", description: "A change as a filled-in form the user can correct and save.", html: HTML });
