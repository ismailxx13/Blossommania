// Blossom account server: zero dependencies (Node 18+). Run: node server.js
const http=require('http'),fs=require('fs'),crypto=require('crypto'),path=require('path');
const PORT=process.env.PORT||3000,DATA=process.env.DATA_DIR||path.join(__dirname,'data'),FILE=path.join(DATA,'db.json');
const ORIGIN=process.env.ALLOW_ORIGIN||'*';
const MEDIA=path.join(DATA,'media'),QUAR=path.join(DATA,'quarantine');
const mod=require('./mod');
fs.mkdirSync(DATA,{recursive:true});fs.mkdirSync(MEDIA,{recursive:true});fs.mkdirSync(QUAR,{recursive:true});
let db={users:{},tokens:{},charts:{}};
try{db=JSON.parse(fs.readFileSync(FILE,'utf8'))}
catch(e){
  if(e.code!=='ENOENT'){
    console.error('db.json could not be read ('+e.message+'). Keeping a copy and trying the backup.');
    try{fs.copyFileSync(FILE,FILE+'.corrupt-'+Date.now())}catch(_){}
    try{db=JSON.parse(fs.readFileSync(FILE+'.bak','utf8'));console.log('Restored from db.json.bak')}catch(_){}
  }else console.log('No db.json yet, starting fresh (if accounts keep disappearing, the host has no persistent disk)');
}
for(const k of ['users','tokens','charts'])db[k]=Object.assign(Object.create(null),db[k]||{});
db.reports=Array.isArray(db.reports)?db.reports:[];
const STARTED=Date.now();
let wt=0,lastBak=0,dirty=false;
const flush=()=>{clearTimeout(wt);wt=0;if(!dirty)return;try{
  const t=FILE+'.tmp';fs.writeFileSync(t,JSON.stringify(db));
  if(Date.now()-lastBak>6e4&&fs.existsSync(FILE)){try{fs.copyFileSync(FILE,FILE+'.bak');lastBak=Date.now()}catch(_){}}
  fs.renameSync(t,FILE);dirty=false;
}catch(e){console.error('Could not save db.json:',e.message)}};
const persist=(now)=>{dirty=true;if(now)return flush();clearTimeout(wt);wt=setTimeout(flush,300)};
for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>{flush();process.exit(0)});
process.on('exit',flush);
const send=(res,code,o)=>{res.writeHead(code,{'Content-Type':'application/json','X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Headers':'Content-Type,Authorization','Access-Control-Allow-Methods':'GET,PUT,POST,DELETE,OPTIONS'});res.end(JSON.stringify(o))};
const body=(req,max)=>new Promise((ok,no)=>{max=max||8e6;let n=0,b=[],dead=false;req.on('data',c=>{n+=c.length;if(n>max){if(!dead){dead=true;b=[];no(new Error('too big'))}}else if(!dead)b.push(c)});req.on('end',()=>{if(!dead)try{ok(JSON.parse(Buffer.concat(b).toString()||'{}'))}catch(e){no(e)}});req.on('error',no)});
const MAXA=25e6,MAXB=8e6,MAXUSER=400e6;
const AUD={'audio/mpeg':1,'audio/ogg':1,'audio/wav':1,'audio/x-wav':1,'audio/mp4':1,'audio/aac':1,'audio/flac':1,'audio/webm':1};
const IMG={'image/jpeg':1,'image/png':1,'image/gif':1,'image/webp':1};
const mfile=(id,kind)=>path.join(MEDIA,crypto.createHash('sha1').update(id).digest('hex')+'.'+kind);
const rmMedia=id=>{for(const k of ['audio','bg'])fs.unlink(mfile(id,k),()=>{})};
const rawBody=(req,max)=>new Promise((ok,no)=>{let n=0,b=[],dead=false;req.on('data',c=>{n+=c.length;if(n>max){if(!dead){dead=true;b=[];no(new Error('too big'))}}else if(!dead)b.push(c)});req.on('end',()=>{if(!dead)ok(Buffer.concat(b))});req.on('error',no)});
const hash=(p,salt)=>crypto.scryptSync(p,salt,32).toString('hex');
const hashA=(p,salt)=>new Promise((ok,no)=>crypto.scrypt(p,salt,32,(e,k)=>e?no(e):ok(k.toString('hex'))));
let hashing=0;   /* never let a flood of logins pile up scrypt work */
const gated=async fn=>{if(hashing>=6){const e=new Error('busy');e.busy=true;throw e}hashing++;try{return await fn()}finally{hashing--}};
const SAVES=path.join(DATA,'saves');fs.mkdirSync(SAVES,{recursive:true});
const saveFile=k=>path.join(SAVES,crypto.createHash('sha1').update(k).digest('hex')+'.json');
const writeSave=(k,data)=>{const f=saveFile(k),t=f+'.tmp';fs.writeFileSync(t,JSON.stringify(data));fs.renameSync(t,f)};
const rmSave=k=>fs.unlink(saveFile(k),()=>{});
const MAXSAVE=6e6;   /* one player's cloud backup */
const wl={};const writeLimited=(k,max)=>{const n=Date.now(),a=(wl[k]=(wl[k]||[]).filter(t=>n-t<6e4));a.push(n);return a.length>max};
const fails={},regs={};
const failedRecently=(key,max)=>{const n=Date.now();return (fails[key]=(fails[key]||[]).filter(t=>n-t<9e5)).length>=max};
const noteFail=key=>{(fails[key]=fails[key]||[]).push(Date.now())};
const cleanText=(v,n)=>typeof v==='string'?v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\u200b-\u200f]/g,'').trim().slice(0,n):'';
const fold=s=>String(s).toLowerCase().replace(/[1!|l]/g,'i').replace(/0/g,'o').replace(/[_.\-\s]/g,'');
const validName=u=>/^[A-Za-z0-9_.\- ]{3,16}$/.test(u)&&!/\s\s/.test(u)&&u===u.normalize('NFKC');
const MAGIC={
  png:b=>b.length>8&&b[0]===0x89&&b[1]===0x50&&b[2]===0x4e&&b[3]===0x47,
  jpeg:b=>b.length>4&&b[0]===0xff&&b[1]===0xd8&&b[2]===0xff,
  gif:b=>b.length>6&&b.toString('latin1',0,4)==='GIF8',
  webp:b=>b.length>12&&b.toString('latin1',0,4)==='RIFF'&&b.toString('latin1',8,12)==='WEBP',
  mp3:b=>b.length>4&&(b.toString('latin1',0,3)==='ID3'||(b[0]===0xff&&(b[1]&0xe0)===0xe0)),
  ogg:b=>b.length>4&&b.toString('latin1',0,4)==='OggS',
  wav:b=>b.length>12&&b.toString('latin1',0,4)==='RIFF'&&b.toString('latin1',8,12)==='WAVE',
  mp4:b=>b.length>12&&b.toString('latin1',4,8)==='ftyp',
  flac:b=>b.length>4&&b.toString('latin1',0,4)==='fLaC',
  webm:b=>b.length>4&&b[0]===0x1a&&b[1]===0x45&&b[2]===0xdf&&b[3]===0xa3};
