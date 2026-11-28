const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, randomBytes, scrypt: scryptCallback, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const { Pool } = require('pg');

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'transactions.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const scrypt = promisify(scryptCallback);
const sessions = new Map();
const pool = process.env.DATABASE_URL ? new Pool({connectionString:process.env.DATABASE_URL,max:5,...(process.env.DATABASE_URL.includes('sslmode=require')?{ssl:{rejectUnauthorized:false}}:{})}) : null;
const MIME = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml' };

const examples = [
  ['expense','Café da manhã','Padaria Bela Vista','Alimentação fora','Dinheiro',18.20,19],
  ['expense','Corrida de app','App de transporte','Transporte','Crédito',24.50,18],
  ['expense','Reposição de itens','Mercado Bom Preço','Mercado','Débito',128.35,16],
  ['expense','Cinema','Cine Plaza','Lazer','Crédito',56,14],
  ['expense','Remédios','Drogaria Vila Nova','Saúde','Pix',67.40,12],
  ['income','Site para cliente','Estúdio Beta','Freelance','Pix',650,12],
  ['expense','Combustível','Posto Central','Transporte','Crédito',180,10],
  ['expense','Almoço','Restaurante do Zé','Alimentação fora','Crédito',38.90,9],
  ['expense','Compras do mês','Mercado Bom Preço','Mercado','Débito',412.80,7],
  ['expense','Aluguel','Imobiliária Central','Moradia','Pix',1350,5],
  ['income','Salário','Empresa Alfa','Salário','Transferência',4800,5]
].map(([type,description,location,category,payment,amount,day])=>({id:randomUUID(),profileId:'default',type,description,location,category,payment,amount,date:`2026-11-${String(day).padStart(2,'0')}`,isExample:true}));

