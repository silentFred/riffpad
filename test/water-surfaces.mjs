// Integration test: isolated board + real WebGL, never the live hub.
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),home=fs.mkdtempSync(path.join(os.tmpdir(),'riffpad-water-')),port=Number(process.env.RIFFPAD_TEST_PORT||7431);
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
 await start();const created=await api('POST','/api/items',{kind:'model',format:'glb',data:glb(),upAxis:'y'});assert.equal(created.status,200);
 browser=await chromium.launch({headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage']});const p=await browser.newPage({viewport:{width:800,height:600}}),errors=[];p.on('pageerror',e=>errors.push(String(e)));p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
 await p.goto(base+'/?t='+encodeURIComponent(token));await p.waitForFunction(()=>window.riffpad?.stage?.localBox);
 assert.equal(await p.evaluate(()=>riffpad.stage.animatedSurfaces.length),0);
 await p.evaluate(async()=>{
  const THREE=await import('three'),{GLTFExporter}=await import('three/addons/exporters/GLTFExporter.js'),{GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const src=new THREE.Scene(),water=new THREE.MeshPhysicalMaterial({transmission:.98,ior:1.333,thickness:.16,roughness:.055,side:THREE.DoubleSide});water.userData.riffpadSurface={version:1,type:'water'};
  const w=new THREE.Mesh(new THREE.PlaneGeometry(6,4).rotateX(-Math.PI/2),water);w.position.y=1;w.name='Fixture water';src.add(w);
  const cv=document.createElement('canvas');cv.width=cv.height=16;const c=cv.getContext('2d');c.fillStyle='#999';c.fillRect(0,0,16,16);c.fillStyle='#fff';c.fillRect(6,0,3,16);const map=new THREE.CanvasTexture(cv);
  const bed=new THREE.MeshStandardMaterial({color:'#35403b',map});bed.userData.riffpadSurface={version:1,type:'water-bed'};const floor=new THREE.Mesh(new THREE.BoxGeometry(6,.1,4),bed);floor.name='Fixture bed';src.add(floor);
  const unknown=new THREE.MeshStandardMaterial();unknown.userData.riffpadSurface={version:99,type:'water'};const block=new THREE.Mesh(new THREE.BoxGeometry(.4,1,.4),unknown);block.position.set(2,1.5,0);src.add(block);
  const bytes=await new GLTFExporter().parseAsync(src,{binary:true});const obj=(await new GLTFLoader().parseAsync(bytes,'')).scene;window.fixture=obj;
  const s=riffpad.stage;s.model.add(obj);s.refreshModelBounds();s.controls.enableDamping=false;s.setView({position:[3,5,6],target:[0,.5,0]});obj.traverse(n=>{if(n.material?.userData?.riffpadSurface?.version===1){if(n.material.userData.riffpadSurface.type==='water')window.fixtureWater=n;else window.fixtureBed=n;}});
 });
 await p.waitForFunction(()=>fixtureWater.material._surfaceReflection.surfaceReflectionReady.value===1);
 const state=await p.evaluate(()=>({animated:riffpad.stage.animatedSurfaces.length,reflections:riffpad.stage.waterReflections.size,linear:fixtureBed.material.map.colorSpace===''}));assert.deepEqual(state,{animated:2,reflections:1,linear:true});
 const t0=await p.evaluate(()=>riffpad.stage.surfaceClock.value);await delay(500);assert(await p.evaluate(()=>riffpad.stage.surfaceClock.value)>t0+.2);
 const offscreen=await p.evaluate(()=>{const s=riffpad.stage;s.setView({position:[30,5,6],target:[30,.5,0]});const before=s.renderer.info.render.frame;s.waterReflections.get(fixtureWater).update(s.surfaceClock.value+1);return before===s.renderer.info.render.frame});assert(offscreen);
 await p.evaluate(()=>riffpad.stage.setView({position:[3,5,6],target:[0,.5,0]}));
 await p.evaluate(()=>{fixture.visible=false;riffpad.stage.dirty()});await delay(100);const stopped=await p.evaluate(()=>riffpad.stage.surfaceClock.value);await delay(300);assert.equal(await p.evaluate(()=>riffpad.stage.surfaceClock.value),stopped);
 await p.evaluate(()=>{fixture.removeFromParent();riffpad.stage.refreshModelBounds();riffpad.stage.dirty()});assert.equal(await p.evaluate(()=>riffpad.stage.waterReflections.size),0);assert.equal(await p.evaluate(()=>fixtureWater.material._surfaceReflection.surfaceReflectionReady.value),0);assert.equal(await p.evaluate(()=>riffpad.stage.animatedSurfaces.length),0);
 assert.deepEqual(errors,[]);console.log('PASS portable water material metadata, shader compilation, planar reflection, animation, invisible-parent pause and removed-mesh reflection disposal; untagged and unknown-version surfaces stay static.');
}finally{await browser?.close();await stop();fs.rmSync(home,{recursive:true,force:true})}
