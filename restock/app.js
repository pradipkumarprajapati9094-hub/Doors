'use strict';
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,8);

// ---------- saved data ----------
const DEFAULT_SECTIONS=['Beer','Vodka','Beer cave','Milk','Gatorade','Rockstar + energy','Red Bull','Monster','Pop 500 ml','Pop big bottles','Chocolates','Candies','Chips','Medicines','Ice cream']
  .map((name,i)=>({id:'s'+(i+1),name,big:name==='Beer cave',frozen:name==='Ice cream'}));
// Phones that saved their sections before s11-s15 existed get those added once, unless one with that name is already there.
const plain=n=>n.toLowerCase().replace(/[^a-z]/g,'').replace(/(ies|y|s)$/,'');
function withNewSections(a){
  for(const d of DEFAULT_SECTIONS.slice(10)){
    const same=a.find(s=>s.id===d.id||plain(s.name)===plain(d.name));
    if(!same)a.push({...d});else if(d.frozen)same.frozen=true;
  }
  return a;
}
let sections=DEFAULT_SECTIONS, products=[], list={}, order=[], need={}, gone={}; // list: id -> {qty,got,filled}; need: id -> {qty,since} for items on the order list
let tab='walk', section='s1', dbh, touched=0, unsaved=0, query=''; // touched: last use; unsaved: products changed since the last backup
const RESET_HOURS=10; // a new shift, not midnight: his shifts run past midnight
const db=()=>dbh??=new Promise((ok,no)=>{
  const r=indexedDB.open('restock-app',1);
  r.onupgradeneeded=()=>{r.result.createObjectStore('products',{keyPath:'id'});r.result.createObjectStore('kv')};
  r.onsuccess=()=>ok(r.result);r.onerror=()=>no(r.error);
});
async function tx(store,mode,fn){
  const d=await db();
  return new Promise((ok,no)=>{const t=d.transaction(store,mode),r=fn(t.objectStore(store));t.oncomplete=()=>ok(r?.result);t.onerror=t.onabort=()=>no(t.error)});
}
const fail=e=>{console.error(e);toast('Could not save on this phone. Check free storage.')};
const saveKV=()=>tx('kv','readwrite',s=>{touched=Date.now();s.put(touched,'touched');s.put(unsaved,'unsaved');s.put(list,'list');s.put(order,'order');s.put(need,'need');s.put(gone,'gone');s.put(sections,'sections');s.put({tab,section},'ui')}).then(poke).catch(fail);
// dirty and rev tell sync.js that this product has a change to send
const saveProduct=p=>{p.dirty=true;p.rev=uid();delete gone[p.id];return tx('products','readwrite',s=>s.put(p)).then(poke).catch(fail)};
const byId=id=>products.find(p=>p.id===id);
const secOf=p=>sections.find(s=>s.id===p.section)||sections[0];
const secIdx=p=>sections.indexOf(secOf(p));
const inOrder=(a,b)=>secIdx(a)-secIdx(b)||a.name.localeCompare(b.name);

// ---------- small UI helpers ----------
let toastT;const toastEl=$('#toast');
function toast(msg,undo,ms){
  const t=toastEl;($('dialog[open]')||document.body).append(t);t.innerHTML=`<span>${esc(msg)}</span>${undo?'<button>Undo</button>':''}`;
  t.style.display='flex';clearTimeout(toastT);toastT=setTimeout(()=>t.style.display='none',ms||(undo?7000:2800));
  if(undo)t.querySelector('button').onclick=()=>{undo();t.style.display='none'};
}
const pic=p=>p.img?`<img src="${esc(p.img)}" alt="">`:`<span>${esc(p.name)}</span>`;
const unit=(p,n)=>secOf(p).big?(n===1?'box':'boxes'):'';
function snapshotUndo(){const l=structuredClone(list),o=[...order],nd=structuredClone(need);return()=>{list=l;order=o;need=nd;saveKV();render()}}

// A list nobody touched for RESET_HOURS belongs to the last shift. Products, photos and Order stay.
function freshShift(){
  if(!touched||Date.now()-touched<RESET_HOURS*36e5||!Object.keys(list).length)return;
  const u=snapshotUndo();list={};tab='walk';saveKV();render();toast('New shift: list cleared. Products are saved.',u,15000);
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)freshShift()});

