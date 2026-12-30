// v12.44.848 (auditoría 2026-11-25, G7): solo enlaces http(s)/mailto/tel. Un premio con enlace "javascript:" ejecutaba
// código en la página al hacer clic (esc() escapa HTML, no el esquema de la URL).
function safeHref(u) { try { const p = String(u == null ? '' : u).trim(); if (/^(https?:|mailto:|tel:)/i.test(p)) return p; } catch (e) {} return '#'; }
// v12.44.863 (auditoría 2026-12-28, A39): COPIA LOCAL de las canónicas en /js/src/frontend/utils.js.
// Este guion es un guion clásico (no módulo ES) y no puede importarlas; el cuerpo debe mantenerse
// idéntico y la prueba hardening-fecha-evento-2026-12-30.test.js compara los textos. Las fechas sin
// hora («AAAA-MM-DD») son un día de calendario: JavaScript las lee como medianoche UTC y en Colombia
// salían un día antes; se interpretan como medianoche LOCAL.
function esFechaSoloDia(valor) {
    return typeof valor === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(valor);
}

function fechaDeEvento(valor) {
    if (esFechaSoloDia(valor)) {
        const partes = valor.split('-').map(Number);
        return new Date(partes[0], partes[1] - 1, partes[2]);
    }
    return new Date(valor);
}

let API='/api',eventData=null,cdInterval=null;

function downloadQR(){
  const img=document.getElementById('qr-img');
  if(!img||!img.src)return;
  const a=document.createElement('a');
  a.href=img.src;a.download='qrevento.png';
  a.click()
}

function updateCountdown(){
  if(!eventData||!eventData.date)return;
  // BLOQUE RETIRADO (v12.44.863, A39): const target=new Date(eventData.date).getTime(),... — la fecha sin hora se tomaba como medianoche UTC y la cuenta atrás descontaba de más.
  // const target=new Date(eventData.date).getTime(),now=Date.now(),diff=target-now;
  const target=fechaDeEvento(eventData.date).getTime(),now=Date.now(),diff=target-now;
  if(diff<=0){
    document.getElementById('countdown').style.display='none';
    document.getElementById('event-passed').style.display='block';
    if(cdInterval)clearInterval(cdInterval);
    return
  }
  const d=Math.floor(diff/86400000),h=Math.floor((diff%86400000)/3600000),
      m=Math.floor((diff%3600000)/60000),s=Math.floor((diff%60000)/1000);
  document.getElementById('cd-days').textContent=String(d).padStart(2,'0');
  document.getElementById('cd-hours').textContent=String(h).padStart(2,'0');
  document.getElementById('cd-mins').textContent=String(m).padStart(2,'0');
  document.getElementById('cd-secs').textContent=String(s).padStart(2,'0')
}

