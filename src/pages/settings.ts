import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../lib/invoke";
import { createDragScrubber } from "../components/drag-scrubber";
import { wireDragReorder } from "../lib/drag-reorder";
import { getMinFileSizeKb, setMinFileSizeKb } from "../lib/scan-config";
import { getTaskbarExtraButtons, setTaskbarExtraButtons } from "../lib/taskbar-buttons-config";
import { getConfirmDestructiveActions, setConfirmDestructiveActions } from "../lib/confirmations-config";
import { confirmDestructiveAction } from "../components/confirm-dialog";
import {
  getRememberSession,
  setRememberSession,
  getAutoResumePlayback,
  setAutoResumePlayback,
} from "../lib/session-store";
import { getCrossfadeOnManualSkip, setCrossfadeOnManualSkip } from "../lib/crossfade-config";
import { getRepeatButtonMode, setRepeatButtonMode } from "../lib/repeat-config";
import {
  SHORTCUT_ACTIONS,
  getShortcutKeys,
  addShortcutKey,
  removeShortcutKey,
  resetShortcut,
  findConflict,
  comboFromEvent,
  comboToDisplay,
  type ShortcutActionId,
} from "../lib/shortcuts-config";
import {
  SMTC_BUTTON_LABELS,
  getBluetoothGestures,
  setBluetoothGesture,
  resetBluetoothGesture,
  type SmtcButtonId,
} from "../lib/bluetooth-gestures-config";
import {
  TITLEBAR_EXTRA_LABELS,
  getTitlebarConfig,
  saveTitlebarConfig,
  DEFAULT_TITLEBAR_CONFIG,
  type TitlebarExtraId,
} from "../lib/titlebar-config";
import { getBitPerfectEnabled, setBitPerfectEnabled } from "../lib/bit-perfect-config";
import { getReactiveVizSettings, saveReactiveVizSettings, DEFAULT_REACTIVE_VIZ_SETTINGS } from "../lib/reactive-viz-config";
import { getWaveformVizSettings, saveWaveformVizSettings, DEFAULT_WAVEFORM_VIZ_SETTINGS } from "../lib/waveform-viz-config";
import { getLineVizSettings, saveLineVizSettings, DEFAULT_LINE_VIZ_SETTINGS } from "../lib/line-viz-config";
import { getSmartShuffleSettings, saveSmartShuffleSettings, DEFAULT_SMART_SHUFFLE_SETTINGS } from "../lib/smart-shuffle-config";
import { store, setShuffleStyle, getLyricsSyncOffsetMs, setLyricsSyncOffsetMs } from "../lib/store";
import { icon } from "../lib/icons";
import { loadLyricsForTrack } from "../lib/lyrics-loader";
import { onAutoSyncProgress, syncedLyricsToLrc, isAutoSyncDone, markAutoSyncDone, AUTO_SYNC_STAGE_LABELS, type AutoSyncProgress } from "../lib/auto-sync";
import {
  addPlaylist,
  getVisiblePlaylists,
  setPlaylistColor,
  setPlaylistIcon,
  setPlaylistSibling,
  resetPlaylistCustomization,
  mergeDuplicatePlaylists,
  getPlaylistPreferredSource,
  savePlaylistPreferredSource,
  PLAYLIST_ICON_OPTIONS,
  type PlaylistIconName,
} from "../lib/playlists-store";
import {
  getCinemaSettings,
  saveCinemaSettings,
  DEFAULT_CINEMA_SETTINGS,
  type CinemaTransportExtraId,
} from "../lib/cinema-config";
import {
  AVAILABLE_BROWSE_FIELDS,
  getBrowseCategories,
  saveBrowseCategories,
  getBrowseFieldDef,
} from "../lib/browse-categories-config";
import { AVAILABLE_SMART_NAV, getSmartNavItems, saveSmartNavItems, getSmartNavDef } from "../lib/smart-nav-config";
import {
  type SmartRule,
  type SmartRuleGroup,
  type SmartSortField,
  type SmartPlaylistDef,
  RULE_LABELS,
  defaultRuleFor,
  getSmartPlaylistDefs,
  saveSmartPlaylistDef,
  deleteSmartPlaylistDef,
  refreshSmartPlaylistFile,
  createSmartPlaylist,
} from "../lib/smart-playlist-store";
import { renderUnwrappedPage } from "./unwrapped";
import { getOutputDevice, setOutputDevice } from "../lib/output-device-config";
import {
  getSidePanelFieldOrder,
  saveSidePanelFieldOrder,
  ALL_SIDE_PANEL_FIELDS,
  SIDE_PANEL_FIELD_LABELS,
  DEFAULT_SIDE_PANEL_FIELD_ORDER,
} from "../lib/side-panel-config";
import {
  getMiniPlayerConfig,
  saveMiniPlayerConfig,
  DEFAULT_MINI_PLAYER_CONFIG,
  type MiniPlayerConfig,
} from "../lib/mini-player-config";
import {
  BUTTON_LABELS,
  DEFAULT_BUTTON_ORDER,
  DEFAULT_VISIBILITY,
  getButtonOrder,
  getButtonVisibility,
  saveButtonVisibility,
  ALWAYS_VISIBLE_BUTTONS,
  getExtraInfoFields,
  DEFAULT_EXTRA_INFO,
  saveButtonOrder,
  saveExtraInfoFields,
  getShowSeekDial,
  saveShowSeekDial,
  getSeekBarStyle,
  saveSeekBarStyle,
  type ExtraInfoFields,
  type TransportButtonId,
  type SeekBarStyle,
} from "../lib/player-bar-config";
import {
  FONT_OPTIONS,
  applyAppearanceOverrides,
  getAppearanceVar,
  getFontBody,
  isFontLocked,
  setAppearanceVar,
  setFontBody,
  getCustomFonts,
  addCustomFont,
  removeCustomFont,
  getBoldFontEnabled,
  setBoldFontEnabled,
  getThinScrollbarsEnabled,
  setThinScrollbarsEnabled,
} from "../lib/appearance-store";


function getStoredRoots(): string[] {
  try {
    return JSON.parse(localStorage.getItem("sonora:libraryRoots") ?? "[]");
  } catch {
    return [];
  }
}
function storeRoots(roots: string[]) {
  localStorage.setItem("sonora:libraryRoots", JSON.stringify(roots));
}

// Punto 2 (ronda H, continuación): las descripciones de un toggle antes
// explicaban SIEMPRE las dos ramas ("Activado: ... Desactivado: ...") sin
// importar en qué estado estuviera — más para leer que la mitad no aplica
// ahora mismo. Esto muestra solo la mitad relevante al estado actual, y se
// actualiza sola al tocar el switch.
// Punto 132 (reporte del usuario): un botón "Restablecer pestaña" al fondo
// de cada una (no junto a las solapas) — ver el bloque `reset-tab-footer`
// al final del template de renderSettingsPage, uno por grupo, mostrado u
// ocultado por el mismo mecanismo genérico que ya alterna el resto de los
// paneles con `data-tab-group`.
const TAB_GROUPS = ["library", "playlists", "playback", "sound", "appearance", "cinema", "shortcuts", "qol"];

function wireStateDescription(checkbox: HTMLInputElement, descEl: HTMLElement, onText: string, offText: string) {
  const sync = () => (descEl.textContent = checkbox.checked ? onText : offText);
  sync();
  checkbox.addEventListener("change", sync);
}

// Punto 138 (reporte del usuario, "rediseño de Configuración"): para un
// título con una explicación demasiado larga para vivir siempre visible
// debajo — un (i) al lado que muestra el texto completo en una burbuja al
// pasar el mouse o enfocarlo. `tabindex="0"` para que también funcione con
// teclado (`:focus-visible` en el CSS), no solo con mouse.
function infoTooltip(html: string): string {
  return `<span class="info-tooltip" tabindex="0">${icon("info", 13)}<span class="info-tooltip__bubble">${html}</span></span>`;
}

