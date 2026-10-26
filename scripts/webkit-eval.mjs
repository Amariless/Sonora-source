// Ejecuta JavaScript dentro de la app REAL (WebKitGTK) y muestra el resultado.
// Uso (con una copia de los datos, nunca sobre la app abierta del usuario):
//   XDG_DATA_HOME=/tmp/x WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:9223 \
//     dbus-run-session -- src-tauri/target/release/sonora &
//   node scripts/webkit-eval.mjs "document.title"
// El resultado de una promesa no se espera: guardarlo en window.__r y leerlo después.
// Cliente mínimo del inspector remoto de WebKitGTK.
const ws = new WebSocket(process.env.WS || "ws://127.0.0.1:9223/socket/1/2/WebPage");
let id = 0; const pending = new Map(); let targetId = null;
function send(method, params = {}) { const i = ++id; ws.send(JSON.stringify({ id: i, method, params })); return new Promise((res) => pending.set(i, res)); }
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === "Target.targetCreated" && !m.params.targetInfo.isProvisional) targetId = m.params.targetInfo.targetId;
  if (m.method === "Target.dispatchMessageFromTarget") { const inner = JSON.parse(m.params.message); if (inner.id && pending.has(inner.id)) { pending.get(inner.id)(inner); pending.delete(inner.id); } return; }
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
await new Promise((r) => (ws.onopen = r));
await new Promise((r) => setTimeout(r, 500));
async function evalJs(expr) {
  let msgId = ++id;
  const inner = JSON.stringify({ id: msgId, method: "Runtime.evaluate", params: { expression: expr, awaitPromise: true, returnByValue: true } });
  const p = new Promise((res) => pending.set(msgId, res));
  if (targetId) { ws.send(JSON.stringify({ id: ++id, method: "Target.sendMessageToTarget", params: { targetId, message: inner } })); } else ws.send(inner);
  return p;
}
const r = await evalJs(process.argv[2]);
console.log(JSON.stringify(r.result ?? r, null, 1));
ws.close();
