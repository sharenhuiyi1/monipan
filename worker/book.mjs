import {CONFIG,byId,fillPrice,closePosition,openPosition,markToMarket,totals,notional} from './engine.mjs';
import {fresh,supported} from './quotes.mjs';
export const players=['GPT','DSH'];
const num=(v,min,max)=>Number.isFinite(v)&&v>=min&&v<=max;
const int=(v,min,max)=>Number.isSafeInteger(v)&&num(v,min,max);
const idOK=v=>typeof v==='string'&&/^P[1-9]\d{0,10}$/.test(v);
const posOK=p=>p&&idOK(p.id)&&byId(p.instId)&&[-1,1].includes(p.dir)&&int(p.lots,1,1e9)&&
  num(p.entry,1e-8,1e9)&&num(p.margin,0,1e12)&&num(p.leverage,1,1e4)&&num(p.openFee,0,1e9)&&
  int(p.openedAt,0,Date.now()+60000)&&[p.sl,p.tp].every(x=>x==null||num(x,1e-8,1e9));
const eq=(a,b)=>Math.abs(a-b)<1e-5;
export function imported(snapshot){
  if(!snapshot || !Array.isArray(snapshot.positions)||!Array.isArray(snapshot.closed)) throw Error('缺少持仓或成交记录');
  const a=snapshot;
  if(a.initial!==CONFIG.initialCash || !num(a.cash,-1e10,1e12)||!num(a.fees,0,1e11)||!int(a.seq,1,1e10)||
    a.positions.length>100 || a.closed.length>200 || !a.positions.every(posOK) ||
    !a.closed.every(t=>posOK(t)&&num(t.exit,1e-8,1e9)&&int(t.closedAt,t.openedAt,Date.now()+60000)&&num(t.netPnl,-1e12,1e12)))
    throw Error('原账户格式或金额未通过检查');
  const ids=[...a.positions,...a.closed].map(p=>p.id);
  if(new Set(ids).size!==ids.length || ids.some(id=>+id.slice(1)>=a.seq)) throw Error('订单 ID 不连续');
  if(a.closed.length<200){
    const expected=a.initial+a.closed.reduce((s,t)=>s+t.netPnl,0)-a.positions.reduce((s,p)=>s+p.margin+p.openFee,0);
    if(!eq(expected,a.cash)) throw Error('现金、保证金与已实现盈亏对不上');
  }
  return structuredClone({cash:a.cash,initial:a.initial,fees:a.fees,seq:a.seq,positions:a.positions,
    closed:a.closed,equityHistory:[]});
}
function pricesFor(quotes,now){
  return Object.fromEntries(Object.entries(quotes).filter(([,q])=>fresh(q,now)).map(([k,q])=>[k,q.price]));
}
export function positionsNeed(slot){
  return [...new Set([...slot.account.positions.map(x=>x.instId),...slot.rules.map(x=>x.instId)])];
}
export function validRules(rules,now=Date.now()){
  if(!Array.isArray(rules)||rules.length>20) throw Error('规则数量超限');
  const out=rules.map(r=>{
    if(!r||typeof r.id!=='string'||!/^[a-zA-Z0-9_-]{1,42}$/.test(r.id)||!supported.has(r.instId)||
      !['above','below'].includes(r.when)||!num(r.level,1e-8,1e9)||
      !int(r.expiresAt,now+1000,now+7*86400000)) throw Error('无效的规则条件');
    const {id,instId,when,level,expiresAt}=r;
    if(r.action==='close'&&idOK(r.positionId))return {id,instId,when,level,expiresAt,action:'close',positionId:r.positionId};
    if(r.action==='open'&&[-1,1].includes(r.dir)&&int(r.lots,1,1000000)&&num(r.leverage,1,10)&&
      num(r.sl,1e-8,1e9)&&num(r.tp,1e-8,1e9)&& (r.dir>0?r.sl<level&&r.tp>level:r.sl>level&&r.tp<level))
      return {id,instId,when,level,expiresAt,action:'open',dir:r.dir,lots:r.lots,leverage:r.leverage,sl:r.sl,tp:r.tp};
    throw Error('开仓需手数、杠杆及有效止盈止损，平仓需持仓编号');
  });
  if(new Set(out.map(r=>r.id)).size!==out.length)throw Error('规则编号重复');
  return out;
}
function log(s,type,details,now){
  s.events.unshift({type,at:now,...details});
  s.events=s.events.slice(0,100);
}
export function makeSlot(snapshot){return {account:imported(snapshot),mode:'staged',rules:[],version:0,events:[],lastSeen:{},processed:{}}}
export function replaceRules(s,input,now=Date.now()){
  if(input.version!==s.version)throw Error('规则版本已变化，请先刷新');
  const next=validRules(input.rules,now);
  if(next.some(r=>Object.hasOwn(s.processed,r.id)))throw Error('已触发或过期的规则编号不能重用');
  s.rules=next;
  return ++s.version;
}
export function applyTick(s,allQuotes,now=Date.now()){
  if(!['active','exit-only'].includes(s.mode))return false;
  const verified=pricesFor(allQuotes,now), quotes={};
  for(const id of positionsNeed(s)) if(Number.isFinite(verified[id]) && allQuotes[id].ts>(s.lastSeen[id]??0))quotes[id]=verified[id];
  for(const id of Object.keys(quotes))s.lastSeen[id]=allQuotes[id].ts;
  const expired=s.rules.filter(r=>r.expiresAt<=now);
  if(expired.length){
    const e=new Set(expired.map(r=>r.id));s.rules=s.rules.filter(r=>!e.has(r.id));s.version++;
    for(const r of expired){s.processed[r.id]=now;log(s,'expired',{rule:r.id},now);}
  }
  for(const key of Object.keys(s.processed)) if(s.processed[key]<now-8*86400000) delete s.processed[key];
  if(Object.keys(quotes).length){
    for(const e of markToMarket(s.account,quotes))log(s,e.kind,{trade:e.trade},now);
    s.account.equityHistory=s.account.equityHistory.slice(-60);
  }
  const allFresh=s.account.positions.every(p=>Number.isFinite(verified[p.instId]));
  const equity=allFresh?totals(s.account,verified).equity:null;
  if(s.mode==='active'&&equity!=null&&(equity>=s.account.initial*10||equity<=0)){
    s.mode='exit-only';s.target={equity,at:now};s.rules=[];s.version++;
    log(s,'milestone',{equity},now);
  }
  if(s.mode==='exit-only'){
    for(const p of [...s.account.positions]){
      if(!Number.isFinite(verified[p.instId]))continue;
      const t=closePosition(s.account,p.id,fillPrice(byId(p.instId),verified[p.instId],-p.dir),CONFIG,'挑战到达终点');
      if(t.ok)log(s,'terminal-close',{trade:t.trade},now);
    }
    if(!s.account.positions.length){s.mode='finished';log(s,'finished',{equity:s.account.cash},now);}
    return true;
  }
  for(const r of [...s.rules]){
    const px=quotes[r.instId];
    if(r.action==='open'&&s.entries===false)continue;
    if(!Number.isFinite(px)||(r.when==='above'?px<r.level:px>r.level))continue;
    s.rules=s.rules.filter(x=>x.id!==r.id);s.version++;s.processed[r.id]=now;
    let result;
    if(r.action==='close'){
      const p=s.account.positions.find(p=>p.id===r.positionId&&p.instId===r.instId);
      result=p ? closePosition(s.account,p.id,fillPrice(byId(p.instId),px,-p.dir),CONFIG,'策略平仓') : {ok:false,error:'持仓已不存在'};
    }else{
      const inst=byId(r.instId),fill=fillPrice(inst,px,r.dir);
      const risk=Math.abs(fill-r.sl)*notional(inst,r.lots,1);
      const valid=r.dir>0?r.sl<fill&&fill<r.tp:r.tp<fill&&fill<r.sl;
      const mark=s.account.positions.every(p=>Number.isFinite(verified[p.instId]))?totals(s.account,verified):null;
      if(!mark || mark.equity<=0 || !valid || risk>mark.equity*0.03) result={ok:false,error:'行情过期、价格跳过保护区或计划单笔亏损超过权益 3%'};
      else result=openPosition(s.account,r.instId,r.dir,r.lots,fill,{leverage:r.leverage,sl:r.sl,tp:r.tp});
    }
    log(s,result.ok?'filled':'rejected',{rule:r.id,result},now);
  }
  return Object.keys(quotes).length>0||expired.length>0;
}
export function view(s,quotes,now=Date.now()){
  const p=pricesFor(quotes,now),freshAll=s.account.positions.every(x=>Object.hasOwn(p,x.instId));
  const summary=freshAll?totals(s.account,p):null;
  return {mode:s.mode,entries:s.entries,version:s.version,rules:s.rules,events:s.events,positions:s.account.positions,
    closed:s.account.closed,cash:s.account.cash,fees:s.account.fees,initial:s.account.initial,
    equity:summary?.equity??null,unreal:summary?.unreal??null,quotes:Object.fromEntries(positionsNeed(s).map(id=>[id,fresh(quotes[id],now)?quotes[id]:null]))};
}
