// Isolated integration check. Never uses the user's live board.
// node test/activity.mjs (optional RIFFPAD_TEST_PORT, default 7431)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
const exec = promisify(execFile), root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-activity-'));
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420,7443].includes(port), 'Test must not use live ports');
const env = {...process.env, RIFFPAD_HOME:home, RIFFPAD_PORT:String(port), RIFFPAD_NO_HTTPS:'1'};
let hub, ws;
const delay = ms=>new Promise(r=>setTimeout(r,ms));
async function start() {
 hub=spawn(process.execPath,['bin/riffpad.js','serve'],{cwd:root,env,stdio:'ignore'});
 for(let i=0;i<100;i++){if(hub.exitCode!==null)throw Error('Scratch hub failed to start');try{const r=await fetch(`http://127.0.0.1:${port}/api/status`);if(r.status===401)return;}catch{}await delay(50)}throw Error('Hub startup timed out');
}
async function stop(){ws?.close();if(!hub||hub.exitCode!==null)return;const done=new Promise(r=>hub.once('exit',r));hub.kill();await done;}
let token;
const api=async(method,route,data,authenticated=true)=>{const res=await fetch(`http://127.0.0.1:${port}${route}`,{method,headers:{'content-type':'application/json',...(authenticated?{'x-riffpad-token':token}:{})},...(data?{body:JSON.stringify(data)}:{})});return{status:res.status,body:await res.json()}};
try{
 await start(); token=JSON.parse(fs.readFileSync(path.join(home,'config.json'))).token;
 const item=await api('POST','/api/items',{kind:'blank',title:'Scratch',width:800,height:600});assert.equal(item.status,200);const id=item.body.item.id;
 const received=[];ws=new WebSocket(`ws://127.0.0.1:${port}/ws`,{headers:{'x-riffpad-token':token}});ws.on('message',b=>received.push(JSON.parse(b)));await new Promise(r=>ws.once('open',r));await delay(100);
 assert(received.some(m=>m.type==='activity'&&m.entries.length===0));
 const denied=await api('POST','/api/activity',{message:'No'},false);assert.equal(denied.status,401);
 for(const bad of [{message:''},{message:'a'.repeat(6001)},{message:'x',status:'unknown'},{message:'x',agent:[]},{message:'x',updateId:1}])assert.equal((await api('POST','/api/activity',bad)).status,400);
 assert.equal((await api('POST','/api/activity',{message:'x',itemId:'missing'})).status,404);
 const args={message:'Checking materials',agent:'Design',status:'working',item_id:id,update_id:'materials'};
 await exec(process.execPath,['test/call.mjs','riffpad_agent_update',JSON.stringify(args)],{cwd:root,env});await delay(100);
 const first=(await api('GET','/api/activity')).body.entries[0];assert.equal(first.message,args.message);assert(received.some(m=>m.type==='activity'&&m.entries.some(e=>e.id===first.id)));
 await exec(process.execPath,['test/call.mjs','riffpad_agent_update',JSON.stringify({...args,message:'Materials checked',status:'done'})],{cwd:root,env});
 const entries=(await api('GET','/api/activity')).body.entries;assert.equal(entries.length,1);assert.equal(entries[0].id,first.id);assert.equal(entries[0].status,'done');
 assert.equal((await api('POST','/api/activity',{message:'Wrong scope',agent:'Design',updateId:'materials'})).status,409);
 assert.equal((await api('POST','/api/activity',{message:'Second agent',agent:'Build',updateId:'materials'})).status,201);
 assert.equal((await api('GET','/api/items')).body.items.length,1);assert.equal(received.filter(m=>m.type==='focus').length,0);
 assert.equal(JSON.parse(fs.readFileSync(path.join(home,'state.json'))).feedback.length,0);
 await stop();await start();assert.equal((await api('GET','/api/activity')).body.entries.length,2);
 for(let i=0;i<205;i++)await api('POST','/api/activity',{message:`Progress ${i}`});assert.equal((await api('GET','/api/activity')).body.entries.length,200);
 console.log('PASS activity: MCP, WebSocket delivery, authentication, validation, scoped upsert, restart persistence, retention, unchanged board/feedback');
}finally{await stop();fs.rmSync(home,{recursive:true,force:true})}
