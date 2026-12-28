'use strict';
// Shared store. The phone's own copy stays the working copy; this file sends local changes up
// and brings other people's changes down. Refill lists (walk, back room, fill) are never shared.
let fdb,auth,user=null,team={state:'off'},cloud={},members=[],stops=[],ready={p:false,d:false},pushing=false,again=false,pokeT,applyQ=Promise.resolve(),signingUp=false;
// team.state: off (not set up) | loading | out | none | pending | in ;  cloud (saved): {sid,lastP,lastD,dsync,ssync}
const cloudOn=()=>team.state==='in';
const saveCloud=()=>tx('kv','readwrite',s=>s.put(cloud,'cloud'));
const putLocal=p=>tx('products','readwrite',s=>s.put(p));
const S=()=>fdb.collection('stores').doc(cloud.sid);
const now=()=>firebase.firestore.FieldValue.serverTimestamp();
const myName=()=>(user?.displayName||user?.email?.split('@')[0]||'').slice(0,40);
const goodId=x=>/^[A-Za-z0-9_-]{1,40}$/.test(x);
const clean=a=>a.map(s=>({id:s.id,name:s.name,big:!!s.big,frozen:!!s.frozen}));
const secKey=a=>JSON.stringify(clean(a));

async function startCloud(){
  if(typeof FIREBASE==='undefined'||!FIREBASE)return;
  team={state:'loading'};
  try{
    for(const f of['app','auth','firestore'])await new Promise((ok,no)=>{const s=document.createElement('script');s.src=`vendor/firebase-${f}-compat.js`;s.onload=ok;s.onerror=no;document.head.append(s)});
    cloud=await tx('kv','readonly',s=>s.get('cloud'))||{};
    firebase.initializeApp(FIREBASE);auth=firebase.auth();fdb=firebase.firestore();
    if(FIREBASE.emulator){auth.useEmulator('http://localhost:9099',{disableWarnings:true});fdb.useEmulator('localhost',8080)} // tests only
    auth.onAuthStateChanged(u=>{user=u;if(!signingUp)enter().catch(cloudFail)});
  }catch(e){console.error(e);team={state:'off'}}
}
function setTeam(t){team=t;drawTeam();badge()}
function cloudFail(e){console.error(e);if(e?.code==='permission-denied'&&cloudOn())return;setTeam({...team,error:'Could not reach the shared store. It will try again when you reopen the app.'})}
function stopAll(){stops.forEach(f=>f());stops=[];ready={p:false,d:false};members=[]}

async function enter(){
  stopAll();
  if(!user)return setTeam({state:'out'});
  setTeam({state:cloud.uid===user.uid&&cloud.sid?'in':'loading',name:cloud.storeName});
  let sid=cloud.uid===user.uid?cloud.sid:'';
  if(!sid)sid=(await fdb.collection('users').doc(user.uid).get()).data()?.sid;
  if(!sid)return setTeam({state:'none'});
  await useStore(sid);
}
async function useStore(sid){
  if(cloud.sid!==sid||cloud.uid!==user.uid){ // new store for this phone: everything here counts as not sent yet
    cloud={uid:user.uid,sid,lastP:0,lastD:0,dsync:{},ssync:''};
    for(const p of products)if(p.at){delete p.at;await putLocal(p)}
    await saveCloud();
  }
  stops.push(S().collection('members').doc(user.uid).onSnapshot(d=>{
    const st=d.data()?.status;
    if(st==='ok'){if(!ready.on){ready.on=true;listen()}}
    else if(st==='pending')setTeam({state:'pending'});
    else if(!d.metadata.fromCache)kicked();
  },cloudFail));
}
async function kicked(){
  stopAll();cloud={};await saveCloud();
  await fdb.collection('users').doc(user.uid).delete().catch(()=>{});
  setTeam({state:'none'});toast('You are not in the shared store any more. This phone keeps its own copy.',null,6000);
}
const queue=f=>applyQ=applyQ.then(f).catch(cloudFail);
function listen(){
  const T=firebase.firestore.Timestamp,after=ms=>T.fromMillis(ms||0);
  setTeam({state:'in',name:cloud.storeName});
  stops.push(S().onSnapshot(d=>queue(()=>{if(d.exists&&!d.metadata.hasPendingWrites)return applyStore(d.data())}),cloudFail));
  const watch=(col,lastKey,flag,apply)=>stops.push(S().collection(col).where('at','>',after(cloud[lastKey])).orderBy('at').onSnapshot({includeMetadataChanges:true},snap=>{
    const docs=snap.docChanges().filter(c=>c.type!=='removed'&&!c.doc.metadata.hasPendingWrites).map(c=>[c.doc.id,c.doc.data()]),live=!snap.metadata.fromCache;
    queue(async()=>{
      let max=cloud[lastKey]||0;
      for(const[id,d]of docs){if(goodId(id))await apply(id,d);max=Math.max(max,d.at?.toMillis()||0)}
      if(docs.length){cloud[lastKey]=max;await saveCloud();await saveKV();refresh()}
      if(live&&!ready[flag]){ready[flag]=true;poke()}
    });
  },cloudFail));
  watch('products','lastP','p',applyProduct);watch('delivery','lastD','d',applyDelivery);
}
function refresh(){if(!sections.some(s=>s.id===section)&&section!=='all')section=sections[0].id;if(document.activeElement?.id!=='find'){const x=$('#chips').scrollLeft;render();$('#chips').scrollLeft=x}}