// ---------- screens ----------
const TABS={walk:'Walk',back:'Back room',fill:'Fill',order:'Order 🚚'};
function render(){
  const lines=products.filter(p=>list[p.id]);
  const left={walk:0,back:lines.filter(p=>!list[p.id].got).length,fill:lines.filter(p=>list[p.id].got&&!list[p.id].filled).length,order:order.filter(id=>byId(id)&&!isOrdered(need[id])).length};
  $('#title').textContent=TABS[tab];
  $('#tabs').innerHTML=Object.entries(TABS).map(([k,v])=>`<button data-tab="${k}" ${k===tab?'aria-current="page"':''}>${v}${left[k]?` (${left[k]})`:''}</button>`).join('');
  $('#scan').hidden=tab!=='walk';
  const chips=$('#chips');chips.hidden=tab!=='walk';
  if(tab==='walk'){
    chips.innerHTML=`<button data-sec="all" aria-pressed="${section==='all'}">All</button>`+sections.map(s=>{const n=lines.filter(p=>secOf(p)===s).length;return`<button data-sec="${s.id}" aria-pressed="${s.id===section}">${esc(s.name)}${n?`<b>${n}</b>`:''}</button>`}).join('');
  }
  $('#view').innerHTML={walk,back,fill,order:orderView}[tab](lines);
}
const showCode=c=>c&&c.length===13&&c[0]==='0'?c.slice(1):c||''; // as printed on Canadian packs
function card(p){
  const q=list[p.id]?.qty||0;
  return`<div class="item ${q?'on':''}" data-id="${p.id}"><button class="pic" data-act="plus" aria-label="Add one ${esc(p.name)}">${pic(p)}</button>${q?`<div class="qty">${q}</div>`:''}
  <div class="name">${esc(p.name)}</div>${section==='all'?`<div class="code">${esc(showCode(p.code)||'No barcode')}</div>`:''}<div class="row2">${q?'<button class="minus" data-act="minus" aria-label="Take one off">−</button>':''}<button data-act="edit">Edit</button></div></div>`;
}
function allCards(){
  const q=query.toLowerCase().trim(),ps=products.filter(p=>!q||p.name.toLowerCase().includes(q)||(p.code||'').includes(q)).sort(inOrder);
  return ps.map(card).join('')||'<p class="mute">Nothing found.</p>';
}
function backupNote(){
  return unsaved>=10&&!cloudOn()?`<div class="note"><p>${unsaved} products are not backed up. If the app is removed from this phone, their photos go too.</p><button class="tag" data-act="backup">Save backup</button></div>`:'';
}
function walk(){
  if(section==='all')return backupNote()+`<input type="text" id="find" placeholder="Search name or barcode" aria-label="Search products" autocomplete="off" value="${esc(query)}"><p class="mute">${products.length} products saved</p><div class="grid" id="all">${allCards()}</div>`;
  const s=sections.find(x=>x.id===section)||sections[0], ps=products.filter(p=>secOf(p)===s).sort(inOrder);
  return backupNote()+(ps.length?'':`<p class="empty">No products in ${esc(s.name)} yet. Scan one, or add it with a photo.</p>`)+
    `<div class="grid">${ps.map(card).join('')}<div class="item"><button class="add" data-act="new">Add product</button></div></div>`;
}
function line(p,key,extra=''){
  const l=list[p.id],on=!!l[key];
  return`<div class="line ${on?'isdone':''}" data-id="${p.id}"><div class="pic">${pic(p)}</div><div><div class="x">${l.qty} ${unit(p,l.qty)}</div><div class="n">${esc(p.name)}</div><div class="mute">${esc(secOf(p).name)}</div>${on?'':extra}</div>
  <button class="tick" data-act="${key}" aria-pressed="${on}" aria-label="${key==='got'?'In the cart':'On the shelf'}">${on?'✓':''}</button></div>`;
}
function progress(ps,key,word){
  const n=ps.filter(p=>list[p.id][key]).length;
  return`<div class="bar"><i style="width:${ps.length?100*n/ps.length:0}%"></i></div><p class="mute">${n} of ${ps.length} ${word}</p>`;
}
function back(lines){
  if(!lines.length)return'<p class="empty">Your list is empty. Go to Walk and tap the photo of each item that is low.</p>';
  const ps=lines.sort(inOrder), big=ps.filter(p=>secOf(p).big), frozen=ps.filter(p=>secOf(p).frozen&&!secOf(p).big), cart=ps.filter(p=>!secOf(p).big&&!secOf(p).frozen);
  const part=(t,a)=>a.length?`<h2>${t}</h2>`+a.map(p=>line(p,'got','<button class="none" data-act="none">Not found, order it</button>')).join(''):'';
  const trips=[['big boxes',big],['cart',cart],['frozen, get this last',frozen]].filter(t=>t[1].length);
  return progress(ps,'got','in the cart')+trips.map(([t,a],i)=>part(trips.length>1?`Trip ${i+1}: ${t}`:t[0].toUpperCase()+t.slice(1),a)).join('');
}
function fill(lines){
  const ps=lines.filter(p=>list[p.id].got).sort(inOrder);
  if(!ps.length)return'<p class="empty">Nothing in the cart yet. Tick items in Back room and they show up here.</p>';
  let h=progress(ps,'filled','on the shelf'),last;
  for(const p of ps){const s=secOf(p);if(s!==last)h+=`<h2>${esc(s.name)}</h2>`;last=s;h+=line(p,'filled')}
  return h+'<button class="tag wide" data-act="finish">Finish refill</button>';
}
const dayText=t=>new Date(t).toLocaleDateString('en-CA',{weekday:'short',month:'short',day:'numeric'});
// "Ordered" is kept as a half millisecond on the date (…123.5). That way it fits the shared store's
// existing data and rules, and phones still on an older version keep working.
const isOrdered=n=>(n?.since||0)%1!==0,sinceDay=n=>Math.trunc(n?.since||0);
const setOrdered=(id,on)=>{const n=need[id]||{};need[id]={qty:n.qty||1,since:sinceDay(n)+(on?.5:0)}};
const orderItems=()=>{const a=order.map(byId).filter(Boolean).sort(inOrder);return{todo:a.filter(p=>!isOrdered(need[p.id])),sent:a.filter(p=>isOrdered(need[p.id]))}};
function addOrder(p){ // -> what happened, in words
  if(order.includes(p.id)&&isOrdered(need[p.id]))return`${p.name}: already ordered`;
  if(order.includes(p.id))need[p.id]={...need[p.id],qty:(need[p.id]?.qty||1)+1};else{order.push(p.id);need[p.id]={qty:1,since:Date.now()}}
  saveKV();return`${p.name}: order ${need[p.id].qty}`;
}
function orderLine(p,sent){
  const n=need[p.id]||{},q=n.qty||1,d=sinceDay(n);
  return`<div class="line top" data-id="${p.id}"><div class="pic">${pic(p)}</div><div><div class="x">${q} ${unit(p,q)}</div><div class="n">${esc(p.name)}</div>
  ${p.code?`<div class="num">Barcode <b>${esc(showCode(p.code))}</b></div>`:'<button class="none" data-act="edit">Add barcode number</button>'}
  <div class="mute">${esc(secOf(p).name)}${d?`, since ${dayText(d)}`:''}</div>
  ${sent?'<div class="row2 step"><button data-act="notsent">Not ordered</button><button class="tag" data-act="unorder">Arrived</button></div>'
  :'<div class="row2 step"><button data-act="less" aria-label="Order one less">−</button><button data-act="more" aria-label="Order one more">+</button><button data-act="sent">Ordered</button></div><button class="plain" data-act="unorder">Remove</button>'}</div></div>`;
}
function orderView(){
  const{todo,sent}=orderItems();
  return'<div class="row2 stick"><button class="tag" data-act="oscan">Scan to order</button><button data-act="pick">Add from photos</button></div>'
    +(todo.length?`<h2>Need to order (${todo.length})</h2>`+todo.map(p=>orderLine(p)).join('')+'<button class="tag wide" data-act="pics">Share with pictures</button><button class="wide" data-act="copy">Copy as text</button><button class="wide" data-act="allsent">Mark all as ordered</button>'
      :`<p class="empty">${sent.length?'Everything on the list is ordered.':'Nothing to order. Scan a product, or add a sold-out one from photos.'}</p>`)
    +(sent.length?`<h2>Ordered, waiting for delivery (${sent.length})</h2>`+sent.map(p=>orderLine(p,true)).join(''):'');
}
function pickSheet(){ // sold out means nothing to scan, so tap its photo instead
  const me=sheet('<h2 tabindex="-1" autofocus>Add to order</h2><input type="text" id="ofind" placeholder="Search name or barcode" aria-label="Search products" autocomplete="off"><p class="mute">Tap a photo to add one.</p><div class="grid" id="ogrid"></div><button class="wide" id="onew">Product is not here</button><button class="tag wide" data-close>Done</button>');
  const draw=()=>{const q=$('#ofind').value.toLowerCase().trim(),ps=products.filter(p=>!q||p.name.toLowerCase().includes(q)||(p.code||'').includes(q)).sort(inOrder);
    $('#ogrid').innerHTML=ps.map(p=>{const on=order.includes(p.id),n=need[p.id];return`<div class="item ${on?'on':''}"><button class="pic" data-pick="${p.id}" aria-label="Order ${esc(p.name)}">${pic(p)}</button>${on?`<div class="qty">${isOrdered(n)?'Ordered':n?.qty||1}</div>`:''}<div class="name">${esc(p.name)}</div></div>`}).join('')||'<p class="mute">Nothing found.</p>'};
  draw();$('#ofind').oninput=draw;
  $('#ogrid').onclick=e=>{const b=e.target.closest('[data-pick]');if(!b||me!==sheetNo)return;const p=byId(b.dataset.pick);if(!p)return;const t=addOrder(p);draw();render();toast(t)};
  $('#onew').onclick=()=>editSheet({});
}

