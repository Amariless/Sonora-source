#!/usr/bin/env bash
# Mide los tirones al arrastrar ventanas en KDE (Wayland). Solo mira: no mueve ni cambia ninguna ventana.
# Uso: bash scripts/diag-arrastre.sh, arrastrar en círculos sin parar unos 5 s cada ventana y salir con Ctrl+C.
set -u

name="sonora-diag-$$"
js="${XDG_RUNTIME_DIR:-/tmp}/$name.js"
cat >"$js" <<'EOF'
function say(text) { callDBus("org.sonora.Diag", "/diag", "org.sonora.Diag", "report", text); }

function watch(w) {
  if (!w || !w.normalWindow) return;
  let t = null;
  w.interactiveMoveResizeStarted.connect(function () {
    const g = w.frameGeometry, c = workspace.cursorPos, now = Date.now();
    t = { from: now, last: now, steps: 0, worst: 0, pauses: 0, drift: 0, sizes: 0,
          dx: g.x - c.x, dy: g.y - c.y, width: g.width, height: g.height };
  });
  w.interactiveMoveResizeStepped.connect(function () {
    if (!t) return;
    const g = w.frameGeometry, c = workspace.cursorPos, now = Date.now(), gap = now - t.last;
    t.last = now;
    t.steps++;
    t.worst = Math.max(t.worst, gap);
    if (gap > 50) t.pauses++;
    // Cuánto se separa la ventana del puntero que la lleva.
    t.drift = Math.max(t.drift, Math.abs(g.x - c.x - t.dx), Math.abs(g.y - c.y - t.dy));
    if (Math.abs(g.width - t.width) > 0.5 || Math.abs(g.height - t.height) > 0.5) t.sizes++;
  });
  w.interactiveMoveResizeFinished.connect(function () {
    if (!t) return;
    say(w.resourceClass + " (" + Math.round(w.frameGeometry.width) + "x" + Math.round(w.frameGeometry.height) + ", " +
        w.output.name + "): " + ((Date.now() - t.from) / 1000).toFixed(1) + " s, " + t.steps + " pasos, mayor pausa " +
        t.worst + " ms, pausas de más de 50 ms: " + t.pauses + ", se separó del puntero " + Math.round(t.drift) +
        " px, cambios de tamaño: " + t.sizes);
    t = null;
  });
}

for (const w of workspace.windowList()) watch(w);
workspace.windowAdded.connect(watch);
say("Listo: arrastra ventanas. Sal con Ctrl+C.");
EOF

kwin() { dbus-send --session --print-reply --dest=org.kde.KWin /Scripting "$@" >/dev/null; }

stdbuf -oL dbus-monitor --session "interface='org.sonora.Diag'" | sed -un 's/^ *string "\([^:].*\)"$/\1/p' &
monitor=$!
trap 'kwin org.kde.kwin.Scripting.unloadScript "string:$name"; rm -f "$js"; pkill -P $$ dbus-monitor; exit 0' INT TERM
sleep 0.5
kwin org.kde.kwin.Scripting.loadScript "string:$js" "string:$name" && kwin org.kde.kwin.Scripting.start || {
  echo "No pude hablar con KWin: este medidor solo sirve en KDE." >&2
  pkill -P $$ dbus-monitor
  exit 1
}
wait "$monitor"
