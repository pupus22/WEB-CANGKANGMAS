// Sumber kebenaran: event aktif. Semua saldo dihitung ulang setiap koreksi/pembatalan.
export const fmt=n=>Math.round(Number(n)||0).toLocaleString('id-ID');
export const rupiah=n=>'Rp'+fmt(n);
export const integer=(value,label='Angka')=>{
  const s=String(value??'').trim();
  if(!/^\d{1,3}(\.\d{3})*$|^\d+$/.test(s))throw Error(label+': hanya angka bulat, titik untuk ribuan (mis. 10.000).');
  const n=Number(s.replaceAll('.',''));if(!Number.isSafeInteger(n)||n<0)throw Error(label+' tidak valid.');return n;
};
const positive=(n,label)=>{if(!Number.isSafeInteger(n)||n<0)throw Error(label+' tidak valid.');return n};
const required=(ok,msg)=>{if(!ok)throw Error(msg)};
const eventTime=e=>String(e?.time||e?.data?.time||'');
const hasTime=e=>/^([01]\d|2[0-3]):[0-5]\d$/.test(eventTime(e));
export const compareEvents=(a,b)=>{const dc=String(a.date||'').localeCompare(String(b.date||''));if(dc)return dc;const ah=hasTime(a),bh=hasTime(b),at=ah?eventTime(a):'12:00',bt=bh?eventTime(b):'12:00';if(at!==bt)return at.localeCompare(bt);return (a.seq||0)-(b.seq||0)||String(a.id||'').localeCompare(String(b.id||''));};
export const eventDateTime=e=>String(e?.date||'')+(hasTime(e)?' '+eventTime(e):'');
const purchaseItemsOf=v=>Array.isArray(v?.items)&&v.items.length?v.items.map(x=>({...x})):(v?.productId?[{productId:v.productId,weight:v.weight||0,price:v.price||0,bundle:v.bundle||10000,bundleCount:v.bundleCount||0,actual:!!v.actual}]:[]);
const purchaseLotKey=(e,index)=>Array.isArray(e?.data?.items)&&e.data.items.length?`${e.id}::${index}`:e.id;
const purchaseLotRef=(eventsById,key)=>{const raw=String(key||''),m=raw.match(/^(.*)::(\d+)$/),eventId=m?m[1]:raw,index=m?Number(m[2]):0,e=eventsById[eventId];if(!e||e.type!=='purchase')return null;const items=purchaseItemsOf(e.data);const item=items[index];return item?{event:e,eventId,index,item,lotId:purchaseLotKey(e,index)}:null;};
const takeFIFO=(item,qty,ref,filter=null)=>{
  required(item,'Jenis telur tidak ditemukan pada '+ref);required(qty>0,'Berat harus lebih dari nol.');
  let rem=qty,cost=0,used=[];
  for(const lot of item.lots){if(filter&&!filter(lot))continue;const amount=Math.min(rem,lot.qty);if(amount>0){
    const initialQty=lot.initialQty||lot.qty, totalCost=lot.totalCost??Math.round(initialQty*lot.unit/1000);
    const before=initialQty-lot.qty,after=before+amount;
    const pieceCost=Math.round(after*totalCost/initialQty)-Math.round(before*totalCost/initialQty);cost+=pieceCost;
    lot.qty-=amount;rem-=amount;used.push({source:lot.source,qty:amount,unit:lot.unit,cost:pieceCost,sourceType:lot.sourceType||'',sourcePurchaseId:lot.sourcePurchaseId||''});
  }}
  item.lots=item.lots.filter(l=>l.qty>0);
  if(rem>0){
    const stockLabel=filter?'Stok lot kulak terpilih':'Stok '+item.name;
    throw Error(stockLabel+' kurang '+fmt(rem)+' gram pada '+ref+'. Tersedia '+fmt(qty-rem)+' gram, perlu '+fmt(qty)+' gram. Periksa catatan stok masuk dan transaksi keluar hingga waktu tersebut.');
  }
  return {cost:Math.round(cost),used};
};
const isMasterEvent=e=>['product','contact','productUpdate','contactUpdate'].includes(e.type);

