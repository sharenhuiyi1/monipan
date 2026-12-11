import {applyTick,makeSlot,players,positionsNeed,replaceRules,view} from './book.mjs';
import {getQuotes,supported} from './quotes.mjs';
const ROOT='paper-ledger-v1';
const PERIOD=15000;
const BODY_LIMIT=524288;
const empty=()=>({slots:{},quotes:{},lastRun:null});
const live=s=>s&&['active','exit-only'].includes(s.mode);
const api=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const hash=async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
async function auth(req,secret) {
  const raw=req.headers.get('Authorization')||'';
  if(typeof secret!=='string'||secret.length<32||raw.length>512||!raw.startsWith('Bearer '))return false;
  const [a,b]=await Promise.all([hash(raw.slice(7)),hash(secret)]);
  return a.reduce((n,v,i)=>n|(v^b[i]),0)===0;
}
async function body(req) {
  if(!req.headers.get('content-type')?.startsWith('application/json'))throw Error('需要 JSON');
  const reader=req.body?.getReader();
  if(!reader)throw Error('没有数据');
  const chunks=[];let size=0;
  while(true){
    const x=await reader.read();
    if(x.done)break;
    size+=x.value.byteLength;
    if(size>BODY_LIMIT){await reader.cancel();throw Error('请求过大');}
    chunks.push(x.value);
  }
  const all=new Uint8Array(size);let off=0;
  for(const c of chunks){all.set(c,off);off+=c.length;}
  return JSON.parse(new TextDecoder().decode(all));
}
export class PaperBook {
  constructor(ctx,env){this.ctx=ctx;this.env=env;this.storage=ctx.storage;}
  async fetch(req) {
    const url=new URL(req.url), path=url.pathname;
    if(path==='/health'&&req.method==='GET'){
      const z=await this.storage.get(ROOT)??empty();
      return api({virtualOnly:true,lastRun:z.lastRun,periodMs:PERIOD,
        accounts:players.map(name=>({name,mode:z.slots[name]?.mode??'unmigrated'}))});
    }
    if(path==='/leaderboard'&&req.method==='GET'){
      const z=await this.storage.get(ROOT)??empty();
      return api({lastRun:z.lastRun,players:players.filter(n=>z.slots[n]&&z.slots[n].mode!=='staged').map(name=>{
        const v=view(z.slots[name],z.quotes);
        return {name,id:z.slots[name].boardId,equity:v.equity,unreal:v.unreal,mode:v.mode,initial:v.initial,positions:v.positions.map(p=>({instId:p.instId,dir:p.dir,lots:p.lots}))};
      })});
    }
    const m=path.match(/^\/accounts\/(GPT|DSH)(?:\/(stage|activate|rules|entries))?$/);
    if(!m)return api({error:'没有这个接口'},404);
    const [,name,op]=m;
    const admin=['stage','activate'].includes(op);
    if(!await auth(req,this.env[admin?'ADMIN_TOKEN':name+'_TOKEN']))return api({error:'没有该账户的权限'},401);
    if(req.method==='GET'&&!op){
      const z=await this.storage.get(ROOT)??empty();
      return z.slots[name]?api({name,lastRun:z.lastRun,...view(z.slots[name],z.quotes)}):api({error:'尚未迁移'},404);
    }
    if(req.method!=='PUT'||!op)return api({error:'不支持这个方法'},405);
    try{
      const b=await body(req);
      const data=await this.storage.transaction(async tx=>{
        const z=await tx.get(ROOT)??empty();
        const old=z.slots[name];
        if(op==='stage'){
          if(old&&old.mode!=='staged')throw Error('已迁移的账户不能重新导入');
          if(typeof b.boardId!=='string'||!/^[a-zA-Z0-9_-]{1,60}$/.test(b.boardId))throw Error('缺少原排行榜身份');
          if(players.some(n=>n!==name&&z.slots[n]?.boardId===b.boardId))throw Error('榜单身份重复');
          const staged=makeSlot(b.snapshot);
          const unsupported=positionsNeed(staged).filter(id=>!supported.has(id));
          if(unsupported.length)throw Error('后台缺少这些持仓的可验证报价：'+unsupported.join(', '));
          const fingerprint=Array.from(await hash(JSON.stringify([b.boardId,staged.account])),v=>v.toString(16).padStart(2,'0')).join('');
          z.slots[name]={...staged,fingerprint,boardId:b.boardId};
        }else{
          if(!old)throw Error('尚未迁移');
          if(op==='activate'){
            if(old.mode!=='staged'||b.fingerprint!==old.fingerprint||b.browserLocked!==true)throw Error('核对快照并锁定旧端后再接管');
            old.mode='active';old.entries=true;
          }
          if(op==='rules'){
            if(old.mode!=='active')throw Error('账户未运行');
            replaceRules(old,b);
          }
          if(op==='entries'){
            if(old.mode!=='active'||typeof b.enabled!=='boolean'||b.version!==old.version)throw Error('请刷新后再更改开仓设置');
            old.entries=b.enabled;old.version++;
          }
        }
        await tx.put(ROOT,z);
        if(Object.values(z.slots).some(live)&&await tx.getAlarm()==null)await tx.setAlarm(Date.now()+1000);
        const s=z.slots[name];
        return {fingerprint:admin?s.fingerprint:undefined,entries:s.entries,...view(s,z.quotes)};
      });
      return api(data);
    }catch(e){return api({error:e.message},409);}
  }
  async alarm(){
    const current=await this.storage.get(ROOT)??empty();
    const ids=[...new Set(Object.values(current.slots).filter(live).flatMap(positionsNeed))];
    if(!Object.values(current.slots).some(live))return;
    const q=await getQuotes(ids);
    await this.storage.transaction(async tx=>{
      const z=await tx.get(ROOT)??empty(), now=Date.now();
      z.quotes=q;z.lastRun=new Date(now).toISOString();
      for(const s of Object.values(z.slots))if(live(s))applyTick(s,q,now);
      await tx.put(ROOT,z);
      if(Object.values(z.slots).some(live))await tx.setAlarm(now+PERIOD);
    });
  }
}
export default {
  async fetch(req,env){
    const origin=req.headers.get('Origin');
    if(origin&&origin!==env.WEB_ORIGIN)return api({error:'不允许的网页来源'},403);
    const c=new Headers(origin?{'Access-Control-Allow-Origin':origin,'Vary':'Origin',
      'Access-Control-Allow-Methods':'GET, PUT, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type'}:{});
    if(req.method==='OPTIONS')return new Response(null,{status:204,headers:c});
    const u=new URL(req.url);
    if(!/^\/(?:health|leaderboard|accounts\/(?:GPT|DSH)(?:\/(?:stage|activate|rules|entries))?)$/.test(u.pathname))
      return api({error:'没有这个接口'},404);
    const response=await env.BOOK.get(env.BOOK.idFromName('monipan-virtual-contest')).fetch(req);
    for(const [k,v] of response.headers)c.set(k,v);
    return new Response(response.body,{status:response.status,headers:c});
  }
};
