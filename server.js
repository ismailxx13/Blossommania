// Blossom account server: zero dependencies (Node 18+). Run: node server.js
const http=require('http'),fs=require('fs'),crypto=require('crypto'),path=require('path');
const PORT=process.env.PORT||3000,DATA=process.env.DATA_DIR||path.join(__dirname,'data'),FILE=path.join(DATA,'db.json');
const ORIGIN=process.env.ALLOW_ORIGIN||'*';
const MEDIA=path.join(DATA,'media');
fs.mkdirSync(DATA,{recursive:true});fs.mkdirSync(MEDIA,{recursive:true});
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
const send=(res,code,o)=>{res.writeHead(code,{'Content-Type':'application/json','Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Headers':'Content-Type,Authorization','Access-Control-Allow-Methods':'GET,PUT,POST,DELETE,OPTIONS'});res.end(JSON.stringify(o))};
const body=(req,max)=>new Promise((ok,no)=>{max=max||8e6;let n=0,b=[];req.on('data',c=>{n+=c.length;if(n>max){no(new Error('too big'));req.destroy()}else b.push(c)});req.on('end',()=>{try{ok(JSON.parse(Buffer.concat(b).toString()||'{}'))}catch(e){no(e)}})});
const MAXA=25e6,MAXB=8e6,MAXUSER=400e6;
const AUD={'audio/mpeg':1,'audio/ogg':1,'audio/wav':1,'audio/x-wav':1,'audio/mp4':1,'audio/aac':1,'audio/flac':1,'audio/webm':1};
const IMG={'image/jpeg':1,'image/png':1,'image/gif':1,'image/webp':1};
const mfile=(id,kind)=>path.join(MEDIA,crypto.createHash('sha1').update(id).digest('hex')+'.'+kind);
const rmMedia=id=>{for(const k of ['audio','bg'])fs.unlink(mfile(id,k),()=>{})};
const rawBody=(req,max)=>new Promise((ok,no)=>{let n=0,b=[];req.on('data',c=>{n+=c.length;if(n>max){no(new Error('too big'));req.destroy()}else b.push(c)});req.on('end',()=>ok(Buffer.concat(b)));req.on('error',no)});
const hash=(p,salt)=>crypto.scryptSync(p,salt,32).toString('hex');
const clientIp=req=>String(req.headers['cf-connecting-ip']||(req.headers['x-forwarded-for']||'').split(',')[0]||req.socket.remoteAddress||'').trim();
const tries={},rd={};
setInterval(()=>{const n=Date.now();for(const m of [tries,rd])for(const k of Object.keys(m)){m[k]=m[k].filter(t=>n-t<6e4);if(!m[k].length)delete m[k]}
  let ch=false;for(const [t,v] of Object.entries(db.tokens))if(!db.users[v.u]||n-v.ts>90*864e5){delete db.tokens[t];ch=true}
  if(ch)persist()},6e4).unref();const readLimited=ip=>{const n=Date.now(),a=(rd[ip]=(rd[ip]||[]).filter(t=>n-t<6e4));a.push(n);return a.length>120};
