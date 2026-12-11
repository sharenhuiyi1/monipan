const $=id=>document.getElementById(id);
import {AUTOPILOT_ORIGIN} from './autopilot-host.mjs';
const LOCK='monipan-server-owner-v1';
let account=null, staged=null;
function endpoint(){
  const u=new URL($('endpoint').value.trim());
  if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname))) throw Error('执行服务必须使用 HTTPS');
  if(u.username||u.password||u.search||u.hash||u.pathname!=='/')throw Error('请输入执行服务的站点地址');
  return u.origin;
}
function key(admin){return $(admin?'admin':'token').value;}
async function api(tail='',data,admin=false){
  const token=key(admin), name=$('player').value;
  if(!token)throw Error('请输入该操作对应的密钥');
  const res=await fetch(endpoint()+'/accounts/'+name+tail,{method:data===undefined?'GET':'PUT',
    headers:{Authorization:'Bearer '+token,...(data===undefined?{}:{'Content-Type':'application/json'})},
    body:data===undefined?undefined:JSON.stringify(data),redirect:'error'});
  const result=await res.json();
  if(!res.ok)throw Error(result.error||'接口返回 '+res.status);
  return {name,...result};
}
function show(v) {
  account={origin:endpoint(),name:v.name,version:v.version};
  $('status').textContent='账户 '+v.name+' ｜ '+(v.mode==='active'?'后台执行中':v.mode)+' ｜ '+
    (v.equity==null?'报价不足，暂不估算权益':'权益 $'+v.equity.toFixed(2))+
    (v.lastRun?' ｜ 上次检查 '+new Date(v.lastRun).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'');
  $('state').textContent=JSON.stringify({余额:v.cash,持仓:v.positions,近十笔成交:v.closed.slice(0,10),策略事件:v.events.slice(0,10)},null,2);
  $('rules').value=JSON.stringify(v.rules,null,2);
}
function version(){
  if(!account||account.origin!==endpoint()||account.name!==$('player').value)throw Error('先读取本账户最新状态');
  return account.version;
}
function currentSnapshot(){
  const who=JSON.parse(localStorage.getItem('futures-sim-player')||'null');
  const snapshot=JSON.parse(localStorage.getItem('futures-sim-v2')||'null');
  if(who?.name?.trim()!==$('player').value||!snapshot)throw Error('此浏览器不是对应的原比赛账户');
  return {boardId:who.id,snapshot:{initial:snapshot.initial,cash:snapshot.cash,fees:snapshot.fees,seq:snapshot.seq,
    positions:snapshot.positions,closed:snapshot.closed}};
}
function bind(id,fn,status='status'){
  $(id).addEventListener('click',async()=>{try{await fn();}catch(e){$(status).textContent=e.message;}});
}
bind('read',async()=>show(await api()));
bind('write',async()=>show(await api('/rules',{version:version(),rules:JSON.parse($('rules').value)})));
for(const [id,enabled] of [['stop',false],['resume',true]])
  bind(id,async()=>show(await api('/entries',{version:version(),enabled})));
bind('stage',async()=>{
  $('arm').disabled=true;staged=null;
  const local=currentSnapshot();
  const record=await api('/stage',local,true);
  staged={origin:endpoint(),name:record.name,fingerprint:record.fingerprint,snapshot:JSON.stringify(local)};
  $('migration').textContent='预览：'+record.name+'，现金 $'+record.cash.toFixed(2)+'，'+record.positions.length+' 笔持仓、'+record.closed.length+' 笔成交；请对照原页面再切换。';
  $('state').textContent=JSON.stringify({导入预览:record.positions},null,2);
  $('arm').disabled=false;
},'migration');
bind('arm',async()=>{
  if(!staged||endpoint()!==staged.origin||$('player').value!==staged.name)throw Error('请重新预览');
  // Confirm the source has not traded since preview before locking it.
  if(JSON.stringify(currentSnapshot())!==staged.snapshot)throw Error('预览后原账户有变化，重新导入');
  $('arm').disabled=true;
  localStorage.setItem(LOCK,JSON.stringify({name:staged.name,origin:staged.origin,fingerprint:staged.fingerprint}));
  // If the request fails, keep the guard: it may have succeeded remotely.
  try{
    await api('/activate',{fingerprint:staged.fingerprint,browserLocked:true},true);
    $('migration').textContent='后台接管成功；此浏览器的旧执行器已锁定。';
    $('admin').value='';
  }catch(e){$('arm').disabled=false;throw Error('旧执行器保持锁定，先核对后台状态，不能自行解锁。'+e.message);}
},'migration');
const managed=JSON.parse(localStorage.getItem(LOCK)||'null');
$('endpoint').value=AUTOPILOT_ORIGIN;
if(managed){$('endpoint').value=managed.origin;$('player').value=managed.name;}
