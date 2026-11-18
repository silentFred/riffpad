// Real wheel and pinch input against an isolated hub, never the live board.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const home=fs.mkdtempSync(path.join(os.tmpdir(),'riffpad-navigation-')),port=Number(process.env.RIFFPAD_TEST_PORT||7431);
assert(![7420,7443].includes(port));const base=`http://127.0.0.1:${port}`;
const hub=spawn(process.execPath,['bin/riffpad.js','serve'],{cwd:root,env:{...process.env,RIFFPAD_HOME:home,RIFFPAD_PORT:String(port),RIFFPAD_NO_HTTPS:'1'},stdio:'ignore'});
const delay=ms=>new Promise(r=>setTimeout(r,ms));let browser;
try{
 for(let i=0;i<100;i++){assert.equal(hub.exitCode,null);try{if((await fetch(base+'/api/status')).status===401)break}catch{}await delay(50)}
 const token=JSON.parse(fs.readFileSync(path.join(home,'config.json'))).token;
 const obj='v -50 -1 -50\nv 50 -1 -50\nv 0 -1 50\nf 1 2 3\n';
 assert((await fetch(base+'/api/items',{method:'POST',headers:{'content-type':'application/json','x-riffpad-token':token},body:JSON.stringify({kind:'model',format:'obj',data:Buffer.from(obj).toString('base64'),title:'Navigation test'})})).ok);
 browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage']});
 const p=await browser.newPage({viewport:{width:1024,height:768},hasTouch:true}),errors=[];p.on('pageerror',e=>errors.push(String(e)));
 await p.goto(base+'/?t='+encodeURIComponent(token));await p.waitForFunction(()=>riffpad?.stage?.localBox);
 const reset=()=>p.evaluate(()=>{const s=riffpad.stage;s.controls.enableDamping=false;s.setView({position:[0,1,3],target:[0,1,0]});return {position:s.camera.position.toArray(),target:s.controls.target.toArray()}});
 const initial=await reset();assert(initial.position.every((v,i)=>Math.abs(v-[0,1,3][i])<1e-10));assert.deepEqual(initial.target,[0,1,0]);
 await p.locator('#note').fill('Keep this draft');
 await p.mouse.move(600,300);for(let i=0;i<40;i++){await p.mouse.wheel(0,-150);await delay(20)}
 const wheel=await p.evaluate(()=>{const s=riffpad.stage;return{z:s.camera.position.z,t:s.controls.target.z,near:s.camera.near,radius:s.radius}});
 assert(wheel.z<-.5,`Wheel must move beyond old target: ${wheel.z}`);assert(wheel.t<wheel.z);assert(wheel.near<wheel.radius/200);
 await reset();const cdp=await p.context().newCDPSession(p);
 for(let i=0;i<12;i++){
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:470,y:300,id:1},{x:570,y:300,id:2}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:420,y:300,id:1},{x:620,y:300,id:2}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await delay(20);
 }
 const pinch=await p.evaluate(()=>({z:riffpad.stage.camera.position.z,t:riffpad.stage.controls.target.z}));
 assert(pinch.z<-.5,`Pinch must move beyond old target: ${pinch.z}`);
 // A close review pose is exact, then outward zoom and orbit remain stable.
 const close=await p.evaluate(()=>{const s=riffpad.stage;s.setView({position:[0,1,.01],target:[0,1,0]});return{position:s.camera.position.toArray(),target:s.controls.target.toArray(),near:s.camera.near}});
 assert(Math.abs(close.position[2]-.01)<1e-8);assert.deepEqual(close.target,[0,1,0]);assert(close.near<.01);
 await p.mouse.wheel(0,150);await delay(50);assert((await p.evaluate(()=>riffpad.stage.camera.position.z))>.01);
 const beforeOrbit=await p.evaluate(()=>{riffpad.stage.setView({yaw:25});return riffpad.stage.camera.position.toArray()});
 assert(beforeOrbit.every(Number.isFinite));assert.equal(await p.locator('#note').inputValue(),'Keep this draft');
 await p.evaluate(()=>riffpad.stage.fit());assert((await p.evaluate(()=>riffpad.stage.camera.position.distanceTo(riffpad.stage.controls.target)))>100);
 // Pinch zooms toward the surface under the fingers: that point stays under them and gets much closer.
 const probe=(x,y)=>p.evaluate(([x,y])=>{const s=riffpad.stage,r=s.el.getBoundingClientRect(),h=s.hit(x-r.left,y-r.top);return h&&{point:h.point.toArray(),distance:h.distance}},[x,y]);
 const screenOf=pt=>p.evaluate(pt=>{const s=riffpad.stage,v=s.root.worldToLocal(new s.camera.position.constructor(...pt));const r=s.el.getBoundingClientRect(),q=s.toScreen(v.toArray());return [q[0]+r.left,q[1]+r.top]},pt);
 await p.evaluate(()=>riffpad.stage.setView({position:[0,20,30],target:[0,-1,0]}));
 const before=await probe(700,500);assert(before,'the pinch point is on the model');
 for(let i=0;i<6;i++){
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:660,y:500,id:1},{x:740,y:500,id:2}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:630,y:500,id:1},{x:770,y:500,id:2}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await delay(20);
 }
 const [sx,sy]=await screenOf(before.point),after=await probe(700,500);
 assert(Math.hypot(sx-700,sy-500)<40,`Pinch must keep the point under the fingers: ${sx},${sy}`);
 assert(after.distance<before.distance/3,`Pinch must close in on the surface: ${before.distance} -> ${after.distance}`);
 const pivot=await p.evaluate(()=>riffpad.stage.camera.position.distanceTo(riffpad.stage.controls.target));
 assert(pivot<after.distance*2.5,`The orbit pivot must sit near the surface in view: ${pivot} vs ${after.distance}`);
 // Double-tap glides in on the tapped surface and orbits around it.
 await p.evaluate(()=>riffpad.stage.setView({position:[0,20,30],target:[0,-1,0]}));
 const spot=await probe(400,450);
 for(let i=0;i<2;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:400,y:450,id:1}]});await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await delay(60)}
 await delay(600);
 const focus=await p.evaluate(()=>{const s=riffpad.stage;return{target:s.controls.target.toArray(),distance:s.camera.position.distanceTo(s.controls.target)}});
 assert(focus.target.every((v,i)=>Math.abs(v-spot.point[i])<.05),`Double-tap must pivot on the tapped point: ${focus.target}`);
 assert(Math.abs(focus.distance-spot.distance*.4)<spot.distance*.02,`Double-tap must move in: ${focus.distance}`);
 assert.deepEqual(errors,[]);console.log('PASS zoom to fingers, surface pivot, double-tap focus, continuing wheel/pinch dolly, close clipping, explicit camera pose, zoom-out, orbit, fit and draft preservation',JSON.stringify({wheel,pinch}));
}finally{await browser?.close();if(hub.exitCode===null){const done=new Promise(r=>hub.once('exit',r));hub.kill();await done}fs.rmSync(home,{recursive:true,force:true})}