const cleanPub=p=>{
  if(!p||typeof p!=='object')return null;
  const str=(v,n)=>typeof v==='string'?v.slice(0,n):'',num=v=>Number.isFinite(+v)?Math.round(+v*100)/100:0;
  const o={pp:num(p.pp),plays:Math.max(0,Math.floor(num(p.plays))),acc:num(p.acc),ach:Math.max(0,Math.floor(num(p.ach))),ms:Math.max(0,Math.floor(num(p.ms))),
    emoji:str(p.emoji,4),col:/^#[0-9a-f]{6}$/i.test(p.col||'')?p.col:'#ff6f61',title:str(p.title,28),flag:str(p.flag,4),
    pfp:typeof p.pfp==='string'&&/^data:image\/jpeg;base64,[A-Za-z0-9+\/=]+$/.test(p.pfp)&&p.pfp.length<30000?p.pfp:'',
    top:(Array.isArray(p.top)?p.top:[]).slice(0,5).map(t=>({t:str(t.t,60),a:str(t.a,40),k:Math.floor(num(t.k)),v:str(t.v,30),g:str(t.g,3),acc:num(t.acc),pp:num(t.pp),m:str(t.m,20)})),ts:Date.now()};
  return o;
};
const card=(U,full)=>{const p=U.pub;return{name:U.name,pp:p.pp,emoji:p.emoji,col:p.col,title:p.title,flag:p.flag,pfp:p.pfp,...(full?{plays:p.plays,acc:p.acc,ach:p.ach,ms:p.ms,top:p.top,seen:p.ts}:{})}};
const limited=ip=>{const n=Date.now(),a=(tries[ip]=(tries[ip]||[]).filter(t=>n-t<6e4));a.push(n);return a.length>20};
const intArr=(a,mult,max)=>Array.isArray(a)&&a.length<=max&&a.length%mult===0&&a.every(v=>Number.isInteger(v)&&v>=0&&v<=36e6)?a:null;
function cleanChart(c,owner,name){
  if(!c||typeof c!=='object')return null;
  const str=(v,n)=>typeof v==='string'?v.trim().slice(0,n):'',num=v=>Number.isFinite(+v)?Math.round(+v*100)/100:0;
  const notes=intArr(c.notes,3,30000),dmg=intArr(c.dmg||[],2,4000);if(!notes||!dmg||!notes.length)return null;
  const keys=Math.floor(num(c.keys));if(keys<2||keys>10)return null;
  const gim=(Array.isArray(c.gim)?c.gim:[]).slice(0,500).filter(g=>g&&['speed','flip','shake'].includes(g.type)&&Number.isFinite(+g.t)&&Number.isFinite(+g.v)).map(g=>({t:Math.round(+g.t),type:g.type,v:num(g.v)}));
  const tp=(Array.isArray(c.tp)?c.tp:[]).slice(0,200).filter(p=>p&&Number.isFinite(+p.t)&&+p.bl>=100&&+p.bl<=6e4).map(p=>({t:Math.round(+p.t),bl:+p.bl,meter:Math.min(16,Math.max(1,Math.floor(+p.meter)||4))}));
  if(!tp.length)return null;
  const o={owner,creator:name,title:str(c.title,60)||'Untitled',artist:str(c.artist,60)||'Unknown',version:str(c.version,30)||'Normal',keys,od:Math.min(10,Math.max(0,num(c.od))),hp:Math.min(10,Math.max(0,num(c.hp))),
    bpm:Math.round(num(c.bpm)),len:Math.round(num(c.len)),audioLen:Math.round(num(c.audioLen)),objs:notes.length/3,sr:num(c.sr),notes,dmg,gim,tp,ts:Date.now(),dl:0};
  return JSON.stringify(o).length>600000?null:o;
}
const chartCard=(id,c)=>({id,creator:c.creator,title:c.title,artist:c.artist,version:c.version,keys:c.keys,sr:c.sr,objs:c.objs,len:c.len,bpm:c.bpm,audioLen:c.audioLen,ts:c.ts,dl:c.dl,hasAudio:!!c.hasAudio,hasBg:!!c.hasBg});
function newToken(u){
  const t=crypto.randomBytes(24).toString('hex');db.tokens[t]={u,ts:Date.now()};
  const mine=Object.entries(db.tokens).filter(([k,v])=>v.u===u).sort((a,b)=>a[1].ts-b[1].ts);
  while(mine.length>10){delete db.tokens[mine.shift()[0]]}
  persist(true);return t}