// ---------- list actions ----------
function bump(p,n){
  const l=list[p.id]||{qty:0,got:false,filled:false};
  // Adding to something already collected means a fresh need, so it goes back on the pick list.
  if(n>0&&(l.got||l.filled)){l.qty=l.filled?0:l.qty;l.got=l.filled=false}
  l.qty=Math.max(0,l.qty+n);
  if(l.qty)list[p.id]=l;else delete list[p.id];
  saveKV();
}
document.addEventListener('input',e=>{if(e.target.id==='find'){query=e.target.value;$('#all').innerHTML=allCards()}});
document.addEventListener('click',async e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.tab){tab=b.dataset.tab;saveKV();render();scrollTo(0,0);return}
  if(b.dataset.sec){section=b.dataset.sec;const x=$('#chips').scrollLeft;saveKV();render();scrollTo(0,0);$('#chips').scrollLeft=x;return}
  const act=b.dataset.act;if(!act||!b.closest('main'))return;
  const el=b.closest('[data-id]'),p=el&&byId(el.dataset.id),x=$('#chips').scrollLeft;
  if(act==='backup')return backup();
  if(act==='new')return editSheet({});
  if(act==='edit')return editSheet(p);
  if(act==='plus')bump(p,1);
  if(act==='minus')bump(p,-1);
  if(act==='got'){const l=list[p.id];l.got=!l.got;if(!l.got)l.filled=false;saveKV()}
  if(act==='filled'){list[p.id].filled=!list[p.id].filled;saveKV()}
  if(act==='oscan')return openScanner();
  if(act==='pick')return pickSheet();
  if(act==='none'){
    const u=snapshotUndo(),q=list[p.id].qty,sent=order.includes(p.id)&&isOrdered(need[p.id]);delete list[p.id];
    if(!order.includes(p.id)){order.push(p.id);need[p.id]={qty:q,since:Date.now()}}
    else need[p.id]={...need[p.id],qty:Math.max(q,need[p.id]?.qty||1)}; // still missing from an earlier shift: do not count it twice
    saveKV();toast(sent?'Already ordered, waiting for delivery':'Added to Order',u);
  }
  if(act==='more'||act==='less'){const n=need[p.id]||{};need[p.id]={...n,qty:Math.max(1,(n.qty||1)+(act==='more'?1:-1))};saveKV()}
  if(act==='unorder'){const u=snapshotUndo();order=order.filter(i=>i!==p.id);delete need[p.id];saveKV();toast('Taken off the list',u)}
  if(act==='sent'||act==='notsent'){const u=snapshotUndo();setOrdered(p.id,act==='sent');saveKV();toast(act==='sent'?'Marked as ordered':'Back on the list to order',u)}
  if(act==='allsent'){const u=snapshotUndo();for(const x of orderItems().todo)setOrdered(x.id,true);saveKV();toast('All marked as ordered',u)}
  if(act==='finish'){
    const u=snapshotUndo();let kept=0;
    for(const id in list)if(list[id].filled)delete list[id];else kept++;
    if(!kept)tab='walk';
    saveKV();toast(kept?`Cleared. ${kept} not done yet, still on the list.`:'Refill done. List cleared.',u);
  }
  if(act==='pics')return sharePictures();
  if(act==='copy'){
    const t=`Order list (${dayText(Date.now())}):\n`+orderItems().todo.map(p=>{const q=need[p.id]?.qty||1;return`- ${q} ${unit(p,q)?unit(p,q)+' of ':'x '}${p.name}\n  Barcode: ${showCode(p.code)||'not saved'}`}).join('\n');
    try{await navigator.clipboard.writeText(t);toast('Copied. Paste it in a text.')}catch{toast('Could not copy')}
    return;
  }
  render();$('#chips').scrollLeft=x;
});