async function load(){
  let p=window.location.pathname.split('/'),eventId=null,idx=p.indexOf('landing');
  if(idx>0)eventId=p[idx-1];
  if(!eventId||eventId==='event'){
    const params=new URLSearchParams(window.location.search);
    eventId=params.get('event')
  }
  if(!eventId){
    document.getElementById('loading').classList.add('hidden');
    document.getElementById('main').innerHTML='<div class="card"><h1 data-style="color:#ef4444">Invitación no válida</h1><p data-style="color:rgba(255,255,255,0.5)">El enlace no es válido o ha expirado.</p></div>';
    document.getElementById('main').style.display='block';return
  }
  try{
    const r=await fetch(API+'/event/'+eventId);
    if(!r.ok)throw Error('No encontrado');
    eventData=await r.json();
    document.getElementById('loading').classList.add('hidden');
    document.getElementById('main').style.display='block';
    document.title=eventData.name+' | Invitación';
    document.getElementById('event-name').textContent=eventData.name||'Evento';
    // BLOQUE RETIRADO (v12.44.863, A39): new Date(eventData.date).toLocaleDateString(...,hour:'2-digit',minute:'2-digit'}); — un día antes al oeste de Greenwich y, para fecha sin hora, un «00:00» que nadie escribió.
    // if(eventData.date)document.getElementById('event-date').textContent=new Date(eventData.date).toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit'});
    if(eventData.date)document.getElementById('event-date').textContent=esFechaSoloDia(eventData.date)?fechaDeEvento(eventData.date).toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long',year:'numeric'}):fechaDeEvento(eventData.date).toLocaleDateString('es-ES',{weekday:'long',day:'numeric',month:'long',year:'numeric',hour:'2-digit',minute:'2-digit'});
    if(eventData.location&&eventData.location!=='Por definir')document.getElementById('event-location').textContent='📍 '+eventData.location;
    if(eventData.description){document.getElementById('event-desc').textContent=eventData.description;document.getElementById('event-desc').style.display='block'}
    document.getElementById('btn-register').href='/registro.html?event='+eventId;
    // Calendar links
    if(eventData.date){
      // BLOQUE RETIRADO (v12.44.863, A39): startTxt/endTxt con new Date(...).toISOString() — la fecha sin hora se tomaba como medianoche UTC (19:00 del día anterior en Colombia) y el .ics del calendario empezaba 5 h antes; ahora queda en medianoche LOCAL.
      // const startTxt=new Date(eventData.date).toISOString().replace(/-|:|\.\d+/g,'');
      // const endTxt=eventData.end_date?new Date(eventData.end_date).toISOString().replace(/-|:|\.\d+/g,'') : new Date(new Date(eventData.date).getTime()+7200000).toISOString().replace(/-|:|\.\d+/g,'');
      const startTxt=fechaDeEvento(eventData.date).toISOString().replace(/-|:|\.\d+/g,'');
      const endTxt=eventData.end_date?fechaDeEvento(eventData.end_date).toISOString().replace(/-|:|\.\d+/g,'') : new Date(fechaDeEvento(eventData.date).getTime()+7200000).toISOString().replace(/-|:|\.\d+/g,'');
      const txt=encodeURIComponent(eventData.name||'Evento');
      const loc=encodeURIComponent(eventData.location||'');
      const desc=encodeURIComponent(eventData.description||'');
      document.getElementById('btn-calendar').href='/api/event/'+eventId+'/ics';
    }
    // Generate QR for event registration link
    const regUrl=window.location.origin+'/registro.html?event='+eventId;
    try{
      const qrRes=await fetch(API+'/event/'+eventId+'/qr');
      if(qrRes.ok){const blob=await qrRes.blob();document.getElementById('qr-img').src=URL.createObjectURL(blob)}
    }catch(e){}
    // Show map if coordinates exist
    if(eventData.music_url){
      document.getElementById('music-container').style.display='block';
      document.getElementById('event-music').src=eventData.music_url;
    }
    if(eventData.video_conference_url){
      document.getElementById('video-container').style.display='block';
      document.getElementById('video-link').href=safeHref(eventData.video_conference_url);
    }
    if(eventData.latitude&&eventData.longitude){
      document.getElementById('map-container').style.display='block';
      try{
        const map=L.map('event-map').setView([eventData.latitude,eventData.longitude],eventData.map_zoom||14);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'OSM'}).addTo(map);
        L.marker([eventData.latitude,eventData.longitude]).addTo(map).bindPopup(eventData.name||'Evento')
      }catch(e){}
    }
    updateCountdown();
    cdInterval=setInterval(updateCountdown,1000)
  }catch(e){
    document.getElementById('loading').classList.add('hidden');
    document.getElementById('main').innerHTML='<div class="card"><h1 data-style="color:#ef4444">Invitación no disponible</h1><p data-style="color:rgba(255,255,255,0.5)">No se pudo cargar la invitación.</p></div>';
    document.getElementById('main').style.display='block'
  }
}
load();
