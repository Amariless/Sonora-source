// Le cuenta a ListenBrainz, Last.fm y Discord lo que suena (si el usuario conectó alguno; si no, del lado de
// Rust no sale nada). Mira el estado del reproductor una vez por segundo, así vale igual para un doble clic,
// "siguiente", el paso sin silencios o el fundido.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getInterpolatedPositionSecs, store } from "./store";
import type { TrackRow } from "./invoke";
import { getDiscordStyle } from "./discord-style";

/** Cuenta como escuchada a la mitad o a los 4 minutos (la regla de Last.fm y ListenBrainz). */
export function countsAsListened(heardSecs: number, durationSecs: number): boolean {
  return durationSecs > 30 && heardSecs >= Math.min(durationSecs / 2, 240);
}

export function installScrobbler() {
  let path: string | null = null;
  let startedAt = 0; // 0 = todavía no empezó a sonar
  let heard = 0;
  let sent = false;
  let lastTick = performance.now();
  let lastPosition = 0;
  let shown = ""; // lo que Discord está mostrando ("" = nada)
  // Portadas públicas para Discord (solo si el usuario lo activó): ruta → dirección, o null si no se encontró.
  const covers = new Map<string, string | null>();
  const searching = new Set<string>();

  const listenOf = (track: TrackRow) => ({
    artist: track.artist ?? "",
    title: track.title ?? "",
    album: track.album || null,
    durationSecs: Math.round(track.duration_secs),
    listenedAt: startedAt,
  });
  const send = (command: string, args: Record<string, unknown>) =>
    void invoke(command, args).catch((err) => console.error("Sonora: no se pudo compartir:", err));

  const tick = () => {
    const { currentTrack: track, isPlaying } = store.get();
    const now = performance.now();
    const elapsed = Math.min(5, (now - lastTick) / 1000);
    lastTick = now;
    const position = track ? getInterpolatedPositionSecs() : 0;
    // Repetir una canción: es la misma ruta, pero volvió de golpe al principio desde el final.
    const restarted = !!track && lastPosition > track.duration_secs - 5 && position < 5;
    if ((track?.path ?? null) !== path || restarted) {
      path = track?.path ?? null;
      startedAt = 0;
      heard = 0;
      sent = false;
    }
    const jumped = Math.abs(position - lastPosition - (isPlaying ? elapsed : 0)) > 3;
    lastPosition = position;

    if (track && isPlaying) {
      const known = !!track.artist && !!track.title;
      if (!startedAt) {
        startedAt = Math.floor(Date.now() / 1000);
        if (known) send("scrobble_now_playing", { listen: listenOf(track) });
      } else {
        heard += elapsed;
      }
      if (!sent && known && countsAsListened(heard, track.duration_secs)) {
        sent = true;
        send("scrobble_listen", { listen: listenOf(track) });
      }
    }

    // El estilo va en la clave: si lo cambian en Configuración, Discord se actualiza al momento.
    const style = getDiscordStyle();
    if (track && isPlaying && style.showCover && !covers.has(track.path) && !searching.has(track.path)) {
      const asked = track;
      searching.add(asked.path);
      void invoke<string | null>("discord_cover", { artist: asked.artist ?? "", title: asked.title ?? "", album: asked.album || null })
        .then((url) => covers.set(asked.path, url ?? null))
        .catch(() => {}) // sin internet: se vuelve a intentar con la siguiente canción
        .finally(() => {
          searching.delete(asked.path);
          shown = "?"; // vuelve a mandar la tarjeta, ahora con la portada
        });
    }
    const show = track && isPlaying ? `${track.path}|${startedAt}|${JSON.stringify(style)}` : "";
    if (show === shown && !(show && jumped)) return;
    shown = show;
    send("discord_presence", {
      presence:
        show && track
          ? {
              title: track.title ?? "",
              artist: track.artist ?? "",
              album: track.album || null,
              durationSecs: track.duration_secs,
              positionSecs: position,
              style,
              cover: style.showCover && track ? (covers.get(track.path) ?? null) : null,
            }
          : null,
    });
  };

  window.setInterval(tick, 1000);
  // Recién conectado desde Configuración: Discord muestra la canción ya, sin esperar a la siguiente.
  void listen("sharing-changed", () => (shown = "?"));
}
