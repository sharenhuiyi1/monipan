import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccount,openPosition} from '../worker/engine.mjs';
import {applyTick,makeSlot,replaceRules,view} from '../worker/book.mjs';
import worker,{PaperBook} from '../worker/index.mjs';
import {parseTencent} from '../worker/quotes.mjs';
const now=Date.now(), quote=(price,ts=now)=>({ETH:{price,ts}});
const account=()=>{const a=createAccount();assert(openPosition(a,'ETH',1,10,1450,{leverage:2,sl:1440,tp:1480}).ok);return a;};
const active=(a=account())=>({...makeSlot(a),mode:'active'});
const rule=(id='r1')=>({id,instId:'ETH',when:'above',level:1460,expiresAt:now+60000,action:'open',dir:1,lots:1,leverage:2,sl:1450,tp:1485});
test('old account cash, position, and fill carry over; tampered cash fails',()=>{
 const a=account();const s=makeSlot(a);assert.deepEqual(s.account.positions,a.positions);
 assert.equal(s.account.cash,a.cash);assert.throws(()=>makeSlot({...a,cash:a.cash+1}),/对不上/);
});
test('staged account never executes; active stop, take profit and stale quote',()=>{
 const stage=makeSlot(account());
 applyTick(stage,quote(1430),now);assert.equal(stage.account.positions.length,1);
 for(const [price,kind] of [[1439,'sl'],[1485,'tp']]){
  const s=active();applyTick(s,quote(price,now-46000),now);assert.equal(s.account.positions.length,1);
  assert.equal(view(s,quote(price,now-46000),now).equity,null);
  applyTick(s,quote(price),now);assert.equal(s.account.positions.length,0);assert.equal(s.events[0].type,kind);
 }
});
test('threshold fills only once; optimistic amendments; entries paused but risk still runs',()=>{
 const s=active();replaceRules(s,{version:0,rules:[rule()]},now);
 assert.throws(()=>replaceRules(s,{version:0,rules:[]},now),/版本/);
 s.entries=false;applyTick(s,quote(1463),now);assert.equal(s.account.positions.length,1);
 s.entries=true;applyTick(s,quote(1463,now+1000),now+1000);
 assert.equal(s.account.positions.length,2);
 applyTick(s,quote(1463,now+1000),now+1001);assert.equal(s.account.positions.length,2);
 assert.throws(()=>replaceRules(s,{version:s.version,rules:[rule()]},now),/重用/);
 s.entries=false;applyTick(s,quote(1430,now+2000),now+2000);assert.equal(s.account.positions.length,0);
});
test('expiry, over-risk, and milestone after last realized position',()=>{
 const s=active(createAccount());replaceRules(s,{version:0,rules:[{...rule(),lots:100000}]},now);
 applyTick(s,quote(1463),now);assert.equal(s.events[0].type,'rejected');
 const a=active(createAccount());replaceRules(a,{version:0,rules:[rule()]},now);
 applyTick(a,{},now+61000);assert.equal(a.events[0].type,'expired');
 const big=active(createAccount());big.account.cash=1000000;applyTick(big,{},now);
 assert.equal(big.mode,'finished');assert.equal(big.events[0].equity,1000000);
});
test('gold parses Shanghai provider date and refuses malformed timestamp',()=>{
 const body='v_hf_GC="3673.31,-1.94,3674.20,3674.80,3712.60,3662.30,13:58:59,3745.80,3704.90,0,1,1,2026-12-11,s";';
 assert.deepEqual(parseTencent(body).GC,{price:3673.31,ts:Date.parse('2026-12-11T05:58:59Z'),source:'Tencent'});
 assert.equal(parseTencent(body.replace('13:58:59','n/a')).GC,undefined);
});
test('API: isolate keys, require migration lock, alarm executes with no page, persist across instance restart',async()=>{
 const storage={rows:new Map(),alarm:null,async get(k){return structuredClone(this.rows.get(k));},async put(k,v){this.rows.set(k,structuredClone(v));},
   async getAlarm(){return this.alarm},async setAlarm(t){this.alarm=t},async transaction(fn){return fn(this)}};
 const env={ADMIN_TOKEN:'a'.repeat(40),GPT_TOKEN:'g'.repeat(40),DSH_TOKEN:'d'.repeat(40),WEB_ORIGIN:'https://sharenhuiyi1.github.io'};
 let book=new PaperBook({storage},env);env.BOOK={get:()=>book,idFromName:x=>x};
 const request=(path,key,data,origin=env.WEB_ORIGIN)=>worker.fetch(new Request('https://sim.example'+path,{method:data===undefined?'GET':'PUT',
   headers:{Origin:origin,Authorization:'Bearer '+key,'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)}),env);
 assert.equal((await request('/health','',undefined,'https://third.example')).status,403);
 assert.equal((await request('/accounts/GPT/stage',env.GPT_TOKEN,{snapshot:account(),boardId:"gpt-old-id"})).status,401);
 const g=await request('/accounts/GPT/stage',env.ADMIN_TOKEN,{snapshot:account(),boardId:"gpt-old-id"});
 assert.equal(g.status,200);const fingerprint=(await g.json()).fingerprint;assert.equal(storage.alarm,null);
 assert.equal((await request('/accounts/GPT',env.DSH_TOKEN)).status,401);
 assert.equal((await request('/accounts/GPT/activate',env.ADMIN_TOKEN,{fingerprint,browserLocked:false})).status,409);
 assert.equal((await request('/accounts/GPT/activate',env.ADMIN_TOKEN,{fingerprint,browserLocked:true})).status,200);
 assert(storage.alarm!==null);
 const keep=globalThis.fetch;
 globalThis.fetch=async()=>Response.json({code:'0',data:[{instId:'ETH-USDT',last:'1435',ts:Date.now()}]});
 try { await book.alarm(); } finally { globalThis.fetch=keep; }
 book=new PaperBook({storage},env);
 const state=await (await request('/accounts/GPT',env.GPT_TOKEN)).json();
 const board=await (await request('/leaderboard','')).json();
 assert.equal(board.players[0].id,'gpt-old-id');assert.equal(board.players[0].positions.length,0);
 assert.equal(state.positions.length,0);assert.equal(state.closed.length,1);assert.equal(state.events[0].type,'sl');
 assert.equal((await request('/accounts/GPT/stage',env.ADMIN_TOKEN,{snapshot:account(),boardId:"gpt-old-id"})).status,409);
 assert.equal((await request('/accounts/DSH',env.DSH_TOKEN)).status,404);
});