// ---------- order list as pictures ----------
const loadImg=u=>new Promise(ok=>{if(!u)return ok(null);const i=new Image();i.onload=()=>ok(i);i.onerror=()=>ok(null);i.src=u});
function wrapText(g,text,w,max){ // -> up to max lines, the last one shortened if needed
  const out=[];let cur='';
  for(const word of text.split(/\s+/)){const t=cur?cur+' '+word:word;if(g.measureText(t).width<=w||!cur)cur=t;else{out.push(cur);cur=word}}
  if(cur)out.push(cur);
  const cut=t=>{if(g.measureText(t).width<=w)return t;while(t.length>1&&g.measureText(t+'…').width>w)t=t.slice(0,-1);return t.trim()+'…'};
  if(out.length>max){out[max-1]=out.slice(max-1).join(' ');out.length=max}
  return out.map(cut);
}
const PER_PICTURE=6;
async function orderPictures(ps){
  const files=[],pages=Math.ceil(ps.length/PER_PICTURE),F='-apple-system,system-ui,sans-serif';
  for(let n=0;n<pages;n++){
    const part=ps.slice(n*PER_PICTURE,(n+1)*PER_PICTURE),W=1080,M=40,G=30,S=(W-2*M-G)/2,H=S+218,top=170;
    const c=document.createElement('canvas');c.width=W;c.height=top+Math.ceil(part.length/2)*(H+G)+10;
    const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,W,c.height);g.textBaseline='alphabetic';
    g.fillStyle='#101418';g.font=`800 60px ${F}`;g.fillText('Order list',M,82);
    g.fillStyle='#58636b';g.font=`500 34px ${F}`;g.fillText(`${dayText(Date.now())}, ${ps.length} ${ps.length===1?'item':'items'}${pages>1?`, picture ${n+1} of ${pages}`:''}`,M,132);
    for(let k=0;k<part.length;k++){
      const p=part[k],q=need[p.id]?.qty||1,x=M+(k%2)*(S+G),y=top+Math.floor(k/2)*(H+G),im=await loadImg(p.img);
      g.strokeStyle='#d5dbdf';g.lineWidth=3;g.strokeRect(x,y,S,S);
      if(im)g.drawImage(im,x+4,y+4,S-8,S-8);
      else{g.fillStyle='#58636b';g.font=`600 34px ${F}`;g.fillText('No photo',x+24,y+S/2)}
      const label=`${q}${unit(p,q)?' '+unit(p,q):''}`;g.font=`800 60px ${F}`;const lw=g.measureText(label).width+44;
      g.fillStyle='#ffd400';g.fillRect(x+S-lw,y,lw,88);g.fillStyle='#101418';g.fillText(label,x+S-lw+22,y+65);
      g.font=`700 34px ${F}`;wrapText(g,p.name,S,2).forEach((t,i)=>g.fillText(t,x,y+S+46+i*42));
      g.font=`700 36px ${F}`;g.fillText(p.code?`Barcode ${showCode(p.code)}`:'No barcode saved',x,y+S+140);
      g.fillStyle='#58636b';g.font=`500 28px ${F}`;g.fillText(secOf(p).name,x,y+S+182);
    }
    const blob=await new Promise(ok=>c.toBlob(ok,'image/jpeg',.88));
    files.push(new File([blob],`order-${n+1}.jpg`,{type:'image/jpeg'}));
  }
  return files;
}
async function sharePictures(){
  const ps=orderItems().todo;if(!ps.length)return;
  const me=sheet('<h2>Order list</h2><p class="mute" role="status">Making the pictures…</p><button class="wide" data-close>Close</button>');
  let files;try{files=await orderPictures(ps)}catch(e){console.error(e);if(me===sheetNo)$('#sheet').close();return toast('Could not make the pictures')}
  if(me!==sheetNo)return;
  const urls=files.map(f=>URL.createObjectURL(f)),can=!!navigator.canShare?.({files});
  // Sharing starts from its own tap: iPhone refuses it if the pictures were still being made.
  sheet(`<h2>Order list</h2>${can?'<button class="tag wide" id="sharepics">Share</button>':'<p>Press and hold a picture to save or share it.</p>'}<button class="wide" data-close>Close</button><div class="sheets">${urls.map((u,i)=>`<img src="${u}" alt="Order list, picture ${i+1}">`).join('')}</div>`);
  $('#sheet').addEventListener('close',()=>urls.forEach(u=>URL.revokeObjectURL(u)),{once:true});
  if(can)$('#sharepics').onclick=async()=>{try{await navigator.share({files})}catch(e){if(e.name!=='AbortError')toast('Could not share. Press and hold a picture to save it.')}};
}