// ---------- coming down ----------
async function applyStore(d){
  const owner=d.owner===user.uid;
  cloud.storeName=String(d.name||'Store');
  const theirs=(d.sections||[]).filter(s=>goodId(String(s.id))&&s.name).map(s=>({id:String(s.id),name:String(s.name).slice(0,60),big:!!s.big,frozen:!!s.frozen}));
  if(theirs.length&&(!owner||!cloud.ssync||secKey(sections)===cloud.ssync)&&secKey(theirs)!==secKey(sections)){
    for(const p of products)if(!p.at){const o=secOf(p),m=theirs.find(s=>plain(s.name)===plain(o.name))||theirs.find(s=>s.id===o.id)||theirs[0];if(m.id!==p.section){p.section=m.id;await putLocal(p)}}
    sections=theirs;
  }
  if(theirs.length)cloud.ssync=secKey(theirs);
  await saveCloud();await saveKV();refresh();
  if(owner&&!team.owner)stops.push(S().collection('members').onSnapshot(q=>{members=q.docs.map(m=>({id:m.id,name:String(m.data().name||''),status:m.data().status}));drawTeam();badge()},cloudFail));
  setTeam({state:'in',name:cloud.storeName,owner,code:d.code});
}
const dropLocal=async id=>{products=products.filter(p=>p.id!==id);await tx('products','readwrite',s=>s.delete(id))};
async function applyProduct(id,d){
  const mine=byId(id);
  if(mine&&(mine.dirty||!mine.at))return; // a newer change on this phone is about to be sent
  if(gone[id])return;
  if(d.deleted){if(mine){await dropLocal(id);delete list[id];if(!order.includes(id))delete need[id]}return}
  const p={id,code:String(d.code||''),name:String(d.name||'').slice(0,200),section:String(d.section||''),img:/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(d.img||'')?d.img:'',look:!!d.look,by:String(d.by||'').slice(0,40),at:d.at?.toMillis()||1};
  const twin=p.code&&products.find(x=>x.code===p.code&&x.id!==id);
  if(twin){ // two people added the same barcode: keep one, move everything over
    if(twin.at&&twin.id<id){gone[id]=1;return}
    if(!p.img&&twin.img){p.img=twin.img;p.look=false;p.dirty=true;p.rev=uid()}
    if(list[twin.id]){list[id]=list[id]||list[twin.id];delete list[twin.id]}
    if(order.includes(twin.id)){order=order.filter(i=>i!==twin.id);if(!order.includes(id)){order.push(id);need[id]=need[twin.id]}delete need[twin.id]}
    if(twin.at)gone[twin.id]=1;
    await dropLocal(twin.id);
  }
  const i=products.findIndex(x=>x.id===id);if(i<0)products.push(p);else products[i]=p;
  await putLocal(p);
}
const dkey=n=>n?`${n.qty||1}/${n.since||0}`:'';
function applyDelivery(id,d){
  const have=order.includes(id)?dkey(need[id]||{}):'',known=dkey(cloud.dsync[id]);
  const inc=d.open?{qty:Math.min(9999,Math.max(1,d.qty|0)),since:Number(d.since)||0}:null;
  if(inc)cloud.dsync[id]=inc;else delete cloud.dsync[id];
  if(have!==known)return; // changed here too: this phone's version is sent next
  if(inc){if(!order.includes(id))order.push(id);need[id]={...inc}}else{order=order.filter(i=>i!==id);delete need[id]}
}