http.createServer(async(req,res)=>{
  if(req.method==='OPTIONS')return send(res,204,{});
  try{
    const url=req.url.split('?')[0],ip=clientIp(req);
    if(url==='/api/register'||url==='/api/login'){
      if(req.method!=='POST')return send(res,405,{error:'POST only'});
      if(limited(ip))return send(res,429,{error:'Too many tries, wait a minute'});
      const {user,pass}=await body(req),u=String(user||'').trim().slice(0,16);
      if(!u||String(pass||'').length<4)return send(res,400,{error:'Username and a password of 4+ characters required'});
      const k=u.toLowerCase();
      if(url==='/api/register'){
        if(db.users[k])return send(res,409,{error:'That username is taken. If it is yours, tap Sign in instead.'});
        const salt=crypto.randomBytes(16).toString('hex');db.users[k]={name:u,salt,hash:hash(String(pass),salt),data:null,ts:0};persist(true);
        return send(res,200,{token:newToken(k),name:u});
      }
      const U=db.users[k];
      if(!U)return send(res,401,{error:'No account called \"'+u+'\" on the server. Check the spelling, or tap Create an account (the server may have been reset).',code:'no_user'});
      if(!crypto.timingSafeEqual(Buffer.from(U.hash,'hex'),Buffer.from(hash(String(pass),U.salt),'hex')))return send(res,401,{error:'Wrong password',code:'bad_pass'});
      return send(res,200,{token:newToken(k),name:U.name});
    }
    if(url==='/api/users'||url==='/api/profile'){
      if(req.method!=='GET')return send(res,405,{error:'GET only'});
      if(readLimited(ip))return send(res,429,{error:'Slow down'});
      const qs=new URLSearchParams(req.url.split('?')[1]||'');
      if(url==='/api/profile'){
        const U=db.users[String(qs.get('u')||'').trim().toLowerCase()];
        if(!U||!U.pub)return send(res,404,{error:'Player not found (or profile is private)'});
        return send(res,200,{profile:card(U,true)});
      }
      const q=String(qs.get('q')||'').trim().toLowerCase().slice(0,16);
      if(!q)return send(res,200,{users:[]});
      const out=Object.values(db.users).filter(U=>U.pub&&U.name.toLowerCase().includes(q)).sort((a,b)=>a.name.toLowerCase().localeCompare(b.name.toLowerCase())).slice(0,24).map(U=>card(U,false));
      return send(res,200,{users:out});
    }
    if(url==='/api/charts'||url==='/api/chart'){
      const qs=new URLSearchParams(req.url.split('?')[1]||'');
      const m=(req.headers.authorization||'').match(/^Bearer (\w+)$/),T=m&&db.tokens[m[1]],me=T&&db.users[T.u]?T.u:null;
      if(req.method==='GET'){
        if(readLimited(ip))return send(res,429,{error:'Slow down'});
        if(url==='/api/chart'){const id=qs.get('id'),c=db.charts[id];if(!c)return send(res,404,{error:'Chart not found'});c.dl++;persist();return send(res,200,{chart:{id,...c}})}
        const q=String(qs.get('q')||'').trim().toLowerCase().slice(0,40),k=parseInt(qs.get('keys'))||0;
        const out=Object.entries(db.charts).filter(([id,c])=>(!k||c.keys===k)&&(!q||(c.title+' '+c.artist+' '+c.creator+' '+c.version).toLowerCase().includes(q))).sort((a,b)=>b[1].ts-a[1].ts).slice(0,60).map(([id,c])=>chartCard(id,c));
        return send(res,200,{charts:out});
      }
      if(!me)return send(res,401,{error:'Sign in to share charts'});
      if(req.method==='POST'&&url==='/api/charts'){
        const {chart,cid}=await body(req),U=db.users[me],c=cleanChart(chart,me,U.name);
        if(!c)return send(res,400,{error:'That chart could not be shared (needs 1+ notes, valid data)'});
        const id=/^[\w-]{6,40}$/.test(String(cid||''))?me+'_'+cid:null;
        if(!id)return send(res,400,{error:'Bad chart id'});
        const mine=Object.values(db.charts).filter(x=>x.owner===me).length;
        if(!db.charts[id]&&mine>=100)return send(res,400,{error:'You can share up to 100 charts'});
        if(db.charts[id]){const o=db.charts[id];c.dl=o.dl;for(const k of ['hasAudio','audioName','audioType','audioSize','hasBg','bgName','bgType','bgSize'])if(o[k]!==undefined)c[k]=o[k]}
        db.charts[id]=c;persist();return send(res,200,{ok:true,id});
      }
      if(req.method==='DELETE'&&url==='/api/chart'){
        const id=qs.get('id'),c=db.charts[id];if(!c||c.owner!==me)return send(res,404,{error:'Not found'});
        delete db.charts[id];rmMedia(id);persist();return send(res,200,{ok:true});
      }
      return send(res,405,{error:'Not allowed'});
    }
    if(url==='/api/media'){
      const qs=new URLSearchParams(req.url.split('?')[1]||'');
      const id=String(qs.get('id')||''),kind=qs.get('kind')==='bg'?'bg':qs.get('kind')==='audio'?'audio':'',c=db.charts[id];
      if(!c||!kind)return send(res,404,{error:'Not found'});
      if(req.method==='GET'){
        if(readLimited(ip))return send(res,429,{error:'Slow down'});
        if(!c['has'+(kind==='bg'?'Bg':'Audio')])return send(res,404,{error:'No '+kind});
        fs.readFile(mfile(id,kind),(e,buf)=>{
          if(e)return send(res,404,{error:'Missing file'});
          res.writeHead(200,{'Content-Type':c[kind+'Type']||'application/octet-stream','Content-Length':buf.length,'X-Content-Type-Options':'nosniff','Cache-Control':'public, max-age=3600','Access-Control-Allow-Origin':ORIGIN});res.end(buf);
        });
        return;
      }
      if(req.method==='PUT'){
        const m=(req.headers.authorization||'').match(/^Bearer (\w+)$/),T=m&&db.tokens[m[1]],me=T&&db.users[T.u]?T.u:null;
        if(!me)return send(res,401,{error:'Sign in to share charts'});
        if(c.owner!==me)return send(res,403,{error:'Not your chart'});
        const type=String(req.headers['content-type']||'').split(';')[0].trim().toLowerCase(),max=kind==='bg'?MAXB:MAXA;
        if(!(kind==='bg'?IMG:AUD)[type])return send(res,400,{error:'Unsupported file type'});
        const len=parseInt(req.headers['content-length'])||0;if(len>max)return send(res,413,{error:'File too big (max '+Math.round(max/1e6)+' MB)'});
        let buf;try{buf=await rawBody(req,max)}catch(e){return send(res,413,{error:'File too big (max '+Math.round(max/1e6)+' MB)'})}
        if(!buf.length)return send(res,400,{error:'Empty file'});
        const used=Object.entries(db.charts).filter(([i,x])=>x.owner===me&&i!==id).reduce((t,[i,x])=>t+(x.audioSize||0)+(x.bgSize||0),0)+(kind==='bg'?(c.audioSize||0):(c.bgSize||0));
        if(used+buf.length>MAXUSER)return send(res,400,{error:'Your shared songs use too much space. Remove an old chart first.'});
        fs.writeFileSync(mfile(id,kind),buf);
        const nm=String(qs.get('name')||'').replace(/[^\w.\- ()\[\]]/g,'').slice(0,60);
        if(kind==='bg'){c.hasBg=true;c.bgType=type;c.bgSize=buf.length;c.bgName=nm||'bg.jpg'}else{c.hasAudio=true;c.audioType=type;c.audioSize=buf.length;c.audioName=nm||'audio.mp3'}
        persist();return send(res,200,{ok:true});
      }
      return send(res,405,{error:'Not allowed'});
    }
    if(url==='/api/save'){
      const m=(req.headers.authorization||'').match(/^Bearer (\w+)$/),T=m&&db.tokens[m[1]];
      if(!T||!db.users[T.u])return send(res,401,{error:'Not signed in'});
      const U=db.users[T.u];
      if(req.method==='GET')return send(res,200,{data:U.data,ts:U.ts});
      if(req.method==='PUT'){
        const {data,pub}=await body(req,20e6);
        if(!data&&pub!==undefined){U.pub=cleanPub(pub);persist();return send(res,200,{ok:true,ts:U.ts,pubOnly:true})}
        if(!data||data.app!=='blossom')return send(res,400,{error:'Bad data'});U.data=data;U.pub=cleanPub(pub);U.ts=Date.now();persist();return send(res,200,{ok:true,ts:U.ts})}
    }
    if(url==='/'||url==='/health')return send(res,200,{ok:true,name:'blossom-server',users:Object.keys(db.users).length,charts:Object.keys(db.charts).length,upSeconds:Math.round((Date.now()-STARTED)/1000)});
    send(res,404,{error:'Not found'});
  }catch(e){send(res,400,{error:'Bad request'})}
}).listen(PORT,()=>console.log('Blossom server on :'+PORT+' data in '+DATA));