// ---------- photos ----------
function shrink(src){ // fit into a white square, small enough to keep hundreds on the phone
  return new Promise((ok,no)=>{const im=new Image();im.crossOrigin='anonymous';im.onload=()=>{
    const S=440,c=document.createElement('canvas');c.width=c.height=S;const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,S,S);
    const k=Math.min(S/im.naturalWidth,S/im.naturalHeight),w=im.naturalWidth*k,h=im.naturalHeight*k;g.drawImage(im,(S-w)/2,(S-h)/2,w,h);
    try{ok(c.toDataURL('image/jpeg',.8))}catch(e){no(e)}};im.onerror=()=>no(new Error('photo'));setTimeout(()=>{no(new Error('photo timeout'));im.src=''},12000);im.src=src});
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function getJSON(u,ms){ // -> parsed body | null when the server says "not found"; throws on weak signal or server trouble
  const c=new AbortController(),t=setTimeout(()=>c.abort(),ms);
  try{const r=await fetch(u,{signal:c.signal,cache:'no-store'});if(r.status===404)return null;if(!r.ok)throw new Error('http '+r.status);return await r.json()}finally{clearTimeout(t)}
}
const FIELDS='product_name,brands,quantity,image_front_url,image_url,selected_images';
const SOURCES=[ // two separate servers of the same free database
  async(c,ms)=>(await getJSON(`https://world.openfoodfacts.org/api/v2/product/${c}.json?fields=${FIELDS}`,ms))?.product||null,
  async(c,ms)=>(await getJSON(`https://search.openfoodfacts.org/search?q=code:${c}&page_size=1&fields=code,${FIELDS}`,ms))?.hits?.find(h=>norm(h.code)===c)||null,
];
const photoLinks=p=>{ // best first: front of pack, any language, then the small copy
  const f=p.selected_images?.front||{},v=o=>Object.values(o||{});
  return[...new Set([p.image_front_url,...v(f.display),p.image_url,...v(f.small)])].filter(u=>/^https:\/\/images\./.test(u||''));
};
const TRIES=[7000,10000,15000];
// -> {name,img,more} | null when really not in the database. "more": a photo exists but did not load. Throws when there is no usable signal.
async function lookup(code,say=()=>{}){
  let p,answered=false;
  for(let n=0;n<TRIES.length&&!p;n++){
    if(n){say(`Weak signal, trying again (${n+1} of ${TRIES.length})…`);await wait(700*n)}
    // Second server joins from the second try, or when the first one says "not found".
    try{p=await SOURCES[0](code,TRIES[n]);answered=true}catch(e){console.warn('lookup',e.message)}
    if(!p&&(n||answered))try{p=await SOURCES[1](code,TRIES[n]);if(p)break}catch(e){console.warn('search',e.message)}
    if(!p&&answered)return null;
  }
  if(!p)throw new Error('no signal');
  const brand=(Array.isArray(p.brands)?p.brands[0]:p.brands||'').split(',')[0].trim(),n=(p.product_name||'').trim();
  const name=[n.toLowerCase().includes(brand.toLowerCase())?'':brand,n,p.quantity].filter(Boolean).join(' ');
  const links=photoLinks(p);let img='';
  for(let k=0;k<3&&links.length&&!img;k++){
    if(k){say('Found it. Photo is slow, trying again…');await wait(600*k)}
    for(const u of links.slice(0,k?4:1))try{img=await shrink(u);break}catch(e){console.warn(e.message)}
  }
  return name||img?{name,img,more:!img&&links.length>0}:null;
}

// Products saved without a photo because of bad signal: keep looking quietly until one arrives.
let filling=false;
async function fillMissing(){
  if(filling||navigator.onLine===false)return;filling=true;
  try{
    for(const p of products.filter(p=>p.look!==false&&p.code&&!p.img)){
      let r;try{r=await lookup(p.code)}catch{break} // still no signal, try later
      const q=byId(p.id);if(!q||q.img||q.code!==p.code)continue;
      if(r?.img){q.img=r.img;q.look=false;if(/^Item \d+$/.test(q.name)&&r.name)q.name=r.name;await saveProduct(q);toast(`Photo found: ${q.name}`);if(!$('dialog[open]')&&document.activeElement?.id!=='find')render()}
      else if(!r?.more){q.look=false;await saveProduct(q)} // really not online
      await wait(700);
    }
  }finally{filling=false}
}
addEventListener('online',fillMissing);setInterval(()=>{if(!document.hidden)fillMissing()},45000);