async function readUsers() {
  if(pool){const {rows}=await pool.query('SELECT id,username,username_key AS "usernameKey",password_salt AS salt,password_hash AS hash,cycle_start_day AS "cycleStartDay",cycle_end_day AS "cycleEndDay" FROM app_users ORDER BY username_key');return rows;}
  await fs.mkdir(DATA_DIR,{recursive:true});
  try { const users=JSON.parse(await fs.readFile(USERS_FILE,'utf8'));return Array.isArray(users)?users:[]; }
  catch(error) { if(error.code==='ENOENT')return [];throw error; }
}
async function writeUsers(users) {
  if(pool){for(const user of users)await pool.query('INSERT INTO app_users(id,username,username_key,password_salt,password_hash,cycle_start_day,cycle_end_day) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET username=EXCLUDED.username,username_key=EXCLUDED.username_key,password_salt=EXCLUDED.password_salt,password_hash=EXCLUDED.password_hash,cycle_start_day=EXCLUDED.cycle_start_day,cycle_end_day=EXCLUDED.cycle_end_day',[user.id,user.username,user.usernameKey,user.salt,user.hash,user.cycleStartDay||1,user.cycleEndDay||1]);return;}
  await fs.mkdir(DATA_DIR,{recursive:true});await fs.writeFile(USERS_FILE,JSON.stringify(users,null,2));
}
async function passwordRecord(password) { const salt=randomBytes(16).toString('hex');const hash=await scrypt(password,salt,64);return {salt,hash:hash.toString('hex')}; }
async function passwordMatches(password,user) { const hash=await scrypt(password,user.salt,64);const expected=Buffer.from(user.hash,'hex');return hash.length===expected.length&&timingSafeEqual(hash,expected); }
function parseCookies(header='') { return Object.fromEntries(header.split(';').map(part=>part.trim().split(/=(.*)/s).slice(0,2)).filter(([key,value])=>key&&value!==undefined).flatMap(([key,value])=>{try{return [[key,decodeURIComponent(value)]]}catch{return []}})); }
async function sessionUser(req) {
  const token=parseCookies(req.headers.cookie).meu_bolso_session;if(!token)return null;
  if(pool){const {rows}=await pool.query('SELECT user_id AS "userId",username,expires_at FROM app_sessions WHERE token=$1 AND expires_at>NOW()',[token]);if(!rows.length)return null;return {userId:rows[0].userId,username:rows[0].username,expires:new Date(rows[0].expires_at).getTime()};}
  const session=sessions.get(token);if(!session)return null;if(session.expires<Date.now()){sessions.delete(token);return null}return session;
}
async function startSession(res,user,remember=false) {
  const now=Date.now();const maxAge=remember?30*24*60*60:12*60*60;for(const [key,value] of sessions)if(value.expires<now)sessions.delete(key);const token=randomBytes(32).toString('hex');const expires=now+maxAge*1000;const session={userId:user.id,username:user.username,expires};
  if(pool){await pool.query('DELETE FROM app_sessions WHERE expires_at<=NOW()');await pool.query('INSERT INTO app_sessions(token,user_id,username,expires_at) VALUES($1,$2,$3,$4)',[token,user.id,user.username,new Date(expires).toISOString()]);}else sessions.set(token,session);
  const secure=process.env.RENDER?' Secure;':'';const persistence=remember?` Max-Age=${maxAge};`:'';res.setHeader('Set-Cookie',`meu_bolso_session=${token}; Path=/; HttpOnly; SameSite=Lax;${persistence}${secure}`);
}
async function clearSession(req,res) { const token=parseCookies(req.headers.cookie).meu_bolso_session;if(token){sessions.delete(token);if(pool)await pool.query('DELETE FROM app_sessions WHERE token=$1',[token]);}const secure=process.env.RENDER?' Secure;':'';res.setHeader('Set-Cookie',`meu_bolso_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0;${secure}`); }
function passwordIsValid(password) { return typeof password==='string'&&password.length<=128&&(password.match(/[0-9]/g)||[]).length>=6&&/[^\p{L}\p{N}\s]/u.test(password); }
async function claimLegacyData(userId) {
  const profiles=await readProfiles();let profilesChanged=false;
  if(!profiles.length){profiles.push({id:'default',name:'Pessoal',userId,isDefault:true});profilesChanged=true;}
  for(const profile of profiles)if(!profile.userId){profile.userId=userId;profile.isDefault=profile.id==='default';profilesChanged=true;}
  if(profilesChanged)await writeProfiles(profiles);
  const data=await readData();if(!data.length)data.push(...examples);let dataChanged=data.length>0;
  for(const item of data)if(!item.userId){item.userId=userId;dataChanged=true;}
  if(dataChanged)await writeData(data);
}
async function ensureDefaultProfile(userId) {
  const profiles=await readProfiles();if(profiles.some(x=>x.userId===userId&&x.isDefault))return profiles;
  profiles.push({id:randomUUID(),name:'Pessoal',userId,isDefault:true});await writeProfiles(profiles);return profiles;
}

