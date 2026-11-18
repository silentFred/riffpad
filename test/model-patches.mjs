// Integration test: isolated board + real WebGL, never the live hub.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),home=fs.mkdtempSync(path.join(os.tmpdir(),'riffpad-patches-')),port=Number(process.env.RIFFPAD_TEST_PORT||7431);
assert(![7420,7443].includes(port));const base=`http://127.0.0.1:${port}`,env={...process.env,RIFFPAD_HOME:home,RIFFPAD_PORT:String(port),RIFFPAD_NO_HTTPS:'1'};
let hub,browser,token;const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function start(){hub=spawn(process.execPath,['bin/riffpad.js','serve'],{cwd:root,env,stdio:'ignore'});for(let i=0;i<100;i++){assert.equal(hub.exitCode,null);try{if((await fetch(base+'/api/status')).status===401)break}catch{}await delay(50)}token=JSON.parse(fs.readFileSync(path.join(home,'config.json'))).token}
async function stop(){if(hub?.exitCode===null){const done=new Promise(r=>hub.once('exit',r));hub.kill();await done}}
async function api(method,url,body,auth=true){const r=await fetch(base+url,{method,headers:{'content-type':'application/json',...(auth?{'x-riffpad-token':token}:{})},body:body?JSON.stringify(body):undefined});return{status:r.status,...await r.json()}}
function glb(ids=['a','b'],x=0,external=false){
 const bytes=Buffer.from(new Float32Array([-1,-1,0,1,-1,0,0,1,0]).buffer);
 const j={asset:{version:'2.0'},scene:0,scenes:[{nodes:ids.map((_,i)=>i)}],nodes:ids.map((id,i)=>({name:'Duplicate display name',extras:{riffpadNodeId:id},mesh:0,translation:[x+i*3,0,0]})),meshes:[{primitives:[{attributes:{POSITION:0},material:0}]}],materials:[{doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[.8,.2,.1,1],metallicFactor:0,roughnessFactor:.8}}],buffers:[{byteLength:bytes.length,...(external?{uri:'outside.bin'}:{})}],bufferViews:[{buffer:0,byteOffset:0,byteLength:bytes.length}],accessors:[{bufferView:0,componentType:5126,count:3,type:'VEC3',min:[-1,-1,0],max:[1,1,0]}]};
 let json=Buffer.from(JSON.stringify(j));json=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]);const out=Buffer.alloc(28+json.length+bytes.length);out.writeUInt32LE(0x46546c67,0);out.writeUInt32LE(2,4);out.writeUInt32LE(out.length,8);out.writeUInt32LE(json.length,12);out.writeUInt32LE(0x4e4f534a,16);json.copy(out,20);out.writeUInt32LE(bytes.length,20+json.length);out.writeUInt32LE(0x004e4942,24+json.length);bytes.copy(out,28+json.length);return out.toString('base64');
}
try{
 await start();const created=await api('POST','/api/items',{kind:'model',format:'glb',data:glb(),upAxis:'z'});assert.equal(created.status,200);const id=created.item.id,route=`/api/items/${id}/model-patches`;
 const index=await api('GET',`/api/items/${id}/model-nodes`);assert.equal(index.total,2);assert.equal(index.revision,0);
 assert.equal((await api('POST',route,{expectedRevision:0,removeNodeIds:['a']},false)).status,401);
 for(const bad of [{expectedRevision:1,removeNodeIds:['a']},{expectedRevision:0,removeNodeIds:['missing']},{expectedRevision:0,data:glb(['b'])},{expectedRevision:0,data:glb(['a','a']),removeNodeIds:['a']},{expectedRevision:0,data:glb(['c'],0,true)},{expectedRevision:0}])assert((await api('POST',route,bad)).status>=400);
 browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage']});const p=await browser.newPage({viewport:{width:1024,height:768}}),errors=[];let baseRequests=0;p.on('pageerror',e=>errors.push(String(e)));p.on('request',r=>{if(new URL(r.url()).pathname===created.item.src)baseRequests++});
 await p.goto(base+'/?t='+encodeURIComponent(token));await p.waitForFunction(()=>riffpad?.stage?.localBox);
 const before=await p.evaluate(()=>{const s=riffpad.stage;window.originalStage=s;s.controls.enableDamping=false;s.setView({position:[0,-3,2],target:[0,0,0]});s.draft.pins.push({position:[0,0,0],label:'keep',color:'#ff0000'});return{camera:s.camera.position.toArray(),target:s.controls.target.toArray()}});await p.locator('#note').fill('Keep my unsent note');
 assert.equal((await api('POST',route,{expectedRevision:0,data:glb(['a'],2),removeNodeIds:['a'],title:'Version 2'})).revision,1);
 await p.waitForFunction(()=>riffpad.stage.modelRevision===1);
 const after=await p.evaluate(async()=>{const s=riffpad.stage;let a;s.model.traverse(n=>{if(n.userData.riffpadNodeId==='a')a=n});const xy=s.toScreen([2,0,0]);return{same:s===originalStage,camera:s.camera.position.toArray(),target:s.controls.target.toArray(),pins:s.draft.pins.length,nodeX:a.position.x,hit:!!s.hit(xy[0],xy[1]),meshes:s.meshes.length,revision:(await s.export()).view.modelRevision}});
 assert(after.same);assert.deepEqual(after.camera,before.camera);assert.deepEqual(after.target,before.target);assert.equal(after.pins,1);assert.equal(after.nodeX,2);assert(after.hit);assert.equal(after.meshes,2);assert.equal(after.revision,1);assert.equal(await p.locator('#note').inputValue(),'Keep my unsent note');assert.equal(baseRequests,1);
 // Two quick updates must serialize, and removal-only updates leave no ghost raycast mesh.
 assert.equal((await api('POST',route,{expectedRevision:1,data:glb(['c'],4)})).revision,2);
 assert.equal((await api('POST',route,{expectedRevision:2,removeNodeIds:['b']})).revision,3);
 await p.waitForFunction(()=>riffpad.stage.modelRevision===3);assert.equal(await p.evaluate(()=>riffpad.stage.meshes.length),2);assert.equal(baseRequests,1);
 assert.equal((await api('POST',route,{expectedRevision:1,removeNodeIds:['a']})).status,409);
 await p.reload();await p.waitForFunction(()=>riffpad?.stage?.modelRevision===3);assert.equal(await p.locator('#note').inputValue(),'Keep my unsent note');
 await stop();await start();const restored=await api('GET',`/api/items/${id}/model-nodes`);assert.equal(restored.revision,3);assert.deepEqual(restored.nodes.map(n=>n.id).sort(),['a','c']);
 // Exercise the public MCP bridge on the scratch hub too.
 const call=spawn(process.execPath,['test/call.mjs','riffpad_get_model_nodes',JSON.stringify({item_id:id,query:'a'})],{cwd:root,env});let out='';call.stdout.on('data',d=>out+=d);assert.equal(await new Promise(r=>call.on('close',r)),0);assert(out.includes('"revision": 3'));
 assert.deepEqual(errors,[]);console.log('PASS authenticated incremental GLB add/replace/remove; stale revisions and invalid assets rejected; camera, draft, z-up coordinates, BVH picking, no base re-download, reconnect and restart replay.');
}finally{await browser?.close();await stop();fs.rmSync(home,{recursive:true,force:true})}
