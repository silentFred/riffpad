// Isolated UI regression check. PLAYWRIGHT_MODULE can point at an installed package.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-panel-'));
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420,7443].includes(port), 'Never use a live board');
const env = { ...process.env, RIFFPAD_HOME:home, RIFFPAD_PORT:String(port), RIFFPAD_NO_HTTPS:'1' };
const fake = path.join(home,'fake-codex');
fs.writeFileSync(fake, `#!${process.execPath}
const fs=require('node:fs');
if(fs.existsSync(process.env.RIFFPAD_HOME+'/fail'))process.exit(1);
console.log('Queued message aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa for thread '+process.argv[4]+'.');
`, {mode:0o700});
env.RIFFPAD_CODEX_BIN=fake;
const hub = spawn(process.execPath, ['bin/riffpad.js','serve'], { cwd:root, env, stdio:'ignore' });
const delay = ms => new Promise(r => setTimeout(r,ms));
let browser, token;
const base = `http://127.0.0.1:${port}`;
async function api(method,route,data) {
 const r=await fetch(base+route,{method,headers:{'content-type':'application/json','x-riffpad-token':token},...(data?{body:JSON.stringify(data)}:{})});
 assert(r.ok,`${method} ${route}: ${r.status}`);return r.json();
}
try {
 for(let i=0;i<100;i++){assert.equal(hub.exitCode,null,'Scratch hub startup failed');try{const r=await fetch(base+'/api/status');if(r.status===401)break;}catch{}await delay(50)}
 token=JSON.parse(fs.readFileSync(path.join(home,'config.json'))).token;
 const request='Please review the curved garden wall and mark any changes to the stone finish.';
 const a=(await api('POST','/api/items',{kind:'blank',title:'Courtyard study',message:request})).item;
 const b=(await api('POST','/api/items',{kind:'blank',title:'Another room',message:'Review its cabinets',focus:false})).item;
 browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage']});
 const p=await browser.newPage({viewport:{width:1366,height:938}}),errors=[];
 p.on('pageerror',e=>errors.push(String(e)));
 await p.goto(base+'/?t='+encodeURIComponent(token));await p.waitForFunction(()=>window.riffpad?.stage);
 // The first snapshot of each stage is slow on CI: software rendering has to set up the canvas
 // readback (2D) and compile shaders (3D), about 20 s on one core against 0.1 s afterwards.
 // So allow the longest wait the hub accepts, and name the command in a failure (run.mjs drops stack lines).
 const control=async cmd=>{const r=await api('POST','/api/control',{timeoutMs:60000,...cmd});assert(r.ok,`control ${cmd.action}: ${r.error}`);return r;};
 await control({action:'open',itemId:a.id,snapshot:false});
 // A snapshot shows the stage colour around the page, as on screen (an unfilled JPEG is black there).
 const edge=await p.evaluate(async url=>{
  const i=new Image();i.src=url;await i.decode();
  const c=document.createElement('canvas');c.width=i.width;c.height=i.height;const x=c.getContext('2d',{willReadFrequently:true});
  x.drawImage(i,0,0);const got=[...x.getImageData(2,2,1,1).data];
  x.fillStyle=getComputedStyle(document.querySelector('#stage')).backgroundColor;x.fillRect(0,0,1,1);
  return {got,want:[...x.getImageData(0,0,1,1).data]};
 },'data:image/jpeg;base64,'+fs.readFileSync((await control({action:'snapshot'})).imagePath).toString('base64'));
 assert(edge.got.every((v,k)=>Math.abs(v-edge.want[k])<=8),`snapshot corner is ${edge.got}, the stage colour is ${edge.want}`);
 assert.equal(await p.locator('#callout').count(),0);
 assert(await p.locator('#activity-panel').isHidden());assert(await p.locator('#activity-count').isVisible());
 await p.locator('#note').fill('Keep this unsent note');
 // Keep a real draft and non-default camera through every progress/panel update.
 await p.evaluate(()=>{const s=riffpad.stage;s.draft.pins.push({x:.3,y:.4,label:'Keep this pin'});s.hooks.changed();s.setView({zoom:1.5,center:[.4,.4]});});
 const snapshotBefore=(await control({action:'snapshot'})).state;
 await api('POST','/api/activity',{agent:'Design',message:'Checking the wall finish',itemId:a.id,status:'working',updateId:'finish'});
 await p.waitForFunction(()=>document.querySelector('#activity-preview').textContent==='Working');
 await p.locator('#activity-toggle').click();
 assert.equal(await p.locator('#msg-text').textContent(),request);assert(await p.locator('#activity-count').isHidden());
 assert.equal(await p.evaluate(()=>document.activeElement.id),'activity-close');
 await api('POST','/api/activity',{agent:'Other',message:'Unrelated update',itemId:b.id,status:'error'});
 await delay(150);assert.equal(await p.locator('#activity-preview').textContent(),'Working');
 assert(!(await p.locator('#activity-list').textContent()).includes('Unrelated'));
 await api('POST','/api/activity',{agent:'Design',message:'Finish ready',itemId:a.id,status:'waiting',updateId:'finish'});
 await p.waitForFunction(()=>document.querySelector('#activity-preview').textContent==='Ready for review');
 assert.equal(await p.locator('#activity-list li').count(),1);
 await p.keyboard.press('Escape');assert(await p.locator('#activity-panel').isHidden());
 assert.equal(await p.evaluate(()=>document.activeElement.id),'activity-toggle');
 await p.locator('#note').focus();
 await api('POST','/api/activity',{agent:'Design',message:'Board-wide update',status:'done'});
 await p.waitForFunction(()=>!document.querySelector('#activity-count').hidden);
 assert(await p.locator('#activity-panel').isHidden());assert.equal(await p.evaluate(()=>document.activeElement.id),'note');
 const snapshotAfter=(await control({action:'snapshot'})).state;
 assert.deepEqual(snapshotAfter.draft,snapshotBefore.draft);assert.deepEqual(snapshotAfter.view,snapshotBefore.view);assert.equal(snapshotAfter.item.id,a.id);
 // Remote legacy callout control opens/closes the merged panel.
 await control({action:'ui',callout:true,snapshot:false});assert(await p.locator('#activity-panel').isVisible());
 for(let i=0;i<16;i++)await api('POST','/api/activity',{agent:'Design',message:`Progress step ${i}: checking geometry, finish and alignment for the current study.`,itemId:a.id,status:'working'});
 await p.waitForFunction(()=>document.querySelectorAll('#activity-list li').length===18);
 const pinned=await p.locator('#agent-request').boundingBox();
 await p.locator('#activity-list').evaluate(el=>el.scrollTop=0);await delay(100);
 await api('POST','/api/activity',{agent:'Design',message:'New update while reading earlier history',itemId:a.id});
 await p.waitForFunction(()=>document.querySelectorAll('#activity-list li').length===19);
 assert.equal(await p.locator('#activity-list').evaluate(el=>el.scrollTop),0);
 assert.deepEqual(await p.locator('#agent-request').boundingBox(),pinned);assert(await p.locator('#activity-count').isVisible());
 await p.locator('#activity-list').evaluate(el=>el.scrollTop=el.scrollHeight);await p.waitForFunction(()=>document.querySelector('#activity-count').hidden);
 await api('POST',`/api/items/${a.id}/marks`,{message:'<img src=x onerror=alert(1)>\nChanged request',focus:false});
 await p.waitForFunction(()=>document.querySelector('#msg-text').textContent.includes('<img'));
 assert.equal(await p.locator('#msg-text img').count(),0);
 // Request updates never reopen a closed panel; unread state survives reload.
 await control({action:'ui',callout:false,snapshot:false});
 await api('POST',`/api/items/${a.id}/marks`,{message:request+' Please check the proportions too.',focus:false});
 await p.waitForFunction(()=>!document.querySelector('#activity-count').hidden);assert(await p.locator('#activity-panel').isHidden());
 await p.reload();await p.waitForFunction(()=>window.riffpad?.stage);
 await control({action:'open',itemId:a.id,snapshot:false});assert(await p.locator('#activity-count').isVisible());
 await control({action:'ui',callout:true,snapshot:false});
 const output=process.env.RIFFPAD_SCREENSHOTS;if(output)fs.mkdirSync(output,{recursive:true});
 for(const [name,width,height,dark] of [['ipad',1366,938,false],['portrait',820,1180,false],['phone',390,844,false],['landscape',844,390,true]]){
  await p.setViewportSize({width,height});await p.emulateMedia({colorScheme:dark?'dark':'light'});
  await control({action:'ui',sidebar:false,callout:true,snapshot:false});await delay(150);
  const box=await p.locator('#activity-panel').boundingBox(),dock=await p.locator('#dock').boundingBox();
  assert(box.x>=0&&box.x+box.width<=width+.1);assert(box.y+box.height<=dock.y+1,`${name}: panel covers composer`);
  assert((await p.locator('#activity-close').boundingBox()).height>=44);
  if(output)await p.screenshot({path:path.join(output,`${name}.png`)});
 }
 // A small synthetic mesh exercises the real WebGL stage without personal assets.
 const obj='v -1 0 0\nv 1 0 0\nv 0 2 0\nv 0 0 1\nf 1 2 3\nf 1 4 2\nf 2 4 3\nf 3 4 1\n';
 const model=(await api('POST','/api/items',{kind:'model',format:'obj',data:Buffer.from(obj).toString('base64'),title:'3D study',message:'Review this shape.'})).item;
 await p.setViewportSize({width:1366,height:938});
 await p.waitForFunction(()=>window.riffpad?.stage?.meshes?.length);
 await control({action:'view',position:[4,3,5],target:[0,.8,0],snapshot:false});
 await p.locator('#note').fill('Keep the 3D camera');const before=(await control({action:'snapshot'})).state;
 await control({action:'ui',callout:false,snapshot:false});
 await api('POST','/api/activity',{itemId:model.id,message:'3D finish ready',status:'done'});
 await p.waitForFunction(()=>document.querySelector('#activity-preview').textContent==='Done');
 const after=(await control({action:'snapshot'})).state;
 assert.deepEqual(after.view.camera,before.view.camera);assert.deepEqual(after.draft,before.draft);assert(after.calloutCollapsed);assert(!after.agentPanel.open);
 // Real Send -> fake queue -> exact read receipts, without changing camera/focus.
 const thread='11111111-1111-4111-8111-111111111111';
 await api('PUT',`/api/items/${model.id}/agent`,{threadId:thread});
 await p.waitForFunction(()=>document.querySelector('#agent-delivery-label').textContent==='Automatic delivery connected');
 await p.locator('#send').click();
 await p.waitForFunction(()=>document.querySelector('#activity-preview').textContent==='Queued in Codex');
 const queued=(await control({action:'snapshot'})).state;
 assert.equal(queued.agentPanel.receipt.status,'queued');assert.equal(queued.agentPanel.pending,1);assert(!queued.agentPanel.open);
 assert.deepEqual(queued.view.camera,before.view.camera);assert.equal(await p.locator('#note').inputValue(),'');
 await p.locator('#note').fill('Draft for the next round');await p.locator('#note').focus();
 await api('GET',`/api/feedback/${queued.agentPanel.receipt.id}`);
 await p.waitForFunction(()=>document.querySelector('#agent-delivery-label').textContent==='Read by agent');
 assert.equal(await p.locator('#note').inputValue(),'Draft for the next round');assert.equal(await p.evaluate(()=>document.activeElement.id),'note');
 fs.writeFileSync(path.join(home,'fail'),'1');
 await p.locator('#send').click();await p.waitForFunction(()=>document.querySelector('#activity-preview').textContent==='Delivery needs attention');
 await control({action:'ui',callout:true,snapshot:false});assert(await p.locator('#agent-delivery-retry').isVisible());
 fs.unlinkSync(path.join(home,'fail'));await p.locator('#agent-delivery-retry').click();
 await p.waitForFunction(()=>document.querySelector('#activity-preview').textContent==='Queued in Codex');assert(await p.locator('#agent-delivery-retry').isHidden());
 for(const [name,width,height] of [['delivery-ipad',1366,938],['delivery-phone',390,844],['delivery-landscape',844,390]]) {
  await p.setViewportSize({width,height});await delay(100);
  const box=await p.locator('#activity-panel').boundingBox(),dock=await p.locator('#dock').boundingBox();
  assert(box.y+box.height<=dock.y+1,`${name}: receipt covers composer`);
  if(output)await p.screenshot({path:path.join(output,`${name}.png`)});
 }
 assert.deepEqual(errors,[]);
 console.log('PASS Agent panel: scoped progress, pinned request, unread persistence, silent updates, keyboard/remote control, safe text, responsive light/dark layouts, 2D/3D camera and drafts, Send/queued/read/error/retry receipts');
} finally {
 await browser?.close();
 if(hub.exitCode===null){const done=new Promise(r=>hub.once('exit',r));hub.kill();await done;}
 fs.rmSync(home,{recursive:true,force:true});
}
