/* ==== Akkoyunlu Sondaj · Sipariş Listeleri ====
   Fiyatlar fiyat.json'dan gelir (internet sitesinin fiyat tablosundan):
   birim alış (₺) = liste fiyatı × (1 − iskonto) × kur   — kâr ve kargo dahil değildir.
   Siparişler Supabase'de "orders" tablosunda saklanır. */
(function(){
const ORD_TABLE='orders', KUR_ID='__kur__';
let PRICE=null, PBY={}, NAMEMAP={}, ORDERS=[], KUR=null, cur=null, dirty=false, addTab='stock', loaded=false;
const money=n=>Number(n||0).toLocaleString('tr-TR',{minimumFractionDigits:2,maximumFractionDigits:2});
const fx=n=>Number(n||0).toLocaleString('tr-TR',{maximumFractionDigits:4});
const nrm=s=>String(s??'').toLocaleUpperCase('tr-TR').replace(/\s+/g,' ').trim();
const esc=escapeHtml;
function rate(c){ return c==='USD'?KUR.usd:c==='EUR'?KUR.eur:1; }
function costOf(it){ if(!it||it.p==null) return null; return it.p*(1-(Number(it.d)||0)/100)*rate(it.cur); }
function linkOf(p){ return p.priceId||NAMEMAP[p.name]||null; }
function lineUnit(l){ if(l.manual) return Number(l.manualPrice)||0; return Number(l.unit)||0; }
function totals(o){ const net=o.lines.reduce((s,l)=>s+lineUnit(l)*(Number(l.qty)||0),0); const kdv=net*(Number(o.kdv)||0)/100; return {net,kdv,gross:net+kdv}; }
const BRANDS=()=>[...new Set(PRICE.items.map(i=>i.b))].sort((a,b)=>a.localeCompare(b,'tr'));

async function loadPrice(){
  if(PRICE) return;
  const [p,m]=await Promise.all([fetch('./fiyat.json',{cache:'no-cache'}).then(r=>r.json()),fetch('./eslesme.json',{cache:'no-cache'}).then(r=>r.json()).catch(()=>({}))]);
  if(!p||!Array.isArray(p.items)) throw new Error('fiyat.json okunamadı');
  PRICE=p; NAMEMAP=m||{}; PRICE.items.forEach(i=>PBY[i.id]=i);
  if(!KUR) KUR={usd:p.usd,eur:p.eur,date:p.date,src:'Fiyat listesi'};
}
async function loadOrders(){
  try{
    const rows=(await cloudFetch(`${ORD_TABLE}?select=id,data`))||[];
    const k=rows.find(r=>r.id===KUR_ID); if(k&&k.data&&k.data.usd) KUR=k.data;
    ORDERS=rows.filter(r=>r.id!==KUR_ID).map(r=>r.data).filter(Boolean).sort((a,b)=>(b.ts||0)-(a.ts||0));
    loaded=true; $('#ordWarn').classList.add('hidden');
  }catch(e){ loaded=false; $('#ordWarn').textContent='Siparişler buluta bağlanamadı: Supabase\'de "orders" tablosu açılmamış olabilir. ('+String(e.message||e).slice(0,80)+')'; $('#ordWarn').classList.remove('hidden'); }
}
async function saveRow(id,data){ await cloudFetch(ORD_TABLE,{method:'POST',headers:{'Prefer':'resolution=merge-duplicates'},body:JSON.stringify([{id,data,updated_at:new Date().toISOString()}])}); }

async function fetchKur(){
  const tries=[
    async()=>{const [u,e]=await Promise.all(['USD','EUR'].map(b=>fetch(`https://api.frankfurter.dev/v1/latest?base=${b}&symbols=TRY`).then(r=>r.json()))); return {usd:u.rates.TRY,eur:e.rates.TRY,date:u.date,src:'Avrupa Merkez Bankası'};},
    async()=>{const [u,e]=await Promise.all(['USD','EUR'].map(b=>fetch(`https://open.er-api.com/v6/latest/${b}`).then(r=>r.json()))); return {usd:u.rates.TRY,eur:e.rates.TRY,date:new Date().toISOString().slice(0,10),src:'open.er-api'};}
  ];
  for(const t of tries){ try{ const k=await t(); if(k.usd>0&&k.eur>0) return k; }catch(e){} }
  return null;
}
async function setKur(k){ KUR=k; renderKur(); try{ await saveRow(KUR_ID,KUR); }catch(e){} if(cur){ markDirtyOrd(); renderEditor(); } else renderList(); }

/* ---------- Görünüm ---------- */
function renderKur(){ if(!KUR) return; $('#ordKur').innerHTML=`<b>USD</b> ${fx(KUR.usd)} · <b>EUR</b> ${fx(KUR.eur)} <small class="td-sub">${esc(KUR.src||'')} · ${esc(KUR.date||'')}</small>`; }
function statusPill(s){ return s==='teslim'?'<span class="stock-pill pill-ok">Teslim alındı</span>':s==='gonderildi'?'<span class="stock-pill pill-low">Gönderildi</span>':'<span class="stock-pill pill-inactive">Taslak</span>'; }
function renderList(){
  $('#ordEditor').classList.add('hidden'); $('#ordListWrap').classList.remove('hidden');
  const b=$('#ordBrandFilter').value; const rows=ORDERS.filter(o=>!b||o.brand===b);
  $('#ordRows').innerHTML=rows.map(o=>{const t=totals(o);return `<tr><td><b>${esc(o.name)}</b><small class="td-sub">${esc(o.date||'')} · ${esc(o.by||'')}</small></td><td>${esc(o.brand)}</td><td class="num">${o.lines.length}</td><td class="num">₺${money(t.net)}</td><td class="num"><b>₺${money(t.gross)}</b></td><td>${statusPill(o.status)}</td><td><button class="mini-btn" data-ord-open="${esc(o.id)}">Aç</button></td></tr>`}).join('');
  $('#ordEmpty').classList.toggle('hidden',rows.length>0);
  $$('[data-ord-open]').forEach(x=>x.onclick=()=>openOrder(x.dataset.ordOpen));
}
function openOrder(id){ const o=ORDERS.find(x=>x.id===id); if(!o) return; cur=deepClone(o); dirty=false; addTab='stock'; renderEditor(); }
async function newOrder(){
  if(!PRICE){ await showOrders(); if(!PRICE) return; }
  let brand=$('#ordBrandFilter').value;
  if(!brand){ const c={}; db.products.filter(p=>p.active&&!p._deleted).forEach(p=>{const it=PBY[linkOf(p)]; if(it) c[it.b]=(c[it.b]||0)+1;}); brand=Object.keys(c).sort((x,y)=>c[y]-c[x])[0]||BRANDS()[0]; }
  cur={id:uid('o'),name:`${brand} siparişi ${new Date().toLocaleDateString('tr-TR')}`,brand,status:'taslak',kdv:20,note:'',lines:[],date:new Date().toLocaleDateString('tr-TR'),ts:Date.now(),by:currentUser?.name||'',kur:{...KUR}};
  dirty=true; addTab='stock'; renderEditor();
}
function markDirtyOrd(){ dirty=true; $('#ordSave').textContent='Kaydet •'; }
function priceLine(it,qty,productId){ return {priceId:it.id,code:it.c,group:it.g,list:it.p,cur:it.cur,disc:it.d,unit:costOf(it)||0,manual:it.p==null,manualPrice:0,qty:qty||1,productId:productId||null}; }
function addPriceItem(it,qty,productId){
  const ex=cur.lines.find(l=>l.priceId===it.id); if(ex){ ex.qty=(Number(ex.qty)||0)+(qty||1); if(productId&&!ex.productId) ex.productId=productId; }
  else cur.lines.push(priceLine(it,qty,productId));
  markDirtyOrd(); renderLines();
}
function renderEditor(){
  if(renderEditor.last!==cur.id){ $('#oSearch').value=''; renderEditor.last=cur.id; }
  $('#ordListWrap').classList.add('hidden'); $('#ordEditor').classList.remove('hidden');
  $('#oName').value=cur.name; $('#oKdv').value=cur.kdv; $('#oNote').value=cur.note||'';
  $('#oBrand').innerHTML=BRANDS().map(b=>`<option${b===cur.brand?' selected':''}>${esc(b)}</option>`).join('');
  $('#oStatus').innerHTML=statusPill(cur.status);
  $('#oKurInfo').textContent=`Bu listedeki fiyatlar: USD ${fx(cur.kur.usd)} · EUR ${fx(cur.kur.eur)} (${cur.kur.date||''}). Güncel kur: USD ${fx(KUR.usd)} · EUR ${fx(KUR.eur)}.`;
  $('#ordSave').textContent=dirty?'Kaydet •':'Kaydet';
  $('#ordDeliver').disabled=cur.status==='teslim';
  $$('#ordTabs button').forEach(b=>b.classList.toggle('active',b.dataset.tab===addTab));
  renderLines(); renderAdd();
}
function renderLines(){
  const t=totals(cur);
  $('#oLines').innerHTML=cur.lines.map((l,i)=>{const p=l.productId?productById(l.productId):null;const tot=p?DEPOTS.reduce((s,d)=>s+(Number(p[d.key])||0),0):null;
    return `<tr><td class="num">${i+1}</td><td><b>${esc(l.code)}</b><small class="td-sub">${esc(l.group||'')}${p?` · stokta ${formatQty(tot)} ${esc(p.unit)}`:''}</small></td>
    <td><input class="ord-qty" type="number" min="0" step="any" inputmode="decimal" value="${esc(l.qty)}" data-qty="${i}"></td>
    <td class="num">${l.list!=null?`${fx(l.list)} ${esc(l.cur)}`:'—'}</td><td class="num">${l.list!=null?`%${fx(l.disc)}`:'—'}</td>
    <td class="num">${l.manual?`<input class="ord-qty" type="number" min="0" step="any" value="${esc(l.manualPrice||'')}" placeholder="₺ girin" data-mp="${i}">`:'₺'+money(l.unit)}</td>
    <td class="num"><b>₺${money(lineUnit(l)*(Number(l.qty)||0))}</b></td><td><button class="mini-btn danger" data-del-line="${i}">✕</button></td></tr>`}).join('');
  $('#oEmpty').classList.toggle('hidden',cur.lines.length>0);
  $('#oTotals').innerHTML=`<div><span>Ara toplam (KDV hariç)</span><b>₺${money(t.net)}</b></div><div><span>KDV %${fx(cur.kdv)}</span><b>₺${money(t.kdv)}</b></div><div class="grand"><span>Genel toplam</span><b>₺${money(t.gross)}</b></div>`;
  $$('[data-qty]').forEach(x=>x.oninput=()=>{cur.lines[x.dataset.qty].qty=Number(x.value)||0;markDirtyOrd();updTotals();});
  $$('[data-mp]').forEach(x=>x.oninput=()=>{cur.lines[x.dataset.mp].manualPrice=Number(x.value)||0;markDirtyOrd();updTotals();});
  $$('[data-del-line]').forEach(x=>x.onclick=()=>{cur.lines.splice(Number(x.dataset.delLine),1);markDirtyOrd();renderLines();renderAdd();});
}
function updTotals(){ const t=totals(cur); $('#oTotals').innerHTML=`<div><span>Ara toplam (KDV hariç)</span><b>₺${money(t.net)}</b></div><div><span>KDV %${fx(cur.kdv)}</span><b>₺${money(t.kdv)}</b></div><div class="grand"><span>Genel toplam</span><b>₺${money(t.gross)}</b></div>`;
  cur.lines.forEach((l,i)=>{ const td=$(`[data-qty="${i}"]`)?.closest('tr')?.children[6]; if(td) td.innerHTML=`<b>₺${money(lineUnit(l)*(Number(l.qty)||0))}</b>`; }); }
function renderAdd(){
  const q=nrm($('#oSearch').value); const box=$('#oAdd');
  if(addTab==='stock'){
    const showAll=$('#oAllStock').checked;
    const rows=db.products.filter(p=>p.active&&!p._deleted).map(p=>({p,it:PBY[linkOf(p)]})).filter(x=>{
      const inBrand=x.it?x.it.b===cur.brand:nrm(x.p.name).includes(nrm(cur.brand));
      if(!showAll&&!inBrand) return false;
      return !q||nrm(`${x.p.name} ${x.p.code} ${x.it?x.it.c:''}`).includes(q);
    }).map(x=>({...x,tot:DEPOTS.reduce((s,d)=>s+(Number(x.p[d.key])||0),0)})).sort((a,b)=>a.tot-b.tot);
    box.innerHTML=rows.length?`<div class="table-wrap"><table><thead><tr><th>Stoktaki ürün</th><th>Stok</th><th>Fiyat listesindeki karşılığı</th><th>Birim alış</th><th>Adet</th><th></th></tr></thead><tbody>${rows.map(x=>{const inOrd=cur.lines.some(l=>l.productId===x.p.id);const low=x.tot<=Number(x.p.min||0);
      return `<tr><td><b>${esc(x.p.name)}</b><small class="td-sub">${esc(x.p.code||'')}</small></td><td class="num"><span class="stock-pill ${low?'pill-critical':'pill-ok'}">${formatQty(x.tot)}</span><small class="td-sub">${DEPOTS.map(d=>d.short.slice(0,2)+' '+formatQty(x.p[d.key]||0)).join(' · ')}</small></td>
      <td>${x.it?`${esc(x.it.c)}<small class="td-sub">${esc(x.it.b)} · ${esc(x.it.g)}${x.p.priceId?'':' · otomatik eşleşme'}</small>`:'<small class="td-sub">Eşleşmedi</small>'}<button class="text-btn" data-link="${esc(x.p.id)}">${x.it?'Değiştir':'Fiyat bağla'}</button></td>
      <td class="num">${x.it&&costOf(x.it)!=null?'₺'+money(costOf(x.it)):'—'}</td>
      <td><input class="ord-qty" type="number" min="0" step="any" id="sq_${esc(x.p.id)}" placeholder="0"></td>
      <td>${inOrd?'<small class="td-sub">listede</small>':`<button class="mini-btn" data-add-stock="${esc(x.p.id)}"${x.it?'':' disabled'}>Ekle</button>`}</td></tr>`}).join('')}</tbody></table></div>`
      :`<div class="empty">${cur.brand} markasına bağlı stok ürünü bulunamadı. "Tüm stok ürünlerini göster"i işaretleyin veya "Fiyat listesinden ara" sekmesini kullanın.</div>`;
    $$('[data-add-stock]').forEach(b=>b.onclick=()=>{const p=productById(b.dataset.addStock);const it=PBY[linkOf(p)];const qn=Number($('#sq_'+CSS.escape(p.id)).value)||1;if(it.b!==cur.brand&&cur.lines.length===0){cur.brand=it.b;$('#oBrand').value=it.b;}addPriceItem(it,qn,p.id);renderAdd();});
    $$('[data-link]').forEach(b=>b.onclick=()=>openLinker(b.dataset.link));
  }else{
    const rows=PRICE.items.filter(i=>i.b===cur.brand).filter(i=>!q||nrm(`${i.c} ${i.g} ${i.t}`).includes(q)).slice(0,80);
    box.innerHTML=`<div class="table-wrap"><table><thead><tr><th>Ürün</th><th>Liste</th><th>İsk.</th><th>Birim alış</th><th>Adet</th><th></th></tr></thead><tbody>${rows.map(i=>`<tr><td><b>${esc(i.c)}</b><small class="td-sub">${esc(i.s)} · ${esc(i.g)}</small></td><td class="num">${i.p!=null?fx(i.p)+' '+esc(i.cur):'fiyat yok'}</td><td class="num">${i.p!=null?'%'+fx(i.d):''}</td><td class="num">${costOf(i)!=null?'₺'+money(costOf(i)):'—'}</td><td><input class="ord-qty" type="number" min="0" step="any" id="pq_${esc(i.id)}" placeholder="0"></td><td><button class="mini-btn" data-add-price="${esc(i.id)}">Ekle</button></td></tr>`).join('')}</tbody></table></div>${rows.length===80?'<p class="td-sub" style="padding:8px 14px">İlk 80 sonuç gösteriliyor; aramayı daraltın.</p>':''}`;
    $$('[data-add-price]').forEach(b=>b.onclick=()=>{const it=PBY[b.dataset.addPrice];const qn=Number($('#pq_'+CSS.escape(it.id)).value)||1;const p=db.products.find(x=>!x._deleted&&linkOf(x)===it.id);addPriceItem(it,qn,p?.id);renderAdd();});
  }
}
/* stok ürününü fiyat listesi kalemine bağlama */
let linkPid=null;
function openLinker(pid){ linkPid=pid; const p=productById(pid); $('#linkTitle').textContent=p.name; $('#linkSearch').value=String(p.code||p.name).replace(/^(POLDAP|İMPO|IMPO|CAPRARI|COVERCO|ATLANTİS)\s*/i,''); renderLinker(); openModal('linkModal'); setTimeout(()=>$('#linkSearch').focus(),50); }
function renderLinker(){
  const q=nrm($('#linkSearch').value); const b=$('#linkBrand').value;
  const rows=PRICE.items.filter(i=>(!b||i.b===b)&&(!q||nrm(`${i.c} ${i.g} ${i.b}`).includes(q))).slice(0,60);
  $('#linkRows').innerHTML=rows.map(i=>`<tr><td><b>${esc(i.c)}</b><small class="td-sub">${esc(i.b)} · ${esc(i.g)}</small></td><td class="num">${costOf(i)!=null?'₺'+money(costOf(i)):'—'}</td><td><button class="mini-btn" data-pick="${esc(i.id)}">Seç</button></td></tr>`).join('')||'<tr><td colspan="3" class="empty">Sonuç yok</td></tr>';
  $$('[data-pick]').forEach(x=>x.onclick=()=>{const p=productById(linkPid);p.priceId=x.dataset.pick;markDirty('products',p.id);saveDb();closeModal('linkModal');toast('Eşleşme kaydedildi.');renderAdd();});
}
/* ---------- İşlemler ---------- */
async function saveOrder(){
  cur.name=$('#oName').value.trim()||cur.name; cur.note=$('#oNote').value; cur.kdv=Number($('#oKdv').value)||0; cur.brand=$('#oBrand').value;
  cur.updated=formatNow();
  try{ await saveRow(cur.id,cur); const i=ORDERS.findIndex(o=>o.id===cur.id); if(i>=0) ORDERS[i]=deepClone(cur); else ORDERS.unshift(deepClone(cur)); dirty=false; $('#ordSave').textContent='Kaydet'; toast('Sipariş kaydedildi.'); }
  catch(e){ toast('Kaydedilemedi: '+String(e.message||e).slice(0,90)); }
}
function refreshPrices(){
  let n=0; cur.lines.forEach(l=>{ const it=l.priceId&&PBY[l.priceId]; if(it&&it.p!=null){ l.list=it.p; l.cur=it.cur; l.disc=it.d; l.unit=costOf(it); l.manual=false; n++; } });
  cur.kur={...KUR}; markDirtyOrd(); renderEditor(); toast(`${n} kalemin fiyatı güncel liste ve kurla yeniden hesaplandı.`);
}
async function loadXlsx(){ if(window.XLSX) return; await new Promise((ok,no)=>{const s=document.createElement('script');s.src='https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';s.onload=ok;s.onerror=no;document.head.appendChild(s);}); }
async function exportXlsx(){
  try{ await loadXlsx(); }catch(e){ return toast('Excel aracı yüklenemedi (internet bağlantısını kontrol edin).'); }
  const o=cur, t=totals(o), A=[], hdr=8;
  A.push(['AKKOYUNLU SONDAJ — SİPARİŞ LİSTESİ']); A.push([]);
  A.push(['Sipariş',o.name]); A.push(['Marka / Tedarikçi',o.brand]); A.push(['Tarih',o.date]); A.push(['Kur',`USD ${fx(o.kur.usd)} · EUR ${fx(o.kur.eur)} (${o.kur.date||''})`]); if(o.note) A.push(['Not',o.note]); else A.push([]);
  A.push(['Sıra','Ürün Kodu','Grup','Adet','Liste Fiyatı','Para','İskonto %','Birim Alış (₺)','Tutar (₺)']);
  o.lines.forEach((l,i)=>A.push([i+1,l.code,l.group||'',Number(l.qty)||0,l.list??'',l.list!=null?l.cur:'',l.list!=null?Number(l.disc)||0:'',Math.round(lineUnit(l)*100)/100,null]));
  const first=hdr+1,last=hdr+o.lines.length;
  A.push([]); A.push(['','','','','','','','Ara Toplam (KDV hariç)',null]); A.push(['','','','','','','',`KDV %${fx(o.kdv)}`,null]); A.push(['','','','','','','','Genel Toplam',null]);
  const ws=XLSX.utils.aoa_to_sheet(A);
  for(let r=first;r<=last;r++) ws['I'+r]={t:'n',f:`D${r}*H${r}`,v:Math.round(lineUnit(o.lines[r-first])*(Number(o.lines[r-first].qty)||0)*100)/100,z:'#,##0.00'};
  const rS=last+2,rK=last+3,rG=last+4;
  ws['I'+rS]={t:'n',f:`SUM(I${first}:I${last})`,v:t.net,z:'#,##0.00'}; ws['I'+rK]={t:'n',f:`I${rS}*${(Number(o.kdv)||0)/100}`,v:t.kdv,z:'#,##0.00'}; ws['I'+rG]={t:'n',f:`I${rS}+I${rK}`,v:t.gross,z:'#,##0.00'};
  for(let r=first;r<=last;r++) if(ws['H'+r]) ws['H'+r].z='#,##0.00';
  ws['!ref']=XLSX.utils.encode_range({s:{r:0,c:0},e:{r:rG-1,c:8}});
  ws['!cols']=[{wch:5},{wch:42},{wch:28},{wch:7},{wch:12},{wch:6},{wch:10},{wch:22},{wch:16}];
  const wb=XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb,ws,String(o.brand).replace(/[\\/?*[\]:]/g,' ').slice(0,31)||'Sipariş');
  XLSX.writeFile(wb,`Siparis_${String(o.brand).replace(/[^\wÇĞİÖŞÜçğıöşü-]+/g,'_')}_${(o.date||'').replace(/\./g,'-')}.xlsx`);
}
function openDeliver(){
  const linked=cur.lines.filter(l=>l.productId&&productById(l.productId)); const un=cur.lines.length-linked.length;
  $('#delInfo').textContent=`${linked.length} kalem stoğa giriş olarak işlenecek.`+(un?` ${un} kalem stokta tanımlı bir ürüne bağlı olmadığı için atlanacak; onları önce Ürünler'e ekleyip "Fiyat bağla" ile eşleştirin.`:'');
  openModal('deliverModal');
}
async function doDeliver(){
  const depot=$('#delDepot').value, key=depotKey(depot); let n=0,tq=0;
  cur.lines.forEach(l=>{ const p=l.productId&&productById(l.productId); const q=Number(l.qty)||0; if(!p||q<=0) return;
    p[key]=Number(p[key]||0)+q; n++; tq+=q;
    const mv={id:uid('m'),date:formatNow(),ts:Date.now(),type:'Giriş',productId:p.id,product:p.name,qty:q,unit:p.unit,source:`${cur.brand} siparişi`,target:depot,user:currentUser.name,userId:currentUser.id,reference:'SİPARİŞ',note:cur.name};
    db.movements.unshift(mv); markDirty('movements',mv.id); markDirty('products',p.id); });
  addNotification(`📦 Sipariş teslim alındı: ${cur.brand}`,`${currentUser.name}: ${n} ürün, ${formatQty(tq)} adet — ${depot}. ${cur.name}`);
  saveDb(); cur.status='teslim'; cur.delivered=formatNow(); closeModal('deliverModal'); await saveOrder(); renderEditor(); renderAll(); toast(`${n} kalem ${depot} stoğuna eklendi.`);
}
/* ---------- Başlat ---------- */
async function showOrders(){ try{ await showOrders2(); }catch(e){ $('#ordWarn').textContent='Siparişler açılırken hata: '+String(e&&e.stack||e).split('\n').slice(0,2).join(' '); $('#ordWarn').classList.remove('hidden'); } }
async function showOrders2(){
  try{ await loadPrice(); }catch(e){ $('#ordWarn').textContent='Fiyat listesi (fiyat.json) yüklenemedi. Sayfayı Ctrl+Shift+R ile yenileyin. ('+String(e.message||e).slice(0,80)+')'; $('#ordWarn').classList.remove('hidden'); return; }
  if(!loaded) await loadOrders();
  if(!$('#ordBrandFilter').options.length) $('#ordBrandFilter').innerHTML='<option value="">Tüm markalar</option>'+BRANDS().map(b=>`<option>${esc(b)}</option>`).join('');
  if(!$('#linkBrand').options.length) $('#linkBrand').innerHTML='<option value="">Tüm markalar</option>'+BRANDS().map(b=>`<option>${esc(b)}</option>`).join('');
  renderKur(); if(cur) renderEditor(); else renderList();
}
window.showOrders=showOrders;
function bind(){
  $('#ordNew').onclick=newOrder; $('#ordBrandFilter').onchange=renderList;
  $('#ordBack').onclick=()=>{ if(dirty&&!confirm('Kaydedilmemiş değişiklikler var. Çıkılsın mı?')) return; cur=null; renderList(); };
  $('#ordSave').onclick=saveOrder; $('#ordRefresh').onclick=refreshPrices; $('#ordXlsx').onclick=exportXlsx;
  $('#ordSent').onclick=()=>{cur.status='gonderildi';markDirtyOrd();saveOrder().then(renderEditor);};
  $('#ordDeliver').onclick=openDeliver; $('#delOk').onclick=doDeliver;
  $('#ordDelete').onclick=async()=>{ if(!confirm('Bu sipariş listesi silinsin mi?')) return; try{ await cloudFetch(`${ORD_TABLE}?id=eq.${encodeURIComponent(cur.id)}`,{method:'DELETE'}); }catch(e){} ORDERS=ORDERS.filter(o=>o.id!==cur.id); cur=null; renderList(); toast('Sipariş silindi.'); };
  ['oName','oNote'].forEach(i=>$('#'+i).oninput=markDirtyOrd);
  $('#oKdv').oninput=()=>{cur.kdv=Number($('#oKdv').value)||0;markDirtyOrd();updTotals();};
  $('#oBrand').onchange=()=>{cur.brand=$('#oBrand').value;markDirtyOrd();renderAdd();};
  $('#oSearch').oninput=renderAdd; $('#oAllStock').onchange=renderAdd;
  $$('#ordTabs button').forEach(b=>b.onclick=()=>{addTab=b.dataset.tab;$('#oSearch').value='';$$('#ordTabs button').forEach(x=>x.classList.toggle('active',x===b));$('#oAllStockWrap').classList.toggle('hidden',addTab!=='stock');renderAdd();});
  $('#linkSearch').oninput=renderLinker; $('#linkBrand').onchange=renderLinker;
  $('#kurFetch').onclick=async()=>{ $('#kurFetch').disabled=true; const k=await fetchKur(); $('#kurFetch').disabled=false; if(k){ await setKur(k); toast(`Kur güncellendi: USD ${fx(k.usd)} · EUR ${fx(k.eur)}`);} else toast('Kur alınamadı; "Elle gir" ile yazabilirsiniz.'); };
  $('#kurEdit').onclick=()=>{ $('#kUsd').value=KUR.usd; $('#kEur').value=KUR.eur; openModal('kurModal'); };
  $('#kurOk').onclick=async()=>{ const u=Number($('#kUsd').value),e=Number($('#kEur').value); if(!(u>0&&e>0)) return toast('Geçerli kur girin.'); closeModal('kurModal'); await setKur({usd:u,eur:e,date:new Date().toLocaleDateString('tr-TR'),src:'Elle girildi'}); };
}
function init(){ bind(); if(document.querySelector('#orders.page.active')) showOrders(); }
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
})();