export function renderSettingsPage(container: HTMLElement) {
  container.innerHTML = `
    <h1>Configuración</h1>
    <div class="tabs">
      <button class="tab is-active" data-tab="library">Biblioteca</button>
      <button class="tab" data-tab="playlists">Playlists</button>
      <button class="tab" data-tab="playback">Reproducción</button>
      <button class="tab" data-tab="sound">Sonido</button>
      <button class="tab" data-tab="appearance">Apariencia</button>
      <button class="tab" data-tab="cinema">Modo cine</button>
      <button class="tab" data-tab="shortcuts">Atajos</button>
      <button class="tab" data-tab="qol">Extras</button>
    </div>

    <div id="tab-library" class="tab-panel" data-tab-group="library">
      <div class="panel" style="margin-bottom:16px;">
        <h2>Carpetas de música</h2>
        <div id="roots-list" style="display:flex; flex-direction:column; gap:6px; margin-bottom:14px;"></div>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <button id="btn-add-folder" class="btn-secondary">${icon("folderPlus", 15)} Agregar carpeta</button>
          <button id="btn-rescan" class="btn-secondary" title="Relee la metadata de todo lo que cambió, incluso si algún editor de tags no actualizó la fecha de modificación del archivo.">${icon("refreshCw", 15)} Reescanear</button>
        </div>
        <div id="scan-status" class="mono" style="color:var(--color-text-secondary); font-size:12px; margin-top:10px; min-height:16px;"></div>
        <div style="display:flex; align-items:center; gap:10px; margin-top:14px; padding-top:14px; border-top:1px solid var(--color-border);">
          <span style="font-size:12.5px;">Ignorar archivos menores a</span>
          <input type="number" id="min-file-size-kb" min="0" step="10"
            style="width:80px; padding:6px 8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
          <span style="font-size:12.5px; color:var(--color-text-secondary);">KB (0 = sin filtro)</span>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>"Ver por" (barra lateral)</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Qué categorías aparecen en la barra lateral para navegar la biblioteca, y en qué orden.
        </div>
        <div id="browse-categories-list" style="display:flex; flex-direction:column; gap:6px; margin-bottom:12px;"></div>
        <div style="display:flex; align-items:center; gap:10px;">
          <select id="browse-categories-add" style="flex:1; padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);"></select>
          <button id="browse-categories-add-btn" class="btn-secondary" title="Agregar">${icon("plus", 15)} Agregar</button>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Comportamiento al iniciar</h2>
        <div class="settings-desc" style="margin-bottom:6px;">
          Qué se muestra al abrir la app.
        </div>
        <select id="startup-view" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary); margin-bottom:14px;">
          <option value="library">Biblioteca completa</option>
        </select>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0; border-top:1px solid var(--color-border);">
          <div>
            <span style="font-size:12.5px;">Recordar canción y cola entre sesiones</span>
            <div id="remember-session-desc" style="color:var(--color-text-secondary); font-size:12px; margin-top:2px;"></div>
          </div>
          <label class="switch"><input type="checkbox" id="remember-session-toggle" /><span></span></label>
        </div>
        <div id="auto-resume-wrap" style="display:none; align-items:center; justify-content:space-between; padding:8px 0;">
          <div>
            <span style="font-size:12.5px;">Reanudar reproducción sola al abrir</span>
            <div id="auto-resume-desc" style="color:var(--color-text-secondary); font-size:12px; margin-top:2px;"></div>
          </div>
          <label class="switch"><input type="checkbox" id="auto-resume-toggle" /><span></span></label>
        </div>
      </div>
      <div class="panel">
        <h2>Revisar cambios en la carpeta de música</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Además de "Reescanear" manual, la app puede fijarse sola si agregaste o quitaste archivos.
        </div>
        <div style="display:flex; align-items:center; gap:10px;">
          <select id="rescan-mode" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);">
            <option value="startup">Solo al iniciar la app</option>
            <option value="interval">Cada cierto tiempo</option>
          </select>
          <span id="rescan-interval-wrap" style="display:flex; align-items:center; gap:10px;">
            <input type="number" id="rescan-interval" min="10" step="10" value="120" style="width:80px; padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
            <span class="settings-desc">segundos</span>
          </span>
        </div>
      </div>

      <div class="panel">
        <h2>Sincronizar letras automáticamente</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Reconoce la voz de cada canción y alinea su letra sola (necesita que la canción ya tenga letra encontrada, local o de internet — a las que no tengan ninguna se las salta). Puede tardar bastante en una biblioteca grande, sobre todo la primera vez (descarga el motor de reconocimiento, ~1.5 GB, una sola vez).
        </div>
        <label style="display:flex; align-items:center; gap:8px; margin-bottom:12px; font-size:12.5px;">
          <input type="checkbox" id="auto-sync-batch-pending-only" checked />
          Solo las canciones a las que no se les hizo esto todavía
        </label>
        <div style="display:flex; gap:10px; align-items:center;">
          <button id="auto-sync-batch-start" class="btn-secondary">${icon("sparkles", 15)} Sincronizar todas</button>
          <button id="auto-sync-batch-stop" class="btn-secondary" style="display:none;">${icon("x", 15)} Detener</button>
        </div>
        <div id="auto-sync-batch-status" class="mono" style="color:var(--color-text-secondary); font-size:12px; margin-top:10px; min-height:32px; line-height:1.6;">
          <div id="auto-sync-batch-main"></div>
          <div class="auto-sync-progress__bar-track" id="auto-sync-batch-bar-track" style="display:none;">
            <div class="auto-sync-progress__bar-fill" id="auto-sync-batch-bar-fill"></div>
          </div>
          <div id="auto-sync-batch-stage" style="opacity:0.75;"></div>
        </div>
      </div>

    </div>

    <div id="tab-playlists" class="tab-panel" data-tab-group="playlists" style="display:none;">
      <div class="panel" style="margin-bottom:16px;">
        <h2>Auto-playlists (barra lateral)</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Cuáles de las playlists calculadas automáticamente aparecen en la barra lateral, y en qué orden.
          Tildá las que querés ver y arrastrá para ordenarlas.
        </div>
        <div id="smart-nav-list" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Carpetas de playlists</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Sonora guarda cada playlist en dos formatos a la vez, una .mbp local y una .m3u8 externa,
          y sincroniza cualquier cambio en ambas. Si ya había playlists con el mismo nombre en las dos
          carpetas, se emparejan solas.
        </div>
        <div style="display:flex; flex-direction:column; gap:10px;">
          <div>
            <div style="font-size:12.5px; margin-bottom:4px;">Carpeta de la biblioteca (.mbp)</div>
            <div style="display:flex; align-items:center; gap:8px;">
              <button id="btn-scan-playlist-local" class="btn-secondary">${icon("folderOpen", 15)} Elegir carpeta</button>
              <span id="playlist-folder-local-path" style="font-size:11.5px; color:var(--color-text-secondary);"></span>
            </div>
          </div>
          <div>
            <div style="font-size:12.5px; margin-bottom:4px;">Carpeta externa (.m3u8)</div>
            <div style="display:flex; align-items:center; gap:8px;">
              <button id="btn-scan-playlist-external" class="btn-secondary">${icon("folderOpen", 15)} Elegir carpeta</button>
              <span id="playlist-folder-external-path" style="font-size:11.5px; color:var(--color-text-secondary);"></span>
            </div>
          </div>
          <div>
            <div style="font-size:12.5px; margin-bottom:4px;">Cuando una playlist tiene par en ambas, leer de</div>
            <select id="playlist-preferred-source" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);">
              <option value="local">La de la biblioteca (.mbp)</option>
              <option value="external">La externa (.m3u8)</option>
            </select>
          </div>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Playlists agregadas</h2>
        <div id="playlists-manage-list" style="display:flex; flex-direction:column; gap:8px; margin-bottom:14px;"></div>
        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
          <button id="btn-new-playlist" class="btn-secondary">${icon("plus", 15)} Crear playlist nueva</button>
          <button id="btn-add-playlist-file" class="btn-secondary">${icon("folderOpen", 15)} Agregar archivo puntual</button>
          <button id="btn-merge-duplicate-playlists" class="btn-secondary" title="Fusiona playlists que hayan quedado duplicadas de antes (mismo nombre o misma ruta)">
            ${icon("refreshCw", 15)} Buscar y fusionar duplicados
          </button>
        </div>
        <div id="merge-duplicates-result" style="font-size:11.5px; color:var(--color-text-secondary); margin-top:8px;"></div>
      </div>
      <div class="panel">
        <h2>Playlists inteligentes</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Playlists de verdad (con su propio archivo) armadas con reglas en vez de a mano. Se recalculan solas
          al reescanear la biblioteca.
        </div>
        <div id="smart-playlists-list" style="display:flex; flex-direction:column; gap:8px; margin-bottom:14px;"></div>
        <button id="btn-new-smart-playlist" class="btn-secondary">${icon("plus", 15)} Crear playlist inteligente</button>
      </div>
    </div>

    <div class="settings-group-label tab-panel" data-tab-group="appearance" style="display:none;">Temas</div>
    <div id="tab-themes" class="tab-panel" data-tab-group="appearance" style="display:none;"></div>

    <div id="tab-lyrics" class="tab-panel" data-tab-group="playback" style="display:none;">
      <div class="settings-group-label">Letras</div>
      <div class="panel" style="display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Scroll automático de la letra</div>
          <div class="settings-desc" style="margin-top:4px;">
            Si la canción tiene letra sincronizada, se resalta línea por línea. Si no hay sincronía
            disponible, cae a un scroll estimado por porcentaje de la canción.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="lyrics-autoscroll" checked /><span></span></label>
      </div>
      <div class="panel" style="margin-top:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Sincronía de la letra</div>
          <div class="settings-desc" style="margin-top:4px;">
            Si la letra se ve sistemáticamente adelantada o atrasada respecto al audio, corregilo acá
            (el desfase depende del dispositivo de salida, no hay forma de calcularlo solo).
          </div>
        </div>
        <div id="lyrics-sync-offset-slot"></div>
      </div>
    </div>

    <div id="tab-cinema" class="tab-panel" data-tab-group="cinema" style="display:none;">
      <div class="panel" style="margin-bottom:16px;">
        <h2>Ocultar controles</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Los controles del modo cine se ocultan solos tras un tiempo sin actividad. 0 = nunca ocultar.
        </div>
        <div style="display:flex; align-items:center; gap:10px; margin-bottom:14px;">
          <input type="number" id="cinema-autohide-secs" min="0" max="60" step="1" style="width:70px; padding:6px 8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
          <span style="font-size:12.5px; color:var(--color-text-secondary);">segundos</span>
        </div>
        <div id="cinema-wake-mode-wrap" style="display:none;">
          <div style="font-size:12.5px; margin-bottom:6px;">Vuelven a aparecer con</div>
          <select id="cinema-wake-mode" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary); width:100%; max-width:280px;">
            <option value="move">Mover el mouse</option>
            <option value="click">Hacer clic</option>
          </select>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <h2 style="margin-bottom:4px;">Evitar protector de pantalla</h2>
          <div class="settings-desc">
            Mientras el modo cine está abierto, evita que Windows apague la pantalla o dispare el
            protector de pantalla — igual que un reproductor de video en pantalla completa.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="cinema-prevent-screensaver" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <h2 style="margin-bottom:4px;">Portada como vinilo</h2>
          <div class="settings-desc">
            En "Ahora suena" (modo cine sin visualizador), la portada grande se muestra redonda y
            gira despacio mientras la canción suena — se detiene al pausar.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="cinema-vinyl-cover" /><span></span></label>
      </div>
      <div class="panel" id="cinema-opacity-panel" style="margin-bottom:16px; display:none;">
        <h2>Comportamiento frente al auto-ocultado</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Además de esconderse del todo, los controles pueden quedar siempre semi-transparentes o
          siempre opacos, ignorando el auto-ocultado.
        </div>
        <select id="cinema-opacity-mode" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary); width:100%; max-width:280px;">
          <option value="hideWithControls">Ocultar del todo (default)</option>
          <option value="semiAlways">Siempre semi-transparentes</option>
          <option value="opaqueAlways">Siempre opacos</option>
        </select>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Desvanecido de la letra</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          A cuántas líneas de distancia de la que se está cantando, el resto de la letra desaparece
          del todo. 0 = nunca desaparece (todas quedan tenues pero visibles).
        </div>
        <div style="display:flex; align-items:center; gap:10px;">
          <input type="number" id="cinema-lyrics-fade-lines" min="0" max="10" step="1" style="width:70px; padding:6px 8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
          <span style="font-size:12.5px; color:var(--color-text-secondary);">líneas</span>
        </div>
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12.5px; margin-top:14px;">
          <input type="checkbox" id="cinema-lyrics-blur-enabled" />
          <span>Difuminar cuanto más lejos de la línea activa (no solo apagar el color)</span>
        </label>
        <div id="cinema-lyrics-blur-wrap" style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-top:10px;">
          <span style="font-size:12.5px; color:var(--color-text-secondary);">Desenfoque máximo</span>
          <div id="cinema-lyrics-blur-slot"></div>
        </div>
      </div>
      <div class="panel">
        <h2>Botones extra en el transporte</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Aparte de anterior/pausa/siguiente, qué más mostrar y de qué lado agruparlo.
        </div>
        <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:14px;">
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12.5px;">
            <input type="checkbox" id="cinema-extra-shuffle" />
            <span>Aleatorio</span>
          </label>
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12.5px;">
            <input type="checkbox" id="cinema-extra-repeat" />
            <span>Repetir</span>
          </label>
        </div>
        <div style="font-size:12.5px; margin-bottom:6px;">Lado del transporte</div>
        <select id="cinema-transport-side" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary); width:100%; max-width:280px;">
          <option value="left">Izquierda</option>
          <option value="center">Centro</option>
          <option value="right">Derecha</option>
        </select>
      </div>
    </div>

    <div id="tab-audio" class="tab-panel" data-tab-group="sound" style="display:none;">
      <div class="settings-group-label">Audio</div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between; gap:16px;">
        <h2 style="margin-bottom:0; display:flex; align-items:center;">Salida bit-perfecta (experimental)${infoTooltip(
          `Le pide el dispositivo de salida en EXCLUSIVA, con el formato exacto del archivo — sin
          pasar por el mezclador de Windows. Mientras suena así: el ecualizador y la normalización
          de volumen quedan sin efecto (no son "bit-perfectos"), el volumen lo maneja el
          dispositivo/hardware, no Sonora, y ninguna otra app puede sonar a la vez. Solo aplica a
          FLAC/WAV/ALAC/AIFF de 16 o 24 bit — para MP3/AAC y demás no cambia nada. Si el dispositivo
          no soporta el formato exacto de una canción puntual, esa canción suena igual, solo que sin
          bit-perfecto (no se corta la reproducción). El crossfade tampoco es bit-perfecto por
          naturaleza (mezcla dos canciones a la vez).`
        )}</h2>
        <label class="switch"><input type="checkbox" id="bit-perfect-toggle" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Dispositivo de salida</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Por defecto, Sonora sigue el dispositivo predeterminado del sistema. También se puede fijar uno a mano.
        </div>
        <select id="output-device-select" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary); width:100%; max-width:340px; margin-bottom:14px;">
          <option value="">Predeterminado del sistema</option>
        </select>
        <div style="font-size:12.5px; margin-bottom:6px;">Al conectar un dispositivo nuevo (auriculares, Bluetooth, etc.)</div>
        <select id="on-device-connect" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary); width:100%; max-width:340px; margin-bottom:14px;">
          <option value="follow">Seguir reproduciendo ahí</option>
          <option value="ignore">No hacer nada</option>
        </select>
        <div style="font-size:12.5px; margin-bottom:6px;">Al desconectarse el dispositivo que estaba sonando</div>
        <select id="on-device-disconnect" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary); width:100%; max-width:340px;">
          <option value="follow">Seguir en el dispositivo de respaldo</option>
          <option value="pause">Pausar</option>
          <option value="ignore">No hacer nada</option>
        </select>
        <div id="on-device-change-hint" style="font-size:11.5px; color:var(--color-text-secondary); margin-top:6px; display:none;">
          No aplica mientras haya un dispositivo de salida fijado a mano arriba.
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Normalización de volumen</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Evita el salto de volumen entre canciones muy comprimidas y muy dinámicas.
        </div>
        <label class="switch"><input type="checkbox" id="volume-normalization" /><span></span></label>
        <div id="volume-normalization-gain-wrap" style="display:none; margin-top:14px;">
          <div class="settings-desc" style="margin-bottom:8px;">
            Ganancia extra (además de la normalización automática) — subir o bajar todo en general.
          </div>
          <div id="volume-normalization-gain-slot"></div>
        </div>
      </div>
      <div class="panel">
        <h2>Crossfade entre canciones</h2>
        <div class="settings-desc" style="margin-bottom:10px;">0 = desactivado</div>
        <div id="crossfade-scrubber-slot" style="margin-bottom:14px;"></div>
        <div id="crossfade-manual-wrap" style="display:none; align-items:center; justify-content:space-between; padding:8px 0; border-top:1px solid var(--color-border);">
          <div>
            <span style="font-size:12.5px;">Aplicar también al saltar a mano</span>
            <div id="crossfade-manual-desc" style="color:var(--color-text-secondary); font-size:12px; margin-top:2px;"></div>
          </div>
          <label class="switch"><input type="checkbox" id="crossfade-on-manual-skip" /><span></span></label>
        </div>
      </div>
    </div>

    <div id="tab-visual" class="tab-panel" data-tab-group="appearance" style="display:none;">
      <div class="settings-group-label">Fuente y ajustes finos</div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Fuente</h2>
        <div id="font-lock-notice" style="display:none; color:var(--color-accent); font-size:12px; margin-bottom:10px;"></div>
        <div>
          <!-- Punto 10 (ronda D): cada <option> lleva su propia fuente aplicada
               (font-family inline) — el desplegable ya ES la vista previa,
               sin necesidad de elegir una para recién ahí ver cómo se ve. -->
          <select id="font-select" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary); width:100%; max-width:320px; font-size:14px;"></select>
          <button id="btn-add-custom-font" class="btn-secondary" style="margin-top:10px; display:flex;">
            ${icon("plus", 14)} Agregar fuente personalizada
          </button>
          <div id="custom-fonts-list" style="display:flex; flex-direction:column; gap:4px; margin-top:10px;"></div>
        </div>
      </div>
      <div class="panel">
        <h2>Ajustes finos</h2>
        <div class="settings-desc" style="margin-bottom:12px;">
          Anulan lo que define el tema activo. Arrastrá para cambiar el valor, o hacé clic para escribirlo.
        </div>
        <div id="fine-tune-rows" style="display:flex; flex-direction:column; gap:2px;"></div>
      </div>
      <div class="panel" style="margin-top:16px;">
        <h2>Texto y accesibilidad</h2>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0;">
          <span style="font-size:12.5px;">Fuente en negrita</span>
          <label class="switch"><input type="checkbox" id="bold-font-toggle" /><span></span></label>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0;">
          <span style="font-size:12.5px;">Scrollbars finas</span>
          <label class="switch"><input type="checkbox" id="thin-scrollbars-toggle" /><span></span></label>
        </div>
      </div>
      <div class="panel" style="margin-top:16px;">
        <h2>Botones extra en la barra de título</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Minimizar, maximizar y cerrar siempre están. Estos son opcionales.
        </div>
        <div id="titlebar-extras-list" style="display:flex; flex-direction:column; gap:8px;"></div>
      </div>
    </div>

    <div id="tab-player" class="tab-panel" data-tab-group="playback" style="display:none;">
      <div class="settings-group-label">Reproductor</div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Modo de aleatorio</h2>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0;">
          <div>
            <span style="font-size:12.5px;">No reorganizar la cola</span>
            <div id="shuffle-no-reorder-desc" style="color:var(--color-text-secondary); font-size:12px; margin-top:2px;"></div>
          </div>
          <label class="switch"><input type="checkbox" id="shuffle-no-reorder-toggle" /><span></span></label>
        </div>
      </div>
      <div class="panel" id="smart-shuffle-panel" style="margin-bottom:16px; display:none;">
        <div style="display:flex; align-items:center; justify-content:space-between; padding-bottom:8px;">
          <div>
            <h2 style="margin-bottom:4px;">Aleatorio inteligente</h2>
            <div style="color:var(--color-text-secondary); font-size:12px;">
              Pesa qué canción sale antes en vez de un azar parejo.
            </div>
          </div>
          <label class="switch"><input type="checkbox" id="smart-shuffle-enabled" /><span></span></label>
        </div>
        <div id="smart-shuffle-config-wrap" style="display:none; padding-top:8px; border-top:1px solid var(--color-border);">
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-bottom:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);">Intensidad</span>
            <div id="smart-shuffle-intensity-slot"></div>
          </div>
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12.5px; padding:4px 0;">
            <input type="checkbox" id="smart-shuffle-less-played" />
            <span>Priorizar canciones menos escuchadas</span>
          </label>
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12.5px; padding:4px 0;">
            <input type="checkbox" id="smart-shuffle-higher-rated" />
            <span>Priorizar canciones mejor calificadas</span>
          </label>
          <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12.5px; padding:4px 0;">
            <input type="checkbox" id="smart-shuffle-avoid-artist" />
            <span>Evitar el mismo artista dos veces seguidas</span>
          </label>
          <div style="margin-top:10px;">
            <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px;">
              <span style="font-size:12.5px;">Sin efecto en colas de más de</span>
              <div id="smart-shuffle-threshold-slot"></div>
            </div>
            <div class="settings-desc" style="font-size:11px; margin-top:4px;">Colas muy grandes usan el azar de siempre, sin pesar.</div>
          </div>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <h2 style="margin-bottom:4px;">Modo de repetir (botón)</h2>
          <div id="repeat-button-mode-desc" class="settings-desc"></div>
          <div style="color:var(--color-text-secondary); font-size:11px; margin-top:4px;">
            Aplica acá y en la vista previa de la barra de tareas. El atajo de teclado configurable
            sigue alternando los tres modos como siempre, sin importar esto.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="repeat-button-mode" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Orden de los botones de transporte</h2>
        <div id="button-order-list" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Vista previa en la barra de tareas (Windows)</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Anterior/pausa/siguiente siempre aparecen ahí. Además, se pueden mostrar estos dos.
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:6px 0;">
          <span style="font-size:12.5px;">Aleatorio</span>
          <label class="switch"><input type="checkbox" id="taskbar-btn-shuffle" /><span></span></label>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:6px 0;">
          <span style="font-size:12.5px;">Repetir</span>
          <label class="switch"><input type="checkbox" id="taskbar-btn-repeat" /><span></span></label>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Círculo para mover la canción</div>
          <div class="settings-desc" style="margin-top:4px;">
            Dial circular junto a la barra de progreso para arrastrar y cambiar la posición.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="show-seek-dial" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Estilo de la barra de progreso</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Cómo se ve mientras avanza la canción.
        </div>
        <select id="seek-bar-style-select" style="padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary); width:100%; max-width:300px;">
          <option value="line">Línea clásica</option>
          <option value="waveform">Onda de la canción</option>
          <option value="reactive">Mini-visualizador reactivo</option>
        </select>
        <div id="reactive-viz-config-wrap" style="margin-top:14px; padding-top:14px; border-top:1px solid var(--color-border); display:none;">
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-bottom:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);" title="La cantidad de barras se calcula sola según el ancho disponible, así se ve igual sin importar el tamaño de la ventana.">Ancho de las barras</span>
            <div id="reactive-viz-bars-slot"></div>
          </div>
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-bottom:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);">Sensibilidad</span>
            <div id="reactive-viz-sensitivity-slot"></div>
          </div>
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);">Velocidad de caída</span>
            <div id="reactive-viz-decay-slot"></div>
          </div>
        </div>
        <div id="waveform-viz-config-wrap" style="margin-top:14px; padding-top:14px; border-top:1px solid var(--color-border); display:none;">
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-bottom:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);" title="La cantidad de barras se calcula sola según el ancho disponible, así se ve igual sin importar el tamaño de la ventana.">Ancho de las barras</span>
            <div id="waveform-viz-bars-slot"></div>
          </div>
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-bottom:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);">Amplitud</span>
            <div id="waveform-viz-amplitude-slot"></div>
          </div>
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);">Espacio entre barras</span>
            <div id="waveform-viz-gap-slot"></div>
          </div>
        </div>
        <div id="line-viz-config-wrap" style="margin-top:14px; padding-top:14px; border-top:1px solid var(--color-border); display:none;">
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-bottom:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);">Tamaño de la manija (0 = oculta)</span>
            <div id="line-viz-handle-slot"></div>
          </div>
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-bottom:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);">Resplandor</span>
            <div id="line-viz-glow-slot"></div>
          </div>
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);">Redondez de las puntas</span>
            <div id="line-viz-radius-slot"></div>
          </div>
        </div>
      </div>
      <div class="panel">
        <h2>Info extra junto a la portada</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Además de título y artista, qué más mostrar debajo (año, álbum, género, calidad).
        </div>
        <div id="extra-info-list" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>
      <div class="panel" style="margin-top:16px;">
        <h2>Info en el panel lateral</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Qué mostrar arriba del panel lateral nuevo (además de título y artista), y en qué orden —
          tildá y arrastrá para ordenar.
        </div>
        <div id="side-panel-info-list" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>
      <div class="panel" style="margin-top:16px;">
        <h2>Mini-reproductor</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Qué mostrar al minimizar a mini-reproductor (punto 10). La ventana se agranda un poco sola
          si elegís mostrar algo, para que no se corte.
        </div>
        <div id="mini-player-info-list" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>
    </div>

    <div id="tab-shortcuts" class="tab-panel" data-tab-group="shortcuts" style="display:none;">
      <div class="settings-group-label">Atajos de teclado</div>
      <div class="panel">
        <div class="settings-desc" style="margin-bottom:12px;">
          Una misma acción puede tener varias teclas asignadas a la vez. No se disparan mientras
          estás escribiendo en un campo de texto.
        </div>
        <div id="shortcuts-list"></div>
      </div>
      <div class="settings-group-label" style="margin-top:20px;">Reasignar gestos de audífonos</div>
      <div class="panel">
        <div class="settings-desc" style="margin-bottom:12px;">
          Windows no le pasa a Sonora el gesto en sí (toque, doble toque, mantener presionado, ni de
          qué lado) — cada auricular ya lo traduce a uno de estos 6 comandos antes de que llegue.
          Acá se elige qué hace cada comando en Sonora.
        </div>
        <div id="bluetooth-gestures-list" style="display:flex; flex-direction:column; gap:10px;"></div>
      </div>
    </div>

    <div id="tab-qol" class="tab-panel" data-tab-group="qol" style="display:none;">
      <div class="panel" style="margin-bottom:16px;">
        <div style="display:flex; align-items:center; justify-content:space-between;">
          <div>
            <div style="font-weight:600;">Ícono de la app</div>
            <div class="settings-desc" style="margin-top:4px; max-width:420px;">
              Se aplica al momento en esta ventana. El ícono del .exe (el que se ve en el explorador o
              anclado a la barra de tareas) recién cambia después de compilar de nuevo — un clic alcanza.
            </div>
            <div id="change-icon-status" style="color:var(--color-accent); font-size:12px; margin-top:6px;"></div>
          </div>
          <button id="btn-change-icon" class="btn-secondary">${icon("image", 15)} Elegir imagen</button>
        </div>
        <button id="btn-apply-icon-now" class="btn-secondary" style="margin-top:12px; display:none;">
          ${icon("upload", 15)} Aplicar al programa instalado ahora
        </button>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Al minimizar, convertir en mini-reproductor</div>
          <div class="settings-desc" style="margin-top:4px;">
            Ventana compacta flotante con transporte básico en vez de minimizar a la barra de tareas.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="minimize-to-mini" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Confirmar antes de eliminar</div>
          <div class="settings-desc" style="margin-top:4px; max-width:420px;">
            Pedir confirmación al eliminar una playlist inteligente, un tema importado o una plantilla
            de colores guardada. No afecta a "eliminar archivo del disco", que siempre confirma.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="confirm-destructive-actions" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Actualizar desde el build de desarrollo</h2>
        <div id="dev-update-status" class="settings-desc" style="margin-bottom:12px;">
          Sin revisar todavía.
        </div>
        <div style="display:flex; gap:8px;">
          <button id="dev-update-check-btn" class="btn-secondary">${icon("refreshCw", 15)} Buscar cambios</button>
          <button id="dev-update-run-btn" class="btn-secondary" style="display:none;">${icon("upload", 15)} Actualizar ahora</button>
        </div>
      </div>
      <div class="panel">
        <div style="display:flex; align-items:center; justify-content:space-between;">
          <div>
            <div style="font-weight:600;">Prevención de burn-in</div>
            <div class="settings-desc" style="margin-top:4px; max-width:420px;">
              Después de 5 minutos sin actividad, la interfaz se desplaza unos píxeles muy despacio para no
              dejar la pantalla quemada.
            </div>
          </div>
          <label class="switch"><input type="checkbox" id="burn-in-prevention" /><span></span></label>
        </div>
      </div>
      <div class="panel">
        <h2>Sonora Unwrapped</h2>
        <div class="settings-desc" style="margin-top:4px; margin-bottom:12px; max-width:420px;">
          Un resumen de tus hábitos de escucha: canciones y artistas más reproducidos, tiempo total y más.
        </div>
        <button class="btn-secondary" id="btn-open-unwrapped">${icon("sparkles", 15)} Ver mi Unwrapped</button>
        <div id="unwrapped-embed" style="margin-top:24px; padding-top:20px; border-top:1px solid var(--color-border); display:none;"></div>
      </div>
    </div>

    ${TAB_GROUPS.map(
      (group) => `
    <div class="tab-panel reset-tab-footer" data-tab-group="${group}" style="${group === "library" ? "" : "display:none;"} margin-top:20px; text-align:right;">
      <button class="btn-secondary reset-tab-btn" data-group="${group}" title="Restablecer esta pestaña a sus valores por defecto">${icon("rotateCcw", 11)} Restablecer pestaña</button>
    </div>`
    ).join("")}
  `;

  const tabs = container.querySelectorAll<HTMLButtonElement>(".tab");
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      tabs.forEach((t) => t.classList.remove("is-active"));
      tab.classList.add("is-active");
      container.querySelectorAll<HTMLDivElement>(".tab-panel").forEach((p) => (p.style.display = "none"));
      container.querySelectorAll<HTMLDivElement>(`[data-tab-group="${tab.dataset.tab}"]`).forEach((p) => {
        p.style.display = "";
        p.classList.remove("view-enter");
        void p.offsetWidth;
        p.classList.add("view-enter");
      });
    });
  });

  // Punto 132 (reporte del usuario): "restablecer esta pestaña" — cada
  // control de esta página, al armarse más abajo, registra acá cómo
  // volver a su valor por defecto (mismo criterio que ya usa cada
  // drag-scrubber individual para su propio ícono de reset, ver
  // drag-scrubber.ts). Un botón al fondo de CADA pestaña (no uno solo
  // junto a las solapas) dispara todos los registrados para su grupo.
  const tabResets = new Map<string, Array<() => void>>();
  function registerReset(group: string, fn: () => void) {
    if (!tabResets.has(group)) tabResets.set(group, []);
    tabResets.get(group)!.push(fn);
  }
  container.querySelectorAll<HTMLButtonElement>(".reset-tab-btn").forEach((btn) => {
    const group = btn.dataset.group!;
    btn.addEventListener("click", async () => {
      const label = container.querySelector<HTMLButtonElement>(`.tab[data-tab="${group}"]`)!.textContent ?? "esta pestaña";
      const ok = await confirmDestructiveAction(
        `¿Restablecer "${label}"?`,
        "Todos los ajustes de esta pestaña vuelven a su valor por defecto. No afecta a las otras pestañas.",
        "Restablecer"
      );
      if (!ok) return;
      tabResets.get(group)?.forEach((fn) => fn());
    });
  });

  const rootsList = container.querySelector<HTMLDivElement>("#roots-list")!;
  const scanStatus = container.querySelector<HTMLDivElement>("#scan-status")!;

  const minFileSizeInput = container.querySelector<HTMLInputElement>("#min-file-size-kb")!;
  minFileSizeInput.value = String(getMinFileSizeKb());
  minFileSizeInput.addEventListener("change", () => setMinFileSizeKb(Number(minFileSizeInput.value) || 0));
  registerReset("library", () => {
    setMinFileSizeKb(0);
    minFileSizeInput.value = "0";
  });

  function renderRoots() {
    const roots = getStoredRoots();
    rootsList.innerHTML =
      roots.length === 0
        ? `<div class="settings-desc">Sin carpetas agregadas todavía.</div>`
        : roots
            .map(
              (r) => `<div style="display:flex; align-items:center; justify-content:space-between; padding:8px 12px;
                background:var(--color-bg); border-radius:var(--radius-sm); font-size:12.5px;">
                <span class="mono">${r}</span>
                <button data-remove-root="${r}" style="color:var(--color-danger);">${icon("x", 14)}</button>
              </div>`
            )
            .join("");

    rootsList.querySelectorAll<HTMLButtonElement>("[data-remove-root]").forEach((btn) => {
      btn.addEventListener("click", () => {
        storeRoots(getStoredRoots().filter((r) => r !== btn.dataset.removeRoot));
        renderRoots();
      });
    });
  }
  renderRoots();

  async function pickFolderAndScan() {
    try {
      const selected = await open({ directory: true, multiple: false });
      if (!selected) return;
      const roots = getStoredRoots();
      if (!roots.includes(selected as string)) {
        roots.push(selected as string);
        storeRoots(roots);
        renderRoots();
      }
      scanStatus.textContent = "Iniciando escaneo...";
      await api.scanLibrary(roots);
      await refreshCurrentTrackAfterScan();
    } catch (err) {
      scanStatus.textContent = `Error: ${err}`;
    }
  }
  // Si la canción que está sonando cambió de tags mientras tanto (editada
  // desde otro programa), esto la refresca en pantalla sin tener que
  // cambiar de canción y volver — igual que ya pasa con la letra.
  async function refreshCurrentTrackAfterScan() {
    const current = store.get().currentTrack;
    if (!current) return;
    const fresh = await api.getTrackByPath(current.path).catch(() => null);
    if (fresh) store.set({ currentTrack: fresh });
  }
  container.querySelector("#btn-add-folder")!.addEventListener("click", pickFolderAndScan);
  // Punto 5 (ronda C): antes había dos botones ("Reescanear" rápido por
  // mtime/tamaño, y "Reescaneo completo" para cuando un editor de tags
  // preserva la fecha del archivo a propósito) — el usuario los sentía
  // redundantes: uno solo, que simplemente funcione bien, es más simple
  // que tener que saber cuál usar. El escaneo automático (al iniciar o por
  // intervalo, ver más abajo) sigue usando el atajo rápido para no releer
  // una librería entera de miles de canciones solo porque sí — pero este
  // botón manual, que el usuario dispara a propósito y de forma ocasional,
  // ahora siempre relee la metadata real sin confiar en mtime/tamaño.
  container.querySelector("#btn-rescan")!.addEventListener("click", async () => {
    const roots = getStoredRoots();
    if (roots.length === 0) return pickFolderAndScan();
    try {
      scanStatus.textContent = "Reescaneando...";
      await api.scanLibrary(roots, true);
      await refreshCurrentTrackAfterScan();
      scanStatus.textContent = "Listo.";
    } catch (err) {
      scanStatus.textContent = `Error: ${err}`;
    }
  });
  api.onScanProgress((p) => {
    scanStatus.textContent = `Escaneando: ${p.scanned}/${p.totalCandidates} · ${p.addedOrUpdated} nuevas/actualizadas`;
  });

  // ── Punto (pedido del usuario): "añade un botón que haga eso a todas
  // las canciones, y que tenga otro modo que sea solo a las canciones a
  // las que no se les ha hecho eso" — corre "Sincronizar automáticamente"
  // (ver track-context-menu.ts / auto_sync en el backend) canción por
  // canción sobre toda la biblioteca, en vez de tener que abrir "Editar
  // canción" una por una. ──
  const autoSyncBatchStart = container.querySelector<HTMLButtonElement>("#auto-sync-batch-start")!;
  const autoSyncBatchStop = container.querySelector<HTMLButtonElement>("#auto-sync-batch-stop")!;
  const autoSyncBatchPendingOnly = container.querySelector<HTMLInputElement>("#auto-sync-batch-pending-only")!;
  const autoSyncBatchMain = container.querySelector<HTMLDivElement>("#auto-sync-batch-main")!;
  const autoSyncBatchStage = container.querySelector<HTMLDivElement>("#auto-sync-batch-stage")!;
  const autoSyncBatchBarTrack = container.querySelector<HTMLDivElement>("#auto-sync-batch-bar-track")!;
  const autoSyncBatchBarFill = container.querySelector<HTMLDivElement>("#auto-sync-batch-bar-fill")!;
  let autoSyncBatchCancelled = false;

  async function fetchAllTracks() {
    const all: Awaited<ReturnType<typeof api.listTracks>> = [];
    const pageSize = 500;
    let offset = 0;
    for (;;) {
      const page = await api.listTracks("", pageSize, offset);
      all.push(...page);
      if (page.length < pageSize) break;
      offset += pageSize;
    }
    return all;
  }

  // Bug real (reporte del usuario): "Detener" sí cortaba, pero recién
  // cuando terminaba la canción actual (no hay forma de interrumpir a
  // media transcripción una vez que arrancó) — sin ningún aviso de por
  // medio, parecía que el botón no hacía nada. Ahora avisa de una que el
  // corte va a tardar hasta que termine la canción en curso, y se
  // deshabilita para no acumular clics de más.
  autoSyncBatchStop.addEventListener("click", () => {
    autoSyncBatchCancelled = true;
    autoSyncBatchStop.disabled = true;
    autoSyncBatchStop.textContent = "Deteniendo...";
    autoSyncBatchStage.textContent = "Se corta apenas termine la canción actual (no se puede interrumpir a mitad de una transcripción en curso).";
  });

  autoSyncBatchStart.addEventListener("click", async () => {
    autoSyncBatchMain.textContent = "Juntando la lista de canciones...";
    autoSyncBatchStage.textContent = "";
    const tracks = await fetchAllTracks();
    const pendingOnly = autoSyncBatchPendingOnly.checked;
    const targets = pendingOnly ? tracks.filter((t) => !isAutoSyncDone(t.path)) : tracks;
    if (targets.length === 0) {
      autoSyncBatchMain.textContent = pendingOnly ? "No queda ninguna canción pendiente." : "No hay canciones en la biblioteca.";
      return;
    }

    autoSyncBatchCancelled = false;
    autoSyncBatchStart.style.display = "none";
    autoSyncBatchStop.style.display = "";
    autoSyncBatchStop.disabled = false;
    autoSyncBatchStop.innerHTML = `${icon("x", 15)} Detener`;
    // Punto (pedido del usuario): "eso puede tomar tanto tiempo, que tenga
    // una barra de progreso con las canciones que ha completado" — barra
    // aparte de la del progreso de CADA canción (esa es indeterminada,
    // ver .is-indeterminate): esta sí tiene un total real conocido de
    // antemano (cuántas canciones hay que procesar).
    autoSyncBatchBarTrack.style.display = "";
    autoSyncBatchBarFill.style.width = "0%";
    let processed = 0;
    let skippedNoLyrics = 0;
    let failed = 0;

    for (const track of targets) {
      if (autoSyncBatchCancelled) break;
      processed += 1;
      autoSyncBatchBarFill.style.width = `${((processed - 1) / targets.length) * 100}%`;
      autoSyncBatchMain.textContent = `Canción ${processed}/${targets.length}: ${track.title ?? track.path.split(/[\\/]/).pop()}`;
      autoSyncBatchStage.textContent = "Buscando la letra...";
      const unlisten = await onAutoSyncProgress((p: AutoSyncProgress) => {
        autoSyncBatchStage.textContent = `${AUTO_SYNC_STAGE_LABELS[p.stage] ?? p.stage}${p.detail ? " — " + p.detail : ""}`;
      });
      try {
        const loaded = await loadLyricsForTrack(track).catch(() => null);
        const referenceText = (loaded?.lyrics?.lines ?? [])
          .map((l) => l.text)
          .filter((t) => t.trim().length > 0)
          .join("\n");
        if (!referenceText.trim()) {
          skippedNoLyrics += 1;
          continue;
        }
        const result = await api.autoSyncLyrics(track.path, referenceText);
        await api.saveLocalLyrics(track.path, syncedLyricsToLrc(result));
        markAutoSyncDone(track.path);
      } catch (err) {
        failed += 1;
        console.error(`Sincronización automática por lote: falló para "${track.path}":`, err);
      } finally {
        unlisten();
      }
    }

    autoSyncBatchStart.style.display = "";
    autoSyncBatchStop.style.display = "none";
    autoSyncBatchStage.textContent = "";
    autoSyncBatchBarFill.style.width = `${(processed / targets.length) * 100}%`;
    autoSyncBatchMain.textContent = `${autoSyncBatchCancelled ? "Detenido" : "Listo"} — ${processed}/${targets.length} procesadas (${skippedNoLyrics} sin letra encontrada, ${failed} con error).`;
  });

  const startupView = container.querySelector<HTMLSelectElement>("#startup-view")!;
  startupView.addEventListener("change", () => localStorage.setItem("sonora:startupView", startupView.value));
  registerReset("library", () => {
    startupView.value = "library";
    startupView.dispatchEvent(new Event("change"));
  });

  const rememberSessionToggle = container.querySelector<HTMLInputElement>("#remember-session-toggle")!;
  const autoResumeWrap = container.querySelector<HTMLDivElement>("#auto-resume-wrap")!;
  rememberSessionToggle.checked = getRememberSession();
  autoResumeWrap.style.display = rememberSessionToggle.checked ? "flex" : "none";
  rememberSessionToggle.addEventListener("change", () => {
    setRememberSession(rememberSessionToggle.checked);
    // Punto (reporte del usuario): sin sesión recordada no hay nada que
    // "reanudar" — ver main.ts, que ni siquiera lee este ajuste si
    // getRememberSession() está apagado.
    autoResumeWrap.style.display = rememberSessionToggle.checked ? "flex" : "none";
  });
  wireStateDescription(
    rememberSessionToggle,
    container.querySelector<HTMLDivElement>("#remember-session-desc")!,
    "Recuerda dónde quedaste (canción, cola y el segundo exacto) y retoma desde ahí la próxima vez que abras Sonora.",
    "La app siempre arranca limpia, en la vista de arriba, sin retomar nada de la sesión anterior."
  );

  const autoResumeToggle = container.querySelector<HTMLInputElement>("#auto-resume-toggle")!;
  autoResumeToggle.checked = getAutoResumePlayback();
  autoResumeToggle.addEventListener("change", () => setAutoResumePlayback(autoResumeToggle.checked));
  wireStateDescription(
    autoResumeToggle,
    container.querySelector<HTMLDivElement>("#auto-resume-desc")!,
    "Sigue reproduciendo sola apenas se abre, justo donde se había quedado.",
    "Arranca en pausa donde se dejó, para no reproducir de golpe apenas se abre."
  );
  registerReset("library", () => {
    setRememberSession(true);
    rememberSessionToggle.checked = true;
    rememberSessionToggle.dispatchEvent(new Event("change"));
    setAutoResumePlayback(false);
    autoResumeToggle.checked = false;
    autoResumeToggle.dispatchEvent(new Event("change"));
  });

  // Punto 4 (ronda C): "ver por" configurable — el usuario elige qué
  // categorías (artista, álbum, género, y ahora también artista del álbum
  // y año) aparecen en la barra lateral, y en qué orden. Antes era fijo.
  const browseCategoriesList = container.querySelector<HTMLDivElement>("#browse-categories-list")!;
  const browseCategoriesAdd = container.querySelector<HTMLSelectElement>("#browse-categories-add")!;
  const browseCategoriesAddBtn = container.querySelector<HTMLButtonElement>("#browse-categories-add-btn")!;

  function renderStartupViewOptions(activeFields: string[]) {
    const savedValue = localStorage.getItem("sonora:startupView") ?? "library";
    startupView.innerHTML =
      `<option value="library">Biblioteca completa</option>` +
      activeFields
        .map((f) => `<option value="by:${f}">Por ${(getBrowseFieldDef(f)?.label ?? f).toLowerCase()}</option>`)
        .join("");
    // Si la vista guardada apuntaba a una categoría que ya no está activa,
    // cae de vuelta a "biblioteca completa" en vez de quedar en un valor
    // que no existe en el <select>.
    const stillValid = [...startupView.options].some((o) => o.value === savedValue);
    startupView.value = stillValid ? savedValue : "library";
    if (!stillValid) localStorage.setItem("sonora:startupView", "library");
  }

  // Punto 3 (ronda D): mismo mecanismo de arrastrar-y-soltar que ya usan
  // las columnas de la biblioteca y los botones de la barra de
  // reproducción (`wireDragReorder`), en vez de un subir/bajar aparte.
  function renderBrowseCategories() {
    const active = getBrowseCategories();
    browseCategoriesList.innerHTML = "";
    active.forEach((field) => {
      const def = getBrowseFieldDef(field);
      if (!def) return;
      const row = document.createElement("div");
      row.dataset.dragKey = field;
      row.className = "drag-reorder-row";
      row.innerHTML = `
        <span class="drag-reorder-row__handle">${icon("gripVertical", 15)}</span>
        ${icon(def.icon, 15)}
        <span style="flex:1;">${def.label}</span>
        <button data-act="remove" title="Quitar de la barra lateral">${icon("x", 14)}</button>
      `;
      row.querySelector('[data-act="remove"]')!.addEventListener("click", () => {
        saveBrowseCategories(getBrowseCategories().filter((f) => f !== field));
        renderBrowseCategories();
      });
      browseCategoriesList.appendChild(row);
    });
    if (active.length === 0) {
      const empty = document.createElement("div");
      empty.style.cssText = "font-size:12px; color:var(--color-text-secondary);";
      empty.textContent = 'Sin categorías: la barra lateral no muestra ninguna forma de "ver por".';
      browseCategoriesList.appendChild(empty);
    } else {
      wireDragReorder(browseCategoriesList, active, (newOrder) => {
        saveBrowseCategories(newOrder);
        renderStartupViewOptions(newOrder);
      });
    }

    const inactive = AVAILABLE_BROWSE_FIELDS.filter((d) => !active.includes(d.field));
    browseCategoriesAdd.innerHTML = inactive.map((d) => `<option value="${d.field}">${d.label}</option>`).join("");
    browseCategoriesAdd.disabled = inactive.length === 0;
    browseCategoriesAddBtn.disabled = inactive.length === 0;

    renderStartupViewOptions(active);
  }
  browseCategoriesAddBtn.addEventListener("click", () => {
    const field = browseCategoriesAdd.value;
    if (!field) return;
    const active = getBrowseCategories();
    if (active.includes(field)) return;
    active.push(field);
    saveBrowseCategories(active);
    renderBrowseCategories();
  });
  renderBrowseCategories();

  // Punto 5 (ronda H, continuación): antes era un dropdown + botón
  // "Agregar" separado de la lista de reordenar — dos pasos para lo mismo.
  // Ahora es una única lista con TODAS las auto-playlists disponibles,
  // cada una con su checkbox (activa/inactiva) y arrastrable — tildar y
  // ordenar es la misma acción, sin ir a buscar un control aparte.
  const smartNavList = container.querySelector<HTMLDivElement>("#smart-nav-list")!;

  function renderSmartNavConfig() {
    const active = getSmartNavItems();
    // Activas primero (en su orden guardado), después las inactivas en el
    // orden del catálogo — así arrastrar una recién tildada hacia arriba
    // no empieza desde el fondo de una lista larga.
    const displayOrder = [...active, ...AVAILABLE_SMART_NAV.map((d) => d.id).filter((id) => !active.includes(id))];

    smartNavList.innerHTML = "";
    displayOrder.forEach((id) => {
      const def = getSmartNavDef(id);
      if (!def) return;
      const row = document.createElement("div");
      row.dataset.dragKey = id;
      row.className = "drag-reorder-row";
      row.innerHTML = `
        <span class="drag-reorder-row__handle">${icon("gripVertical", 15)}</span>
        <label class="checkbox"><input type="checkbox" ${active.includes(id) ? "checked" : ""} /><span></span></label>
        ${icon(def.icon, 15)}
        <span style="flex:1;">${def.label}</span>
      `;
      row.querySelector("input")!.addEventListener("change", (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        const current = getSmartNavItems();
        if (checked && !current.includes(id)) saveSmartNavItems([...current, id]);
        else if (!checked) saveSmartNavItems(current.filter((f) => f !== id));
      });
      smartNavList.appendChild(row);
    });

    wireDragReorder(smartNavList, displayOrder, (newOrder) => {
      const activeSet = new Set(getSmartNavItems());
      saveSmartNavItems(newOrder.filter((id) => activeSet.has(id)));
    });
  }
  renderSmartNavConfig();

  // Punto 2 (reporte del usuario): el orden por defecto (biblioteca y
  // playlists) que vivía acá quedó redundante, mismo criterio que columnas
  // arriba — cada vista ahora elige el suyo desde su propio menú "⋮" (ver
  // view-options-menu.ts), así cada playlist puede quedar ordenada distinto.

  const rescanMode = container.querySelector<HTMLSelectElement>("#rescan-mode")!;
  const rescanInterval = container.querySelector<HTMLInputElement>("#rescan-interval")!;
  const rescanIntervalWrap = container.querySelector<HTMLSpanElement>("#rescan-interval-wrap")!;
  rescanMode.value = localStorage.getItem("sonora:rescanMode") ?? "startup";
  rescanInterval.value = localStorage.getItem("sonora:rescanIntervalSecs") ?? "120";
  rescanIntervalWrap.style.display = rescanMode.value === "interval" ? "flex" : "none";
  rescanMode.addEventListener("change", () => {
    localStorage.setItem("sonora:rescanMode", rescanMode.value);
    rescanIntervalWrap.style.display = rescanMode.value === "interval" ? "flex" : "none";
  });
  rescanInterval.addEventListener("change", () =>
    localStorage.setItem("sonora:rescanIntervalSecs", rescanInterval.value)
  );
  registerReset("library", () => {
    rescanMode.value = "startup";
    rescanMode.dispatchEvent(new Event("change"));
    rescanInterval.value = "120";
    rescanInterval.dispatchEvent(new Event("change"));
  });

  // Punto 3 (ronda H, continuación): la config global de columnas visibles
  // y orden que vivía acá quedó redundante — cada vista/playlist ahora
  // elige las suyas desde su propio menú "⋮" (ver view-options-menu.ts),
  // con más contexto (esa tabla puntual) que un ajuste único para toda la
  // app.

  // El color de acento del tema activo, usado como valor por defecto del
  // selector de color (extra #5) — antes quedaba hardcodeado en un morado
  // que no tenía nada que ver con la paleta real de la app.
  function currentAccentHex(): string {
    const v = getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim();
    return v || "#e8a33d";
  }

  const playlistsManageList = container.querySelector<HTMLDivElement>("#playlists-manage-list")!;
  function renderPlaylistsManage() {
    const playlists = getVisiblePlaylists();
    playlistsManageList.innerHTML =
      playlists.length === 0
        ? `<div class="settings-desc">Sin playlists agregadas.</div>`
        : playlists
            .map(
              (p) => `<div style="display:flex; align-items:center; justify-content:center; gap:8px; padding:8px 12px;
                background:var(--color-bg); border-radius:var(--radius-sm); font-size:12.5px;">
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1;">${p.name}${
                  p.siblingPath ? ` <span style="color:var(--color-text-secondary); font-size:11px;">(local + externa)</span>` : ""
                }</span>
                <input type="color" data-playlist-color="${p.id}" value="${p.color ?? currentAccentHex()}"
                  title="Color" style="width:22px; height:22px; padding:0; border:none; border-radius:4px; background:none; cursor:pointer;" />
                <div class="playlist-icon-picker" data-playlist-icon-picker="${p.id}">
                  <button type="button" class="playlist-icon-picker__trigger" data-icon-picker-trigger title="Elegir ícono">
                    ${
                      p.iconName
                        ? icon(p.iconName, 14)
                        : `<span class="playlist-icon-picker__dot" style="background:${p.color ?? currentAccentHex()}"></span>`
                    }
                  </button>
                  <div class="playlist-icon-picker__popover" data-icon-picker-popover role="group" aria-label="Ícono de la playlist" hidden>
                    <button type="button" data-icon-choice="" class="playlist-icon-picker__btn${
                      !p.iconName ? " is-active" : ""
                    }" title="Punto de color (sin ícono)">
                      <span class="playlist-icon-picker__dot" style="background:${p.color ?? currentAccentHex()}"></span>
                    </button>
                    ${PLAYLIST_ICON_OPTIONS.map(
                      (name) => `<button type="button" data-icon-choice="${name}" class="playlist-icon-picker__btn${
                        p.iconName === name ? " is-active" : ""
                      }" title="${name}">${icon(name, 14)}</button>`
                    ).join("")}
                  </div>
                </div>
                <button data-reset-playlist="${p.id}" title="Restaurar color e ícono por defecto">${icon("refreshCw", 14)}</button>
              </div>`
            )
            .join("");
    playlistsManageList.querySelectorAll<HTMLButtonElement>("[data-reset-playlist]").forEach((btn) => {
      btn.addEventListener("click", () => {
        resetPlaylistCustomization(btn.dataset.resetPlaylist!);
        renderPlaylistsManage();
      });
    });
    playlistsManageList.querySelectorAll<HTMLInputElement>("[data-playlist-color]").forEach((input) => {
      input.addEventListener("change", () => {
        setPlaylistColor(input.dataset.playlistColor!, input.value);
        renderPlaylistsManage();
      });
    });
    // Extra #6: sin nombres de texto — botones con el ícono real, y el
    // primero es un punto de color liso para quien prefiera no usar ícono.
    // El picker completo vive escondido en una caja flotante que solo se
    // abre al hacer clic en el botón de disparo, para no mostrar los 7
    // botones siempre para cada playlist de la lista.
    playlistsManageList.querySelectorAll<HTMLDivElement>("[data-playlist-icon-picker]").forEach((group) => {
      const id = group.dataset.playlistIconPicker!;
      const trigger = group.querySelector<HTMLButtonElement>("[data-icon-picker-trigger]")!;
      const popover = group.querySelector<HTMLDivElement>("[data-icon-picker-popover]")!;
      trigger.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = !popover.hidden;
        closeAllIconPickerPopovers();
        popover.hidden = isOpen;
      });
      popover.querySelectorAll<HTMLButtonElement>("[data-icon-choice]").forEach((btn) => {
        btn.addEventListener("click", () => {
          setPlaylistIcon(id, (btn.dataset.iconChoice ?? "") as PlaylistIconName | "");
          renderPlaylistsManage();
        });
      });
    });
  }
  function closeAllIconPickerPopovers() {
    playlistsManageList.querySelectorAll<HTMLDivElement>("[data-icon-picker-popover]").forEach((p) => (p.hidden = true));
  }
  renderPlaylistsManage();
  // Un solo listener a nivel documento (no uno por render) para cerrar
  // cualquier popover de ícono abierto al hacer clic afuera.
  document.addEventListener("click", () => closeAllIconPickerPopovers());

  container.querySelector("#btn-add-playlist-file")!.addEventListener("click", async () => {
    const selected = await open({ multiple: false, filters: [{ name: "Playlists", extensions: ["m3u8", "m3u", "mbp", "pls"] }] });
    if (!selected) return;
    const path = selected as string;
    const name = path.split(/[\\/]/).pop()?.replace(/\.(m3u8|m3u|mbp|pls)$/i, "") ?? "Playlist";
    addPlaylist(name, path);
    renderPlaylistsManage();
  });

  // Punto (ronda E): hasta ahora la única forma de tener una playlist era
  // agregar un archivo .m3u8/.mbp ya existente — esto crea una vacía de
  // cero, con su propio archivo real (igual que las inteligentes, pero
  // sin reglas: el usuario le va agregando canciones a mano).
  container.querySelector("#btn-new-playlist")!.addEventListener("click", () => {
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.innerHTML = `
      <div class="confirm-dialog">
        <div class="confirm-dialog__title">Nueva playlist</div>
        <input id="np-name" placeholder="Nombre de la playlist..." autocomplete="off"
          style="width:100%; padding:8px; margin-bottom:16px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
        <div class="confirm-dialog__actions">
          <button class="btn-secondary" id="np-cancel">Cancelar</button>
          <button class="confirm-dialog__delete" id="np-create" style="background:var(--color-accent); color:var(--color-bg);">Crear</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const nameInput = overlay.querySelector<HTMLInputElement>("#np-name")!;
    nameInput.focus();
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) overlay.remove();
    });
    overlay.querySelector("#np-cancel")!.addEventListener("click", () => overlay.remove());
    overlay.querySelector("#np-create")!.addEventListener("click", async () => {
      const name = nameInput.value.trim();
      if (!name) {
        nameInput.focus();
        return;
      }
      try {
        const dir = (await api.getUserPlaylistsDir()).replace(/[\\/]+$/, "");
        const safeName = name.replace(/[^a-zA-Z0-9_\-áéíóúÁÉÍÓÚñÑ ]+/g, "_").trim() || "playlist";
        const path = `${dir}/${safeName}-${Date.now()}.m3u8`;
        await api.savePlaylistFile({ name, entries: [] }, path);
        addPlaylist(name, path);
        renderPlaylistsManage();
        overlay.remove();
      } catch (err) {
        alert(`No se pudo crear la playlist: ${err}`);
      }
    });
  });

  const mergeDuplicatesResultEl = container.querySelector<HTMLDivElement>("#merge-duplicates-result")!;
  container.querySelector("#btn-merge-duplicate-playlists")!.addEventListener("click", () => {
    // Pedido explícito del usuario: las playlists que quedaron duplicadas
    // en localStorage de rondas anteriores no se arreglan solas con el fix
    // de escaneo (ese solo evita duplicados NUEVOS) — esto limpia las que
    // ya están guardadas, por ruta exacta o por mismo nombre.
    const result = mergeDuplicatePlaylists();
    renderPlaylistsManage();
    mergeDuplicatesResultEl.textContent =
      result.mergedCount > 0
        ? `Se fusionaron ${result.mergedCount} playlist${result.mergedCount === 1 ? "" : "s"} duplicada${
            result.mergedCount === 1 ? "" : "s"
          } (${result.totalBefore} → ${result.totalAfter}).`
        : "No se encontraron duplicados.";
  });

  // ---- Playlists inteligentes (ronda E) ----
  const RULE_KINDS: SmartRule["kind"][] = [
    "min_plays",
    "max_plays",
    "added_within_days",
    "not_played_within_days",
    "never_played",
    "genre_is",
    "artist_is",
    "album_is",
    "album_artist_is",
    "title_contains",
    "folder_contains",
    "year_from",
    "year_to",
    "duration_under_mins",
    "duration_over_mins",
    "min_bitrate_kbps",
  ];

  const TEXT_INPUT_STYLE =
    "padding:7px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);";

  function ruleValueHtml(rule: SmartRule): string {
    switch (rule.kind) {
      case "min_plays":
      case "max_plays":
        return `<input type="number" class="sp-rule-val" min="0" value="${rule.count}" style="width:90px; ${TEXT_INPUT_STYLE}" />`;
      case "added_within_days":
      case "not_played_within_days":
        return `<input type="number" class="sp-rule-val" min="1" value="${rule.days}" style="width:90px; ${TEXT_INPUT_STYLE}" /> días`;
      case "never_played":
        return "";
      case "genre_is":
        return `<input type="text" class="sp-rule-val" value="${rule.value}" placeholder="ej. Rock" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
      case "artist_is":
        return `<input type="text" class="sp-rule-val" value="${rule.value}" placeholder="ej. Queen" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
      case "album_is":
        return `<input type="text" class="sp-rule-val" value="${rule.value}" placeholder="ej. A Night at the Opera" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
      case "album_artist_is":
        return `<input type="text" class="sp-rule-val" value="${rule.value}" placeholder="ej. Varios artistas" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
      case "title_contains":
        return `<input type="text" class="sp-rule-val" value="${rule.value}" placeholder="ej. remix" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
      case "folder_contains":
        return `<input type="text" class="sp-rule-val" value="${rule.value}" placeholder="ej. 2024" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
      case "year_from":
      case "year_to":
        return `<input type="number" class="sp-rule-val" value="${rule.value}" style="width:90px; ${TEXT_INPUT_STYLE}" />`;
      case "duration_under_mins":
      case "duration_over_mins":
        return `<input type="number" class="sp-rule-val" min="0" step="0.5" value="${rule.value}" style="width:90px; ${TEXT_INPUT_STYLE}" /> min`;
      case "min_bitrate_kbps":
        return `<input type="number" class="sp-rule-val" min="0" step="32" value="${rule.value}" style="width:90px; ${TEXT_INPUT_STYLE}" /> kbps`;
    }
  }

  function readRuleFromRow(row: HTMLElement): SmartRule {
    const kind = row.querySelector<HTMLSelectElement>(".sp-rule-kind")!.value as SmartRule["kind"];
    const valEl = row.querySelector<HTMLInputElement>(".sp-rule-val");
    switch (kind) {
      case "min_plays":
      case "max_plays":
        return { kind, count: Number(valEl?.value ?? 0) };
      case "added_within_days":
        return { kind, days: Number(valEl?.value ?? 30) };
      case "not_played_within_days":
        return { kind, days: Number(valEl?.value ?? 60) };
      case "never_played":
        return { kind };
      case "genre_is":
      case "artist_is":
      case "album_is":
      case "album_artist_is":
      case "title_contains":
      case "folder_contains":
        return { kind, value: valEl?.value ?? "" };
      case "year_from":
        return { kind, value: Number(valEl?.value ?? 2000) };
      case "year_to":
        return { kind, value: Number(valEl?.value ?? new Date().getFullYear()) };
      case "duration_under_mins":
        return { kind, value: Number(valEl?.value ?? 3) };
      case "duration_over_mins":
        return { kind, value: Number(valEl?.value ?? 6) };
      case "min_bitrate_kbps":
        return { kind, value: Number(valEl?.value ?? 256) };
    }
  }

  // Punto 2 (ronda F): un grupo = varias condiciones combinadas con Y +
  // un "peso" propio. Grupos con el mismo peso mezclan sus canciones;
  // grupos con peso distinto quedan en bloques separados y en orden
  // (menor peso primero) — así se arma "primero nunca reproducidas,
  // después las que no sonaron hace tiempo": dos grupos de una condición
  // cada uno, con pesos 1 y 2.
  function openSmartPlaylistEditor(existing: SmartPlaylistDef | null, onSaved: () => void) {
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.innerHTML = `
      <div class="confirm-dialog smart-playlist-editor">
        <div class="confirm-dialog__title">${existing ? "Editar" : "Nueva"} playlist inteligente</div>
        <input id="sp-name" placeholder="Nombre de la playlist..." value="${existing?.name ?? ""}"
          style="width:100%; padding:8px; margin-bottom:10px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
        <input id="sp-description" placeholder="Descripción (opcional)..." value="${existing?.description ?? ""}" maxlength="140"
          style="width:100%; padding:8px; margin-bottom:14px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
        <div style="font-size:12px; color:var(--color-text-secondary); margin-bottom:6px;">
          Grupos de condiciones — dentro de un grupo se combinan con Y. El "peso" decide el orden: menor peso
          aparece primero; grupos con el mismo peso se mezclan entre sí.
        </div>
        <div id="sp-groups" style="display:flex; flex-direction:column; gap:12px; margin-bottom:10px;"></div>
        <button id="sp-add-group" class="btn-secondary" style="margin-bottom:16px;">${icon("plus", 13)} Agregar grupo</button>
        <div style="display:flex; gap:10px; margin-bottom:14px; flex-wrap:wrap;">
          <div>
            <div style="font-size:11.5px; color:var(--color-text-secondary); margin-bottom:4px;">Ordenar cada bloque por</div>
            <select id="sp-sort-field" style="padding:7px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);">
              <option value="play_count">Reproducciones</option>
              <option value="date_added_at">Fecha de adición</option>
              <option value="last_played_at">Última vez sonada</option>
              <option value="title">Título</option>
              <option value="random">Al azar</option>
            </select>
          </div>
          <div>
            <div style="font-size:11.5px; color:var(--color-text-secondary); margin-bottom:4px;">Dirección</div>
            <select id="sp-sort-dir" style="padding:7px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);">
              <option value="desc">Descendente</option>
              <option value="asc">Ascendente</option>
            </select>
          </div>
          <div>
            <div style="font-size:11.5px; color:var(--color-text-secondary); margin-bottom:4px;">Límite (0 = sin límite)</div>
            <input type="number" id="sp-limit" min="0" value="${existing?.limit ?? 100}"
              style="width:90px; padding:7px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
          </div>
        </div>
        <div class="confirm-dialog__actions">
          <button class="btn-secondary" id="sp-cancel">Cancelar</button>
          <button class="confirm-dialog__delete" id="sp-save" style="background:var(--color-accent); color:var(--color-bg);">${existing ? "Guardar" : "Crear"}</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const groupsContainer = overlay.querySelector<HTMLDivElement>("#sp-groups")!;

    function addRuleRowToGroup(rulesEl: HTMLDivElement, rule: SmartRule) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex; align-items:center; gap:8px;";
      row.innerHTML = `
        <select class="sp-rule-kind" style="padding:7px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);">
          ${RULE_KINDS.map((k) => `<option value="${k}" ${k === rule.kind ? "selected" : ""}>${RULE_LABELS[k]}</option>`).join("")}
        </select>
        <span class="sp-rule-value-slot" style="flex:1; display:flex; align-items:center; gap:6px;">${ruleValueHtml(rule)}</span>
        <button class="sp-rule-remove" title="Quitar condición">${icon("x", 13)}</button>
      `;
      row.querySelector(".sp-rule-kind")!.addEventListener("change", (e) => {
        const kind = (e.target as HTMLSelectElement).value as SmartRule["kind"];
        row.querySelector(".sp-rule-value-slot")!.innerHTML = ruleValueHtml(defaultRuleFor(kind));
      });
      row.querySelector(".sp-rule-remove")!.addEventListener("click", () => {
        // Un grupo sin ninguna condición no filtra nada con sentido —
        // no se deja quedar vacío, se quita el grupo entero directo.
        if (rulesEl.children.length <= 1) rulesEl.closest(".sp-group")!.remove();
        else row.remove();
      });
      rulesEl.appendChild(row);
    }

    function addGroup(group: SmartRuleGroup) {
      const groupEl = document.createElement("div");
      groupEl.className = "sp-group";
      groupEl.innerHTML = `
        <div class="sp-group__header">
          <span style="font-size:12px; color:var(--color-text-secondary);">Peso</span>
          <input type="number" class="sp-group-weight" value="${group.weight}" style="width:60px; ${TEXT_INPUT_STYLE}" />
          <span style="font-size:11px; color:var(--color-text-secondary); flex:1;">Mismo peso = se mezclan. Menor peso = primero.</span>
          <button class="sp-group-remove" title="Quitar grupo">${icon("x", 13)}</button>
        </div>
        <div class="sp-group__rules" style="display:flex; flex-direction:column; gap:8px;"></div>
        <button class="sp-group-add-rule btn-secondary" style="margin-top:8px;">${icon("plus", 12)} Condición en este grupo</button>
      `;
      const rulesEl = groupEl.querySelector<HTMLDivElement>(".sp-group__rules")!;
      (group.rules.length > 0 ? group.rules : [defaultRuleFor("min_plays")]).forEach((r) => addRuleRowToGroup(rulesEl, r));
      groupEl.querySelector(".sp-group-add-rule")!.addEventListener("click", () => addRuleRowToGroup(rulesEl, defaultRuleFor("min_plays")));
      groupEl.querySelector(".sp-group-remove")!.addEventListener("click", () => groupEl.remove());
      groupsContainer.appendChild(groupEl);
    }
    (existing && existing.groups.length > 0 ? existing.groups : [{ id: "g1", weight: 1, rules: [defaultRuleFor("min_plays")] }]).forEach(
      addGroup
    );

    overlay.querySelector("#sp-add-group")!.addEventListener("click", () => {
      const nextWeight = Math.max(0, ...Array.from(groupsContainer.querySelectorAll<HTMLInputElement>(".sp-group-weight")).map((i) => Number(i.value) || 0)) + 1;
      addGroup({ id: `g${Date.now()}`, weight: nextWeight, rules: [defaultRuleFor("min_plays")] });
    });

    if (existing) {
      overlay.querySelector<HTMLSelectElement>("#sp-sort-field")!.value = existing.sortField;
      overlay.querySelector<HTMLSelectElement>("#sp-sort-dir")!.value = existing.sortDir;
    }

    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) overlay.remove();
    });
    overlay.querySelector("#sp-cancel")!.addEventListener("click", () => overlay.remove());
    overlay.querySelector("#sp-save")!.addEventListener("click", async () => {
      const name = overlay.querySelector<HTMLInputElement>("#sp-name")!.value.trim();
      if (!name) return;
      const description = overlay.querySelector<HTMLInputElement>("#sp-description")!.value.trim();
      const groups: SmartRuleGroup[] = Array.from(groupsContainer.querySelectorAll<HTMLDivElement>(".sp-group")).map((groupEl, i) => ({
        id: `g${i}`,
        weight: Number(groupEl.querySelector<HTMLInputElement>(".sp-group-weight")!.value) || 0,
        rules: Array.from(groupEl.querySelectorAll<HTMLElement>(".sp-group__rules > div")).map((row) => readRuleFromRow(row)),
      }));
      if (groups.length === 0) {
        alert("Agregá al menos un grupo con una condición.");
        return;
      }
      const sortField = overlay.querySelector<HTMLSelectElement>("#sp-sort-field")!.value as SmartSortField;
      const sortDir = overlay.querySelector<HTMLSelectElement>("#sp-sort-dir")!.value as "asc" | "desc";
      const limit = Number(overlay.querySelector<HTMLInputElement>("#sp-limit")!.value) || 0;

      const saveBtn = overlay.querySelector<HTMLButtonElement>("#sp-save")!;
      saveBtn.disabled = true;
      try {
        if (existing) {
          const updated: SmartPlaylistDef = { ...existing, name, description: description || undefined, groups, sortField, sortDir, limit };
          saveSmartPlaylistDef(updated);
          await refreshSmartPlaylistFile(updated);
        } else {
          await createSmartPlaylist(name, groups, sortField, sortDir, limit, description);
        }
        overlay.remove();
        onSaved();
      } catch (err) {
        alert(`No se pudo guardar la playlist inteligente: ${err}`);
        saveBtn.disabled = false;
      }
    });
  }

  const smartPlaylistsListEl = container.querySelector<HTMLDivElement>("#smart-playlists-list")!;
  function renderSmartPlaylistsList() {
    const defs = getSmartPlaylistDefs();
    smartPlaylistsListEl.innerHTML =
      defs.length === 0
        ? `<div class="settings-desc">Sin playlists inteligentes todavía.</div>`
        : "";
    defs.forEach((def) => {
      const row = document.createElement("div");
      row.style.cssText =
        "display:flex; align-items:center; justify-content:center; gap:8px; padding:8px 12px; background:var(--color-bg); border-radius:var(--radius-sm); font-size:12.5px;";
      row.innerHTML = `
        <span style="overflow:hidden; flex:1; min-width:0;">
          <span style="display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${def.name}</span>
          ${
            def.description
              ? `<span style="display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:11px; color:var(--color-text-secondary); margin-top:2px;">${def.description}</span>`
              : ""
          }
        </span>
        <button data-act="refresh" title="Actualizar ahora">${icon("refreshCw", 14)}</button>
        <button data-act="edit" title="Editar reglas">${icon("pencil", 14)}</button>
        <button data-act="delete" title="Eliminar" style="color:var(--color-danger);">${icon("trash2", 14)}</button>
      `;
      row.querySelector('[data-act="refresh"]')!.addEventListener("click", async (e) => {
        const btn = e.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        await refreshSmartPlaylistFile(def).catch((err) => alert(`No se pudo actualizar: ${err}`));
        btn.disabled = false;
      });
      row.querySelector('[data-act="edit"]')!.addEventListener("click", () => {
        openSmartPlaylistEditor(def, renderSmartPlaylistsList);
      });
      row.querySelector('[data-act="delete"]')!.addEventListener("click", async () => {
        const ok = await confirmDestructiveAction(
          "¿Eliminar esta playlist inteligente?",
          `Se borra <strong>${def.name}</strong> y sus reglas. No borra las canciones, solo la playlist.`
        );
        if (!ok) return;
        deleteSmartPlaylistDef(def.id);
        renderSmartPlaylistsList();
      });
      smartPlaylistsListEl.appendChild(row);
    });
  }
  renderSmartPlaylistsList();
  container.querySelector("#btn-new-smart-playlist")!.addEventListener("click", () => {
    openSmartPlaylistEditor(null, renderSmartPlaylistsList);
  });

  const LOCAL_FOLDER_KEY = "sonora:playlistsFolderLocal";
  const EXTERNAL_FOLDER_KEY = "sonora:playlistsFolderExternal";
  const localFolderLabel = container.querySelector<HTMLSpanElement>("#playlist-folder-local-path")!;
  const externalFolderLabel = container.querySelector<HTMLSpanElement>("#playlist-folder-external-path")!;
  const showFolder = (el2: HTMLSpanElement, key: string) => {
    const val = localStorage.getItem(key);
    el2.textContent = val ? val : "(sin elegir)";
  };
  showFolder(localFolderLabel, LOCAL_FOLDER_KEY);
  showFolder(externalFolderLabel, EXTERNAL_FOLDER_KEY);

  const preferredSourceSelect = container.querySelector<HTMLSelectElement>("#playlist-preferred-source")!;
  preferredSourceSelect.value = getPlaylistPreferredSource();
  preferredSourceSelect.addEventListener("change", () => {
    savePlaylistPreferredSource(preferredSourceSelect.value as "local" | "external");
  });
  registerReset("playlists", () => {
    preferredSourceSelect.value = "local";
    preferredSourceSelect.dispatchEvent(new Event("change"));
  });

  // Punto 14: cuando ya están las dos carpetas elegidas, empareja por
  // nombre de archivo (sin extensión, sin distinguir mayúsculas) — una
  // .mbp y una .m3u8 con el mismo nombre son la MISMA playlist lógica, y
  // de acá en más cualquier cambio se escribe en ambas rutas.
  async function rescanAndPairPlaylists() {
    const localDir = localStorage.getItem(LOCAL_FOLDER_KEY);
    const externalDir = localStorage.getItem(EXTERNAL_FOLDER_KEY);
    // Punto 1/2: si las dos carpetas se superponen (o directamente son la
    // misma), escanear sin filtrar por extensión generaba una entrada
    // "local" Y una "externa" para el MISMO archivo .mbp/.m3u8 — filtramos
    // acá cada escaneo a la extensión que le corresponde a su rol.
    const localFiles = localDir
      ? (await api.scanPlaylistsFolder(localDir)).filter((f) => f.path.toLowerCase().endsWith(".mbp"))
      : [];
    const externalFiles = externalDir
      ? (await api.scanPlaylistsFolder(externalDir)).filter(
          (f) => f.path.toLowerCase().endsWith(".m3u8") || f.path.toLowerCase().endsWith(".m3u")
        )
      : [];

    const byNameExternal = new Map(externalFiles.map((f) => [f.name.toLowerCase(), f]));
    const existing = getVisiblePlaylists();
    const existingByPath = new Map(existing.map((p) => [p.path, p]));
    const existingBySibling = new Map(existing.filter((p) => p.siblingPath).map((p) => [p.siblingPath!, p]));
    const pairedExternalNames = new Set<string>();

    for (const localFile of localFiles) {
      const match = byNameExternal.get(localFile.name.toLowerCase());
      if (match) pairedExternalNames.add(match.name.toLowerCase());
      const already = existingByPath.get(localFile.path) ?? existingBySibling.get(localFile.path);
      if (already) {
        // Ya existe esta playlist — si recién ahora encontramos su par
        // (por ejemplo, se acaba de elegir la carpeta externa por primera
        // vez), completarle el sibling en vez de dejarla huérfana para
        // siempre.
        if (match && !already.siblingPath) {
          setPlaylistSibling(already.id, match.path);
        }
        continue;
      }
      if (match && getPlaylistPreferredSource() === "external") {
        // El usuario prefiere leer de la externa cuando hay par — la
        // externa pasa a ser la ruta principal, la local queda de sibling.
        addPlaylist(match.name, match.path, undefined, localFile.path);
      } else {
        addPlaylist(localFile.name, localFile.path, undefined, match?.path);
      }
    }
    for (const externalFile of externalFiles) {
      if (pairedExternalNames.has(externalFile.name.toLowerCase())) continue;
      const already = existingByPath.get(externalFile.path) ?? existingBySibling.get(externalFile.path);
      if (already) continue;
      addPlaylist(externalFile.name, externalFile.path);
    }
    renderPlaylistsManage();
  }

  container.querySelector("#btn-scan-playlist-local")!.addEventListener("click", async () => {
    const dir = await open({ directory: true, multiple: false });
    if (!dir) return;
    localStorage.setItem(LOCAL_FOLDER_KEY, dir as string);
    showFolder(localFolderLabel, LOCAL_FOLDER_KEY);
    await rescanAndPairPlaylists();
  });
  container.querySelector("#btn-scan-playlist-external")!.addEventListener("click", async () => {
    const dir = await open({ directory: true, multiple: false });
    if (!dir) return;
    localStorage.setItem(EXTERNAL_FOLDER_KEY, dir as string);
    showFolder(externalFolderLabel, EXTERNAL_FOLDER_KEY);
    await rescanAndPairPlaylists();
  });

  import("../pages/themes").then(({ renderThemesPage }) => {
    renderThemesPage(container.querySelector<HTMLDivElement>("#tab-themes")!);
  });

  const lyricsToggle = container.querySelector<HTMLInputElement>("#lyrics-autoscroll")!;
  lyricsToggle.checked = store.get().lyricsAutoScrollEnabled;
  lyricsToggle.addEventListener("change", () => {
    store.set({ lyricsAutoScrollEnabled: lyricsToggle.checked });
    localStorage.setItem("sonora:lyricsAutoScroll", String(lyricsToggle.checked));
  });
  registerReset("playback", () => {
    lyricsToggle.checked = true;
    lyricsToggle.dispatchEvent(new Event("change"));
  });

  container.querySelector<HTMLDivElement>("#lyrics-sync-offset-slot")!.appendChild(
    createDragScrubber({
      min: -500,
      max: 500,
      step: 10,
      unit: "ms",
      value: getLyricsSyncOffsetMs(),
      defaultValue: 0,
      onChange: (v) => setLyricsSyncOffsetMs(v),
      onReady: ({ reset }) => registerReset("playback", reset),
    })
  );

  // Punto 127/129 (reporte del usuario): "aleatorio inteligente" — pesa el
  // orden que arma "no reorganizar la cola" de acá en vez de tocar nada
  // del modo "100% aleatorio" (que no tiene cola persistente que pesar) —
  // por eso el panel entero queda oculto mientras ese modo esté apagado,
  // no solo grisado ni con una aclaración de texto. Mismo criterio para
  // cualquier otro control que solo tenga sentido con algo más prendido.
  const smartShufflePanel = container.querySelector<HTMLDivElement>("#smart-shuffle-panel")!;
  function syncSmartShufflePanelVisibility() {
    smartShufflePanel.style.display = store.get().shuffleStyle === "noRepeat" ? "block" : "none";
  }

  const shuffleNoReorderToggle = container.querySelector<HTMLInputElement>("#shuffle-no-reorder-toggle")!;
  shuffleNoReorderToggle.checked = store.get().shuffleStyle === "noRepeat";
  shuffleNoReorderToggle.addEventListener("change", () => {
    setShuffleStyle(shuffleNoReorderToggle.checked ? "noRepeat" : "full");
    syncSmartShufflePanelVisibility();
  });
  wireStateDescription(
    shuffleNoReorderToggle,
    container.querySelector<HTMLDivElement>("#shuffle-no-reorder-desc")!,
    "Arma el orden aleatorio una sola vez y lo recorre — anterior/siguiente se mueven de verdad por lo que ya sonó y lo que falta.",
    'Tira un número al azar en cada canción, sin memoria ("100% aleatorio") — puede repetir.'
  );
  registerReset("playback", () => {
    shuffleNoReorderToggle.checked = true;
    shuffleNoReorderToggle.dispatchEvent(new Event("change"));
  });

  const smartShuffle = getSmartShuffleSettings();
  const smartShuffleEnabledToggle = container.querySelector<HTMLInputElement>("#smart-shuffle-enabled")!;
  const smartShuffleConfigWrap = container.querySelector<HTMLDivElement>("#smart-shuffle-config-wrap")!;
  smartShuffleEnabledToggle.checked = smartShuffle.enabled;
  smartShuffleConfigWrap.style.display = smartShuffle.enabled ? "block" : "none";
  smartShuffleEnabledToggle.addEventListener("change", () => {
    saveSmartShuffleSettings({ enabled: smartShuffleEnabledToggle.checked });
    smartShuffleConfigWrap.style.display = smartShuffleEnabledToggle.checked ? "block" : "none";
  });
  syncSmartShufflePanelVisibility();

  let resetSmartShuffleIntensity = () => {};
  container.querySelector<HTMLDivElement>("#smart-shuffle-intensity-slot")!.appendChild(
    createDragScrubber({
      min: 0,
      max: 1,
      step: 0.1,
      decimals: 1,
      value: smartShuffle.intensity,
      defaultValue: DEFAULT_SMART_SHUFFLE_SETTINGS.intensity,
      onChange: (v) => saveSmartShuffleSettings({ intensity: v }),
      onReady: ({ reset }) => (resetSmartShuffleIntensity = reset),
    })
  );
  const lessPlayedToggle = container.querySelector<HTMLInputElement>("#smart-shuffle-less-played")!;
  lessPlayedToggle.checked = smartShuffle.favorLessPlayed;
  lessPlayedToggle.addEventListener("change", () => saveSmartShuffleSettings({ favorLessPlayed: lessPlayedToggle.checked }));

  const higherRatedToggle = container.querySelector<HTMLInputElement>("#smart-shuffle-higher-rated")!;
  higherRatedToggle.checked = smartShuffle.favorHigherRated;
  higherRatedToggle.addEventListener("change", () => saveSmartShuffleSettings({ favorHigherRated: higherRatedToggle.checked }));

  const avoidArtistToggle = container.querySelector<HTMLInputElement>("#smart-shuffle-avoid-artist")!;
  avoidArtistToggle.checked = smartShuffle.avoidSameArtistBackToBack;
  avoidArtistToggle.addEventListener("change", () =>
    saveSmartShuffleSettings({ avoidSameArtistBackToBack: avoidArtistToggle.checked })
  );

  let resetSmartShuffleThreshold = () => {};
  container.querySelector<HTMLDivElement>("#smart-shuffle-threshold-slot")!.appendChild(
    createDragScrubber({
      min: 50,
      max: 5000,
      step: 50,
      unit: " canciones",
      value: smartShuffle.largeQueueThreshold,
      defaultValue: DEFAULT_SMART_SHUFFLE_SETTINGS.largeQueueThreshold,
      onChange: (v) => saveSmartShuffleSettings({ largeQueueThreshold: v }),
      onReady: ({ reset }) => (resetSmartShuffleThreshold = reset),
    })
  );
  registerReset("playback", () => {
    saveSmartShuffleSettings({ ...DEFAULT_SMART_SHUFFLE_SETTINGS });
    smartShuffleEnabledToggle.checked = DEFAULT_SMART_SHUFFLE_SETTINGS.enabled;
    smartShuffleConfigWrap.style.display = DEFAULT_SMART_SHUFFLE_SETTINGS.enabled ? "block" : "none";
    lessPlayedToggle.checked = DEFAULT_SMART_SHUFFLE_SETTINGS.favorLessPlayed;
    higherRatedToggle.checked = DEFAULT_SMART_SHUFFLE_SETTINGS.favorHigherRated;
    avoidArtistToggle.checked = DEFAULT_SMART_SHUFFLE_SETTINGS.avoidSameArtistBackToBack;
    resetSmartShuffleIntensity();
    resetSmartShuffleThreshold();
  });

  const repeatButtonModeToggle = container.querySelector<HTMLInputElement>("#repeat-button-mode")!;
  repeatButtonModeToggle.checked = getRepeatButtonMode() === "one";
  repeatButtonModeToggle.addEventListener("change", () => {
    setRepeatButtonMode(repeatButtonModeToggle.checked ? "one" : "all");
  });
  wireStateDescription(
    repeatButtonModeToggle,
    container.querySelector<HTMLDivElement>("#repeat-button-mode-desc")!,
    "Repite la canción actual una sola vez y sigue.",
    "Repite la canción actual en loop constante."
  );
  registerReset("playback", () => {
    repeatButtonModeToggle.checked = false;
    repeatButtonModeToggle.dispatchEvent(new Event("change"));
  });

  const taskbarShuffleToggle = container.querySelector<HTMLInputElement>("#taskbar-btn-shuffle")!;
  const taskbarRepeatToggle = container.querySelector<HTMLInputElement>("#taskbar-btn-repeat")!;
  {
    const { shuffle, repeat } = getTaskbarExtraButtons();
    taskbarShuffleToggle.checked = shuffle;
    taskbarRepeatToggle.checked = repeat;
  }
  function syncTaskbarExtraButtons() {
    setTaskbarExtraButtons(taskbarShuffleToggle.checked, taskbarRepeatToggle.checked);
    api.taskbarMediaSetExtraButtons(taskbarShuffleToggle.checked, taskbarRepeatToggle.checked);
  }
  taskbarShuffleToggle.addEventListener("change", syncTaskbarExtraButtons);
  taskbarRepeatToggle.addEventListener("change", syncTaskbarExtraButtons);
  registerReset("playback", () => {
    taskbarShuffleToggle.checked = false;
    taskbarRepeatToggle.checked = false;
    syncTaskbarExtraButtons();
  });

  {
    const s = getCinemaSettings();
    const autoHideSecs = container.querySelector<HTMLInputElement>("#cinema-autohide-secs")!;
    const wakeMode = container.querySelector<HTMLSelectElement>("#cinema-wake-mode")!;
    const wakeModeWrap = container.querySelector<HTMLDivElement>("#cinema-wake-mode-wrap")!;
    const opacityMode = container.querySelector<HTMLSelectElement>("#cinema-opacity-mode")!;
    const opacityPanel = container.querySelector<HTMLDivElement>("#cinema-opacity-panel")!;
    const fadeLines = container.querySelector<HTMLInputElement>("#cinema-lyrics-fade-lines")!;
    const blurEnabled = container.querySelector<HTMLInputElement>("#cinema-lyrics-blur-enabled")!;
    const blurWrap = container.querySelector<HTMLDivElement>("#cinema-lyrics-blur-wrap")!;
    const blurSlot = container.querySelector<HTMLDivElement>("#cinema-lyrics-blur-slot")!;
    const extraShuffle = container.querySelector<HTMLInputElement>("#cinema-extra-shuffle")!;
    const extraRepeat = container.querySelector<HTMLInputElement>("#cinema-extra-repeat")!;
    const transportSide = container.querySelector<HTMLSelectElement>("#cinema-transport-side")!;
    const preventScreensaver = container.querySelector<HTMLInputElement>("#cinema-prevent-screensaver")!;
    const vinylCover = container.querySelector<HTMLInputElement>("#cinema-vinyl-cover")!;

    autoHideSecs.value = String(s.autoHideSecs);
    wakeMode.value = s.wakeMode;
    opacityMode.value = s.opacityMode;
    // Punto (reporte del usuario): con "ocultar controles" en 0 (nunca se
    // ocultan) no hay nada que "reaparecer" ni ningún auto-ocultado del
    // que comportarse distinto — ambos controles quedan sin sentido.
    const syncAutoHideDependents = () => {
      const active = Math.max(0, Number(autoHideSecs.value) || 0) > 0;
      wakeModeWrap.style.display = active ? "block" : "none";
      opacityPanel.style.display = active ? "block" : "none";
    };
    syncAutoHideDependents();
    fadeLines.value = String(s.lyricsFadeLines);
    blurEnabled.checked = s.lyricsBlurEnabled;
    blurWrap.style.display = s.lyricsBlurEnabled ? "flex" : "none";
    let resetBlurMaxPx = () => {};
    blurSlot.appendChild(
      createDragScrubber({
        min: 1,
        max: 12,
        step: 1,
        unit: "px",
        value: s.lyricsBlurMaxPx,
        defaultValue: DEFAULT_CINEMA_SETTINGS.lyricsBlurMaxPx,
        onChange: (v) => saveCinemaSettings({ lyricsBlurMaxPx: v }),
        onReady: ({ reset }) => (resetBlurMaxPx = reset),
      })
    );
    extraShuffle.checked = s.transportExtras.includes("shuffle");
    extraRepeat.checked = s.transportExtras.includes("repeat");
    transportSide.value = s.transportSide;
    preventScreensaver.checked = s.preventScreensaver;
    vinylCover.checked = s.vinylCoverEnabled;

    autoHideSecs.addEventListener("change", () => {
      saveCinemaSettings({ autoHideSecs: Math.max(0, Number(autoHideSecs.value) || 0) });
      syncAutoHideDependents();
    });
    wakeMode.addEventListener("change", () => {
      saveCinemaSettings({ wakeMode: wakeMode.value as "move" | "click" });
    });
    opacityMode.addEventListener("change", () => {
      saveCinemaSettings({ opacityMode: opacityMode.value as "hideWithControls" | "semiAlways" | "opaqueAlways" });
    });
    fadeLines.addEventListener("change", () => {
      saveCinemaSettings({ lyricsFadeLines: Math.max(0, Number(fadeLines.value) || 0) });
    });
    blurEnabled.addEventListener("change", () => {
      blurWrap.style.display = blurEnabled.checked ? "flex" : "none";
      saveCinemaSettings({ lyricsBlurEnabled: blurEnabled.checked });
    });
    transportSide.addEventListener("change", () => {
      saveCinemaSettings({ transportSide: transportSide.value as "left" | "center" | "right" });
    });
    preventScreensaver.addEventListener("change", () => {
      saveCinemaSettings({ preventScreensaver: preventScreensaver.checked });
    });
    vinylCover.addEventListener("change", () => {
      saveCinemaSettings({ vinylCoverEnabled: vinylCover.checked });
    });
    const syncTransportExtras = () => {
      // El orden fijo shuffle -> repeat alcanza para el caso de uso (dos
      // botones); lo que importa es cuáles están prendidos.
      const order: CinemaTransportExtraId[] = ["shuffle", "repeat"];
      const enabled = new Set<CinemaTransportExtraId>();
      if (extraShuffle.checked) enabled.add("shuffle");
      if (extraRepeat.checked) enabled.add("repeat");
      saveCinemaSettings({ transportExtras: order.filter((id) => enabled.has(id)) });
    };
    extraShuffle.addEventListener("change", syncTransportExtras);
    extraRepeat.addEventListener("change", syncTransportExtras);

    registerReset("cinema", () => {
      saveCinemaSettings({ ...DEFAULT_CINEMA_SETTINGS });
      autoHideSecs.value = String(DEFAULT_CINEMA_SETTINGS.autoHideSecs);
      wakeMode.value = DEFAULT_CINEMA_SETTINGS.wakeMode;
      opacityMode.value = DEFAULT_CINEMA_SETTINGS.opacityMode;
      syncAutoHideDependents();
      fadeLines.value = String(DEFAULT_CINEMA_SETTINGS.lyricsFadeLines);
      blurEnabled.checked = DEFAULT_CINEMA_SETTINGS.lyricsBlurEnabled;
      blurWrap.style.display = DEFAULT_CINEMA_SETTINGS.lyricsBlurEnabled ? "flex" : "none";
      resetBlurMaxPx();
      extraShuffle.checked = DEFAULT_CINEMA_SETTINGS.transportExtras.includes("shuffle");
      extraRepeat.checked = DEFAULT_CINEMA_SETTINGS.transportExtras.includes("repeat");
      transportSide.value = DEFAULT_CINEMA_SETTINGS.transportSide;
      preventScreensaver.checked = DEFAULT_CINEMA_SETTINGS.preventScreensaver;
      vinylCover.checked = DEFAULT_CINEMA_SETTINGS.vinylCoverEnabled;
    });
  }

  const outputDeviceSelect = container.querySelector<HTMLSelectElement>("#output-device-select")!;
  const onDeviceConnectSelect = container.querySelector<HTMLSelectElement>("#on-device-connect")!;
  const onDeviceDisconnectSelect = container.querySelector<HTMLSelectElement>("#on-device-disconnect")!;
  const onDeviceChangeHint = container.querySelector<HTMLDivElement>("#on-device-change-hint")!;
  function syncOnDeviceChangeAvailability() {
    const hasManualDevice = !!getOutputDevice();
    onDeviceConnectSelect.disabled = hasManualDevice;
    onDeviceDisconnectSelect.disabled = hasManualDevice;
    onDeviceChangeHint.style.display = hasManualDevice ? "block" : "none";
  }
  api.listOutputDevices().then((devices) => {
    const current = getOutputDevice();
    for (const d of devices) {
      const opt = document.createElement("option");
      opt.value = d;
      opt.textContent = d;
      outputDeviceSelect.appendChild(opt);
    }
    // Si el dispositivo guardado ya no está en la lista (se desconectó), se
    // deja igual seleccionado a mano — así el usuario ve cuál eligió, en
    // vez de que la selección "vuelva" silenciosamente al predeterminado.
    if (current && !devices.includes(current)) {
      const opt = document.createElement("option");
      opt.value = current;
      opt.textContent = `${current} (no disponible ahora)`;
      outputDeviceSelect.appendChild(opt);
    }
    outputDeviceSelect.value = current ?? "";
  });
  outputDeviceSelect.addEventListener("change", () => {
    setOutputDevice(outputDeviceSelect.value || null);
    syncOnDeviceChangeAvailability();
  });
  // Punto 118 (ronda H): esto vivía como un único selector compartido entre
  // "se conectó un dispositivo nuevo" y "se desconectó el que sonaba" — acá
  // se separan en dos preferencias independientes. La primera vez que
  // corre esto para un usuario que ya tenía la config vieja
  // ("sonora:onDeviceChange"), se migra a las dos claves nuevas con un
  // mapeo que preserva el comportamiento previo tal cual sonaba.
  const legacyOnDeviceChange = localStorage.getItem("sonora:onDeviceChange");
  if (legacyOnDeviceChange !== null) {
    if (localStorage.getItem("sonora:onDeviceConnect") === null) {
      localStorage.setItem("sonora:onDeviceConnect", legacyOnDeviceChange === "ignore" ? "ignore" : "follow");
    }
    if (localStorage.getItem("sonora:onDeviceDisconnect") === null) {
      localStorage.setItem("sonora:onDeviceDisconnect", legacyOnDeviceChange);
    }
    localStorage.removeItem("sonora:onDeviceChange");
  }
  onDeviceConnectSelect.value = localStorage.getItem("sonora:onDeviceConnect") ?? "follow";
  onDeviceConnectSelect.addEventListener("change", () =>
    localStorage.setItem("sonora:onDeviceConnect", onDeviceConnectSelect.value)
  );
  onDeviceDisconnectSelect.value = localStorage.getItem("sonora:onDeviceDisconnect") ?? "follow";
  onDeviceDisconnectSelect.addEventListener("change", () =>
    localStorage.setItem("sonora:onDeviceDisconnect", onDeviceDisconnectSelect.value)
  );
  syncOnDeviceChangeAvailability();
  registerReset("sound", () => {
    setOutputDevice(null);
    outputDeviceSelect.value = "";
    syncOnDeviceChangeAvailability();
    onDeviceConnectSelect.value = "follow";
    onDeviceConnectSelect.dispatchEvent(new Event("change"));
    onDeviceDisconnectSelect.value = "follow";
    onDeviceDisconnectSelect.dispatchEvent(new Event("change"));
  });

  const showSeekDialToggle = container.querySelector<HTMLInputElement>("#show-seek-dial")!;
  showSeekDialToggle.checked = getShowSeekDial();
  showSeekDialToggle.addEventListener("change", () => saveShowSeekDial(showSeekDialToggle.checked));
  registerReset("playback", () => {
    showSeekDialToggle.checked = true;
    showSeekDialToggle.dispatchEvent(new Event("change"));
  });

  const seekBarStyleSelect = container.querySelector<HTMLSelectElement>("#seek-bar-style-select")!;
  const reactiveVizConfigWrap = container.querySelector<HTMLDivElement>("#reactive-viz-config-wrap")!;
  const waveformVizConfigWrap = container.querySelector<HTMLDivElement>("#waveform-viz-config-wrap")!;
  const lineVizConfigWrap = container.querySelector<HTMLDivElement>("#line-viz-config-wrap")!;
  seekBarStyleSelect.value = getSeekBarStyle();
  reactiveVizConfigWrap.style.display = getSeekBarStyle() === "reactive" ? "block" : "none";
  waveformVizConfigWrap.style.display = getSeekBarStyle() === "waveform" ? "block" : "none";
  lineVizConfigWrap.style.display = getSeekBarStyle() === "line" ? "block" : "none";
  seekBarStyleSelect.addEventListener("change", () => {
    const style = seekBarStyleSelect.value as SeekBarStyle;
    saveSeekBarStyle(style);
    reactiveVizConfigWrap.style.display = style === "reactive" ? "block" : "none";
    waveformVizConfigWrap.style.display = style === "waveform" ? "block" : "none";
    lineVizConfigWrap.style.display = style === "line" ? "block" : "none";
  });
  registerReset("playback", () => {
    seekBarStyleSelect.value = "line";
    seekBarStyleSelect.dispatchEvent(new Event("change"));
  });

  const reactiveViz = getReactiveVizSettings();
  let resetReactiveBars = () => {};
  container.querySelector<HTMLDivElement>("#reactive-viz-bars-slot")!.appendChild(
    createDragScrubber({
      min: 3,
      max: 16,
      step: 1,
      unit: "px",
      value: reactiveViz.barWidthPx,
      defaultValue: DEFAULT_REACTIVE_VIZ_SETTINGS.barWidthPx,
      onChange: (v) => saveReactiveVizSettings({ barWidthPx: v }),
      onReady: ({ reset }) => (resetReactiveBars = reset),
    })
  );
  let resetReactiveSensitivity = () => {};
  container.querySelector<HTMLDivElement>("#reactive-viz-sensitivity-slot")!.appendChild(
    createDragScrubber({
      min: 0.5,
      max: 4,
      step: 0.1,
      decimals: 1,
      value: reactiveViz.sensitivity,
      defaultValue: DEFAULT_REACTIVE_VIZ_SETTINGS.sensitivity,
      onChange: (v) => saveReactiveVizSettings({ sensitivity: v }),
      onReady: ({ reset }) => (resetReactiveSensitivity = reset),
    })
  );
  let resetReactiveDecay = () => {};
  container.querySelector<HTMLDivElement>("#reactive-viz-decay-slot")!.appendChild(
    createDragScrubber({
      min: 0.05,
      max: 0.4,
      step: 0.01,
      decimals: 2,
      value: reactiveViz.decaySpeed,
      defaultValue: DEFAULT_REACTIVE_VIZ_SETTINGS.decaySpeed,
      onChange: (v) => saveReactiveVizSettings({ decaySpeed: v }),
      onReady: ({ reset }) => (resetReactiveDecay = reset),
    })
  );
  registerReset("playback", () => {
    resetReactiveBars();
    resetReactiveSensitivity();
    resetReactiveDecay();
  });

  // Punto 7 (reporte del usuario): mismos 3 sliders que el visualizador
  // reactivo de arriba, pero para el otro estilo de barra ("onda de la
  // canción") — antes no tenía ningún ajuste propio.
  const waveformViz = getWaveformVizSettings();
  let resetWaveformBars = () => {};
  container.querySelector<HTMLDivElement>("#waveform-viz-bars-slot")!.appendChild(
    createDragScrubber({
      min: 2,
      max: 12,
      step: 1,
      unit: "px",
      value: waveformViz.barWidthPx,
      defaultValue: DEFAULT_WAVEFORM_VIZ_SETTINGS.barWidthPx,
      onChange: (v) => saveWaveformVizSettings({ barWidthPx: v }),
      onReady: ({ reset }) => (resetWaveformBars = reset),
    })
  );
  let resetWaveformAmplitude = () => {};
  container.querySelector<HTMLDivElement>("#waveform-viz-amplitude-slot")!.appendChild(
    createDragScrubber({
      min: 0.5,
      max: 2.5,
      step: 0.1,
      decimals: 1,
      value: waveformViz.amplitude,
      defaultValue: DEFAULT_WAVEFORM_VIZ_SETTINGS.amplitude,
      onChange: (v) => saveWaveformVizSettings({ amplitude: v }),
      onReady: ({ reset }) => (resetWaveformAmplitude = reset),
    })
  );
  let resetWaveformGap = () => {};
  container.querySelector<HTMLDivElement>("#waveform-viz-gap-slot")!.appendChild(
    createDragScrubber({
      min: 0,
      max: 0.6,
      step: 0.05,
      decimals: 2,
      value: waveformViz.gapRatio,
      defaultValue: DEFAULT_WAVEFORM_VIZ_SETTINGS.gapRatio,
      onChange: (v) => saveWaveformVizSettings({ gapRatio: v }),
      onReady: ({ reset }) => (resetWaveformGap = reset),
    })
  );
  registerReset("playback", () => {
    resetWaveformBars();
    resetWaveformAmplitude();
    resetWaveformGap();
  });

  // Punto 7 (continuación, reporte del usuario): la línea clásica ahora
  // también tiene sus propios 3 ajustes, mismo criterio que arriba.
  const lineViz = getLineVizSettings();
  let resetLineHandle = () => {};
  container.querySelector<HTMLDivElement>("#line-viz-handle-slot")!.appendChild(
    createDragScrubber({
      min: 0,
      max: 20,
      step: 1,
      value: lineViz.handleSize,
      defaultValue: DEFAULT_LINE_VIZ_SETTINGS.handleSize,
      onChange: (v) => saveLineVizSettings({ handleSize: v }),
      onReady: ({ reset }) => (resetLineHandle = reset),
    })
  );
  let resetLineGlow = () => {};
  container.querySelector<HTMLDivElement>("#line-viz-glow-slot")!.appendChild(
    createDragScrubber({
      min: 0,
      max: 20,
      step: 1,
      value: lineViz.glowStrength,
      defaultValue: DEFAULT_LINE_VIZ_SETTINGS.glowStrength,
      onChange: (v) => saveLineVizSettings({ glowStrength: v }),
      onReady: ({ reset }) => (resetLineGlow = reset),
    })
  );
  let resetLineRadius = () => {};
  container.querySelector<HTMLDivElement>("#line-viz-radius-slot")!.appendChild(
    createDragScrubber({
      min: 0,
      max: 12,
      step: 1,
      value: lineViz.roundness,
      defaultValue: DEFAULT_LINE_VIZ_SETTINGS.roundness,
      onChange: (v) => saveLineVizSettings({ roundness: v }),
      onReady: ({ reset }) => (resetLineRadius = reset),
    })
  );
  registerReset("playback", () => {
    resetLineHandle();
    resetLineGlow();
    resetLineRadius();
  });

  const bitPerfectToggle = container.querySelector<HTMLInputElement>("#bit-perfect-toggle")!;
  bitPerfectToggle.checked = getBitPerfectEnabled();
  bitPerfectToggle.addEventListener("change", () => setBitPerfectEnabled(bitPerfectToggle.checked));
  registerReset("sound", () => {
    bitPerfectToggle.checked = false;
    bitPerfectToggle.dispatchEvent(new Event("change"));
  });

  const volNorm = container.querySelector<HTMLInputElement>("#volume-normalization")!;
  const volNormGainWrap = container.querySelector<HTMLDivElement>("#volume-normalization-gain-wrap")!;
  volNorm.checked = localStorage.getItem("sonora:volumeNormalization") === "true";
  volNormGainWrap.style.display = volNorm.checked ? "block" : "none";
  volNorm.addEventListener("change", () => {
    localStorage.setItem("sonora:volumeNormalization", String(volNorm.checked));
    api.setVolumeNormalization(volNorm.checked);
    // Punto (reporte del usuario): la ganancia extra es "además de la
    // normalización automática" — sin la normalización prendida no hace
    // nada (ver process() en eq.rs, corta antes de tocar ese gain), así
    // que no tiene sentido dejarla a la vista mientras está apagada.
    volNormGainWrap.style.display = volNorm.checked ? "block" : "none";
  });

  // Punto 124 (ronda H): además de prender/apagar la normalización
  // automática, un ajuste manual de ganancia encima de eso (subir o bajar
  // todo en general) para quien la sienta pareja pero le queda floja o
  // fuerte en su equipo.
  const volNormGainSlot = container.querySelector<HTMLDivElement>("#volume-normalization-gain-slot")!;
  let resetVolNormGain = () => {};
  volNormGainSlot.appendChild(
    createDragScrubber({
      min: -12,
      max: 12,
      step: 0.5,
      unit: "dB",
      value: Number(localStorage.getItem("sonora:volumeNormalizationGainDb") ?? "0"),
      defaultValue: 0,
      onChange: (v) => {
        localStorage.setItem("sonora:volumeNormalizationGainDb", String(v));
        api.setVolumeNormalizationGain(v);
      },
      onReady: ({ reset }) => (resetVolNormGain = reset),
    })
  );
  registerReset("sound", () => {
    volNorm.checked = false;
    volNorm.dispatchEvent(new Event("change"));
    resetVolNormGain();
  });

  const crossfadeManualWrap = container.querySelector<HTMLDivElement>("#crossfade-manual-wrap")!;
  function syncCrossfadeManualWrapVisibility(secs: number) {
    crossfadeManualWrap.style.display = secs > 0 ? "flex" : "none";
  }
  const crossfadeSlot = container.querySelector<HTMLDivElement>("#crossfade-scrubber-slot")!;
  const initialCrossfadeSecs = Number(localStorage.getItem("sonora:crossfadeSecs") ?? "0");
  syncCrossfadeManualWrapVisibility(initialCrossfadeSecs);
  let resetCrossfadeSecs = () => {};
  crossfadeSlot.appendChild(
    createDragScrubber({
      min: 0,
      max: 8,
      step: 0.5,
      decimals: 1,
      unit: "s",
      value: initialCrossfadeSecs,
      defaultValue: 0,
      onChange: (v) => {
        localStorage.setItem("sonora:crossfadeSecs", String(v));
        // Punto (reporte del usuario): con crossfade en 0 (desactivado)
        // "aplicar también al saltar a mano" no tiene nada que aplicar.
        syncCrossfadeManualWrapVisibility(v);
      },
      onReady: ({ reset }) => (resetCrossfadeSecs = reset),
    })
  );

  const crossfadeOnManualSkip = container.querySelector<HTMLInputElement>("#crossfade-on-manual-skip")!;
  crossfadeOnManualSkip.checked = getCrossfadeOnManualSkip();
  crossfadeOnManualSkip.addEventListener("change", () => setCrossfadeOnManualSkip(crossfadeOnManualSkip.checked));
  wireStateDescription(
    crossfadeOnManualSkip,
    container.querySelector<HTMLDivElement>("#crossfade-manual-desc")!,
    "Siguiente/Anterior también cruzan el audio con crossfade, igual que la transición automática entre canciones.",
    "Siguiente/Anterior cortan seco, y el crossfade queda solo para la transición automática entre canciones."
  );
  registerReset("sound", () => {
    resetCrossfadeSecs();
    crossfadeOnManualSkip.checked = false;
    crossfadeOnManualSkip.dispatchEvent(new Event("change"));
  });

  const minimizeToMini = container.querySelector<HTMLInputElement>("#minimize-to-mini")!;
  minimizeToMini.checked = localStorage.getItem("sonora:minimizeToMini") === "true";
  minimizeToMini.addEventListener("change", () =>
    localStorage.setItem("sonora:minimizeToMini", String(minimizeToMini.checked))
  );
  registerReset("qol", () => {
    minimizeToMini.checked = false;
    minimizeToMini.dispatchEvent(new Event("change"));
  });

  const confirmDestructiveToggle = container.querySelector<HTMLInputElement>("#confirm-destructive-actions")!;
  confirmDestructiveToggle.checked = getConfirmDestructiveActions();
  confirmDestructiveToggle.addEventListener("change", () =>
    setConfirmDestructiveActions(confirmDestructiveToggle.checked)
  );
  registerReset("qol", () => {
    confirmDestructiveToggle.checked = true;
    confirmDestructiveToggle.dispatchEvent(new Event("change"));
  });

  const burnInPrevention = container.querySelector<HTMLInputElement>("#burn-in-prevention")!;
  burnInPrevention.checked = localStorage.getItem("sonora:burnInPrevention") !== "false";
  burnInPrevention.addEventListener("change", () =>
    localStorage.setItem("sonora:burnInPrevention", String(burnInPrevention.checked))
  );
  registerReset("qol", () => {
    burnInPrevention.checked = true;
    burnInPrevention.dispatchEvent(new Event("change"));
  });

  // Punto (ronda E): "Sonora Unwrapped" vivía como ítem de la barra
  // lateral principal — el usuario lo prefiere acá, dentro de Extras, en
  // vez de ocupar un lugar permanente en el menú de todos los días.
  // Punto 1 (ronda G): además, ya no se arma solo al entrar a esta pestaña
  // — requiere un clic explícito (evita calcular estadísticas que no
  // siempre hacen falta con solo entrar a Config/Extras).
  const unwrappedEmbed = container.querySelector<HTMLDivElement>("#unwrapped-embed")!;
  const openUnwrappedBtn = container.querySelector<HTMLButtonElement>("#btn-open-unwrapped")!;
  openUnwrappedBtn.addEventListener("click", () => {
    openUnwrappedBtn.style.display = "none";
    unwrappedEmbed.style.display = "";
    void renderUnwrappedPage(unwrappedEmbed);
  });

  const changeIconStatus = container.querySelector<HTMLDivElement>("#change-icon-status")!;
  const applyIconNowBtn = container.querySelector<HTMLButtonElement>("#btn-apply-icon-now")!;
  container.querySelector("#btn-change-icon")!.addEventListener("click", async () => {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Imágenes", extensions: ["png", "ico"] }],
    });
    if (!selected) return;
    try {
      await getCurrentWindow().setIcon(selected as string);
      // Punto 23: guardar la ruta para reaplicarla al arrancar (antes no
      // sobrevivía a un reinicio, ni siquiera en dev).
      localStorage.setItem("sonora:customIconPath", selected as string);
      // Además, si estamos en dev, esto deja el ícono elegido guardado en
      // icons/ para que el PRÓXIMO build también lo tenga (no cambia el
      // .exe ya compilado sin volver a buildear).
      let savedPermanently = false;
      try {
        await api.savePermanentAppIcon(selected as string);
        savedPermanently = true;
      } catch {
        // Es normal que falle en una build de producción (el comando está
        // deshabilitado ahí a propósito) — no es un error real para avisar.
      }
      // Punto 5 (ronda H, continuación): el ícono del .exe está incrustado
      // en el propio ejecutable — ninguna app puede cambiarlo sin volver a
      // compilar, es una limitación real de Windows, no una decisión de
      // acá. Lo que sí se simplifica es no tener que ir a buscar el botón
      // de "Actualizar desde el build de desarrollo" por separado: ahora
      // aparece acá mismo, listo para disparar ese mismo ciclo con un clic.
      if (savedPermanently) {
        changeIconStatus.textContent = "Listo acá. Para que quede en el programa instalado, aplicá abajo.";
        applyIconNowBtn.style.display = "";
      } else {
        changeIconStatus.textContent = "Listo por ahora, pero se pierde si se cierra sin compilar de nuevo.";
        applyIconNowBtn.style.display = "none";
      }
    } catch (err) {
      alert(`No se pudo cambiar el ícono: ${err}`);
    }
  });
  applyIconNowBtn.addEventListener("click", async () => {
    applyIconNowBtn.disabled = true;
    applyIconNowBtn.textContent = "Compilando y reiniciando...";
    try {
      await api.devUpdateRun();
    } catch (err) {
      alert(`No se pudo aplicar: ${err}`);
      applyIconNowBtn.disabled = false;
      applyIconNowBtn.innerHTML = `${icon("upload", 15)} Aplicar al programa instalado ahora`;
    }
  });

  // --- Visual (fuente + ajustes finos, puntos 27/30/31) ---
  const fontSelect = container.querySelector<HTMLSelectElement>("#font-select")!;
  const fontLockNotice = container.querySelector<HTMLDivElement>("#font-lock-notice")!;
  const customFontsList = container.querySelector<HTMLDivElement>("#custom-fonts-list")!;

  function renderFontOptions() {
    const custom = getCustomFonts();
    fontSelect.innerHTML =
      FONT_OPTIONS.map((f) => `<option value="${f}" style="font-family:'${f}', sans-serif;">${f}</option>`).join("") +
      (custom.length
        ? `<option disabled>──────────</option>` +
          custom.map((f) => `<option value="${f.name}" style="font-family:'${f.name}', sans-serif;">${f.name}</option>`).join("")
        : "");
    fontSelect.value = getFontBody() ?? "Inter";
  }
  renderFontOptions();

  function renderCustomFontsList() {
    const custom = getCustomFonts();
    customFontsList.innerHTML = custom
      .map(
        (f) => `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 10px; background:var(--color-bg); border-radius:var(--radius-sm); font-size:12.5px;">
          <span style="font-family:'${f.name}', sans-serif;">${f.name}</span>
          <button data-remove-font="${f.name}" title="Quitar" style="color:var(--color-danger);">${icon("x", 13)}</button>
        </div>`
      )
      .join("");
    customFontsList.querySelectorAll<HTMLButtonElement>("[data-remove-font]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const name = btn.dataset.removeFont!;
        removeCustomFont(name);
        if (getFontBody() === name) setFontBody(null);
        renderCustomFontsList();
        renderFontOptions();
      });
    });
  }
  renderCustomFontsList();

  container.querySelector("#btn-add-custom-font")!.addEventListener("click", async () => {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Fuentes", extensions: ["ttf", "otf", "woff", "woff2"] }],
    });
    if (!selected) return;
    const fileName = (selected as string).split(/[\\/]/).pop() ?? "fuente";
    const name = fileName.replace(/\.(ttf|otf|woff2?|TTF|OTF|WOFF2?)$/, "");
    addCustomFont({ name, path: selected as string });
    renderCustomFontsList();
    renderFontOptions();
  });

  (async () => {
    const lastThemeId = localStorage.getItem("sonora:lastThemeId");
    const builtin = await api.getBuiltinThemes();
    const importedRaw = localStorage.getItem("sonora:importedThemes");
    const imported = importedRaw ? JSON.parse(importedRaw) : [];
    const activeTheme = [...builtin, ...imported].find((t: { id: string }) => t.id === lastThemeId) ?? builtin[0];
    const lock = isFontLocked(activeTheme);
    fontSelect.disabled = lock.locked;
    if (lock.locked) {
      fontLockNotice.style.display = "block";
      fontLockNotice.textContent = lock.reason ?? "Este tema bloqueó el cambio de fuente.";
    }
  })();

  fontSelect.addEventListener("change", () => {
    setFontBody(fontSelect.value);
    document.documentElement.style.setProperty("--font-body", `"${fontSelect.value}", sans-serif`);
  });

  type FineTuneKey =
    | "cornerRadius"
    | "rowPadding"
    | "titlebarHeight"
    | "coverSize"
    | "groupThumbSize"
    | "seekBarThickness"
    | "transitionSpeed"
    | "rowFadePx";
  const fineTuneRows = container.querySelector<HTMLDivElement>("#fine-tune-rows")!;
  const fineTuneDefs: { key: FineTuneKey; label: string; min: number; max: number; step: number; fallback: number; unit: string }[] = [
    { key: "cornerRadius", label: "Radio de esquinas", min: 0, max: 20, step: 1, fallback: 10, unit: "px" },
    { key: "rowPadding", label: "Padding de filas en la biblioteca", min: 4, max: 20, step: 1, fallback: 9, unit: "px" },
    { key: "titlebarHeight", label: "Alto de la barra de título", min: 28, max: 48, step: 1, fallback: 34, unit: "px" },
    { key: "coverSize", label: "Portada en la barra de reproducción", min: 36, max: 80, step: 2, fallback: 52, unit: "px" },
    {
      key: "groupThumbSize",
      label: "Miniaturas en artista/álbum/género",
      min: 32,
      max: 72,
      step: 2,
      fallback: 44,
      unit: "px",
    },
    { key: "seekBarThickness", label: "Grosor de la barra de progreso", min: 3, max: 10, step: 1, fallback: 5, unit: "px" },
    { key: "transitionSpeed", label: "Velocidad de transiciones", min: 40, max: 300, step: 10, fallback: 120, unit: "ms" },
    { key: "rowFadePx", label: "Difuminado en los bordes de cada canción", min: 0, max: 40, step: 2, fallback: 16, unit: "px" },
  ];
  const fineTuneResets: Array<() => void> = [];
  for (const def of fineTuneDefs) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex; align-items:center; justify-content:flex-start; gap:10px; padding:8px 0; font-size:12.5px;";
    const label = document.createElement("span");
    label.textContent = def.label;
    row.appendChild(label);
    const scrubber = createDragScrubber({
      min: def.min,
      max: def.max,
      step: def.step,
      value: getAppearanceVar(def.key, def.fallback),
      unit: def.unit,
      defaultValue: def.fallback,
      onChange: (v) => setAppearanceVar(def.key, v),
      onReady: ({ reset }) => fineTuneResets.push(reset),
    });
    row.appendChild(scrubber);
    fineTuneRows.appendChild(row);
  }
  registerReset("appearance", () => fineTuneResets.forEach((reset) => reset()));

  // Punto 119/113 (bloque de personalización): negrita y scrollbars finas.
  const boldFontToggle = container.querySelector<HTMLInputElement>("#bold-font-toggle")!;
  boldFontToggle.checked = getBoldFontEnabled();
  boldFontToggle.addEventListener("change", () => setBoldFontEnabled(boldFontToggle.checked));
  registerReset("appearance", () => {
    boldFontToggle.checked = false;
    boldFontToggle.dispatchEvent(new Event("change"));
  });
  const thinScrollbarsToggle = container.querySelector<HTMLInputElement>("#thin-scrollbars-toggle")!;
  thinScrollbarsToggle.checked = getThinScrollbarsEnabled();
  thinScrollbarsToggle.addEventListener("change", () => setThinScrollbarsEnabled(thinScrollbarsToggle.checked));
  registerReset("appearance", () => {
    thinScrollbarsToggle.checked = false;
    thinScrollbarsToggle.dispatchEvent(new Event("change"));
  });

  // Punto 103: botones opcionales de la barra de título.
  const titlebarExtrasList = container.querySelector<HTMLDivElement>("#titlebar-extras-list")!;
  {
    const current = new Set(getTitlebarConfig().visible);
    const checkboxes: HTMLInputElement[] = [];
    (Object.keys(TITLEBAR_EXTRA_LABELS) as TitlebarExtraId[]).forEach((id) => {
      const row = document.createElement("label");
      row.style.cssText = "display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12.5px;";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = current.has(id);
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) current.add(id);
        else current.delete(id);
        saveTitlebarConfig({ visible: (Object.keys(TITLEBAR_EXTRA_LABELS) as TitlebarExtraId[]).filter((k) => current.has(k)) });
      });
      checkboxes.push(checkbox);
      const span = document.createElement("span");
      span.textContent = TITLEBAR_EXTRA_LABELS[id];
      row.appendChild(checkbox);
      row.appendChild(span);
      titlebarExtrasList.appendChild(row);
    });
    registerReset("appearance", () => {
      current.clear();
      DEFAULT_TITLEBAR_CONFIG.visible.forEach((id) => current.add(id));
      saveTitlebarConfig({ visible: [...DEFAULT_TITLEBAR_CONFIG.visible] });
      (Object.keys(TITLEBAR_EXTRA_LABELS) as TitlebarExtraId[]).forEach((id, i) => {
        checkboxes[i].checked = current.has(id);
      });
    });
  }

  // --- Reproductor (orden de botones + info extra, punto 45) ---
  const buttonOrderList = container.querySelector<HTMLDivElement>("#button-order-list")!;
  let buttonOrder = getButtonOrder();
  const buttonVisibility = getButtonVisibility();

  function renderButtonOrderList() {
    buttonOrderList.innerHTML = "";
    buttonOrder.forEach((id) => {
      const isEssential = (ALWAYS_VISIBLE_BUTTONS as string[]).includes(id);
      const row = document.createElement("div");
      row.dataset.dragKey = id;
      row.className = "drag-reorder-row";
      row.innerHTML = `
        <span class="drag-reorder-row__handle">${icon("gripVertical", 15)}</span>
        <label class="checkbox" title="${isEssential ? "Siempre visible (imprescindible para controlar la reproducción)" : "Mostrar en la barra"}">
          <input type="checkbox" ${buttonVisibility[id] ? "checked" : ""} ${isEssential ? "disabled" : ""} /><span></span>
        </label>
        <span style="flex:1; ${isEssential ? "opacity:0.6;" : ""}">${BUTTON_LABELS[id]}${isEssential ? " (siempre visible)" : ""}</span>
      `;
      row.querySelector("input")?.addEventListener("change", (e) => {
        buttonVisibility[id] = (e.target as HTMLInputElement).checked;
        saveButtonVisibility(buttonVisibility);
      });
      buttonOrderList.appendChild(row);
    });
    // Punto 9: drag & drop real en vez de subir/bajar.
    wireDragReorder(buttonOrderList, buttonOrder, (newOrder) => {
      buttonOrder = newOrder;
      saveButtonOrder(buttonOrder);
      renderButtonOrderList();
    });
    const hint = document.createElement("div");
    hint.style.cssText = "font-size:11.5px; color:var(--color-text-secondary); margin-top:6px;";
    hint.textContent = "Mostrar/ocultar se ve al toque. El orden se acomoda al reiniciar la app.";
    buttonOrderList.appendChild(hint);
  }
  renderButtonOrderList();
  registerReset("playback", () => {
    buttonOrder = [...DEFAULT_BUTTON_ORDER];
    saveButtonOrder(buttonOrder);
    Object.assign(buttonVisibility, DEFAULT_VISIBILITY);
    saveButtonVisibility(buttonVisibility);
    renderButtonOrderList();
  });

  const extraInfoList = container.querySelector<HTMLDivElement>("#extra-info-list")!;
  const extraFields = getExtraInfoFields();
  const EXTRA_INFO_LABELS: [keyof ExtraInfoFields, string][] = [
    ["album", "Álbum"],
    ["year", "Año"],
    ["genre", "Género"],
    ["quality", "Calidad (sample rate / bit / bitrate)"],
  ];
  const extraInfoCheckboxes: [keyof ExtraInfoFields, HTMLInputElement][] = [];
  for (const [key, label] of EXTRA_INFO_LABELS) {
    const row = document.createElement("label");
    row.style.cssText = "display:flex; align-items:center; gap:10px; cursor:pointer;";
    row.innerHTML = `<input type="checkbox" ${extraFields[key] ? "checked" : ""} /><span>${label}</span>`;
    const input = row.querySelector("input")!;
    input.addEventListener("change", (e) => {
      extraFields[key] = (e.target as HTMLInputElement).checked;
      saveExtraInfoFields(extraFields);
    });
    extraInfoCheckboxes.push([key, input]);
    extraInfoList.appendChild(row);
  }
  registerReset("playback", () => {
    Object.assign(extraFields, DEFAULT_EXTRA_INFO);
    saveExtraInfoFields(extraFields);
    extraInfoCheckboxes.forEach(([key, input]) => (input.checked = extraFields[key]));
  });

  // Punto 100 (ronda H): mismo patrón que la lista de auto-playlists de
  // arriba — una sola lista con TODOS los campos posibles, cada uno con su
  // checkbox y arrastrable; tildar y ordenar es la misma acción.
  const sidePanelInfoList = container.querySelector<HTMLDivElement>("#side-panel-info-list")!;
  function renderSidePanelFieldsConfig() {
    const active = getSidePanelFieldOrder();
    const displayOrder = [...active, ...ALL_SIDE_PANEL_FIELDS.filter((f) => !active.includes(f))];

    sidePanelInfoList.innerHTML = "";
    displayOrder.forEach((field) => {
      const row = document.createElement("div");
      row.dataset.dragKey = field;
      row.className = "drag-reorder-row";
      row.innerHTML = `
        <span class="drag-reorder-row__handle">${icon("gripVertical", 15)}</span>
        <label class="checkbox"><input type="checkbox" ${active.includes(field) ? "checked" : ""} /><span></span></label>
        <span style="flex:1;">${SIDE_PANEL_FIELD_LABELS[field]}</span>
      `;
      row.querySelector("input")!.addEventListener("change", (e) => {
        const checked = (e.target as HTMLInputElement).checked;
        const current = getSidePanelFieldOrder();
        if (checked && !current.includes(field)) saveSidePanelFieldOrder([...current, field]);
        else if (!checked) saveSidePanelFieldOrder(current.filter((f) => f !== field));
      });
      sidePanelInfoList.appendChild(row);
    });

    wireDragReorder(sidePanelInfoList, displayOrder, (newOrder) => {
      const activeSet = new Set(getSidePanelFieldOrder());
      saveSidePanelFieldOrder(newOrder.filter((f) => activeSet.has(f)));
    });
  }
  renderSidePanelFieldsConfig();
  registerReset("playback", () => {
    saveSidePanelFieldOrder([...DEFAULT_SIDE_PANEL_FIELD_ORDER]);
    renderSidePanelFieldsConfig();
  });

  // Punto 101 (ronda H): lista completa de atajos de teclado, agrupada. Cada
  // acción muestra sus teclas asignadas (puede tener varias a la vez) como
  // chips con una "x" para sacarlas, más un botón "+" que captura la
  // próxima tecla que se apriete. Un combo ya usado en OTRA acción no se
  // deja asignar (evitaría que las dos disparen a la vez, sin forma de
  // saber cuál "ganó") — hay que sacarlo de ahí primero.
  const shortcutsList = container.querySelector<HTMLDivElement>("#shortcuts-list")!;
  function renderShortcutsList() {
    shortcutsList.innerHTML = "";
    const groups = [...new Set(SHORTCUT_ACTIONS.map((a) => a.group))];
    for (const group of groups) {
      const groupLabel = document.createElement("div");
      groupLabel.className = "settings-group-label";
      groupLabel.style.marginTop = "4px";
      groupLabel.textContent = group;
      shortcutsList.appendChild(groupLabel);

      for (const def of SHORTCUT_ACTIONS.filter((a) => a.group === group)) {
        const row = document.createElement("div");
        row.style.cssText =
          "display:flex; align-items:center; justify-content:space-between; gap:12px; padding:9px 0; border-bottom:1px solid var(--color-border);";
        const keys = getShortcutKeys(def.id);
        row.innerHTML = `
          <span style="font-size:12.5px;">${def.label}</span>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;" data-keys-wrap></div>
        `;
        const keysWrap = row.querySelector<HTMLDivElement>("[data-keys-wrap]")!;
        for (const combo of keys) {
          const chip = document.createElement("span");
          chip.style.cssText =
            "display:inline-flex; align-items:center; gap:6px; padding:3px 8px; border-radius:var(--radius-sm); background:var(--color-bg); border:1px solid var(--color-border); font-family:var(--font-mono, monospace); font-size:11.5px;";
          chip.innerHTML = `<span>${comboToDisplay(combo)}</span><button type="button" style="color:var(--color-text-secondary); line-height:1;" title="Quitar">${icon("x", 11)}</button>`;
          chip.querySelector("button")!.addEventListener("click", () => {
            removeShortcutKey(def.id, combo);
            renderShortcutsList();
          });
          keysWrap.appendChild(chip);
        }
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "btn-secondary";
        addBtn.style.cssText = "padding:3px 8px; font-size:11.5px;";
        addBtn.textContent = "+";
        addBtn.title = "Agregar tecla";
        addBtn.addEventListener("click", () => {
          addBtn.textContent = "Presioná una tecla…";
          addBtn.disabled = true;
          const onKey = (e: KeyboardEvent) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Escape") {
              cleanup();
              renderShortcutsList();
              return;
            }
            const combo = comboFromEvent(e);
            // Un modificador solo (Ctrl/Shift/Alt apretado de camino a una
            // combinación) no cuenta como tecla final — se sigue esperando
            // en vez de cortar la captura ahí.
            if (!combo) return;
            cleanup();
            const conflict = findConflict(combo, def.id);
            if (conflict) {
              const conflictLabel = SHORTCUT_ACTIONS.find((a) => a.id === conflict)?.label ?? conflict;
              addBtn.textContent = `Ya usada en "${conflictLabel}"`;
              window.setTimeout(renderShortcutsList, 1800);
              return;
            }
            addShortcutKey(def.id, combo);
            renderShortcutsList();
          };
          const cleanup = () => window.removeEventListener("keydown", onKey, true);
          window.addEventListener("keydown", onKey, true);
        });
        keysWrap.appendChild(addBtn);
        // Punto 132 (reporte del usuario): reset por control puntual —
        // vuelve esta acción sola a su tecla/combo por defecto.
        const resetBtn = document.createElement("button");
        resetBtn.type = "button";
        resetBtn.title = "Restablecer a la tecla por defecto";
        resetBtn.style.cssText = "color:var(--color-text-secondary); display:flex; align-items:center; padding:2px;";
        resetBtn.innerHTML = icon("rotateCcw", 13);
        resetBtn.addEventListener("click", () => {
          resetShortcut(def.id);
          renderShortcutsList();
        });
        keysWrap.appendChild(resetBtn);
        shortcutsList.appendChild(row);
      }
    }
  }
  renderShortcutsList();
  registerReset("shortcuts", () => {
    for (const def of SHORTCUT_ACTIONS) resetShortcut(def.id);
    renderShortcutsList();
  });

  // Punto 133: un <select> por botón SMTC (los que Windows ya separó de los
  // gestos del auricular Bluetooth), reusando el mismo catálogo de acciones
  // que los atajos de teclado.
  const bluetoothGesturesList = container.querySelector<HTMLDivElement>("#bluetooth-gestures-list")!;
  function renderBluetoothGesturesList() {
    bluetoothGesturesList.innerHTML = "";
    const gestures = getBluetoothGestures();
    (Object.keys(SMTC_BUTTON_LABELS) as SmtcButtonId[]).forEach((button) => {
      const row = document.createElement("div");
      row.style.cssText = "display:flex; align-items:center; justify-content:space-between; gap:12px;";
      row.innerHTML = `<span style="font-size:12.5px;">${SMTC_BUTTON_LABELS[button]}</span>`;
      const select = document.createElement("select");
      select.style.cssText =
        "padding:6px 8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary); max-width:260px;";
      for (const def of SHORTCUT_ACTIONS) {
        const opt = document.createElement("option");
        opt.value = def.id;
        opt.textContent = def.label;
        select.appendChild(opt);
      }
      select.value = gestures[button];
      select.addEventListener("change", () => {
        setBluetoothGesture(button, select.value as ShortcutActionId);
      });
      row.appendChild(select);
      bluetoothGesturesList.appendChild(row);
    });
  }
  renderBluetoothGesturesList();
  registerReset("shortcuts", () => {
    (Object.keys(SMTC_BUTTON_LABELS) as SmtcButtonId[]).forEach((button) => resetBluetoothGesture(button));
    renderBluetoothGesturesList();
  });

  const miniPlayerInfoList = container.querySelector<HTMLDivElement>("#mini-player-info-list")!;
  const miniPlayerCfg = getMiniPlayerConfig();
  const MINI_PLAYER_LABELS: [keyof MiniPlayerConfig, string][] = [
    ["showCover", "Portada"],
    ["showTitle", "Título"],
    ["showArtist", "Artista"],
    ["showAlbum", "Álbum"],
    ["showExtra", "Línea de álbum/año/género/calidad"],
  ];
  const miniPlayerCheckboxes: [keyof MiniPlayerConfig, HTMLInputElement][] = [];
  for (const [key, label] of MINI_PLAYER_LABELS) {
    const row = document.createElement("label");
    row.style.cssText = "display:flex; align-items:center; gap:10px; cursor:pointer;";
    row.innerHTML = `<input type="checkbox" ${miniPlayerCfg[key] ? "checked" : ""} /><span>${label}</span>`;
    const input = row.querySelector("input")!;
    input.addEventListener("change", (e) => {
      miniPlayerCfg[key] = (e.target as HTMLInputElement).checked;
      saveMiniPlayerConfig(miniPlayerCfg);
    });
    miniPlayerCheckboxes.push([key, input]);
    miniPlayerInfoList.appendChild(row);
  }
  registerReset("qol", () => {
    Object.assign(miniPlayerCfg, DEFAULT_MINI_PLAYER_CONFIG);
    saveMiniPlayerConfig(miniPlayerCfg);
    miniPlayerCheckboxes.forEach(([key, input]) => (input.checked = miniPlayerCfg[key]));
  });

  const devUpdateStatus = container.querySelector<HTMLDivElement>("#dev-update-status")!;
  const devUpdateCheckBtn = container.querySelector<HTMLButtonElement>("#dev-update-check-btn")!;
  const devUpdateRunBtn = container.querySelector<HTMLButtonElement>("#dev-update-run-btn")!;

  devUpdateCheckBtn.addEventListener("click", async () => {
    devUpdateCheckBtn.disabled = true;
    devUpdateStatus.textContent = "Buscando cambios...";
    devUpdateRunBtn.style.display = "none";
    try {
      const status = await api.devUpdateCheck();
      if (!status.dev_dir_found) {
        devUpdateStatus.textContent = "No se encontró la carpeta de desarrollo en esta máquina.";
      } else if (!status.install_dir_found) {
        devUpdateStatus.textContent = "No se encontró el build instalado para actualizar.";
      } else if (status.has_changes) {
        devUpdateStatus.textContent = "Hay cambios sin compilar en la versión de desarrollo.";
        devUpdateRunBtn.style.display = "";
      } else {
        devUpdateStatus.textContent = "Ya estás en la última versión.";
      }
    } catch (e) {
      devUpdateStatus.textContent = `Error al buscar cambios: ${e}`;
    } finally {
      devUpdateCheckBtn.disabled = false;
    }
  });

  devUpdateRunBtn.addEventListener("click", async () => {
    devUpdateRunBtn.disabled = true;
    devUpdateStatus.textContent = "Cerrando Sonora y compilando en una ventana aparte...";
    try {
      await api.devUpdateRun();
      devUpdateStatus.textContent = "Sonora se cerrará en un momento. Revisá la ventana de la consola para ver el progreso.";
    } catch (e) {
      devUpdateStatus.textContent = `Error al actualizar: ${e}`;
      devUpdateRunBtn.disabled = false;
    }
  });
}