// ---------- barcodes ----------
function norm(raw){ // UPC-A, UPC-E and EAN all become one 13-digit form; EAN-8 stays 8
  let c=String(raw).replace(/\D/g,'');
  if(c.length===12)c='0'+c;
  if(c.length===14&&c[0]==='0')c=c.slice(1);
  return c;
}
function upce(c){ // 8 digits: system, six data, check
  if(c.length!==8)return c;const s=c[0],d=c.slice(1,7),k=c[7],l=d[5];
  const m=l<'3'?d.slice(0,2)+l+'0000'+d.slice(2,5):l==='3'?d.slice(0,3)+'00000'+d.slice(3,5):l==='4'?d.slice(0,4)+'00000'+d[4]:d.slice(0,5)+'0000'+l;
  return s+m+k;
}
let zx;
const zxReady=()=>zx??=ZXingWASM.prepareZXingModule({overrides:{locateFile:f=>f.endsWith('.wasm')?new URL('vendor/zxing_reader.wasm',location.href).href:f},fireImmediately:true});
async function decode(imgData){
  await zxReady();
  const r=await ZXingWASM.readBarcodes(imgData,{formats:['EAN13','UPCA','EAN8','UPCE'],tryHarder:true,maxNumberOfSymbols:1});
  const x=r.find(v=>v.isValid!==false&&v.text);if(!x)return null;
  const t=x.text.replace(/\D/g,'');
  return norm(/UPC-?E/i.test(x.format)&&t.length===8?upce(t):t);
}
let stream,scanning=false,lastCode='',missed=0,seen='',busy=false;
async function openScanner(){
  $('#scanner').showModal();$('#scanmsg').textContent='Starting camera…';$('#light').hidden=true;seen='';lastCode='';missed=0;busy=false;
  try{
    const s=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:'environment',width:{ideal:1920},height:{ideal:1080}}});
    if(!$('#scanner').open){s.getTracks().forEach(t=>t.stop());return}
    stream=s;$('#cam').srcObject=s;await $('#cam').play();
    const tr=s.getVideoTracks()[0];if(tr.getCapabilities?.().torch){$('#light').hidden=false;let on=false;$('#light').onclick=()=>{on=!on;tr.applyConstraints({advanced:[{torch:on}]}).catch(()=>{})}}
    $('#scanmsg').textContent='Point at the barcode';scanning=true;loop();
  }catch(e){
    $('#scanmsg').textContent=e.name==='NotAllowedError'?'Camera is blocked. Allow it for this app, or type the number.':'Camera did not start. You can type the number.';
  }
}
function closeScanner(){scanFor=null;$('#typecode').hidden=false;scanning=false;stream?.getTracks().forEach(t=>t.stop());stream=null;$('#cam').srcObject=null;if($('#scanner').open)$('#scanner').close()}
const work=document.createElement('canvas'),wg=work.getContext('2d',{willReadFrequently:true});
async function loop(){
  while(scanning){
    const v=$('#cam');
    if(v.videoWidth&&!busy){
      // Read only what sits inside the yellow frame (video is shown "cover").
      const r=v.getBoundingClientRect(),a=$('.aim').getBoundingClientRect(),k=Math.max(r.width/v.videoWidth,r.height/v.videoHeight);
      const ox=(v.videoWidth-r.width/k)/2,oy=(v.videoHeight-r.height/k)/2,w=Math.round(a.width/k),h=Math.round(a.height/k),z=Math.min(1,1100/w);
      work.width=w*z;work.height=h*z;wg.drawImage(v,ox+(a.left-r.left)/k,oy+(a.top-r.top)/k,w,h,0,0,work.width,work.height);
      let c=null;try{c=await decode(wg.getImageData(0,0,work.width,work.height))}catch(e){console.error(e);$('#scanmsg').textContent='Scanner could not load. Type the number.';scanning=false;break}
      if(!scanning)break;
      if(c){
        // Two matching reads in a row. The same item counts again only after it leaves the frame.
        missed=0;
        if(c===seen&&c!==lastCode){lastCode=c;seen='';found(c)}else seen=c;
      }else if(++missed>=6)lastCode='';
    }
    await new Promise(r=>setTimeout(r,90));
  }
}
let scanFor=null; // set while a form is waiting for a barcode
function found(code){
  if(scanFor){const f=scanFor;busy=true;closeScanner();f(code);return}
  const p=products.find(x=>x.code===code);
  if(p){let t;if(tab==='order')t=addOrder(p);else{bump(p,1);t=`${p.name}: ${list[p.id].qty}`}render();$('#scanmsg').textContent=t;navigator.vibrate?.(60);return}
  busy=true;closeScanner();newFromCode(code);
}
function newFromCode(code){
  const p=products.find(x=>x.code===code);
  if(p&&tab==='order'){const t=addOrder(p);render();toast(t);return}
  if(p){bump(p,1);section=secOf(p).id;tab='walk';saveKV();render();toast(`${p.name}: ${list[p.id].qty}`);return}
  editSheet({code},true);
}
$('#scan').onclick=openScanner;$('#scandone').onclick=closeScanner;$('#scanner').addEventListener('cancel',e=>{e.preventDefault();closeScanner()});
$('#typecode').onclick=()=>{closeScanner();
  sheet(`<h2>Type the barcode number</h2><input type="text" id="codein" inputmode="numeric" autocomplete="off" aria-label="Barcode number"><button class="tag wide" id="go">Find</button><button class="wide" data-close>Cancel</button>`);
  $('#codein').focus();
  $('#go').onclick=()=>{let c=norm($('#codein').value);if(c.length!==8&&c.length!==13)return toast('Type all the digits, usually 12');$('#sheet').close();newFromCode(c)}};