const TYPE_OK={'image/png':['png'],'image/jpeg':['jpeg'],'image/gif':['gif'],'image/webp':['webp'],'audio/mpeg':['mp3'],'audio/ogg':['ogg'],'audio/wav':['wav'],'audio/x-wav':['wav'],'audio/mp4':['mp4'],'audio/aac':['mp3','mp4'],'audio/flac':['flac'],'audio/webm':['webm']};
const looksRight=(type,buf)=>(TYPE_OK[type]||[]).some(k=>MAGIC[k](buf));
const MAXMEDIA=Number(process.env.MAX_MEDIA_TOTAL||8e9);
const sameHash=(a,b)=>{try{return crypto.timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'))}catch(e){return false}};

/* ===== moderation: admin account, reports, AI flags ===== */
for(const [k,U] of Object.entries(db.users))if(U.data&&typeof U.data==='object'){try{writeSave(k,U.data);U.data=undefined;U.hasData=true;persist()}catch(e){console.error('Could not move backup for',k,e.message)}}
const ADMIN_NAME=String(process.env.ADMIN_USER||'ismail').trim().slice(0,16),ADMIN=ADMIN_NAME.toLowerCase();
const isAdmin=k=>k===ADMIN;
if(process.env.ADMIN_PASSWORD){
  const pw=String(process.env.ADMIN_PASSWORD);let A=db.users[ADMIN];
  if(!A){const salt=crypto.randomBytes(16).toString('hex');db.users[ADMIN]={name:ADMIN_NAME,salt,hash:hash(pw,salt),data:null,ts:0,termsAt:Date.now()};persist(true)}
  else if(!sameHash(A.hash,hash(pw,A.salt))||A.banned){A.salt=crypto.randomBytes(16).toString('hex');A.hash=hash(pw,A.salt);A.banned=false;persist(true)}
}else console.log('ADMIN_PASSWORD is not set: the admin account "'+ADMIN_NAME+'" keeps its current password. Set ADMIN_PASSWORD on your host to lock it in (recommended).');
const who=req=>{const m=(req.headers.authorization||'').match(/^Bearer (\w+)$/),T=m&&db.tokens[m[1]],U=T&&db.users[T.u];return U&&!U.banned?T.u:null};
const REASONS={inappropriate:'Inappropriate image or text',copyright:'Copyrighted or stolen music',hate:'Hate or harassment',spam:'Spam',other:'Other'};
const REPORT_HIDE=3;   /* a chart is hidden from Browse once this many different players report it */
const openReports=(type,target)=>db.reports.filter(r=>r.open&&r.type===type&&r.target===target);
const closeReports=(type,target,how)=>{for(const r of db.reports)if(r.open&&r.type===type&&r.target===target){r.open=false;r.how=how;r.closedAt=Date.now()}};
const notify=(subject,lines)=>mod.sendAlert(subject,lines.filter(x=>x!=null&&x!=='').join('\n')+'\n\nReview page: '+mod.SITE+'/admin.html').catch(()=>{});
const hideChart=(c,reason,flags)=>{c.status='hidden';c.hideReason=reason;if(flags)c.aiFlags=flags};
const quarantine=(id,c)=>{try{fs.renameSync(mfile(id,'bg'),path.join(QUAR,path.basename(mfile(id,'bg'))))}catch(e){}c.hasBg=false;c.bgSize=0;c.quarantined=true};
const chartInfo=(id,c)=>({id,title:c.title,artist:c.artist,version:c.version,keys:c.keys,creator:c.creator,owner:c.owner,status:c.status||'ok',hideReason:c.hideReason||'',aiFlags:c.aiFlags||[],scan:c.scan||'',hasBg:!!c.hasBg,quarantined:!!c.quarantined,ts:c.ts,
  reports:openReports('chart',id).map(r=>({by:r.byName,reason:r.reason,note:r.note,ts:r.ts}))});
setInterval(()=>{const n=Date.now(),b=db.reports.length;db.reports=db.reports.filter(r=>r.open||n-(r.closedAt||r.ts)<30*864e5);if(db.reports.length>5000)db.reports=db.reports.slice(-5000);if(db.reports.length!==b)persist()},36e5).unref();
const clientIp=req=>String(req.headers['cf-connecting-ip']||(req.headers['x-forwarded-for']||'').split(',')[0]||req.socket.remoteAddress||'').trim();
const tries={},rd={},dlSeen=new Map();
setInterval(()=>{const n=Date.now();for(const m of [tries,rd])for(const k of Object.keys(m)){m[k]=m[k].filter(t=>n-t<6e4);if(!m[k].length)delete m[k]}
  let ch=false;for(const [t,v] of Object.entries(db.tokens))if(!db.users[v.u]||n-v.ts>90*864e5){delete db.tokens[t];ch=true}
  if(ch)persist()},6e4).unref();const readLimited=ip=>{const n=Date.now(),a=(rd[ip]=(rd[ip]||[]).filter(t=>n-t<6e4));a.push(n);return a.length>120};
const cleanPub=p=>{
  if(!p||typeof p!=='object')return null;
  const str=(v,n)=>cleanText(v,n),num=v=>Number.isFinite(+v)?Math.round(+v*100)/100:0;
  const o={streak:Math.max(0,Math.min(9999,Math.floor(num(p.streak)))),pp:num(p.pp),plays:Math.max(0,Math.floor(num(p.plays))),acc:num(p.acc),ach:Math.max(0,Math.floor(num(p.ach))),ms:Math.max(0,Math.floor(num(p.ms))),
    emoji:str(p.emoji,4),col:/^#[0-9a-f]{6}$/i.test(p.col||'')?p.col:'#ff6f61',title:str(p.title,28),flag:str(p.flag,4),
    pfp:typeof p.pfp==='string'&&/^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(p.pfp)&&p.pfp.length<30000?p.pfp:'',
    top:(Array.isArray(p.top)?p.top:[]).slice(0,5).map(t=>({t:str(t.t,60),a:str(t.a,40),k:Math.floor(num(t.k)),v:str(t.v,30),g:str(t.g,3),acc:num(t.acc),pp:num(t.pp),m:str(t.m,20)})),ts:Date.now()};
  return o;
};
const card=(U,full)=>{const p=U.pub;return{name:U.name,pp:p.pp,emoji:p.emoji,col:p.col,title:p.title,flag:p.flag,pfp:p.pfp,...(full?{streak:p.streak||0,plays:p.plays,acc:p.acc,ach:p.ach,ms:p.ms,top:p.top,seen:p.ts}:{})}};
const limited=ip=>{const n=Date.now(),a=(tries[ip]=(tries[ip]||[]).filter(t=>n-t<6e4));a.push(n);return a.length>20};
const intArr=(a,mult,max)=>Array.isArray(a)&&a.length<=max&&a.length%mult===0&&a.every(v=>Number.isInteger(v)&&v>=0&&v<=36e6)?a:null;
function cleanChart(c,owner,name){
  if(!c||typeof c!=='object')return null;
  const str=(v,n)=>cleanText(v,n),num=v=>Number.isFinite(+v)?Math.round(+v*100)/100:0;
  const notes=intArr(c.notes,3,30000),dmg=intArr(c.dmg||[],2,4000);if(!notes||!dmg||!notes.length)return null;
  const keys=Math.floor(num(c.keys));if(keys<2||keys>10)return null;
  const gim=(Array.isArray(c.gim)?c.gim:[]).slice(0,500).filter(g=>g&&['speed','flip','shake'].includes(g.type)&&Number.isFinite(+g.t)&&Number.isFinite(+g.v)).map(g=>({t:Math.round(+g.t),type:g.type,v:num(g.v)}));
  const tp=(Array.isArray(c.tp)?c.tp:[]).slice(0,200).filter(p=>p&&Number.isFinite(+p.t)&&+p.bl>=100&&+p.bl<=6e4).map(p=>({t:Math.round(+p.t),bl:+p.bl,meter:Math.min(16,Math.max(1,Math.floor(+p.meter)||4))}));
  if(!tp.length)return null;
  const o={owner,creator:name,title:str(c.title,60)||'Untitled',artist:str(c.artist,60)||'Unknown',version:str(c.version,30)||'Normal',keys,od:Math.min(10,Math.max(0,num(c.od))),hp:Math.min(10,Math.max(0,num(c.hp))),
    bpm:Math.round(num(c.bpm)),len:Math.round(num(c.len)),audioLen:Math.round(num(c.audioLen)),objs:notes.length/3,sr:Math.min(30,Math.max(0,num(c.sr))),notes,dmg,gim,tp,ts:Date.now(),dl:0};
  return JSON.stringify(o).length>600000?null:o;
}
const chartCard=(id,c,me)=>({likes:(c.likes||[]).length,liked:!!(me&&(c.likes||[]).includes(me)),id,creator:c.creator,title:c.title,artist:c.artist,version:c.version,keys:c.keys,sr:c.sr,objs:c.objs,len:c.len,bpm:c.bpm,audioLen:c.audioLen,ts:c.ts,dl:c.dl,hasAudio:!!c.hasAudio,hasBg:!!c.hasBg});
function newToken(u){
  const t=crypto.randomBytes(24).toString('hex');db.tokens[t]={u,ts:Date.now()};
  const mine=Object.entries(db.tokens).filter(([k,v])=>v.u===u).sort((a,b)=>a[1].ts-b[1].ts);
  while(mine.length>10){delete db.tokens[mine.shift()[0]]}
  persist(true);return t}
const social={dropChartBoard(){},dropUser(){}};
const ranked=()=>Object.entries(db.users).filter(([k,U])=>U.pub&&!U.banned).sort((a,b)=>(b[1].pub.pp||0)-(a[1].pub.pp||0)||a[0].localeCompare(b[0]));
process.on('uncaughtException',e=>console.error('Uncaught:',e));process.on('unhandledRejection',e=>console.error('Unhandled:',e));
const server=http.createServer(async(req,res)=>{
  if(req.method==='OPTIONS')return send(res,204,{});
  try{
    const url=req.url.split('?')[0],ip=clientIp(req);
    if(url==='/api/register'||url==='/api/login'){
      if(req.method!=='POST')return send(res,405,{error:'POST only'});
      if(limited(ip))return send(res,429,{error:'Too many tries, wait a minute'});
      const {user,pass,terms}=await body(req),u=String(user||'').trim().slice(0,16);
      if(!u||String(pass||'').length<4)return send(res,400,{error:'Username and a password of 4+ characters required'});
      if(String(pass).length>128)return send(res,400,{error:'Password is too long (max 128 characters)'});
      const k=u.toLowerCase();
      if(url==='/api/register'){
        if(isAdmin(k)||fold(k)===fold(ADMIN))return send(res,403,{error:'That username is reserved. Pick another one.'});
        if(!validName(u))return send(res,400,{error:'Usernames are 3 to 16 characters: letters, numbers, spaces and _ . -'});
        {const n=Date.now(),a=(regs[ip]=(regs[ip]||[]).filter(t=>n-t<864e5));if(a.length>=8)return send(res,429,{error:'Too many new accounts from this network today. Try again tomorrow.'})}
        if(db.users[k])return send(res,409,{error:'That username is taken. If it is yours, tap Sign in instead.'});
        if(terms!==true)return send(res,400,{error:'Please accept the Terms of Service to create an account',code:'terms'});
        const salt=crypto.randomBytes(16).toString('hex'),hh=await gated(()=>hashA(String(pass),salt));
        if(db.users[k])return send(res,409,{error:'That username is taken. If it is yours, tap Sign in instead.'});
        db.users[k]={name:u,salt,hash:hh,ts:0,termsAt:Date.now()};(regs[ip]=regs[ip]||[]).push(Date.now());persist(true);
        return send(res,200,{token:newToken(k),name:u,admin:false,terms:true});
      }
      const U=db.users[k];
      if(!U)return send(res,401,{error:'No account called \"'+u+'\" on the server. Check the spelling, or tap Create an account (the server may have been reset).',code:'no_user'});
      if(failedRecently(k,30)||failedRecently(k+'|'+ip,8))return send(res,429,{error:'Too many wrong passwords. Wait a few minutes and try again.'});
      if(!sameHash(U.hash,await gated(()=>hashA(String(pass),U.salt)))){noteFail(k);noteFail(k+'|'+ip);return send(res,401,{error:'Wrong password',code:'bad_pass'})}
      fails[k]=[];fails[k+'|'+ip]=[];
      if(U.banned)return send(res,403,{error:'This account was banned for breaking the Terms of Service. If you think this is a mistake, email '+mod.ALERT_TO+'.',code:'banned'});
      return send(res,200,{token:newToken(k),name:U.name,admin:isAdmin(k),terms:!!U.termsAt});
    }
    if(url==='/api/rankings'){
      if(req.method!=='GET')return send(res,405,{error:'GET only'});
      if(readLimited(ip))return send(res,429,{error:'Slow down'});
      const rows=ranked(),me=who(req),i=me?rows.findIndex(([k])=>k===me):-1;
      return send(res,200,{total:rows.length,me:i>=0?{rank:i+1,name:rows[i][1].name,pp:rows[i][1].pub.pp||0}:null,
        rows:rows.slice(0,50).map(([k,U],n)=>({rank:n+1,name:U.name,pp:U.pub.pp||0,acc:U.pub.acc||0,plays:U.pub.plays||0,emoji:U.pub.emoji||'',col:U.pub.col||'',title:U.pub.title||'',flag:U.pub.flag||''}))});
    }
    if(url==='/api/users'||url==='/api/profile'){
      if(req.method!=='GET')return send(res,405,{error:'GET only'});
      if(readLimited(ip))return send(res,429,{error:'Slow down'});
      const qs=new URLSearchParams(req.url.split('?')[1]||'');
      if(url==='/api/profile'){
        const U=db.users[String(qs.get('u')||'').trim().toLowerCase()];
        if(!U||!U.pub||U.banned)return send(res,404,{error:'Player not found (or profile is private)'});
        const rk=ranked(),ix=rk.findIndex(([k,x])=>x===U);
        return send(res,200,{profile:{...card(U,true),rank:ix+1,total:rk.length}});
      }
      const q=String(qs.get('q')||'').trim().toLowerCase().slice(0,16);
      if(!q)return send(res,200,{users:[]});
      const out=Object.values(db.users).filter(U=>U.pub&&!U.banned&&U.name.toLowerCase().includes(q)).sort((a,b)=>a.name.toLowerCase().localeCompare(b.name.toLowerCase())).slice(0,24).map(U=>card(U,false));
      return send(res,200,{users:out});
    }
    if(url==='/api/charts'||url==='/api/chart'){
      const qs=new URLSearchParams(req.url.split('?')[1]||'');
      const m=(req.headers.authorization||'').match(/^Bearer (\w+)$/),T=m&&db.tokens[m[1]],me=T&&db.users[T.u]?T.u:null;
      if(req.method==='GET'){
        if(readLimited(ip))return send(res,429,{error:'Slow down'});
        if(url==='/api/chart'){const id=qs.get('id'),c=db.charts[id];if(!c||(c.status==='hidden'&&!(me&&(c.owner===me||isAdmin(me)))))return send(res,404,{error:'Chart not found'});{const dk=ip+'|'+id;if(!(dlSeen.get(dk)>Date.now()-36e5)){if(dlSeen.size>50000)dlSeen.clear();dlSeen.set(dk,Date.now());c.dl++;c.dlLog=[...(c.dlLog||[]),Date.now()].slice(-300);persist()}}const {likes,likeLog,dlLog,...pub}=c;return send(res,200,{chart:{id,...pub,likes:(likes||[]).length,liked:!!(me&&(likes||[]).includes(me))}})}
        const q=String(qs.get('q')||'').trim().toLowerCase().slice(0,40),k=parseInt(qs.get('keys'))||0,sort=qs.get('sort'),now=Date.now(),W=7*864e5;
        const trend=c=>(c.likeLog||[]).filter(t=>now-t<W).length*4+(c.dlLog||[]).filter(t=>now-t<W).length+(now-c.ts<2*864e5?3:0);
        const out=Object.entries(db.charts).filter(([id,c])=>c.status!=='hidden'&&(!k||c.keys===k)&&(!q||(c.title+' '+c.artist+' '+c.creator+' '+c.version).toLowerCase().includes(q))).sort(sort==='trending'?((a,b)=>trend(b[1])-trend(a[1])||b[1].ts-a[1].ts):sort==='likes'?((a,b)=>(b[1].likes||[]).length-(a[1].likes||[]).length||b[1].ts-a[1].ts):sort==='dl'?((a,b)=>b[1].dl-a[1].dl||b[1].ts-a[1].ts):((a,b)=>b[1].ts-a[1].ts)).slice(0,60).map(([id,c])=>chartCard(id,c,me));
        return send(res,200,{charts:out});
      }
      if(!me)return send(res,401,{error:'Sign in to share charts'});
      if(req.method==='POST'&&url==='/api/charts'){
        const {chart,cid}=await body(req),U=db.users[me],c=cleanChart(chart,me,U.name);
        if(!U.termsAt)return send(res,403,{error:'Please refresh or update the game, then accept the Terms of Service to share charts',code:'terms'});
        if(!c)return send(res,400,{error:'That chart could not be shared (needs 1+ notes, valid data)'});
        const id=/^[\w-]{6,40}$/.test(String(cid||''))?me+'_'+cid:null;
        if(!id)return send(res,400,{error:'Bad chart id'});
        if(db.charts[id]&&db.charts[id].owner!==me)return send(res,409,{error:'That chart id belongs to someone else, try sharing again'});
        if(writeLimited(me,20))return send(res,429,{error:'You are sharing too fast. Wait a minute.'});
        const mine=Object.values(db.charts).filter(x=>x.owner===me).length;
        if(!db.charts[id]&&mine>=100)return send(res,400,{error:'You can share up to 100 charts'});
        if(db.charts[id]){const o=db.charts[id];c.dl=o.dl;for(const k of ['hasAudio','audioName','audioType','audioSize','hasBg','bgName','bgType','bgSize','likes','likeLog','dlLog'])if(o[k]!==undefined)c[k]=o[k]}
        const old=db.charts[id],ai=await mod.checkText([c.title,c.artist,c.version,c.creator].join('\n'));
        c.scan=ai.skipped?'skipped':'ok';c.status='ok';
        if(old&&old.status==='hidden'){c.status='hidden';c.hideReason=old.hideReason;c.aiFlags=old.aiFlags}   /* re-sharing cannot un-hide a chart */
        if(ai.flagged)hideChart(c,'ai',ai.cats);
        db.charts[id]=c;persist();
        if(ai.flagged)notify((ai.minors?'URGENT ':'')+'[Blossom] AI check hid a chart: "'+c.title+'"',['Uploader: '+U.name,'Chart: '+c.title+' / '+c.artist+' ['+c.version+']','AI flags: '+ai.cats.join(', '),'The chart is hidden from Browse until you approve or delete it.']);
        return send(res,200,{ok:true,id,status:c.status});
      }
      if(req.method==='DELETE'&&url==='/api/chart'){
        const id=qs.get('id'),c=db.charts[id];if(!c||(c.owner!==me&&!isAdmin(me)))return send(res,404,{error:'Not found'});
        delete db.charts[id];rmMedia(id);social.dropChartBoard(id);closeReports('chart',id,'deleted');persist();return send(res,200,{ok:true});
      }
      return send(res,405,{error:'Not allowed'});
    }
    if(url==='/api/media'){
      const qs=new URLSearchParams(req.url.split('?')[1]||'');
      const id=String(qs.get('id')||''),kind=qs.get('kind')==='bg'?'bg':qs.get('kind')==='audio'?'audio':'',c=db.charts[id];
      if(!c||!kind)return send(res,404,{error:'Not found'});
      if(req.method==='GET'){
        if(readLimited(ip))return send(res,429,{error:'Slow down'});
        if(c.status==='hidden'){const w=who(req);if(!(w&&(c.owner===w||isAdmin(w))))return send(res,404,{error:'Not found'})}
        if(!c['has'+(kind==='bg'?'Bg':'Audio')])return send(res,404,{error:'No '+kind});
        fs.readFile(mfile(id,kind),(e,buf)=>{
          if(e)return send(res,404,{error:'Missing file'});
          res.writeHead(200,{'Content-Type':c[kind+'Type']||'application/octet-stream','Content-Length':buf.length,'X-Content-Type-Options':'nosniff','Cache-Control':'public, max-age=3600','Access-Control-Allow-Origin':ORIGIN});res.end(buf);
        });
        return;
      }
      if(req.method==='PUT'){
        const me=who(req);
        if(!me)return send(res,401,{error:'Sign in to share charts'});
        if(c.owner!==me)return send(res,403,{error:'Not your chart'});
        const type=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase(),max=kind==='bg'?MAXB:MAXA;
        if(!(kind==='bg'?IMG:AUD)[type])return send(res,400,{error:'Unsupported file type'});
        const len=parseInt(req.headers['content-length'])||0;if(len>max){res.shouldKeepAlive=false;return send(res,413,{error:'File too big (max '+Math.round(max/1e6)+' MB)'});}
        let buf;try{buf=await rawBody(req,max)}catch(e){res.shouldKeepAlive=false;return send(res,413,{error:'File too big (max '+Math.round(max/1e6)+' MB)'})}
        if(!buf.length)return send(res,400,{error:'Empty file'});
        if(!looksRight(type,buf))return send(res,400,{error:'That file does not look like a real '+(kind==='bg'?'image':'audio file')});
        if(writeLimited(me,30))return send(res,429,{error:'Uploading too fast. Wait a minute.'});
        if(Object.values(db.charts).reduce((t,x)=>t+(x.audioSize||0)+(x.bgSize||0),0)+buf.length>MAXMEDIA)return send(res,507,{error:'The server is out of space right now. Try again later.'});
        const used=Object.entries(db.charts).filter(([i,x])=>x.owner===me&&i!==id).reduce((t,[i,x])=>t+(x.audioSize||0)+(x.bgSize||0),0)+(kind==='bg'?(c.audioSize||0):(c.bgSize||0));
        if(used+buf.length>MAXUSER)return send(res,400,{error:'Your shared songs use too much space. Remove an old chart first.'});
        const nm=String(qs.get('name')||'').replace(/[^\w.\- ()\[\]]/g,'').slice(0,60);
        if(kind==='audio'){
          fs.writeFileSync(mfile(id,'audio'),buf);c.hasAudio=true;c.audioType=type;c.audioSize=buf.length;c.audioName=nm||'audio.mp3';persist();
        }else{
          const tmp=mfile(id,'bg')+'.new';fs.writeFileSync(tmp,buf);   /* not public until the scan says it is fine */
          const ai=await mod.checkImage(buf,type);
          if(ai.flagged&&ai.minors){
            fs.renameSync(tmp,path.join(QUAR,path.basename(mfile(id,'bg'))+'.'+Date.now()));
            c.hasBg=false;c.bgSize=0;c.quarantined=true;hideChart(c,'ai',ai.cats);
          }else{
            fs.renameSync(tmp,mfile(id,'bg'));c.hasBg=true;c.bgType=type;c.bgSize=buf.length;c.bgName=nm||'bg.jpg';c.quarantined=false;
            if(ai.flagged)hideChart(c,'ai',ai.cats);
          }
          persist();
          if(ai.flagged)notify((ai.minors?'URGENT ':'')+'[Blossom] AI check hid a chart background: "'+c.title+'"',['Uploader: '+c.creator,'Chart: '+c.title+' / '+c.artist,'AI flags: '+ai.cats.join(', '),
            ai.minors?'The image was moved to a private quarantine folder on the server and is no longer served. Do not open, copy or forward it. If it shows a child in a sexual context, report it to the NCMEC CyberTipline (report.cybertip.org, USA) or your country\'s hotline, and keep the file until they say otherwise.':'The chart is hidden from Browse until you approve or delete it.']);
        }
        return send(res,200,{ok:true,status:c.status||'ok'});
      }
      return send(res,405,{error:'Not allowed'});
    }

    if(url==='/api/terms'){
      if(req.method!=='POST')return send(res,405,{error:'POST only'});
      const me=who(req);if(!me)return send(res,401,{error:'Sign in first'});
      db.users[me].termsAt=Date.now();persist();return send(res,200,{ok:true});
    }

    if(url==='/api/report'){
      if(req.method!=='POST')return send(res,405,{error:'POST only'});
      const me=who(req);if(!me)return send(res,401,{error:'Sign in to report'});
      const {type,id,reason,note}=await body(req),U=db.users[me];
      if(!['chart','user'].includes(type)||!REASONS[reason])return send(res,400,{error:'Pick a reason'});
      const target=type==='user'?String(id||'').trim().toLowerCase():String(id||'');
      const tc=type==='chart'?db.charts[target]:null,tu=type==='user'?db.users[target]:null;
      if(!(tc||tu))return send(res,404,{error:'That '+type+' no longer exists'});
      if(type==='user'&&(target===me||isAdmin(target)))return send(res,400,{error:'You cannot report that account'});
      if(type==='chart'&&tc.owner===me)return send(res,400,{error:'That is your own chart'});
      const n=Date.now();
      if(db.reports.filter(r=>r.by===me&&n-r.ts<36e5).length>=10)return send(res,429,{error:'Too many reports this hour. Please try again later.'});
      if(db.reports.some(r=>r.open&&r.by===me&&r.type===type&&r.target===target))return send(res,409,{error:'You already reported this. Thanks, we will review it.'});
      const rep={id:crypto.randomBytes(6).toString('hex'),type,target,by:me,byName:U.name,reason,note:String(note||'').replace(/[\u0000-\u001f]/g,' ').trim().slice(0,300),ts:n,open:true};
      db.reports.push(rep);
      const open=openReports(type,target),people=new Set(open.map(r=>r.by)).size;
      let hidden=false;
      if(type==='chart'&&people>=REPORT_HIDE&&tc.status!=='hidden'){hideChart(tc,'reports');hidden=true}
      persist();
      const label=type==='chart'?'chart "'+tc.title+'" by '+tc.creator:'player '+tu.name;
      if(people===1||hidden){
        notify((hidden?'[Blossom] Chart hidden after '+people+' reports: ':'[Blossom] New report: ')+label,
          ['Reported '+label,'Reason: '+REASONS[reason],rep.note?'Note: '+rep.note:'','Reports so far: '+open.length+' from '+people+' player'+(people===1?'':'s'),hidden?'The chart is now hidden from Browse until you approve or delete it.':''].filter(Boolean));
      }
      return send(res,200,{ok:true});
    }

    if(url.startsWith('/api/admin/')){
      const me=who(req);if(!me)return send(res,401,{error:'Sign in as admin'});
      if(!isAdmin(me))return send(res,403,{error:'Admins only'});
      const qs=new URLSearchParams(req.url.split('?')[1]||'');
      if(url==='/api/admin/queue'&&req.method==='GET'){
        const charts=Object.entries(db.charts).filter(([id,c])=>c.status==='hidden'||openReports('chart',id).length).map(([id,c])=>chartInfo(id,c)).sort((a,b)=>b.ts-a.ts);
        const names=new Set([...db.reports.filter(r=>r.open&&r.type==='user').map(r=>r.target),...Object.entries(db.users).filter(([k,U])=>U.banned).map(([k])=>k)]);
        const users=[...names].filter(k=>db.users[k]).map(k=>({name:db.users[k].name,banned:!!db.users[k].banned,charts:Object.values(db.charts).filter(c=>c.owner===k).length,
          reports:openReports('user',k).map(r=>({by:r.byName,reason:r.reason,note:r.note,ts:r.ts}))}));
        return send(res,200,{charts,users,reasons:REASONS,status:{ai:!!process.env.OPENAI_API_KEY,email:!!process.env.RESEND_API_KEY,discord:!!process.env.DISCORD_WEBHOOK_URL,to:mod.ALERT_TO,adminPasswordSet:!!process.env.ADMIN_PASSWORD}});
      }
      if(url==='/api/admin/test-alert'&&req.method==='POST'){
        const delivered=await mod.sendAlert('[Blossom] Test alert','If you can read this, moderation alerts are working.\n\nReview page: '+mod.SITE+'/admin.html');
        return send(res,200,{delivered});
      }
      if(url==='/api/admin/media'&&req.method==='GET'){
        const id=String(qs.get('id')||''),c=db.charts[id];
        if(!c||!c.hasBg||c.quarantined)return send(res,404,{error:'No image'});
        return fs.readFile(mfile(id,'bg'),(e,buf)=>{if(e)return send(res,404,{error:'Missing file'});
          res.writeHead(200,{'Content-Type':c.bgType||'application/octet-stream','Content-Length':buf.length,'X-Content-Type-Options':'nosniff','Cache-Control':'no-store','Access-Control-Allow-Origin':ORIGIN});res.end(buf)});
      }
      if(url==='/api/admin/chart'&&req.method==='POST'){
        const {id,action}=await body(req),c=db.charts[id];if(!c)return send(res,404,{error:'Chart not found'});
        if(action==='approve'){c.status='ok';delete c.hideReason;closeReports('chart',id,'approved')}
        else if(action==='delete'){delete db.charts[id];rmMedia(id);social.dropChartBoard(id);closeReports('chart',id,'deleted')}
        else return send(res,400,{error:'Unknown action'});
        persist(true);return send(res,200,{ok:true});
      }
      if(url==='/api/admin/user'&&req.method==='POST'){
        const {name,action}=await body(req),k=String(name||'').trim().toLowerCase(),U=db.users[k];
        if(!U)return send(res,404,{error:'No such user'});
        if(isAdmin(k))return send(res,400,{error:'You cannot do that to the admin account'});
        const theirs=()=>Object.entries(db.charts).filter(([id,c])=>c.owner===k);
        if(action==='ban'){
          U.banned=true;U.bannedAt=Date.now();for(const t of Object.keys(db.tokens))if(db.tokens[t].u===k)delete db.tokens[t];
          for(const [id,c] of theirs())if(c.status!=='hidden')hideChart(c,'banned');
          closeReports('user',k,'banned');
        }else if(action==='unban'){
          U.banned=false;delete U.bannedAt;for(const [id,c] of theirs())if(c.hideReason==='banned'){c.status='ok';delete c.hideReason}
        }else if(action==='dismiss'){closeReports('user',k,'dismissed')}
        else if(action==='delete'){
          for(const [id] of theirs()){delete db.charts[id];rmMedia(id);social.dropChartBoard(id);closeReports('chart',id,'owner deleted')}
          social.dropUser(k);rmSave(k);
          for(const t of Object.keys(db.tokens))if(db.tokens[t].u===k)delete db.tokens[t];
          closeReports('user',k,'deleted');delete db.users[k];
        }else return send(res,400,{error:'Unknown action'});
        persist(true);return send(res,200,{ok:true});
      }
      return send(res,404,{error:'Not found'});
    }
    if(url==='/api/save'){
      const me=who(req);
      if(!me)return send(res,401,{error:'Not signed in'});
      const U=db.users[me];
      if(req.method==='GET'){let data=null;try{data=JSON.parse(await fs.promises.readFile(saveFile(me),'utf8'))}catch(e){}return send(res,200,{data,ts:U.ts})}
      if(req.method==='PUT'){
        if(writeLimited(me,30))return send(res,429,{error:'Syncing too fast. Wait a minute.'});
        const {data,pub}=await body(req,MAXSAVE);
        if(!data&&pub!==undefined){U.pub=cleanPub(pub);persist();return send(res,200,{ok:true,ts:U.ts,pubOnly:true})}
        if(!data||typeof data!=='object'||Array.isArray(data)||data.app!=='blossom')return send(res,400,{error:'Bad data'});
        writeSave(me,data);U.hasData=true;U.pub=cleanPub(pub);U.ts=Date.now();persist();return send(res,200,{ok:true,ts:U.ts})}
      return send(res,405,{error:'Not allowed'});
    }
    if(url==='/'||url==='/health')return send(res,200,{ok:true,name:'blossom-server',users:Object.keys(db.users).length,charts:Object.keys(db.charts).length,upSeconds:Math.round((Date.now()-STARTED)/1000)});
    send(res,404,{error:'Not found'});
  }catch(e){if(e&&e.message==='too big')res.shouldKeepAlive=false;if(!res.headersSent)send(res,e&&e.busy?503:e&&e.message==='too big'?413:400,{error:e&&e.busy?'The server is busy, try again in a moment':e&&e.message==='too big'?'That is too large':'Bad request'})}
});
server.requestTimeout=120000;server.headersTimeout=30000;server.keepAliveTimeout=5000;
server.listen(PORT,()=>console.log('Blossom server on :'+PORT+' data in '+DATA));
