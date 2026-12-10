// Blossom online service: accounts, profiles and community chart sharing. Node 18+.
const http=require('http'),fs=require('fs'),crypto=require('crypto'),path=require('path');
const PORT=process.env.PORT||3000,DATA=process.env.DATA_DIR||path.join(__dirname,'data'),FILE=path.join(DATA,'db.json');
const ORIGIN=process.env.ALLOW_ORIGIN||'*';
fs.mkdirSync(DATA,{recursive:true});
let db={users:{},tokens:{},charts:{}};try{db=JSON.parse(fs.readFileSync(FILE,'utf8'));db.users=db.users||{};db.tokens=db.tokens||{};db.charts=db.charts||{}}catch(e){}
let wt=0;const persist=()=>{clearTimeout(wt);wt=setTimeout(()=>{const t=FILE+'.tmp';fs.writeFileSync(t,JSON.stringify(db));fs.renameSync(t,FILE)},300)};
const send=(res,code,o)=>{res.writeHead(code,{'Content-Type':'application/json','Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Headers':'Content-Type,Authorization','Access-Control-Allow-Methods':'GET,PUT,POST,OPTIONS'});res.end(code===204?'':JSON.stringify(o))};
const body=req=>new Promise((ok,no)=>{let n=0,b=[];req.on('data',c=>{n+=c.length;if(n>24e6){no(new Error('too big'));req.destroy()}else b.push(c)});req.on('end',()=>{try{ok(JSON.parse(Buffer.concat(b).toString()||'{}'))}catch(e){no(e)}})});
const hash=(p,salt)=>crypto.scryptSync(p,salt,32).toString('hex');
const tries={},rd={};const readLimited=ip=>{const n=Date.now(),a=(rd[ip]=(rd[ip]||[]).filter(t=>n-t<6e4));a.push(n);return a.length>120};
const cleanPub=p=>{if(!p||typeof p!=='object')return null;const str=(v,n)=>typeof v==='string'?v.slice(0,n):'',num=v=>Number.isFinite(+v)?Math.round(+v*100)/100:0;return{pp:num(p.pp),plays:Math.max(0,Math.floor(num(p.plays))),acc:num(p.acc),ach:Math.max(0,Math.floor(num(p.ach))),ms:Math.max(0,Math.floor(num(p.ms))),emoji:str(p.emoji,4),col:/^#[0-9a-f]{6}$/i.test(p.col||'')?p.col:'#ff6f61',title:str(p.title,28),flag:str(p.flag,4),pfp:typeof p.pfp==='string'&&/^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(p.pfp)&&p.pfp.length<30000?p.pfp:'',top:(Array.isArray(p.top)?p.top:[]).slice(0,5).map(t=>({t:str(t.t,60),a:str(t.a,40),k:Math.floor(num(t.k)),v:str(t.v,30),g:str(t.g,3),acc:num(t.acc),pp:num(t.pp),m:str(t.m,20)})),ts:Date.now()}};
const card=(U,full)=>{const p=U.pub;return{name:U.name,pp:p.pp,emoji:p.emoji,col:p.col,title:p.title,flag:p.flag,pfp:p.pfp,...(full?{plays:p.plays,acc:p.acc,ach:p.ach,ms:p.ms,top:p.top,seen:p.ts}:{})}};
const limited=ip=>{const n=Date.now(),a=(tries[ip]=(tries[ip]||[]).filter(t=>n-t<6e4));a.push(n);return a.length>20};
function newToken(u){const t=crypto.randomBytes(24).toString('hex');db.tokens[t]={u,ts:Date.now()};persist();return t}
function auth(req){const m=(req.headers.authorization||'').match(/^Bearer (\w+)$/),T=m&&db.tokens[m[1]];return T&&db.users[T.u]?{key:T.u,user:db.users[T.u]}:null}
function chartCard(c){return{id:c.id,title:c.title,artist:c.artist,creator:c.creator,owner:c.owner,keys:c.keys,diffs:c.diffs,ts:c.ts,tags:c.tags}}
http.createServer(async(req,res)=>{
 if(req.method==='OPTIONS')return send(res,204,{});
 try{
  const url=req.url.split('?')[0],ip=req.socket.remoteAddress,qs=new URLSearchParams(req.url.split('?')[1]||'');
  if(url==='/api/register'||url==='/api/login'){
   if(req.method!=='POST')return send(res,405,{error:'POST only'});if(limited(ip))return send(res,429,{error:'Too many tries, wait a minute'});
   const {user,pass}=await body(req),u=String(user||'').trim().slice(0,16);if(!u||String(pass||'').length<4)return send(res,400,{error:'Username and a password of 4+ characters required'});const k=u.toLowerCase();
   if(url==='/api/register'){if(db.users[k])return send(res,409,{error:'That username is taken'});const salt=crypto.randomBytes(16).toString('hex');db.users[k]={name:u,salt,hash:hash(String(pass),salt),data:null,ts:0};persist();return send(res,200,{token:newToken(k)})}
   const U=db.users[k];if(!U||!crypto.timingSafeEqual(Buffer.from(U.hash,'hex'),Buffer.from(hash(String(pass),U.salt),'hex')))return send(res,401,{error:'Wrong username or password'});return send(res,200,{token:newToken(k)});
  }
  if(url==='/api/users'||url==='/api/profile'){
   if(req.method!=='GET')return send(res,405,{error:'GET only'});if(readLimited(ip))return send(res,429,{error:'Slow down'});
   if(url==='/api/profile'){const U=db.users[String(qs.get('u')||'').trim().toLowerCase()];if(!U||!U.pub)return send(res,404,{error:'Player not found (or profile is private)'});return send(res,200,{profile:card(U,true)})}
   const q=String(qs.get('q')||'').trim().toLowerCase().slice(0,16);if(!q)return send(res,200,{users:[]});const out=Object.values(db.users).filter(U=>U.pub&&U.name.toLowerCase().includes(q)).sort((a,b)=>a.name.toLowerCase().localeCompare(b.name.toLowerCase())).slice(0,24).map(U=>card(U,false));return send(res,200,{users:out});
  }
  if(url==='/api/charts'&&req.method==='GET'){
   if(readLimited(ip))return send(res,429,{error:'Slow down'});const q=String(qs.get('q')||'').trim().toLowerCase().slice(0,80);
   const out=Object.values(db.charts).filter(c=>!q||(c.id+' '+c.title+' '+c.artist+' '+c.creator+' '+c.owner+' '+c.tags).toLowerCase().includes(q)).sort((a,b)=>b.ts-a.ts).slice(0,50).map(chartCard);return send(res,200,{charts:out});
  }
  if(url==='/api/charts'&&req.method==='POST'){
   const A=auth(req);if(!A)return send(res,401,{error:'Sign in to publish charts'});const {chart}=await body(req);const set=chart&&chart.set,audio=chart&&chart.audio;
   if(!set||!Array.isArray(set.diffs)||!set.diffs.length||!audio||typeof audio!=='object')return send(res,400,{error:'Invalid chart data'});
   if(JSON.stringify(chart).length>20e6)return send(res,413,{error:'Chart is too large (20 MB maximum)'});
   const id='BLM-'+crypto.randomBytes(4).toString('hex').toUpperCase();const keys=[...new Set(set.diffs.map(d=>Number(d.keys)).filter(n=>n>0&&n<20))].join('/');
   const c={id,owner:A.key,ownerName:A.user.name,title:String(set.title||'Untitled').slice(0,100),artist:String(set.artist||'Unknown artist').slice(0,100),creator:String(set.creator||A.user.name).slice(0,60),tags:String(set.tags||'').slice(0,500),keys,diffs:set.diffs.length,ts:Date.now(),chart:{set,audio}};
   db.charts[id]=c;persist();return send(res,200,{id,ok:true});
  }
  if(url.startsWith('/api/charts/')){
   if(req.method!=='GET')return send(res,405,{error:'GET only'});if(readLimited(ip))return send(res,429,{error:'Slow down'});const id=decodeURIComponent(url.slice('/api/charts/'.length)).toUpperCase(),c=db.charts[id];if(!c)return send(res,404,{error:'Chart not found'});return send(res,200,{chart:{...c.chart,owner:c.ownerName,id:c.id}});
  }
  if(url==='/api/save'){
   const A=auth(req);if(!A)return send(res,401,{error:'Not signed in'});const U=A.user;
   if(req.method==='GET')return send(res,200,{data:U.data,ts:U.ts});
   if(req.method==='PUT'){const {data,pub}=await body(req);if(!data||data.app!=='blossom')return send(res,400,{error:'Bad data'});U.data=data;U.pub=cleanPub(pub);U.ts=Date.now();persist();return send(res,200,{ok:true,ts:U.ts})}
  }
  if(url==='/'||url==='/health')return send(res,200,{ok:true,name:'blossom-server'});send(res,404,{error:'Not found'});
 }catch(e){send(res,400,{error:e.message==='too big'?'Request too large':'Bad request'})}
}).listen(PORT,()=>console.log('Blossom server on :'+PORT+' data in '+DATA));
