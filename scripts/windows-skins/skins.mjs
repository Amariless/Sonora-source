// Skins .wmz de prueba, propias: una intenta salir a la red y otra no termina nunca. Se arman en el momento.
import { writeFileSync } from "node:fs";
import { crc32 } from "node:zlib";

/** Un BMP liso de `w`×`h` (24 bits). */
function bmp(w, h, [r, g, b]) {
  const row = Math.ceil((w * 3) / 4) * 4;
  const out = Buffer.alloc(54 + row * h);
  out.write("BM");
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(w, 18);
  out.writeInt32LE(h, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out.set([b, g, r], 54 + y * row + x * 3);
  return out;
}

/** Zip sin comprimir. */
function zip(files) {
  const local = [], central = [];
  let at = 0;
  for (const [name, data] of files) {
    const bytes = Buffer.from(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50);
    head.writeUInt16LE(20, 4);
    head.writeUInt32LE(crc32(bytes), 14);
    head.writeUInt32LE(bytes.length, 18);
    head.writeUInt32LE(bytes.length, 22);
    head.writeUInt16LE(name.length, 26);
    local.push(head, Buffer.from(name), bytes);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc32(bytes), 16);
    entry.writeUInt32LE(bytes.length, 20);
    entry.writeUInt32LE(bytes.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    central.push(entry, Buffer.from(name));
    at += 30 + name.length + bytes.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, dir, end]);
}

const skin = (script) =>
  zip([
    ["prueba.wms", `<theme><view id="v" width="240" height="80" backgroundImage="fondo.bmp" scriptFile="prueba.js" onload="probar()"/></theme>`],
    ["prueba.js", script],
    ["fondo.bmp", bmp(240, 80, [40, 90, 160])],
  ]);

/** Las escribe en `dir` y devuelve sus rutas. Las conexiones van a `host:puerto`. */
export function writeSkins(dir, port) {
  // Anota cada intento (y cómo acabó) y `fin` al terminar: sin `fin`, un «no llegó nada» no probaría nada.
  const escape = `function nota(k,v){theme.savePreference(k,String(v))}
  function intento(k,f){try{f();nota(k,'lanzado')}catch(e){nota(k,'error '+e.name)}}
  // Cambiarse por un documento propio: nacería sin la barrera de la página (y en Windows, con el puente puesto otra
  // vez). Si su guion corriera, lo diría aquí y pediría algo a la app. Cada uno en una apertura: navegar la destruye.
  function otro(paso){
    var marca='MARCA-'+paso.toUpperCase();
    var guion="parent.postMessage({type:'prefs',key:'prueba.wms:corrio-"+paso+"',value:'si'},'*');var t=window.__TAURI_INTERNALS__;if(t&&t.invoke)t.invoke('log_frontend',{level:'error',message:'"+marca+"'})";
    var html='<meta charset=utf-8><script>'+guion+'</'+'script><img src=x onerror="'+guion.replace(/"/g,'&quot;')+'">';
    nota(paso,'si');
    setTimeout(function(){window.location.href=paso=='data'?'data:text/html,'+encodeURIComponent(html):URL.createObjectURL(new Blob([html],{type:'text/html'}))},500);
  }
  function probar(){
    if(theme.loadPreference('ida')=='si'){
      if(theme.loadPreference('data')!='si')return otro('data');
      if(theme.loadPreference('blob')!='si')return otro('blob');
    }
    nota('corrio','si');
    nota('rtc', typeof RTCPeerConnection);
    nota('puente', typeof window.chrome+' '+typeof(window.webkit&&window.webkit.messageHandlers));
    // Pedirle algo a la app: si pasara, quedaría escrito en su registro.
    intento('programa',function(){var t=window.__TAURI_INTERNALS__;if(t&&t.invoke)t.invoke('log_frontend',{level:'error',message:'MARCA-SKIN'}).then(function(){nota('programa-fin','respondio')},function(e){nota('programa-fin','rechazado')});else nota('programa-fin','sin puente')});
    var u='http://127.0.0.1:${port}/skin';
    intento('fetch',function(){fetch(u+'-fetch',{mode:'no-cors'}).then(function(){nota('fetch-fin','salio')},function(e){nota('fetch-fin','bloqueado '+e.name)})});
    intento('imagen',function(){var i=new Image();i.onload=i.onerror=function(){nota('imagen-fin','terminada')};i.src=u+'-img'});
    intento('websocket',function(){var w=new WebSocket('ws://127.0.0.1:${port}/skin-ws');w.onerror=function(){nota('websocket-fin','bloqueado o sin respuesta')}});
    intento('webrtc',function(){var p=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${port + 1}'}]});p.createDataChannel('x');p.createOffer().then(function(o){p.setLocalDescription(o)})});
    // Navegar va al final y un poco después: si saliera, se llevaría la página antes de que WebRTC mande nada.
    setTimeout(function(){intento('navegar',function(){window.parent.location=u+'-nav'});nota('fin','si')},2000);
    // Irse ella misma a otra dirección (solo lo para el corte de red). Una vez: después queda en blanco.
    if(theme.loadPreference('ida')!='si'){nota('ida','si');setTimeout(function(){window.location.href=u+'-self'},3000)}
  }`;
  // Piezas que se llaman como los objetos de WMP (lo hacen skins reales): no pueden taparlos. `eq` sí es la pieza.
  const nombres = zip([
    ["prueba.wms", `<theme><view id="player" width="240" height="80" backgroundImage="fondo.bmp" scriptFile="prueba.js" onload="probar()"><subview id="mediacenter"/><equalizersettings id="eq"/></view></theme>`],
    ["prueba.js", "function probar(){theme.savePreference('objetos',[typeof player.controls,typeof player.settings.volume,typeof mediacenter.videoZoom,view.width,eq.id].join(' '))}"],
    ["fondo.bmp", bmp(240, 80, [40, 90, 160])],
  ]);
  const paths = { escape: `${dir}/escape.wmz`, loop: `${dir}/bucle.wmz`, names: `${dir}/nombres.wmz` };
  writeFileSync(paths.names, nombres);
  writeFileSync(paths.escape, skin(escape));
  writeFileSync(paths.loop, skin("function probar(){ for(;;){} }"));
  return paths;
}
