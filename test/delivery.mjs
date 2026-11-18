// Durable handoff tests: fake transport only, no live board or Codex messages.
import assert from 'node:assert/strict';
import { createAgentDelivery, feedbackPrompt, queueCodex } from '../src/agent-delivery.js';
const thread='11111111-1111-4111-8111-111111111111';
const other='22222222-2222-4222-8222-222222222222';
const state={items:[{id:'a',title:'Study'},{id:'b',title:'Other study'}],feedback:[]};
let clock=1000, saved=0, calls=[], mode='ok', finish;
const delivery=createAgentDelivery({state,save:()=>saved++,publish:()=>{},clock:()=>clock,retryDelay:10,deliver:async c=>{
 calls.push(c);
 if(mode==='fail')throw Error('Temporary failure');
 if(mode==='uncertain')throw Object.assign(Error('Check queue'),{uncertain:true});
 if(mode==='hold')await new Promise(r=>finish=r);
 return{submissionId:'submitted'};
}});
const add=(id,item=state.items[0])=>{const f={id,itemId:item.id,note:'Move the tree',consumed:false};state.feedback.push(f);delivery.received(f,item);return f;};
try {
 assert.throws(()=>delivery.bind(state.items[0],'--thread'));delivery.bind(state.items[0],thread);
 assert.throws(()=>delivery.bind(state.items[0],other));
 const a=add('first'), unrelated=add('unrelated',state.items[1]);
 await delivery.pump();assert.equal(a.delivery.status,'queued');assert.equal(a.consumed,false);assert.equal(unrelated.delivery,undefined);assert.equal(calls.length,1);
 await delivery.pump();assert.equal(calls.length,1,'Queued sends cannot duplicate');assert.throws(()=>delivery.retry(a,state.items[0]));
 a.consumed=true;delivery.read(a);assert.equal(a.delivery.status,'read');
 mode='fail';const b=add('retry');await delivery.pump();assert.equal(b.delivery.status,'retrying');assert.equal(b.delivery.attempts,1);
 await delivery.pump();assert.equal(b.delivery.attempts,1,'Backoff enforced');clock+=10;mode='ok';await delivery.pump();assert.equal(b.delivery.status,'queued');assert.equal(b.delivery.attempts,2);
 mode='uncertain';const c=add('uncertain');await delivery.pump();assert.equal(c.delivery.status,'needs_attention');clock+=10000;await delivery.pump();assert.equal(c.delivery.attempts,1,'Uncertain delivery never auto-retries');
 mode='ok';delivery.retry(c,state.items[0]);await delivery.pump();assert.equal(c.delivery.status,'queued');
 const d=add('paused');delivery.disconnect(state.items[0]);await delivery.pump();assert.equal(d.delivery.status,'paused');
 delivery.bind(state.items[0],other);await delivery.pump();assert.equal(d.delivery.status,'queued');assert.equal(d.delivery.threadId,other);assert.equal(b.delivery.threadId,thread,'Existing accepted messages never rerouted');
 mode='hold';const e=add('race');const pumping=delivery.pump();assert.equal(e.delivery.status,'sending');e.consumed=true;delivery.read(e);finish();await pumping;assert.equal(e.delivery.status,'read','Foreground reads win over transport completion');
 const f=add('maxretry');mode='fail';for(let i=0;i<5;i++){clock+=100000;await delivery.pump();}assert.equal(f.delivery.status,'needs_attention');assert.equal(f.delivery.attempts,5);
 assert(saved>0);assert(feedbackPrompt(a,state.items[0]).includes('bin/riffpad.js'));assert(!feedbackPrompt(a,state.items[0]).includes('test/call'));
 // Restart resumes known pending work but requires attention for interrupted sends.
 const pending=add('restart');pending.delivery.status='sending';delivery.stop();let recoverySaved=false;
 const recovered=createAgentDelivery({state,save:()=>recoverySaved=true,publish:()=>{},deliver:async()=>{throw Error('Must not resend')}});
 assert(recoverySaved);assert.equal(pending.delivery.status,'needs_attention');await recovered.pump();recovered.stop();
 await assert.rejects(queueCodex({threadId:thread,prompt:'x'},{PATH:'/nonexistent',RIFFPAD_CODEX_BIN:'/nonexistent/codex'}),/unavailable/);
 console.log('PASS delivery: item routes, durable receipts, unread until fetch, retry/backoff, disconnect/reconnect, race, bounded failures, crash recovery, packaged fallback');
} finally {delivery.stop();}