// ---------- going up ----------
function poke(){clearTimeout(pokeT);if(cloudOn())pokeT=setTimeout(push,400)}
async function push(){
  if(!cloudOn()||!ready.p||!ready.d)return;
  if(pushing){again=true;return}
  pushing=true;again=false;
  try{
    await applyQ;
    if(team.owner&&cloud.ssync&&secKey(sections)!==cloud.ssync){const k=secKey(sections);await S().update({sections:clean(sections)});cloud.ssync=k;await saveCloud()}
    for(const p of products.filter(p=>p.dirty||!p.at)){
      const rev=p.rev,q=p;
      await S().collection('products').doc(p.id).set({code:p.code||'',name:p.name.slice(0,200),section:p.section,img:p.img||'',look:!!p.look,by:myName(),at:now(),deleted:false});
      const cur=byId(p.id);if(cur===q&&cur.rev===rev){cur.dirty=false;cur.at=cur.at||1;await putLocal(cur)}
    }
    for(const id of Object.keys(gone)){
      await S().collection('products').doc(id).set({deleted:true,by:myName(),at:now()});
      delete gone[id];await tx('kv','readwrite',s=>s.put(gone,'gone'));
    }
    for(const id of new Set([...order,...Object.keys(cloud.dsync)])){
      const n=order.includes(id)?{qty:need[id]?.qty||1,since:need[id]?.since||0}:null,k=cloud.dsync[id];
      if(dkey(n)===dkey(k))continue;
      await S().collection('delivery').doc(id).set({qty:(n||k).qty||1,since:(n||k).since||0,open:!!n,by:myName(),at:now()});
      if(n)cloud.dsync[id]=n;else delete cloud.dsync[id];
      await saveCloud();
    }
  }catch(e){cloudFail(e)}finally{pushing=false;if(again)poke();drawStatus()}
}
addEventListener('online',poke);document.addEventListener('visibilitychange',()=>{if(!document.hidden)poke()});