export function stockBeforeEvent(events, candidate){
  const prior=events.filter(e=>e.id!==candidate.id&&(isMasterEvent(e)||compareEvents(e,candidate)<0));
  return replay(prior).stock;
}

export function replay(events){
 const active=events.filter(e=>!e.voided).sort(compareEvents);
 const masters=active.filter(isMasterEvent).sort((a,b)=>(a.seq||0)-(b.seq||0));
 const timeline=active.filter(e=>!isMasterEvent(e));
 const products={},contacts={},invoices={},claims={},returnedWeight={},outcomes={},tray={available:0,broken:0,unitCost:0},period={},cash={},audit=[],eventById=Object.fromEntries(active.map(e=>[e.id,e])),processed=new Set();
 const add=(e,profit=0,revenue=0,cogs=0,cost=0)=>{const month=e.date.slice(0,7),ch=e.data?.channel||(['sale','tray'].includes(e.type)?'offline':'shared'),key=month+'|'+ch;if(!period[key])period[key]={revenue:0,cogs:0,cost:0,profit:0};period[key].revenue+=revenue;period[key].cogs+=cogs;period[key].cost+=cost;period[key].profit+=profit;outcomes[e.id]={...outcomes[e.id],profit,revenue,cogs,cost};};
 const cashPost=(e,value,method='cash')=>{if(!value)return;const key=e.date.slice(0,7);if(!cash[key])cash[key]={in:0,out:0,byMethod:{cash:0,transfer:0,qris:0}};if(value>=0)cash[key].in+=value;else cash[key].out+=-value;cash[key].byMethod[method in cash[key].byMethod?method:'cash']+=value;};
 const owner=(id)=>{const c=contacts[id];required(c,'Customer/supplier pada transaksi tidak ditemukan.');return c;};
 const available=(n,what)=>{required(tray.available>=n,what+': tray tersedia '+fmt(tray.available)+' pcs, perlu '+fmt(n)+' pcs. Isi stok awal atau koreksi transaksi terkait.');};
 const egg=(id)=>{required(products[id],'Jenis telur tidak ditemukan untuk transaksi.');return products[id]};
 for(const e of [...masters,...timeline]){
  required(/^\d{4}-\d{2}-\d{2}$/.test(e.date||''),'Tanggal transaksi '+e.id+' tidak valid.');
  if((e.data||{}).time!==undefined&&String((e.data||{}).time)!=='')required(/^([01]\d|2[0-3]):[0-5]\d$/.test(String((e.data||{}).time)),'Waktu transaksi '+e.id+' tidak valid.');
  const v=e.data||{},ref=(e.label||e.type)+' ('+eventDateTime(e)+')';
  switch(e.type){
   case 'product':required(v.name?.trim(),'Nama jenis telur wajib.');required(!products[e.id],'Jenis telur ganda.');products[e.id]={id:e.id,name:v.name.trim(),active:true,lots:[],lastPrice:0,lastCost:0,salePrice:positive(v.salePrice||0,'Harga jual default')};break;
   case 'contact':required(v.name?.trim()&&['customer','supplier'].includes(v.kind),'Data pihak tidak valid.');contacts[e.id]={id:e.id,name:v.name.trim(),kind:v.kind,phone:v.phone||'',address:v.address||'',debt:0,trayDue:0,eggDue:0,refundDue:0};break;
   case 'productUpdate':required(products[v.target],'Jenis telur untuk koreksi tidak ditemukan.');required(v.name?.trim(),'Nama telur wajib.');Object.assign(products[v.target],{name:v.name.trim(),active:v.active!==false,...(v.salePrice!==undefined?{salePrice:positive(v.salePrice||0,'Harga jual default')}:{})});break;
   case 'contactUpdate':required(contacts[v.target],'Customer/supplier untuk koreksi tidak ditemukan.');required(v.name?.trim(),'Nama wajib.');Object.assign(contacts[v.target],{name:v.name.trim(),phone:v.phone||'',address:v.address||'',active:v.active!==false});break;
   case 'initial':{
    if(v.cashAmount!==undefined)cashPost(e,positive(v.cashAmount,'Kas awal'),v.pay||'cash');
    if(v.productId){let p=egg(v.productId);if(v.weight){positive(v.weight,'Stok awal');const initialUnit=positive(v.price||0,'Modal awal');p.lots.push({source:e.id,sourceType:'initial',sourcePurchaseId:'',qty:v.weight,initialQty:v.weight,unit:initialUnit,totalCost:Math.round(v.weight*initialUnit/1000)});if(initialUnit>0)p.lastCost=initialUnit;}}
    if(v.trayAvailable!==undefined){tray.available+=positive(v.trayAvailable,'Tray awal');tray.unitCost=positive(v.trayCost||0,'Modal tray awal');}
    if(v.trayBroken!==undefined)tray.broken+=positive(v.trayBroken,'Tray rusak awal');
    if(v.partyId){let c=owner(v.partyId);const openingDebt=positive(v.debt||0,'Bon awal');c.debt+=openingDebt;c.trayDue+=positive(v.trayDue||0,'Saldo tray awal');if(openingDebt)invoices[e.id]={id:e.id,partyId:v.partyId,revenue:openingDebt,paid:0,debt:openingDebt,date:e.date,channel:'opening',pay:'credit',opening:true};}
    break;
   }
   case 'purchase':{
    const items=purchaseItemsOf(v).map((it,index)=>({productId:String(it.productId||''),weight:positive(Number(it.weight)||0,'Berat kulak item '+(index+1)),price:positive(Number(it.price)||0,'Harga kulak item '+(index+1)),bundle:positive(Number(it.bundle)||10000,'Ukuran ikat item '+(index+1)),bundleCount:positive(Number(it.bundleCount)||0,'Jumlah ikat item '+(index+1)),actual:!!it.actual}));
    required(items.length>0,'Minimal satu jenis telur wajib diisi saat kulak.');const ids=new Set();for(const it of items){required(it.productId,'Pilih jenis telur pada setiap item kulak.');required(it.weight>0&&it.price>0,'Berat dan harga kulak tiap item wajib lebih dari nol.');required(!ids.has(it.productId),'Jenis telur yang sama tidak boleh ditambahkan dua kali dalam satu transaksi kulak.');ids.add(it.productId);egg(it.productId)}
    const extra=positive(v.extra||0,'Biaya kulak'),baseValues=items.map(it=>Math.round(it.weight*it.price/1000)),baseTotal=baseValues.reduce((a,b)=>a+b,0),extraAlloc=[];let assigned=0;items.forEach((it,i)=>{const a=i===items.length-1?extra-assigned:Math.round(extra*baseValues[i]/Math.max(1,baseTotal));extraAlloc.push(a);assigned+=a});
    const inN=positive(v.trayIn||0,'Tray diterima'),out=positive(v.trayOut||0,'Tray ditukar'),bought=positive(v.trayBought||0,'Tray dibeli');required(out+bought<=inN,'Tray ditukar dan dibeli tidak boleh lebih dari tray yang diterima.');available(out,ref);
    tray.available+=inN-out;
    if(bought){const own=tray.available-inN+out;tray.unitCost=Math.round(((own||0)*tray.unitCost+bought*positive(v.trayPrice||0,'Harga tray'))/Math.max(1,own+bought));}
    if(v.partyId){const c=owner(v.partyId);required(c.kind==='supplier','Kulak harus memilih supplier.');c.trayDue+=inN-out-bought;}
    else required(inN===out+bought,'Pilih supplier jika ada saldo tray yang belum diselesaikan.');
    const itemBreakdown=[];let totalWeight=0,totalEggCost=0;items.forEach((it,index)=>{const p=egg(it.productId),lotId=purchaseLotKey(e,index),totalCost=baseValues[index]+extraAlloc[index],unit=totalCost*1000/it.weight;p.lots.push({source:e.id,sourceType:'purchase',sourcePurchaseId:lotId,qty:it.weight,initialQty:it.weight,unit,totalCost});p.lastCost=unit;totalWeight+=it.weight;totalEggCost+=totalCost;itemBreakdown.push({...it,lotId,allocatedExtra:extraAlloc[index],totalCost,unit})});
    outcomes[e.id]={amount:totalEggCost+bought*(v.trayPrice||0),weight:totalWeight,trayIn:inN,trayOut:out,itemBreakdown};cashPost(e,-outcomes[e.id].amount,v.pay||'cash');add(e,0);break;
   }
   case 'sale':{
    const rawItems=Array.isArray(v.items)&&v.items.length?v.items:[{productId:v.productId,weight:v.weight,price:v.price,specialPrice:!!v.specialPrice}];
    const saleItems=rawItems.map((it,index)=>({productId:String(it.productId||''),weight:positive(Number(it.weight)||0,'Berat jual item '+(index+1)),price:positive(Number(it.price)||0,'Harga jual item '+(index+1)),specialPrice:!!it.specialPrice}));
    required(saleItems.length>0,'Minimal satu jenis telur wajib diisi.');
    const ids=new Set();for(const it of saleItems){required(it.productId,'Pilih jenis telur.');required(it.weight>0,'Berat penjualan wajib diisi.');required(!ids.has(it.productId),'Jenis telur yang sama tidak boleh ditambahkan dua kali dalam satu transaksi.');ids.add(it.productId)}
    const out=positive(v.trayOut||0,'Tray keluar'),incoming=positive(v.trayIn||0,'Tray kembali'),bought=positive(v.trayBought||0,'Tray dibeli'),ship=positive(v.delivery||0,'Ongkir'),cost=positive(v.extra||0,'Biaya tambahan');
    required(bought<=out,'Tray dibeli melebihi tray keluar.');required(incoming<=out-bought,'Jumlah tray diterima melebihi tray yang ditukar.');available(out,ref);
    const isShopee=v.channel==='shopee',itemBreakdown=[];let eggRevenue=0,eggCogs=0,totalWeight=0;
    for(const it of saleItems){const p=egg(it.productId),fifo=takeFIFO(p,it.weight,ref),itemRevenue=isShopee?0:Math.round(it.weight*it.price/1000);let itemCogs=fifo.cost;
      const zeroCostQty=isShopee?fifo.used.filter(x=>!(Number(x.unit)>0)).reduce((n,x)=>n+(Number(x.qty)||0),0):0;
      const fallback=zeroCostQty>0&&p.lastCost>0?Math.round(zeroCostQty*p.lastCost/1000):0;itemCogs+=fallback;
      p.lastPrice=it.price;eggRevenue+=itemRevenue;eggCogs+=itemCogs;totalWeight+=it.weight;itemBreakdown.push({...it,revenue:itemRevenue,cogs:itemCogs,fifo:fifo.used,cogsFallback:fallback});
    }
    const unitTrayCost=tray.unitCost;tray.available+=incoming-out;
    if(v.partyId){const c=owner(v.partyId);required(c.kind==='customer','Penjualan harus memilih customer.');c.trayDue+=out-incoming-bought;required(c.trayDue>=0,'Saldo tray customer menjadi negatif.');}
    else required(out===incoming+bought,'Pilih customer untuk tray yang belum dikembalikan.');
    const trayRevenue=bought*positive(v.trayPrice||0,'Harga jual tray'),revenue=isShopee?positive(v.net||0,'Uang bersih Shopee'):eggRevenue+ship+trayRevenue;
    required(revenue>0,'Total penjualan harus lebih dari nol.');
    const paid=isShopee?revenue:positive(v.paid??revenue,'Dibayar sekarang');required(paid<=revenue,'Pembayaran awal melebihi total tagihan.');if(paid<revenue)required(v.partyId,'Pilih customer untuk transaksi bon.');
    const due=revenue-paid;if(v.partyId)contacts[v.partyId].debt+=due;
    const first=saleItems[0];invoices[e.id]={id:e.id,partyId:v.partyId||'',productId:first.productId,weight:totalWeight,items:itemBreakdown.map(x=>({productId:x.productId,weight:x.weight,price:x.price,specialPrice:x.specialPrice})),revenue,paid,debt:due,channel:v.channel||'offline',pay:v.pay||'cash',date:e.date};
    cashPost(e,paid,isShopee?'transfer':v.pay||'cash');
    const cogs=eggCogs+bought*unitTrayCost;outcomes[e.id]={...invoices[e.id],itemBreakdown,fifo:itemBreakdown.flatMap(x=>x.fifo.map(f=>({...f,productId:x.productId}))),trayOut:out,trayIn:incoming,trayBought:bought,cogsFallback:itemBreakdown.reduce((n,x)=>n+(x.cogsFallback||0),0)};add(e,revenue-cogs-cost,revenue,cogs,cost);break;
   }
   case 'tray':{
    const out=positive(v.out||0,'Tray keluar'),incoming=positive(v.in||0,'Tray masuk'),mode=v.mode,price=positive(v.price||0,'Harga tray'),c=v.partyId?owner(v.partyId):null;required(['buy','sell','convert','loan','return','swap','broken','replace'].includes(mode),'Jenis transaksi tray tidak valid.');
    if(mode==='convert'){required(c?.kind==='customer'&&out>0&&incoming===0,'Pilih customer dan jumlah tray pinjaman yang dibeli.');required(c.trayDue>=out,'Tray yang dibeli melebihi saldo pinjaman customer.');const revenue=out*price,paid=positive(v.paid??revenue,'Dibayar');required(paid<=revenue,'Pembayaran melebihi tagihan.');c.trayDue-=out;c.debt+=revenue-paid;invoices[e.id]={id:e.id,partyId:c.id,revenue,paid,debt:revenue-paid,date:e.date,channel:v.channel||'offline',pay:v.pay||'cash',traySale:true};cashPost(e,paid,v.pay||'cash');add(e,revenue-out*tray.unitCost,revenue,out*tray.unitCost);break;}
    if(mode==='buy'){required(incoming>0&&out===0,'Kulak tray: isi hanya jumlah masuk.');tray.unitCost=Math.round((tray.available*tray.unitCost+incoming*price)/(tray.available+incoming));tray.available+=incoming;outcomes[e.id]={amount:incoming*price};cashPost(e,-incoming*price,v.pay||'cash');add(e,0);break;}
    if(mode==='replace'){required(out>0&&incoming>0&&tray.broken>=out,'Tray rusak tidak mencukupi.');tray.broken-=out;tray.available+=incoming;add(e,0);break;}
    available(out,ref);tray.available+=incoming-out;
    if(mode==='broken'){required(out>0&&incoming===0,'Tray rusak: hanya tray keluar.');tray.broken+=out;add(e,-out*tray.unitCost,0,out*tray.unitCost);break;}
    if(mode==='return'){required(c&&out===0&&incoming>0,'Pengembalian tray: pilih pihak dan jumlah masuk.');required(c.trayDue>=incoming,'Tray kembali melebihi kewajiban pihak ini.');c.trayDue-=incoming;add(e,0);break;}
    if(mode==='loan'||mode==='swap'){required(c,'Pilih pihak tukar/pinjam tray.');c.trayDue+=out-incoming;required(c.trayDue>=0,'Saldo tray pihak menjadi negatif.');add(e,0);break;}
    if(mode==='sell'){const revenue=out*price,paid=positive(v.paid??revenue,'Dibayar');required(out>0&&incoming===0&&paid<=revenue,'Data penjualan tray tidak sesuai.');if(revenue>paid)required(c?.kind==='customer','Pilih customer untuk bon tray.');if(c)c.debt+=revenue-paid;invoices[e.id]={id:e.id,partyId:c?.id||'',revenue,paid,debt:revenue-paid,date:e.date,channel:v.channel||'offline',pay:v.pay||'cash',traySale:true};cashPost(e,paid,v.pay||'cash');add(e,revenue-out*tray.unitCost,revenue,out*tray.unitCost);break;}
    break;
   }
   case 'return':{
    const p=egg(v.productId),weight=positive(v.weight,'Berat retur'),direction=v.direction,resolution=v.resolution;
    required(weight>0,'Berat retur harus lebih dari nol.');required(['customer','supplier','internal'].includes(direction),'Arah retur tidak valid.');required(['none','refund','replace'].includes(resolution),'Penyelesaian retur tidak valid.');
    const c=v.partyId?owner(v.partyId):null,sourceInvoice=v.invoiceId?invoices[v.invoiceId]:null,anonymousCustomer=direction==='customer'&&sourceInvoice&&!sourceInvoice.partyId&&!v.partyId;
    required(direction==='internal'||anonymousCustomer||c?.kind===direction,'Pilih customer atau supplier yang sesuai retur.');
    let channel=v.channel||'shared';
    if(v.invoiceId){
      const i=sourceInvoice;required(direction==='customer'&&i&&!i.opening&&(i.partyId||'')===(v.partyId||''),'Nota penjualan asal retur tidak sesuai customer.');const invItems=Array.isArray(i.items)&&i.items.length?i.items:[{productId:i.productId,weight:i.weight}];const invItem=invItems.find(x=>x.productId===v.productId);required(invItem,'Jenis telur tidak ada pada nota asal.');const returnKey=v.invoiceId+'|'+v.productId;returnedWeight[returnKey]=(returnedWeight[returnKey]||0)+weight;required(returnedWeight[returnKey]<=invItem.weight,'Total berat retur melebihi berat jenis telur pada nota asal.');channel=i.channel;
    }
    let loss=0,returnFifo=[];if(direction!=='customer'){const taken=takeFIFO(p,weight,ref);loss=taken.cost;returnFifo=taken.used;}
    const refund=positive(v.refund||0,'Nilai refund');
    if(resolution==='refund'){required(refund>0,'Masukkan nilai penggantian uang.');if(c)c.refundDue+=refund;}
    if(c&&resolution==='replace')c.eggDue+=weight;
    if(resolution!=='none')claims[e.id]={id:e.id,partyId:c?.id||'',productId:v.productId,channel,direction,resolution,weight,refundDue:resolution==='refund'?refund:0,eggDue:resolution==='replace'?weight:0};
    // Retur customer: telur sudah berkurang saat penjualan; jangan dikurangi lagi.
    // Refund customer mengurangi laba ketika hak refund dicatat, bukan saat uang dibayar.
    const recognized=direction==='customer'&&resolution==='refund'?-refund:-loss;
    outcomes[e.id]={weight,recognized,fifo:returnFifo};add({...e,data:{...v,channel}},recognized,0,direction==='customer'?0:loss,direction==='customer'&&resolution==='refund'?refund:0);break;
   }
   case 'settlement':{
    const amount=positive(v.amount||0,'Pembayaran/penggantian'),mode=v.mode,c=v.partyId?owner(v.partyId):null;
    if(mode==='debt'){
      required(c?.kind==='customer','Pilih customer untuk pembayaran bon.');const i=invoices[v.invoiceId];required(i&&i.partyId===c.id,'Nota bon tidak ditemukan atau bukan milik customer ini.');required(amount>0&&i.debt>=amount,'Pembayaran melebihi sisa bon nota.');
      i.debt-=amount;i.paid+=amount;c.debt-=amount;outcomes[e.id]={invoiceId:v.invoiceId,amount};cashPost(e,amount,v.pay||'cash');add(e,0);break;
    }
    const claim=claims[v.claimId];
    required(claim&&(claim.partyId||'')===(v.partyId||''),'Pilih retur yang belum diselesaikan milik customer/supplier ini.');
    required((mode==='refund'&&claim.resolution==='refund')||(mode==='egg'&&claim.resolution==='replace'),'Jenis penyelesaian tidak sesuai hak retur.');
    if(mode==='refund'){
      required(amount>0&&claim.refundDue>=amount,'Pengembalian uang melebihi sisa refund retur yang dipilih.');
      claim.refundDue-=amount;if(c)c.refundDue-=amount;
      // Refund supplier memulihkan rugi; refund customer (termasuk Pembeli umum) sudah mengurangi laba pada tanggal retur.
      const supplierRefund=claim.direction==='supplier',profit=supplierRefund?amount:0;cashPost(e,supplierRefund?amount:-amount,v.pay||'cash');add({...e,data:{...v,channel:claim.channel}},profit,0,0,-profit);break;
    }
    if(mode==='egg'){
      const qty=positive(v.weight||0,'Berat pengganti');
      required(qty>0&&claim.eggDue>=qty,'Penggantian telur melebihi sisa retur yang dipilih.');
      required(v.productId===claim.productId,'Jenis telur pengganti harus sama dengan jenis telur yang diretur.');
      claim.eggDue-=qty;if(c)c.eggDue-=qty;
      if(claim.direction==='supplier'){const p=egg(v.productId);p.lots.push({source:e.id,sourceType:'settlement',sourcePurchaseId:'',qty,initialQty:qty,unit:0,totalCost:0});add(e,0);}
      else {const taken=takeFIFO(egg(v.productId),qty,ref);outcomes[e.id]={fifo:taken.used,weight:qty,claimId:v.claimId};add({...e,data:{...v,channel:claim.channel}},-taken.cost,0,taken.cost);}
      break;
    }
    throw Error('Jenis penyelesaian tidak dikenali.');
   }
   case 'expense':{const amount=positive(v.amount,'Biaya usaha');required(amount>0,'Biaya wajib diisi.');cashPost(e,-amount,v.pay||'cash');add(e,-amount,0,0,amount);break;}
   case 'adjust':{
    if(v.productId){
      const p=egg(v.productId),actual=positive(v.actual,'Stok fisik'),current=p.lots.reduce((a,l)=>a+l.qty,0),sourcePurchaseId=String(v.sourcePurchaseId||'');
      if(sourcePurchaseId){const srcRef=purchaseLotRef(eventById,sourcePurchaseId);required(srcRef,'Sumber kulak stok opname tidak ditemukan.');required(srcRef.item?.productId===v.productId,'Sumber kulak tidak sesuai jenis telur.');required(processed.has(srcRef.eventId),'Sumber kulak harus terjadi sebelum stok opname.');}
      if(actual<current){const qty=current-actual,taken=sourcePurchaseId?takeFIFO(p,qty,ref,l=>l.sourcePurchaseId===sourcePurchaseId):takeFIFO(p,qty,ref);outcomes[e.id]={fifo:taken.used,adjustQty:-qty,sourcePurchaseId};add(e,-taken.cost,0,taken.cost);}
      else if(actual>current){const adjUnit=positive(v.price||0,'Modal penyesuaian'),qty=actual-current;p.lots.push({source:e.id,sourceType:'adjust',sourcePurchaseId,qty,initialQty:qty,unit:adjUnit,totalCost:Math.round(qty*adjUnit/1000)});if(adjUnit>0)p.lastCost=adjUnit;outcomes[e.id]={adjustQty:qty,sourcePurchaseId,adjustUnit:adjUnit};add(e,0);}
      else {outcomes[e.id]={adjustQty:0,sourcePurchaseId};add(e,0);}
    }else{tray.available=positive(v.trayAvailable,'Tray layak');tray.broken=positive(v.trayBroken||0,'Tray rusak');tray.unitCost=positive(v.trayCost||0,'Modal tray');add(e,0);}break;
   }
   default:throw Error('Jenis transaksi belum didukung: '+e.type);
  }
  processed.add(e.id);
 }
 const stock={};for(const p of Object.values(products))stock[p.id]=p.lots.reduce((a,l)=>a+l.qty,0);
 return {products,contacts,invoices,claims,outcomes,tray,stock,period,cash,audit};
}