async function readProfiles() {
  if(pool){const {rows}=await pool.query('SELECT id,name,user_id AS "userId",is_default AS "isDefault" FROM app_profiles ORDER BY is_default DESC,name');return rows;}
  await fs.mkdir(DATA_DIR,{recursive:true});
  try { const profiles=JSON.parse(await fs.readFile(path.join(DATA_DIR,'profiles.json'),'utf8'));if(Array.isArray(profiles)&&profiles.length)return profiles; }
  catch(error) { if(error.code!=='ENOENT') throw error; }
  return [];
}
async function writeProfiles(profiles) {
  if(pool){const client=await pool.connect();try{await client.query('BEGIN');await client.query('DELETE FROM app_profiles');for(const profile of profiles)await client.query('INSERT INTO app_profiles(id,name,user_id,is_default) VALUES($1,$2,$3,$4)',[profile.id,profile.name,profile.userId,Boolean(profile.isDefault)]);await client.query('COMMIT')}catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}return;}
  await fs.mkdir(DATA_DIR,{recursive:true});await fs.writeFile(path.join(DATA_DIR,'profiles.json'),JSON.stringify(profiles,null,2));
}
async function readData() {
  if(pool){const {rows}=await pool.query('SELECT payload FROM transactions ORDER BY transaction_date DESC');return rows.map(row=>row.payload);}
  await fs.mkdir(DATA_DIR,{recursive:true});
  try { const data=JSON.parse(await fs.readFile(DB_FILE,'utf8'));let changed=false;for(const item of data)if(!item.profileId){item.profileId='default';changed=true;}if(changed)await writeData(data);return data; }
  catch (error) { if(error.code!=='ENOENT') throw error; await writeData(examples); return examples; }
}
async function writeData(data) {
  if(pool){const client=await pool.connect();try{await client.query('BEGIN');await client.query('DELETE FROM transactions');for(const item of data)await client.query('INSERT INTO transactions(id,user_id,profile_id,transaction_date,payload) VALUES($1,$2,$3,$4,$5::jsonb)',[item.id,item.userId,item.profileId,item.date,JSON.stringify(item)]);await client.query('COMMIT')}catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}return;}
  await fs.mkdir(DATA_DIR,{recursive:true}); await fs.writeFile(DB_FILE,JSON.stringify(data,null,2));
}
async function initializeDatabase() {
  if(!pool)return;
  await pool.query(`CREATE TABLE IF NOT EXISTS app_users(id TEXT PRIMARY KEY,username TEXT NOT NULL,username_key TEXT NOT NULL UNIQUE,password_salt TEXT NOT NULL,password_hash TEXT NOT NULL,cycle_start_day INTEGER NOT NULL DEFAULT 1,cycle_end_day INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS app_profiles(id TEXT PRIMARY KEY,name TEXT NOT NULL,user_id TEXT,is_default BOOLEAN NOT NULL DEFAULT FALSE);
    CREATE TABLE IF NOT EXISTS transactions(id TEXT PRIMARY KEY,user_id TEXT,profile_id TEXT NOT NULL,transaction_date DATE NOT NULL,payload JSONB NOT NULL);
    CREATE TABLE IF NOT EXISTS app_sessions(token TEXT PRIMARY KEY,user_id TEXT NOT NULL,username TEXT NOT NULL,expires_at TIMESTAMPTZ NOT NULL);
    CREATE INDEX IF NOT EXISTS transactions_owner_profile_date_idx ON transactions(user_id,profile_id,transaction_date);
    CREATE INDEX IF NOT EXISTS app_sessions_expiry_idx ON app_sessions(expires_at);`);
  const counts=await pool.query('SELECT (SELECT COUNT(*) FROM app_users) AS users,(SELECT COUNT(*) FROM app_profiles) AS profiles,(SELECT COUNT(*) FROM transactions) AS transactions');
  const count=counts.rows[0];
  if(Number(count.users)+Number(count.profiles)+Number(count.transactions)===0){
    const readLegacy=async file=>{try{return JSON.parse(await fs.readFile(path.join(DATA_DIR,file),'utf8'))}catch(error){if(error.code==='ENOENT')return [];throw error}};
    const users=await readLegacy('users.json');const profiles=await readLegacy('profiles.json');const data=await readLegacy('transactions.json');
    if(users.length)await writeUsers(users);if(profiles.length)await writeProfiles(profiles);if(data.length)await writeData(data);
  }
  const users=await readUsers();
  if(users.length===1){
    const profiles=await readProfiles();let changed=false;for(const profile of profiles)if(!profile.userId){profile.userId=users[0].id;profile.isDefault=profile.id==='default';changed=true}if(changed)await writeProfiles(profiles);
    const data=await readData();let dataChanged=false;for(const item of data)if(!item.userId){item.userId=users[0].id;dataChanged=true}if(dataChanged)await writeData(data);
  }
}
function send(res,status,data) { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); res.end(JSON.stringify(data)); }
async function body(req) { let raw=''; for await(const chunk of req) { raw+=chunk; if(raw.length>20000) throw Object.assign(new Error('Corpo muito grande'),{status:413}); } try{return JSON.parse(raw||'{}')}catch{return null} }
function validDate(value) { return typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T12:00:00`)); }

const server = http.createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/api/health') return send(res,200,{status:'ok'});
    if(url.pathname==='/api/auth/session'&&req.method==='GET'){const session=await sessionUser(req);return send(res,200,session?{authenticated:true,username:session.username}:{authenticated:false});}
    if(url.pathname==='/api/auth/register'&&req.method==='POST'){
      const input=await body(req);const username=typeof input?.username==='string'?input.username.trim():'';const usernameKey=username.toLocaleLowerCase('en-US');const password=input?.password;
      if(!/^[A-Za-z0-9._-]{3,32}$/.test(username))return send(res,400,{error:'O nome de usuário deve ter de 3 a 32 caracteres: letras, números, ponto, hífen ou sublinhado.'});
      if(!passwordIsValid(password))return send(res,400,{error:'A senha precisa ter pelo menos 6 números e 1 caractere especial.'});
      const users=await readUsers();if(users.some(x=>x.usernameKey===usernameKey))return send(res,409,{error:'Este nome de usuário já está cadastrado.'});
      const user={id:randomUUID(),username,usernameKey,cycleStartDay:1,cycleEndDay:1,...await passwordRecord(password)};
      if(!users.length)await claimLegacyData(user.id);await ensureDefaultProfile(user.id);users.push(user);await writeUsers(users);await startSession(res,user,false);return send(res,201,{authenticated:true,username:user.username});
    }
    if(url.pathname==='/api/auth/login'&&req.method==='POST'){
      const input=await body(req);const usernameKey=typeof input?.username==='string'?input.username.trim().toLocaleLowerCase('en-US'):'';const password=typeof input?.password==='string'?input.password:'';const users=await readUsers();const user=users.find(x=>x.usernameKey===usernameKey);
      if(!user||!await passwordMatches(password,user))return send(res,401,{error:'Nome de usuário ou senha inválidos.'});
      await ensureDefaultProfile(user.id);const remember=input?.remember===true;await startSession(res,user,remember);return send(res,200,{authenticated:true,username:user.username});
    }
    if(url.pathname==='/api/auth/logout'&&req.method==='POST'){await clearSession(req,res);return send(res,200,{ok:true});}
    const session=await sessionUser(req);
    const publicAuthPaths=new Set(['/login.html','/register.html','/auth.js','/auth.css','/auth-remember.css']);
    if(!session&&url.pathname.startsWith('/api/'))return send(res,401,{error:'Faça login para continuar.'});
    if(!session&&!publicAuthPaths.has(url.pathname)){res.writeHead(302,{Location:'/login.html','Cache-Control':'no-store'});return res.end();}
    if(session&&(url.pathname==='/login.html'||url.pathname==='/register.html')){res.writeHead(302,{Location:'/','Cache-Control':'no-store'});return res.end();}
    if(url.pathname.startsWith('/api/')) {
      if(req.method==='GET'&&url.pathname==='/api/settings'){const user=(await readUsers()).find(x=>x.id===session.userId);return send(res,200,{cycleStartDay:user?.cycleStartDay||1,cycleEndDay:user?.cycleEndDay||1});}
      if(req.method==='PUT'&&url.pathname==='/api/settings'){const input=await body(req);const start=Number(input?.cycleStartDay);const end=Number(input?.cycleEndDay);if(!Number.isInteger(start)||start<1||start>31||!Number.isInteger(end)||end<1||end>31)return send(res,400,{error:'Escolha dias entre 1 e 31.'});const users=await readUsers();const user=users.find(x=>x.id===session.userId);if(!user)return send(res,401,{error:'Faça login novamente.'});user.cycleStartDay=start;user.cycleEndDay=end;await writeUsers(users);return send(res,200,{cycleStartDay:start,cycleEndDay:end});}
      if(req.method==='GET'&&url.pathname==='/api/profiles') return send(res,200,(await readProfiles()).filter(x=>x.userId===session.userId));
      if(req.method==='POST'&&url.pathname==='/api/profiles') { const input=await body(req);const name=typeof input?.name==='string'?input.name.trim().slice(0,40):'';if(!name)return send(res,400,{error:'Informe um nome para o perfil.'});const profiles=await readProfiles();if(profiles.some(x=>x.userId===session.userId&&x.name.toLocaleLowerCase('pt-BR')===name.toLocaleLowerCase('pt-BR')))return send(res,409,{error:'Já existe um perfil com esse nome.'});const profile={id:randomUUID(),name,userId:session.userId,isDefault:false};profiles.push(profile);await writeProfiles(profiles);return send(res,201,profile); }
      const profileMatch=url.pathname.match(/^\/api\/profiles\/([\w-]+)$/);
      if(req.method==='DELETE'&&profileMatch) {const profiles=await readProfiles();const profile=profiles.find(x=>x.id===profileMatch[1]&&x.userId===session.userId);if(!profile)return send(res,404,{error:'Perfil não encontrado.'});if(profile.isDefault)return send(res,400,{error:'O perfil principal não pode ser removido.'});await writeProfiles(profiles.filter(x=>x.id!==profile.id));const data=await readData();await writeData(data.filter(x=>!(x.profileId===profile.id&&x.userId===session.userId)));return send(res,200,{ok:true});}
      if(req.method==='GET' && url.pathname==='/api/transactions') {
        const month=url.searchParams.get('month'); if(month&&!/^\d{4}-\d{2}$/.test(month)) return send(res,400,{error:'Mês inválido'});
        const profileId=url.searchParams.get('profileId');const profiles=await readProfiles();if(!profileId||!profiles.some(x=>x.id===profileId&&x.userId===session.userId))return send(res,404,{error:'Perfil não encontrado.'});const data=await readData(); return send(res,200,data.filter(x=>x.userId===session.userId&&x.profileId===profileId&&(!month||x.date.startsWith(month))).sort((a,b)=>b.date.localeCompare(a.date)));
      }
      if(req.method==='POST' && url.pathname==='/api/transactions') {
        const item=await body(req); if(!item||!['income','expense'].includes(item.type)||typeof item.description!=='string'||!item.description.trim()||typeof item.location!=='string'||!item.location.trim()||typeof item.category!=='string'||typeof item.payment!=='string'||!Number.isFinite(item.amount)||item.amount<=0||!validDate(item.date)) return send(res,400,{error:'Preencha os campos corretamente. O valor deve ser maior que zero.'});
        const profiles=await readProfiles();const profileId=typeof item.profileId==='string'?item.profileId:'';if(!profiles.some(x=>x.id===profileId&&x.userId===session.userId))return send(res,404,{error:'Perfil não encontrado.'});
        const installments=item.type==='expense'&&item.payment==='Crédito'?Number(item.installments):1;
        if(item.type==='expense'&&item.payment==='Crédito'&&(!Number.isInteger(installments)||installments<2||installments>48)) return send(res,400,{error:'Informe de 2 a 48 parcelas para compras no crédito.'});
        const data=await readData(); const created={id:randomUUID(),userId:session.userId,profileId,type:item.type,description:item.description.trim().slice(0,120),location:item.location.trim().slice(0,120),category:item.category.slice(0,60),payment:item.payment.slice(0,60),amount:Math.round(item.amount*100)/100,date:item.date,installments,isExample:false}; data.push(created); await writeData(data); return send(res,201,created);
      }
      const match=url.pathname.match(/^\/api\/transactions\/([\w-]+)$/);
      if(req.method==='DELETE'&&match) { const data=await readData();const next=data.filter(x=>!(x.id===match[1]&&x.userId===session.userId));if(next.length===data.length)return send(res,404,{error:'Lançamento não encontrado'});await writeData(next);return send(res,200,{ok:true}); }
      return send(res,404,{error:'Rota não encontrada'});
    }
    if(req.method!=='GET'&&req.method!=='HEAD') { res.writeHead(405);return res.end(); }
    if(url.pathname==='/')url.pathname='/index.html';
    let pathname=decodeURIComponent(url.pathname);if(pathname==='/')pathname='/index.html';const file=path.resolve(PUBLIC_DIR,'.'+pathname);if(!file.startsWith(PUBLIC_DIR+path.sep)) {res.writeHead(403);return res.end();}
    try {const content=await fs.readFile(file);const ext=path.extname(file);res.writeHead(200,{'Content-Type':MIME[ext]||'application/octet-stream','Cache-Control':ext==='.html'||ext==='.js'||ext==='.css'?'no-cache':'public, max-age=3600'});res.end(req.method==='HEAD'?undefined:content);}catch{res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});res.end('Arquivo não encontrado');}
  } catch(error) { console.error(error);send(res,error.status||500,{error:error.status?error.message:'Erro interno do servidor'}); }
});
initializeDatabase().then(()=>server.listen(PORT,'0.0.0.0',()=>console.log(`Meu Bolso disponível na porta ${PORT}`))).catch(error=>{console.error('Falha ao preparar o banco de dados.',error);process.exit(1)});
process.on('SIGTERM',()=>server.close(async()=>{if(pool)await pool.end();process.exit(0)}));
