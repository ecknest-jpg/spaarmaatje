// Test van saldo, prullenbak, back-up, herstelkopieën en databehoud in een echte browser.
// Draaien: node tests/saldo.test.js [map-met-app]   (vereist Playwright)
const http=require('http'),fs=require('fs'),path=require('path'),os=require('os');
const {chromium}=require('playwright');
let root=path.resolve(process.argv[2]||path.join(__dirname,'..'));
const oldRoot=process.argv[3]&&path.resolve(process.argv[3]); // optioneel: vorige versie, voor de updatetest
const types={'.html':'text/html','.js':'text/javascript','.svg':'image/svg+xml','.webmanifest':'application/manifest+json'};
let served=root;
const server=http.createServer((q,r)=>{
 const f=path.join(served,q.url.split('?')[0].replace(/\/$/,'/index.html'));
 fs.readFile(f,(e,d)=>{if(e){r.writeHead(404);r.end();return}r.writeHead(200,{'content-type':types[path.extname(f)]||'text/plain'});r.end(d)});
});
const KEY='spaarmaatje_data_v1';
const D='2026-01-01T10:00:00.000Z';
const pot=(id,x={})=>({id,name:'Potje '+id,goal:0,icon:'🐷',createdAt:D,archived:false,...x});
const tx=(id,potId,type,amount,x={})=>({id,potId,type,amount,date:D,note:id,updatedAt:D,...x});
const data=(pots,transactions)=>({version:1,pots,transactions,deletedTransactions:[],updatedAt:D});
let browser,passed=0,failed=0;
const eq=(a,b,m='')=>{if(JSON.stringify(a)!==JSON.stringify(b))throw Error(`${m} verwacht ${JSON.stringify(b)}, kreeg ${JSON.stringify(a)}`)};
async function test(name,seed,fn){
 const ctx=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:fn.sw?'allow':'block'});
 const page=await ctx.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 try{
  await page.goto(base);
  if(seed!==null){await page.evaluate(([k,v])=>localStorage.setItem(k,typeof v==='string'?v:JSON.stringify(v)),[KEY,seed]);await page.reload()}
  await fn(page,ctx);eq(errors,[],'paginafouten:');
  passed++;console.log('✓ '+name);
 }catch(e){failed++;console.log('✗ '+name+'\n    '+e.message.split('\n')[0])}
 await ctx.close();
}
const bal=(p,id)=>p.evaluate(i=>balance(i),id);
const stored=p=>p.evaluate(k=>JSON.parse(localStorage.getItem(k)),KEY);
async function add(p,type,potId,amount){await p.evaluate(([t,i])=>openTransaction(t,i),[type,potId]);await p.fill('#txAmount',String(amount));await p.click('#modalContent button:has-text("Opslaan")')}
async function edit(p,id,{pot,amount,note}={}){
 await p.evaluate(i=>openTransaction(db.transactions.find(t=>t.id===i).type,'',i),id);
 if(pot)await p.selectOption('#txPot',pot);if(amount!==undefined)await p.fill('#txAmount',String(amount));if(note)await p.fill('#txNote',note);
 await p.click('#modalContent button:has-text("Opslaan")');
}
async function importFile(p,content){await p.setInputFiles('input[type=file]',{name:'b.json',mimeType:'application/json',buffer:Buffer.from(typeof content==='string'?content:JSON.stringify(content))});await p.waitForTimeout(150)}
let base;
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port+'/';
 browser=await chromium.launch();
 const two=()=>data([pot('A'),pot('B')],[tx('a1','A','deposit',100),tx('b1','B','deposit',30),tx('a2','A','withdraw',40)]);

 console.log('Transacties');
 await test('storten en opnemen',two(),async p=>{await add(p,'deposit','A',12.5);await add(p,'withdraw','A',2.25);eq(await bal(p,'A'),70.25)});
 await test('opname boven saldo wordt geweigerd',two(),async p=>{await add(p,'withdraw','B',30.01);eq(await bal(p,'B'),30)});
 await test('hele saldo opnemen kan, ook met centen (0,70 + 0,10)',data([pot('A')],[tx('1','A','deposit',.7),tx('2','A','deposit',.1)]),async p=>{await add(p,'withdraw','A',.8);eq(await bal(p,'A'),0)});
 await test('bedrag onder een cent wordt geweigerd',two(),async p=>{await add(p,'deposit','A',.004);eq((await stored(p)).transactions.length,3)});
 await test('bedrag van opname aanpassen',two(),async p=>{await edit(p,'a2',{amount:100});eq(await bal(p,'A'),0);await edit(p,'a2',{amount:100.01});eq(await bal(p,'A'),0)});
 await test('bedrag van storting verhogen en verlagen',two(),async p=>{await edit(p,'a1',{amount:150});eq(await bal(p,'A'),110);await edit(p,'a1',{amount:40});eq(await bal(p,'A'),0)});
 await test('storting verlagen tot onder het opgenomen bedrag wordt geweigerd',two(),async p=>{await edit(p,'a1',{amount:39});eq(await bal(p,'A'),60)});

 console.log('Verplaatsen naar ander potje');
 await test('opname naar potje met te weinig saldo wordt geweigerd',two(),async p=>{await edit(p,'a2',{pot:'B'});eq([await bal(p,'A'),await bal(p,'B')],[60,30])});
 await test('opname naar potje met genoeg saldo',two(),async p=>{await edit(p,'a2',{pot:'B',amount:30});eq([await bal(p,'A'),await bal(p,'B')],[100,0])});
 await test('storting verplaatsen',two(),async p=>{await edit(p,'b1',{pot:'A'});eq([await bal(p,'A'),await bal(p,'B')],[90,0])});
 await test('storting weghalen die al is opgenomen wordt geweigerd',two(),async p=>{await edit(p,'a1',{pot:'B'});eq([await bal(p,'A'),await bal(p,'B')],[60,30])});
 await test('transactie van afgesloten potje aanpassen blijft in dat potje',data([pot('B'),pot('A',{archived:true})],[tx('a1','A','deposit',50)]),async p=>{await edit(p,'a1',{note:'nieuw'});eq([await bal(p,'A'),await bal(p,'B')],[50,0]);eq((await stored(p)).transactions[0].note,'nieuw')});

 console.log('Prullenbak');
 const trash=()=>data([pot('A')],[tx('1','A','deposit',50),tx('2','A','withdraw',40,{deleted:true}),tx('3','A','withdraw',30)]);
 await test('opname herstellen zonder genoeg saldo wordt geweigerd',trash(),async p=>{await p.evaluate(()=>restoreTx('2'));eq(await bal(p,'A'),20);eq((await stored(p)).transactions[1].deleted,true)});
 await test('opname herstellen met genoeg saldo',trash(),async p=>{await add(p,'deposit','A',20);await p.evaluate(()=>restoreTx('2'));eq(await bal(p,'A'),0)});
 await test('storting verwijderen die al is opgenomen wordt geweigerd',two(),async p=>{await p.evaluate(()=>deleteTx('a1'));eq(await bal(p,'A'),60)});
 await test('opname verwijderen, herstellen en definitief wissen',two(),async p=>{await p.evaluate(()=>deleteTx('a2'));eq(await bal(p,'A'),100);await p.evaluate(()=>restoreTx('a2'));eq(await bal(p,'A'),60);await p.evaluate(()=>{deleteTx('a2');purgeTx('a2')});eq(await bal(p,'A'),100);eq((await stored(p)).transactions.length,2)});
 await test('potje dat al negatief staat kan worden rechtgezet',data([pot('A')],[tx('1','A','deposit',10),tx('2','A','withdraw',40)]),async p=>{await edit(p,'2',{amount:20});eq(await bal(p,'A'),-10);await add(p,'deposit','A',10);eq(await bal(p,'A'),0)});

 console.log('Back-up en herstel');
 await test('back-up maken, alles wissen en terugzetten geeft dezelfde gegevens',data([pot('A',{goal:500}),pot('B',{archived:true})],[...two().transactions,tx('w','A','withdraw',5,{deleted:true})]),async p=>{
  await p.evaluate(()=>showPage('settings'));const before=await stored(p);
  const [dl]=await Promise.all([p.waitForEvent('download'),p.evaluate(()=>exportBackup())]);
  const f=path.join(os.tmpdir(),'spaarmaatje-test-'+process.pid+'.json');await dl.saveAs(f);const text=fs.readFileSync(f,'utf8');fs.unlinkSync(f);
  await p.evaluate(()=>localStorage.clear());await p.reload();eq(await stored(p),null);
  await importFile(p,text);await p.reload();const after=await stored(p);eq([after.pots,after.transactions],[before.pots,before.transactions]);
 });
 for(const [n,c] of [['geen JSON','{kapot'],['andere app',{...two(),app:'Anders'}],['transactie zonder datum',{app:'Spaarmaatje',pots:[pot('X')],transactions:[{id:'q',potId:'X',type:'deposit',amount:5}]}],['ongeldig bedrag',{app:'Spaarmaatje',pots:[pot('X')],transactions:[tx('q','X','deposit','abc')]}],['onbekend type',{app:'Spaarmaatje',pots:[pot('X')],transactions:[tx('q','X','iets',5)]}]])
  await test('ongeldige back-up laat gegevens ongemoeid: '+n,two(),async p=>{await importFile(p,c);eq(await stored(p),two());await p.reload();eq(await bal(p,'A'),60)});
 await test('herstelkopie zet vorige stand terug, en daarna weer vooruit',two(),async p=>{await add(p,'deposit','A',10);await p.evaluate(()=>restoreRecovery(1));eq(await bal(p,'A'),60);await p.evaluate(()=>restoreRecovery(1));eq(await bal(p,'A'),70)});
 await test('herstelkopie 2 is twee stappen terug',two(),async p=>{await add(p,'deposit','A',10);await add(p,'deposit','A',10);await p.evaluate(()=>restoreRecovery(2));eq(await bal(p,'A'),60)});

 console.log('Databehoud');
 await test('mislukte opslag wordt gemeld en niet als gelukt getoond',two(),async p=>{
  await p.evaluate(()=>{Storage.prototype.setItem=()=>{throw new DOMException('vol','QuotaExceededError')}});
  await add(p,'deposit','A',10);eq((await p.textContent('#toast')).startsWith('Opslaan mislukt'),true,'melding:');eq([await bal(p,'A'),(await stored(p)).transactions.length],[60,3]);
 });
 await test('beschadigde gegevens: laatste herstelkopie wordt gebruikt',two(),async p=>{await add(p,'deposit','A',10);await p.evaluate(k=>localStorage.setItem(k,'{kapot'),KEY);await p.reload();eq(await bal(p,'A'),60);eq(await p.evaluate(()=>localStorage.getItem('spaarmaatje_beschadigd')),'{kapot')});
 if(oldRoot){
  const upd=async(p,ctx)=>{
   await p.evaluate(()=>navigator.serviceWorker.ready);await p.reload();await add(p,'deposit','A',5);
   const oldV=await p.title(),before=await p.evaluate(()=>JSON.stringify({...localStorage}));
   served=root;await p.reload();await p.waitForTimeout(1500);
   if(await p.title()===oldV)throw Error('niet bijgewerkt');
   eq(await p.evaluate(()=>JSON.stringify({...localStorage})),before,'opslag:');eq(await bal(p,'A'),65);
   eq((await p.evaluate(()=>caches.keys())).length,1,'caches:');
   await ctx.setOffline(true);served=os.tmpdir()+'/bestaat-niet';await p.reload();eq(await bal(p,'A'),65,'offline:');served=root;
  };upd.sw=true;served=oldRoot;
  await test('update vanaf vorige versie behoudt alles, ook offline',two(),upd);served=root;
 }
 await browser.close();server.close();console.log(`\n${passed} geslaagd, ${failed} mislukt`);process.exit(failed?1:0);
})();
