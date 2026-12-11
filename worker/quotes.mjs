const crypto = {BTC:'BTC-USDT', ETH:'ETH-USDT', SOL:'SOL-USDT'};
const futures = {GC:'hf_GC',SI:'hf_SI',CL:'hf_CL',NG:'hf_NG',HG:'hf_HG',ES:'hf_ES',C:'hf_C',S:'hf_S',W:'hf_W',OIL:'hf_OIL'};
export const supported = new Set([...Object.keys(crypto), ...Object.keys(futures)]);
export function fresh(q, now=Date.now()) {
  return q && Number.isFinite(q.price) && q.price>0 && Number.isSafeInteger(q.ts) &&
    q.ts<=now+5000 && now-q.ts<=45000;
}
async function marketFetch(url) {
  const res=await fetch(url,{signal:AbortSignal.timeout(3500),headers:{'Cache-Control':'no-cache'}});
  if(!res.ok) throw Error('quote provider returned '+res.status);
  return res;
}
export function parseTencent(body) {
  const out={};
  for(const [id,code] of Object.entries(futures)){
    const row=body.match(new RegExp('v_'+code+'="([^"]+)"'))?.[1]?.split(',');
    if(!row || !/^\d{4}-\d\d-\d\d$/.test(row[12]) || !/^\d\d:\d\d:\d\d$/.test(row[6])) continue;
    out[id]={price:Number(row[0]),ts:Date.parse(row[12]+'T'+row[6]+'+08:00'),source:'Tencent'};
  }
  return out;
}
export async function getQuotes(ids) {
  const wanted=new Set(ids);
  const tx=Object.keys(futures).filter(x=>wanted.has(x));
  const pending=Object.keys(crypto).filter(x=>wanted.has(x)).map(async id=>{
    const nonce=Date.now();
    const wrap=async (url,parse)=>{try{
      const q=parse(await (await marketFetch(url)).json());
      return fresh(q)?q:null;
    }catch{return null;}};
    const [primary,backup]=await Promise.all([
      wrap('https://www.okx.com/api/v5/market/ticker?instId='+crypto[id]+'&_='+nonce,j=>{
        const d=j.code==='0'&&j.data?.[0];
        return d?.instId===crypto[id]?{price:Number(d.last),ts:Number(d.ts),source:'OKX'}:null;
      }),
      wrap('https://api.gateio.ws/api/v4/spot/trades?currency_pair='+id+'_USDT&limit=1&_='+nonce,j=>{
        const d=Array.isArray(j)&&j[0];
        return d?.currency_pair===id+'_USDT'?{price:Number(d.price),ts:Math.floor(Number(d.create_time_ms)),source:'Gate.io'}:null;
      }),
    ]);
    const q=primary??backup??await wrap('https://api.exchange.coinbase.com/products/'+id+'-USD/ticker?_='+nonce,d=>
      ({price:Number(d.price),ts:Date.parse(d.time),source:'Coinbase USD (备用)'}));
    return q?{[id]:q}:{};
  });
  if(tx.length) pending.push(marketFetch('https://qt.gtimg.cn/q='+tx.map(id=>futures[id]).join(',')+'&_='+Date.now())
    .then(x=>x.text()).then(parseTencent));
  const good=(await Promise.allSettled(pending)).filter(x=>x.status==='fulfilled');
  return Object.fromEntries(Object.entries(Object.assign({},...good.map(x=>x.value))).filter(([,q])=>fresh(q)));
}
