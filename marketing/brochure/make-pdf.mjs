// node make-pdf.mjs -> out/Quikpair-ERP-Brochure-ML.pdf + one PNG per page (for WhatsApp)
// Borrows playwright-core and qrcode from ~/Clinic; needs Google Chrome.
import { createRequire } from 'node:module'; import path from 'node:path'; import os from 'node:os'; import fs from 'node:fs'; import { fileURLToPath } from 'node:url';
const R=path.dirname(fileURLToPath(import.meta.url)), C=os.homedir()+'/Clinic';
const { chromium }=createRequire(C+'/marketing/solo-doctor-ad/')('playwright-core');
const QR=createRequire(C+'/Clinic-Frontend/')('qrcode');
const qr=await QR.toString('https://wa.me/919446088633',{type:'svg',margin:0,color:{dark:'#07265c'}});
// white Q mark: the geometry of docs/mockups/logo.html
const pt=d=>{const r=d*Math.PI/180;return [235+150*Math.cos(r),226+150*Math.sin(r)]},[x0,y0]=pt(-84.3),[x1,y1]=pt(-389.3);
const mark=`<svg viewBox="30 20 430 470" fill="none" stroke="#fff" stroke-linecap="round"><path d="M352 372 L410 438" stroke-width="76"/><path d="M${x0} ${y0} A150 150 0 1 0 ${x1} ${y1}" stroke-width="80"/></svg>`;
const b=await chromium.launch({channel:'chrome',headless:true}); const p=await b.newPage({viewport:{width:794,height:1123},deviceScaleFactor:2});
await p.goto('file://'+R+'/src/brochure.html');
await p.evaluate(([q,m])=>{document.querySelector('.qr').innerHTML=q;document.querySelector('#mark').outerHTML=m},[qr,mark]);
// keep words like "PC-യിൽ" on one line
await p.evaluate(()=>{const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT),n=[];while(w.nextNode())if(/\S-\S/.test(w.currentNode.data))n.push(w.currentNode);for(const t of n){const f=document.createDocumentFragment();for(const x of t.data.split(/(\S+-\S+)/)){if(/\S-\S/.test(x)){const e=document.createElement('span');e.className='nb';e.textContent=x;f.append(e)}else f.append(x)}t.replaceWith(f)}});
await p.evaluate(()=>document.fonts.ready); await p.waitForTimeout(500);
console.log(await p.evaluate(()=>[...document.querySelectorAll('.page')].map(e=>e.scrollHeight+'/'+e.clientHeight+' foot '+(e.querySelector('.who')? e.querySelector('.foot').offsetTop-e.querySelector('.who').offsetTop-e.querySelector('.who').offsetHeight:''))));
fs.mkdirSync(R+'/out',{recursive:true});
await p.pdf({path:R+'/out/Quikpair-ERP-Brochure-ML.pdf',preferCSSPageSize:true,printBackground:true});
const s=await p.$$('.page'); for(let i=0;i<s.length;i++){await p.evaluate(i=>document.querySelectorAll('.page').forEach((e,j)=>e.style.display=i===j?'':'none'),i);await p.screenshot({path:`${R}/out/page-${i+1}.png`});}
await b.close();
