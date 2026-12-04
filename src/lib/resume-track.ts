import { api } from "./invoke";
import { store, setKnownPosition } from "./store";
import { t } from "./i18n";
import { showNotice } from "./notice-dialog";
import { reapplyPersistedEq } from "./eq-store";

// La canción a la vista puede no estar cargada en el motor de audio: al reabrir Sonora, si cargarla falla
// (el audio todavía no está listo, el archivo se movió), la interfaz la mostraba igual y "reproducir" no
// hacía nada: la barra intentaba avanzar y volvía a 0. Acá se vuelve a cargar desde donde iba y, si no se
// puede, se dice por qué (y queda en el registro).

let loading = false;

/** Carga la canción actual en el motor, en `positionSecs`. Devuelve si quedó cargada. */
export async function loadCurrentTrack(positionSecs: number, startPaused: boolean): Promise<boolean> {
  const track = store.get().currentTrack;
  if (!track || loading) return false;
  loading = true;
  try {
    await api.playTrack(track.path, store.get().volume, startPaused);
    // Una posición al final de la canción la daría por terminada apenas cargada: se empieza de nuevo.
    const at = track.duration_secs > 0 && positionSecs > track.duration_secs - 1 ? 0 : positionSecs;
    if (at > 0.5) await api.seekTo(at);
    setKnownPosition(at);
    void reapplyPersistedEq();
    return true;
  } catch (err) {
    store.set({ isPlaying: false });
    void api.logFrontend("error", `No se pudo cargar "${track.path}": ${err}`).catch(() => {});
    throw err;
  } finally {
    loading = false;
  }
}

/** Lo mismo, a pedido del usuario: si falla, se avisa en pantalla. */
export async function resumeCurrentTrack(positionSecs: number): Promise<void> {
  const track = store.get().currentTrack;
  if (!track) return;
  try {
    if (await loadCurrentTrack(positionSecs, false)) store.set({ isPlaying: true });
  } catch (err) {
    const name = track.title ?? track.path.split(/[\\/]/).pop() ?? track.path;
    await showNotice(t("play.failed", { name, error: String(err) }), t("play.failedTitle"));
  }
}
