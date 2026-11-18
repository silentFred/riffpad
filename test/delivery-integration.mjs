// Isolated integration check. Never uses the user's live board.
// node test/delivery-integration.mjs (optional RIFFPAD_TEST_PORT, default 7431)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
const exec = promisify(execFile), root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'riffpad-delivery-'));
const port = Number(process.env.RIFFPAD_TEST_PORT || 7431);
assert(![7420,7443].includes(port), 'Test must not use live ports');
const env = {...process.env, RIFFPAD_HOME:home, RIFFPAD_PORT:String(port), RIFFPAD_NO_HTTPS:'1'};
const fake=path.join(home,'fake-codex');
fs.writeFileSync(fake,`#!${process.execPath}
const fs=require('node:fs');const args=process.argv.slice(2);
fs.appendFileSync(process.env.RIFFPAD_HOME+'/queue.jsonl',JSON.stringify(args)+'\\n');
console.log('Queued message aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa for thread '+args[2]+'.');
`,{mode:0o700});
env.RIFFPAD_CODEX_BIN=fake;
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
 const item=(await api('POST','/api/items',{kind:'blank',title:'Delivery study'})).body.item;
 const other=(await api('POST','/api/items',{kind:'blank',title:'Other chat'})).body.item;
 const thread='11111111-1111-4111-8111-111111111111';
 const route=`/api/items/${item.id}/agent`;
 assert.equal((await api('PUT',route,{threadId:thread},false)).status,401);
 assert.equal((await api('PUT',route,{threadId:'bad'})).status,400);
 const connect=await exec(process.execPath,['bin/riffpad.js','call','riffpad_agent_connection',JSON.stringify({item_id:item.id,action:'connect',thread_id:thread})],{cwd:root,env});assert(connect.stdout.includes(thread));
 assert.equal((await api('PUT',route,{threadId:'22222222-2222-4222-8222-222222222222'})).status,409);
 const received=[];ws=new WebSocket(`ws://127.0.0.1:${port}/ws`,{headers:{'x-riffpad-token':token}});ws.on('message',b=>received.push(JSON.parse(b)));await new Promise(r=>ws.once('open',r));
 const untouched=(await api('POST','/api/feedback',{itemId:other.id,note:'Other session'})).body.feedback;
 const note='Keep $(touch /tmp/should-never-run) and `echo literal` as literal note text';
 const fb=(await api('POST','/api/feedback',{itemId:item.id,note,camera:{position:[1,2,3]},strokes:[{points:[[0,1]]}]})).body.feedback;
 const receipt=async()=> (await api('GET',route)).body.feedback.find(f=>f.id===fb.id);
 for(let i=0;i<100&&(await receipt()).delivery?.status!=='queued';i++)await delay(50);
 assert.equal((await receipt()).delivery.status,'queued');assert.equal((await receipt()).consumed,false);
 const args=JSON.parse(fs.readFileSync(path.join(home,'queue.jsonl'),'utf8').trim().split('\n')[0]);
 assert.deepEqual(args.slice(0,4),['queue','--thread',thread,'--message']);assert(args[4].includes(note));assert(args[4].includes(fb.id));
 assert(received.some(m=>m.type==='items'&&m.items.some(i=>i.feedback?.some(f=>f.delivery?.status==='queued'))));
 assert.equal((await api('POST',`/api/feedback/${fb.id}/retry`,{})).status,409);
 await stop();await start();assert.equal((await receipt()).delivery.status,'queued');await delay(100);assert.equal(fs.readFileSync(path.join(home,'queue.jsonl'),'utf8').trim().split('\n').length,1);
 const read=await exec(process.execPath,['bin/riffpad.js','call','riffpad_read_feedback',JSON.stringify({feedback_id:fb.id})],{cwd:root,env});assert(read.stdout.includes(note));assert.equal((await receipt()).delivery.status,'read');
 const again=await exec(process.execPath,['bin/riffpad.js','call','riffpad_read_feedback',JSON.stringify({feedback_id:fb.id})],{cwd:root,env});assert(again.stdout.includes('already read'));
 assert.equal((await api('GET',`/api/items/${other.id}/agent`)).body.feedback[0].consumed,false);
 assert.equal((await api('GET',`/api/feedback/${untouched.id}`,null,false)).status,401);
 await api('DELETE',route);const detached=(await api('POST','/api/feedback',{itemId:item.id,note:'Saved, disconnected'})).body.feedback;assert(!detached.delivery);
 console.log('PASS delivery integration: authenticated MCP connect/exact read, executable argument safety, WS receipts, restart/no duplicates, isolated sessions, disconnect');
}finally{await stop();fs.rmSync(home,{recursive:true,force:true})}