// ---------- sheets ----------
let sheetNo=0;
function sheet(html){sheetNo++;const s=$('#sheet');s.innerHTML=html;s.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>s.close());if(!s.open)s.showModal();s.scrollTop=0;return sheetNo}
// The close event arrives late, so ignore it if another sheet has already opened.
$('#sheet').addEventListener('close',()=>{if(!$('#sheet').open)sheetNo++});
function editSheet(p,find){
  const isNew=!p.id,forOrder=tab==='order';let img=p.img||'';
  const me=sheet(`<h2>${isNew?'New product':'Edit product'}</h2>
  <div class="photo"><div class="pic" id="prev"></div><div><label class="btn" for="shot">Take photo</label><input class="file" type="file" id="shot" accept="image/*" capture="environment"><button id="again" style="width:100%;margin-top:8px" ${isNew?'hidden':''}>Search online</button></div></div><p class="mute" id="look" role="status"></p>
  <label for="pname">Name</label><input type="text" id="pname" value="${esc(p.name)}" autocomplete="off">
  <label for="psec">Section</label><select id="psec">${sections.map(s=>`<option value="${s.id}" ${s.id===(p.section||section)?'selected':''}>${esc(s.name)}</option>`).join('')}</select>
  <label for="pcode">Barcode number</label><div class="row2"><input type="text" id="pcode" inputmode="numeric" autocomplete="off" value="${esc(showCode(p.code))}" placeholder="Optional"><button id="pscan" style="flex:none;padding:0 18px">Scan</button></div>${p.by?`<p class="mute">Last changed by ${esc(p.by)}</p>`:''}
  <button class="tag wide" id="save">${isNew?(forOrder?'Save and add to order':'Save and add to list'):'Save'}</button><button class="wide" data-close>Cancel</button>${isNew?'':'<button class="wide danger" id="del">Delete product</button>'}`);
  const show=()=>$('#prev').innerHTML=img?`<img src="${esc(img)}" alt="">`:'<span>No photo</span>';show();
  let own=false;
  $('#shot').onchange=async e=>{const f=e.target.files[0];if(!f)return;const u=URL.createObjectURL(f);try{const x=await shrink(u);if(me!==sheetNo)return;img=x;own=true;show();$('#look').textContent=''}catch{toast('Could not read that photo')}finally{URL.revokeObjectURL(u)}};
  let look=!!p.look;
  const search=()=>{
    const code=norm($('#pcode').value);if(code.length!==8&&code.length!==13)return toast('Type the barcode number first');
    const b=$('#again');b.hidden=true;look=true;$('#look').textContent='Looking for a photo online…';
    lookup(code,t=>{if(me===sheetNo)$('#look').textContent=t}).then(r=>{if(me!==sheetNo)return;
      if(!r){look=false;b.hidden=false;$('#look').textContent='Not in the online database. Take a photo once and it stays saved.';return}
      if(!$('#pname').value)$('#pname').value=r.name;
      if(!own&&r.img){img=r.img;show()}
      look=r.more;b.hidden=!!r.img;
      $('#look').textContent=own||r.img?'Check it matches your item.':r.more?'Found it, but the photo did not load. Save it and the app will keep trying.':'Name found, no photo online. Take one.';
    }).catch(()=>{if(me===sheetNo){b.hidden=false;$('#look').textContent='No signal. Save it now and the app will add the photo later.'}});
  };
  $('#again').onclick=search;
  $('#pscan').onclick=()=>{openScanner();$('#typecode').hidden=true;scanFor=c=>{if(me===sheetNo){$('#pcode').value=showCode(c);if(!img)search()}}};
  if(find)search();
  $('#save').onclick=()=>{
    let name=$('#pname').value.trim();if(!name&&look)name='Item '+norm($('#pcode').value).slice(-5);if(!name)return toast('Give it a name first');
    const code=norm($('#pcode').value);
    if(code&&code.length!==8&&code.length!==13)return toast('That barcode is missing digits');
    const same=code&&products.find(x=>x.code===code&&x.id!==p.id);if(same)return toast(`${same.name} already has that barcode`);
    const q={id:p.id||uid(),code,name,section:$('#psec').value,img,look:look&&!img&&!!code};
    if(isNew){products.push(q);if(forOrder)addOrder(q);else bump(q,1)}else products[products.findIndex(x=>x.id===p.id)]=q;
    if(section!=='all'||isNew)section=q.section;if(!forOrder)tab='walk';unsaved++;saveProduct(q);saveKV();$('#sheet').close();render();fillMissing();
  };
  if(!isNew)$('#del').onclick=()=>{
    const u=snapshotUndo(),old=byId(p.id);products=products.filter(x=>x.id!==p.id);delete list[p.id];order=order.filter(i=>i!==p.id);delete need[p.id];if(p.at)gone[p.id]=1;
    tx('products','readwrite',s=>s.delete(p.id)).catch(fail);saveKV();$('#sheet').close();render();
    toast('Deleted',()=>{products.push(old);saveProduct(old);u()});
  };
}
async function backup(){
  const done=()=>{unsaved=0;saveKV();if($('#sheet').open)$('#sheet').close();render();toast('Backup saved')};
    const d=new Date(),n=`restock-backup-${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}.json`;
    const f=new File([JSON.stringify({app:'restock',v:1,sections,products,list,order,need})],n,{type:'application/json'});
    try{if(navigator.canShare?.({files:[f]})){await navigator.share({files:[f]});return done()}}catch(e){if(e.name==='AbortError')return}
    const a=document.createElement('a');a.href=URL.createObjectURL(f);a.download=n;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),6e4);
  done();
}
$('#menu').onclick=()=>{
  const guest=cloudOn()&&!team.owner,n=waiting().length;
  sheet(`<h2>Settings</h2>${team.state==='off'?'':`<button class="tag wide" id="teambtn" style="margin:0 0 20px">Shared store${n?` (${n} waiting)`:''}</button>`}
  <p class="mute">${guest?'Sections are set by the store owner.':'Section names, in the order you walk. Tick the ones that come as big boxes.'}</p>
  <div id="secs"></div><button class="wide" id="addsec">Add section</button><button class="tag wide" id="savesec">Save sections</button>
  <h2 style="margin-top:28px">Backup</h2><p class="mute">${cloudOn()?'Your products are in the shared store. A file is an extra copy.':'Products and photos live only on this phone. Save a copy now and then.'}</p>
  <button class="wide" id="exp">Save backup file</button><label class="btn wide" for="imp" style="display:grid;place-items:center;min-height:48px;border-radius:12px;background:var(--soft)">Restore from backup</label><input class="file" type="file" id="imp" accept=".json,application/json">
  <p class="mute">${products.length} products saved. Online photos: Open Food Facts, CC BY-SA.</p><button class="wide" data-close>Close</button>`);
  const row=s=>`<div class="row2" style="margin:8px 0;align-items:center" data-s="${s.id}"><input type="text" value="${esc(s.name)}" aria-label="Section name"><input type="checkbox" ${s.big?'checked':''} aria-label="Big boxes" style="flex:none;width:28px;height:28px"></div>`;
  $('#secs').innerHTML=sections.map(row).join('');
  if($('#teambtn'))$('#teambtn').onclick=openTeam;
  if(guest)for(const i of['secs','addsec','savesec'])$('#'+i).hidden=true;
  $('#addsec').onclick=()=>$('#secs').insertAdjacentHTML('beforeend',row({id:'s'+uid(),name:'',big:false}));
  $('#savesec').onclick=()=>{
    const old=Object.fromEntries(sections.map(s=>[s.id,s.name])),froz=new Set(sections.filter(s=>s.frozen).map(s=>s.id));
    sections=[...$('#secs').children].map(d=>({id:d.dataset.s,name:d.children[0].value.trim()||old[d.dataset.s]||'',big:d.children[1].checked,frozen:froz.has(d.dataset.s)})).filter(s=>s.name);
    saveKV();$('#sheet').close();render();toast('Sections saved')};
  $('#exp').onclick=backup;
  $('#imp').onchange=async e=>{
    try{const d=JSON.parse(await e.target.files[0].text());
      if(d.app!=='restock'||!Array.isArray(d.products)||!Array.isArray(d.sections)||!d.sections.length)throw 0;
      const ps=d.products.filter(p=>p&&p.id&&p.name).map(p=>({id:String(p.id),code:String(p.code||''),name:String(p.name),section:String(p.section),look:!!p.look,img:/^data:image\//.test(p.img)?p.img:''}));
      const have=new Set(ps.map(p=>p.id)),codes=new Set(ps.map(p=>p.code).filter(Boolean));
      products=[...ps,...products.filter(p=>!have.has(p.id)&&!codes.has(p.code))];sections=withNewSections(d.sections.map(s=>({id:String(s.id),name:String(s.name),big:!!s.big,frozen:!!s.frozen})));
      for(const id in list)if(!byId(id))delete list[id];order=order.filter(byId);
      await tx('products','readwrite',s=>{s.clear();products.forEach(p=>{p.dirty=true;p.rev=uid();delete gone[p.id];s.put(p)})});saveKV();$('#sheet').close();render();toast(`${ps.length} products restored`);
    }catch{toast('That is not a Restock backup file')}};
};

// ---------- start ----------
(async()=>{
  try{
    products=await tx('products','readonly',s=>s.getAll())||[];
    const kv=k=>tx('kv','readonly',s=>s.get(k));
    list=await kv('list')||{};order=await kv('order')||[];need=await kv('need')||{};gone=await kv('gone')||{};sections=await kv('sections')||DEFAULT_SECTIONS;
    if(!sections.some(s=>s.frozen))sections=withNewSections([...sections]);
    touched=await kv('touched')||Date.now();unsaved=await kv('unsaved')??products.length;
    const ui=await kv('ui');if(ui){tab=TABS[ui.tab]?ui.tab:'walk';section=ui.section}
    if(section!=='all'&&!sections.some(s=>s.id===section))section=sections[0].id;
    navigator.storage?.persist?.().catch(()=>{});
  }catch(e){fail(e)}
  render();freshShift();fillMissing();startCloud();
  if('serviceWorker'in navigator){
    // When an update arrives, load it straight away unless something is open.
    if(navigator.serviceWorker.controller)navigator.serviceWorker.addEventListener('controllerchange',()=>{if(!document.querySelector('dialog[open]'))location.reload()},{once:true});
    navigator.serviceWorker.register('sw.js').catch(console.error);
  }
  zxReady().catch?.(console.error);
})();