// ---------- screens ----------
const waiting=()=>members.filter(m=>m.status==='pending');
function badge(){$('#menu').textContent=waiting().length?`Settings (${waiting().length})`:'Settings'}
const unsent=()=>products.filter(p=>p.dirty||!p.at).length+Object.keys(gone).length;
function drawStatus(){const e=$('#teamstatus');if(e)e.textContent=unsent()?`${unsent()} changes waiting to be sent.`:'Everything is shared.'}
function openTeam(){sheet('<div id="team"></div>');drawTeam()}
const ERR={'auth/email-already-in-use':'That email already has an account. Tap Sign in.','auth/invalid-email':'Check the email address.','auth/weak-password':'Use at least 6 characters for the password.','auth/invalid-credential':'Wrong email or password.','auth/invalid-login-credentials':'Wrong email or password.','auth/wrong-password':'Wrong email or password.','auth/user-not-found':'No account with that email.','auth/network-request-failed':'No signal. Try again.','auth/too-many-requests':'Too many tries. Wait a few minutes.','permission-denied':'Not allowed. Check the code, or ask the store owner.','unavailable':'No signal. Try again.'};
function act(id,fn){const b=$('#'+id);if(b)b.onclick=async()=>{b.disabled=true;try{await fn()}catch(e){console.error(e);toast(e.say||ERR[e.code]||'That did not work. Try again.',null,5000)}finally{b.disabled=false}}}
const say=m=>Object.assign(new Error(m),{say:m});
let newAccount=true;
function drawTeam(){
  const t=$('#team');if(!t)return;const close='<button class="wide" data-close>Close</button>',f=(id,l,type,x='')=>`<label for="${id}">${l}</label><input type="${type}" id="${id}" ${x}>`;
  const err=team.error?`<p class="danger">${esc(team.error)}</p>`:'',who=user?`<p class="mute">Signed in as ${esc(myName())}, ${esc(user.email)}</p>`:'';
  if(team.state==='loading')t.innerHTML=`<h2>Shared store</h2><p class="mute">Connecting…</p>${err}${close}`;
  if(team.state==='out'){
    t.innerHTML=`<h2>${newAccount?'Create your account':'Sign in'}</h2><p class="mute">Share products, photos and the delivery list with the people you work with.</p>${newAccount?f('tname','Your name','text','autocomplete="name" maxlength="40"'):''}${f('tmail','Email','email','autocomplete="email" autocapitalize="off"')}${f('tpass','Password','password',`autocomplete="${newAccount?'new':'current'}-password"`)}
    <button class="tag wide" id="tgo">${newAccount?'Create account':'Sign in'}</button><button class="wide" id="tswap">${newAccount?'I already have an account':'Create a new account'}</button>${newAccount?'':'<button class="wide" id="treset">Forgot password</button>'}${close}`;
    $('#tswap').onclick=()=>{newAccount=!newAccount;drawTeam()};
    act('tgo',async()=>{
      const mail=$('#tmail').value.trim(),pass=$('#tpass').value;
      if(!newAccount)return void await auth.signInWithEmailAndPassword(mail,pass);
      const name=$('#tname').value.trim();if(!name)throw say('Type your name first');
      signingUp=true;try{const c=await auth.createUserWithEmailAndPassword(mail,pass);await c.user.updateProfile({displayName:name});user=auth.currentUser}finally{signingUp=false}
      await enter();
    });
    act('treset',async()=>{await auth.sendPasswordResetEmail($('#tmail').value.trim());toast('Check your email for a reset link.',null,5000)});
  }
  if(team.state==='none'){
    t.innerHTML=`<h2>Join a store</h2>${f('tcode','Invite code','text','autocomplete="off" autocapitalize="characters" placeholder="ABCD-2345"')}<button class="tag wide" id="tjoin">Join</button>
    <h2 style="margin-top:28px">Or start one</h2>${f('tstore','Store name','text','maxlength="60" autocomplete="off"')}<button class="wide" id="tnew">Start my store</button>${who}${err}<button class="wide" id="tout">Sign out</button>${close}`;
    act('tjoin',joinStore);act('tnew',newStore);
  }
  if(team.state==='pending'){t.innerHTML=`<h2>Waiting for approval</h2><p>The store owner has to approve you. Ask them to open Settings, then Shared store.</p>${who}<button class="wide" id="tleave">Cancel request</button>${close}`;act('tleave',leave)}
  if(team.state==='in'){
    const others=members.filter(m=>m.id!==user.uid);
    t.innerHTML=`<h2>${esc(team.name||'Shared store')}</h2><p class="mute" id="teamstatus"></p>${err}${team.owner?`
      ${others.length?others.map(m=>`<div class="who"><div><b>${esc(m.name)}</b><div class="mute">${m.status==='ok'?'In your store':'Wants to join'}</div></div>${m.status==='ok'?'':`<button class="tag" id="ok-${esc(m.id)}">Approve</button>`}<button id="no-${esc(m.id)}">${m.status==='ok'?'Remove':'Decline'}</button></div>`).join(''):'<p>Nobody else is here yet. Send an invite, then approve them on this screen.</p>'}
      <p>Invite code <b class="bigcode">${esc(team.code||'')}</b></p><button class="tag wide" id="tinvite">Send invite</button>`:'<p>You share products, photos and the delivery list with this store. Your refill list is only yours.</p>'}
      ${who}${team.owner?'':'<button class="wide" id="tleave">Leave this store</button>'}<button class="wide" id="tout">Sign out</button>${close}`;
    drawStatus();
    for(const m of others){act('ok-'+m.id,()=>S().collection('members').doc(m.id).update({status:'ok'}));act('no-'+m.id,()=>S().collection('members').doc(m.id).delete())}
    act('tleave',leave);
    act('tinvite',async()=>{
      const text=`Join ${team.name} on Restock.\n1. Open ${location.origin+location.pathname} in Safari and add it to your Home Screen.\n2. Open it, then Settings, Shared store. Create an account.\n3. Enter this code: ${team.code}`;
      try{if(navigator.share)return await navigator.share({text})}catch(e){if(e.name==='AbortError')return}
      await navigator.clipboard.writeText(text);toast('Invite copied. Paste it in a text.');
    });
  }
  act('tout',async()=>{stopAll();await auth.signOut()});
  t.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>$('#sheet').close());
}
async function newStore(){
  const name=$('#tstore').value.trim();if(!name)throw say('Type your store name first');
  const A='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',r=crypto.getRandomValues(new Uint8Array(8)),c=[...r].map(n=>A[n%32]).join(''),code=c.slice(0,4)+'-'+c.slice(4);
  const s=fdb.collection('stores').doc(),b=fdb.batch();
  b.set(s,{name,owner:user.uid,code,sections:clean(sections)});b.set(fdb.collection('codes').doc(code),{sid:s.id});b.set(fdb.collection('config').doc('first'),{sid:s.id});
  b.set(s.collection('members').doc(user.uid),{name:myName(),status:'ok',code});b.set(fdb.collection('users').doc(user.uid),{sid:s.id});
  try{await b.commit()}catch(e){if(e.code==='permission-denied')throw say('This app already has a store. Join it with an invite code.');throw e}
  await useStore(s.id);
}
async function joinStore(){
  const c=$('#tcode').value.toUpperCase().replace(/[^A-Z0-9]/g,'');if(c.length!==8)throw say('The code has 8 letters and numbers');
  const code=c.slice(0,4)+'-'+c.slice(4),d=await fdb.collection('codes').doc(code).get();if(!d.exists)throw say('No store has that code. Check it and try again.');
  const sid=d.data().sid;
  await fdb.collection('stores').doc(sid).collection('members').doc(user.uid).set({name:myName(),status:'pending',code});
  await fdb.collection('users').doc(user.uid).set({sid});await useStore(sid);
}
async function leave(){
  const m=S().collection('members').doc(user.uid);stopAll();await m.delete();await fdb.collection('users').doc(user.uid).delete();
  cloud={};await saveCloud();setTeam({state:'none'});toast('You left. This phone keeps its own copy.');
}
