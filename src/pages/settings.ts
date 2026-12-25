import { open } from "@tauri-apps/plugin-dialog";
import { getIconAnimationsEnabled, setIconAnimationsEnabled } from "../lib/motion";
import { escapeHtml } from "../lib/escape-html";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import { getUpdateNotify, setUpdateNotify } from "../lib/update-prompt";
import { getVersion } from "@tauri-apps/api/app";
import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../lib/invoke";
import { showNotice } from "../lib/notice-dialog";
import { createDragScrubber } from "../components/drag-scrubber";
import { wireDragReorder } from "../lib/drag-reorder";
import { getMinFileSizeKb, setMinFileSizeKb } from "../lib/scan-config";
import { getTaskbarExtraButtons, setTaskbarExtraButtons } from "../lib/taskbar-buttons-config";
import { getConfirmDestructiveActions, setConfirmDestructiveActions } from "../lib/confirmations-config";
import { confirmDestructiveAction } from "../components/confirm-dialog";
import { deferEffect } from "../lib/settings-pending";
import { buildCurrentFile, buildTemplate, currentLanguage, languageChoice, languageOptions, listLanguages, reloadLanguages, setLanguage, t, tr } from "../lib/i18n";
import { createCommandBox } from "../lib/command-box";
import { getLyricsOnline, setLyricsOnline, getLyricsSearch, setLyricsSearch, getShareLyricsChoice, setShareLyricsChoice } from "../lib/lyrics-online-config";
import {
  getRememberSession,
  setRememberSession,
  getAutoResumePlayback,
  setAutoResumePlayback,
} from "../lib/session-store";
import { getLibraryViewMode, setLibraryViewMode } from "../lib/library-view-config";
import { getUiScale, setUiScale, UI_SCALE_OPTIONS, type UiScale } from "../lib/ui-scale-config";
import { getCrossfadeOnManualSkip, setCrossfadeOnManualSkip } from "../lib/crossfade-config";
import { mountSharingPanel } from "../components/sharing-panel";
import { applySettings, exportSettingsToFile, pickSettingsFile } from "../lib/settings-backup";
import { getGapless, getReplayGainMode, setGapless, setReplayGainMode, type ReplayGainMode } from "../lib/playback-config";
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
  isBluetoothRemapOn,
  setBluetoothRemapOn,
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
import { reveal } from "../lib/reveal";
import { icon } from "../lib/icons";
import {
  addPlaylist,
  getVisiblePlaylists,
  setPlaylistColor,
  setPlaylistIcon,
  setPlaylistSibling,
  setPlaylistDescription,
  setPlaylistName,
  resetPlaylistCustomization,
  createNewNormalPlaylist,
  deleteNormalPlaylist,
  getPlaylistsMode,
  setPlaylistsMode,
  getAppliedPlaylistsMode,
  applyPlaylistsMode,
  countExternalPlaylistFiles,
  type PlaylistsMode,
  PLAYLIST_ICON_OPTIONS,
  type PlaylistIconName,
  type PlaylistRef,
} from "../lib/playlists-store";
import { showCreatePlaylistDialog } from "../lib/create-playlist-dialog";
import {
  getCinemaSettings,
  type CinemaAutoSwitchMode,
  saveCinemaSettings,
  DEFAULT_CINEMA_SETTINGS,
  type CinemaTransportExtraId,
  type CinemaVisualizerEngine,
  type CinemaVisualizerQuality,
  type CinemaSettings,
} from "../lib/cinema-config";
import { createCinemaModeOptions } from "../components/cinema-modes";
import {
  AVAILABLE_BROWSE_FIELDS,
  getBrowseCategories,
  saveBrowseCategories,
  getBrowseFieldDef,
  DEFAULT_CATEGORIES as DEFAULT_BROWSE_CATEGORIES,
} from "../lib/browse-categories-config";
import {
  AVAILABLE_SMART_NAV,
  getSmartNavItems,
  saveSmartNavItems,
  getSmartNavDef,
  DEFAULT_IDS as DEFAULT_SMART_NAV_IDS,
} from "../lib/smart-nav-config";
import {
  getSmartPlaylistDefs,
  getSmartPlaylistDef,
  deleteSmartPlaylistDef,
  refreshSmartPlaylistFile,
} from "../lib/smart-playlist-store";
import { openSmartPlaylistEditorDialog } from "../lib/smart-playlist-editor-dialog";
import { getOutputDevice, setOutputDevice } from "../lib/output-device-config";
import {
  getSidePanelFieldOrder,
  saveSidePanelFieldOrder,
  ALL_SIDE_PANEL_FIELDS,
  SIDE_PANEL_FIELD_LABELS,
  DEFAULT_SIDE_PANEL_FIELD_ORDER,
} from "../lib/side-panel-config";
import { renderMiniPlayerSettings, resetMiniPlayerSettings } from "../components/mini-player-settings";
import { renderMiniSkinPicker } from "../components/mini-skin-picker";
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
  DEFAULT_SHOW_SEEK_DIAL,
  DEFAULT_SEEK_BAR_STYLE,
  getSeekBarStyle,
  saveSeekBarStyle,
  type ExtraInfoFields,
  type TransportButtonId,
  type SeekBarStyle,
} from "../lib/player-bar-config";
import {
  PLAYER_BAR_LAYOUTS,
  DEFAULT_PLAYER_BAR_LAYOUT,
  getPlayerBarLayout,
  setPlayerBarLayout,
  type PlayerBarLayout,
} from "../lib/player-bar-layout";
import {
  PLAY_BUTTON_STYLES,
  DEFAULT_PLAY_BUTTON_STYLE,
  getPlayButtonStyle,
  setPlayButtonStyle,
  type PlayButtonStyle,
} from "../lib/play-button-style";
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
  getTitleCoverEnabled,
  setTitleCoverEnabled,
  getSmoothScrollEnabled,
  setSmoothScrollEnabled,
  setThinScrollbarsEnabled,
} from "../lib/appearance-store";
import { getCoverColorMode, setCoverColorMode, DEFAULT_COVER_COLOR_MODE, type CoverColorMode } from "../lib/cover-color";
import { createStyledSelect, type StyledSelectOption } from "../lib/styled-select";
import { getPerformanceSetting, setPerformanceSetting, type PerformanceSetting } from "../lib/perf-mode";
import { clearSettingsSearch, searchSettings } from "../lib/settings-search";

/** Los temas importados viven en localStorage; si ese texto se dañó, la página no puede romperse: se ignora. */
function parseImportedThemes(raw: string | null): any[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}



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
/** Las secciones del menú de la izquierda: identificador, icono y nombre. */
const SETTINGS_TABS: [string, Parameters<typeof icon>[0], string][] = [
  ["library", "layoutGrid", "Biblioteca"],
  ["playlists", "listMusic", "Playlists"],
  ["playback", "play", "Reproducción"],
  ["sound", "volume2", "Sonido"],
  ["appearance", "palette", "Apariencia"],
  ["bar", "panelBottom", "Barra de reproducción"],
  ["cinema", "film", "Modo cine"],
  ["shortcuts", "keyboard", "Atajos"],
  ["qol", "settings", "General"],
  ["share", "share2", "Compartir"],
  ["credits", "heart", "Créditos"],
];
const TAB_GROUPS = SETTINGS_TABS.map(([group]) => group);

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

/** Dibujo en miniatura de cada diseño de barra: portada, texto, onda y botones. */
function barLayoutSketch(layout: PlayerBarLayout): string {
  const box = (x: number, y: number, w: number, h: number, o: number, r = 1.5) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" opacity="${o}"/>`;
  const wave = (x: number, w: number, mid: number, max: number) => {
    const n = Math.floor(w / 4);
    return Array.from({ length: n }, (_, i) => {
      const h = max * (0.3 + 0.7 * Math.abs(Math.sin(i * 0.7) * Math.cos(i * 0.23)));
      return box(x + i * 4, mid - h / 2, 2.4, h, i < n * 0.35 ? 0.95 : 0.35, 1);
    }).join("");
  };
  const dot = (x: number, y: number, r: number, o: number) => `<circle cx="${x}" cy="${y}" r="${r}" opacity="${o}"/>`;
  const buttons = (cx: number, y: number) => dot(cx - 13, y, 2.5, 0.5) + dot(cx, y, 6, 0.95) + dot(cx + 13, y, 2.5, 0.5);
  const song = (x: number, y: number, size: number) =>
    box(x, y, size, size, 0.6, 3) + box(x + size + 5, y + size / 2 - 6, 30, 4, 0.8) + box(x + size + 5, y + size / 2 + 2, 20, 4, 0.4);
  const frame = (x: number, y: number, w: number, h: number, r: number, fill = 0.07) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" opacity="${fill}"/>`;
  const body = {
    classic: frame(0, 4, 220, 40, 6) + song(8, 14, 20) + buttons(112, 17) + wave(70, 84, 34, 8) + dot(196, 24, 3, 0.5) + dot(208, 24, 3, 0.5),
    wide: frame(0, 0, 220, 48, 6) + wave(8, 204, 10, 12) + song(8, 22, 20) + buttons(116, 32) + box(172, 30, 18, 4, 0.7) + dot(198, 32, 3, 0.5) + dot(210, 32, 3, 0.5),
    line: frame(0, 10, 220, 28, 6) + song(8, 14, 20) + buttons(94, 24) + wave(118, 78, 24, 10) + dot(206, 24, 3, 0.5),
    float: frame(5, 4, 210, 40, 10, 0.16) + box(5, 4, 40, 40, 0.6, 8) + box(52, 11, 34, 4, 0.8) + box(90, 11, 18, 4, 0.4) + wave(52, 80, 31, 14) + buttons(165, 24) + dot(200, 24, 3, 0.5),
  }[layout];
  return `<svg viewBox="0 0 220 48" fill="currentColor" aria-hidden="true">${body}</svg>`;
}

/** Nombre de un campo dentro de "Por …": en minúscula, salvo en alemán (sus sustantivos van en mayúscula). */
const byFieldName = (label: string) => (currentLanguage() === "de" ? tr(label) : tr(label).toLowerCase());

export function renderSettingsPage(container: HTMLElement) {
  container.innerHTML = `
    <div class="settings-layout">
    <aside class="settings-nav">
      <div class="search-bar settings-search">
        ${icon("search", 15)}
        <input id="settings-search" placeholder="Buscar un ajuste..." autocomplete="off" aria-label="Buscar un ajuste" />
        <button type="button" class="search-bar__clear" title="Borrar búsqueda (Esc)" aria-label="Borrar búsqueda">${icon("x", 14)}</button>
      </div>
      <div class="tabs" role="tablist" aria-orientation="vertical">
        <span class="tabs__indicator" aria-hidden="true"></span>
        ${SETTINGS_TABS.map(
          ([group, iconName, label], i) =>
            `<button class="tab${i === 0 ? " is-active" : ""}" data-tab="${group}" role="tab" aria-selected="${i === 0}">${icon(iconName, 15)}<span>${label}</span></button>`
        ).join("")}
      </div>
    </aside>
    <div class="settings-content">

    <div id="tab-library" class="tab-panel" data-tab-group="library" role="tabpanel">
      <div class="panel" style="margin-bottom:16px;">
        <h2>Carpetas de música</h2>
        <div id="roots-list" style="display:flex; flex-direction:column; gap:6px; margin-bottom:14px;"></div>
        <div style="display:flex; gap:10px; flex-wrap:wrap;">
          <button id="btn-add-folder" class="btn-secondary">${icon("folderPlus", 15)} Agregar carpeta</button>
          <button id="btn-rescan" class="btn-secondary" title="Relee las etiquetas de todos los archivos.">${icon("refreshCw", 15)} Reescanear</button>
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
          Categorías de la barra lateral y su orden.
        </div>
        <div id="browse-categories-list" style="display:flex; flex-direction:column; gap:6px; margin-bottom:12px;"></div>
        <div style="display:flex; align-items:center; gap:10px;">
          <div id="browse-categories-add-slot" style="flex:1;"></div>
          <button id="browse-categories-add-btn" class="btn-secondary" title="Agregar">${icon("plus", 15)} Agregar</button>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Comportamiento al iniciar</h2>
        <div class="settings-desc" style="margin-bottom:6px;">
          Qué se muestra al abrir la app.
        </div>
        <div id="startup-view-slot" style="margin-bottom:14px;"></div>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0; border-top:1px solid var(--color-border);">
          <div>
            <span style="font-size:12.5px;">Vista de biblioteca</span>
            <div class="settings-desc" style="margin-top:2px;">Lista o cuadrícula con portadas.</div>
          </div>
          <div id="library-view-mode-slot"></div>
        </div>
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
      <div class="panel" style="margin-bottom:16px;">
        <h2>Revisar cambios en la carpeta de música</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Detecta sola los archivos agregados o quitados.
        </div>
        <div style="display:flex; align-items:center; gap:10px;">
          <div id="rescan-mode-slot"></div>
          <span id="rescan-interval-wrap" style="display:flex; align-items:center; gap:10px;">
            <input type="number" id="rescan-interval" min="10" step="10" value="120" style="width:80px; padding:8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
            <span class="settings-desc">segundos</span>
          </span>
        </div>
      </div>

    </div>

    <div id="tab-playlists" class="tab-panel" data-tab-group="playlists" role="tabpanel" style="display:none;">
      <div class="panel" style="margin-bottom:16px;">
        <h2>Auto-playlists (barra lateral)</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Marca las que quieras ver y arrastra para ordenarlas.
        </div>
        <div id="smart-nav-list" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Carpetas de playlists</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Sonora lee las playlists de la carpeta de la biblioteca (.mbp). Opcionalmente deja una copia en una carpeta externa (.m3u8).
        </div>
        <div class="settings-seg" id="playlists-mode" role="radiogroup" aria-label="Dónde guardar las playlists">
          <button type="button" role="radio" data-mode="local">Solo en la biblioteca</button>
          <button type="button" role="radio" data-mode="external">También en una carpeta externa</button>
        </div>
        <div class="settings-desc" id="playlists-mode-note" style="margin:8px 0 12px;"></div>
        <div style="display:flex; flex-direction:column; gap:10px;">
          <div>
            <div style="font-size:12.5px; margin-bottom:4px;">Carpeta de la biblioteca (.mbp)</div>
            <div style="display:flex; align-items:center; gap:8px;">
              <button id="btn-scan-playlist-local" class="btn-secondary">${icon("folderOpen", 15)} Elegir carpeta</button>
              <span id="playlist-folder-local-path" style="font-size:11.5px; color:var(--color-text-secondary);"></span>
            </div>
          </div>
          <div id="playlist-external-block">
            <div style="font-size:12.5px; margin-bottom:4px;">Carpeta externa (.m3u8)</div>
            <div style="display:flex; align-items:center; gap:8px;">
              <button id="btn-scan-playlist-external" class="btn-secondary">${icon("folderOpen", 15)} Elegir carpeta</button>
              <span id="playlist-folder-external-path" style="font-size:11.5px; color:var(--color-text-secondary);"></span>
            </div>
          </div>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Playlists agregadas</h2>
        <div id="playlists-manage-list" style="display:flex; flex-direction:column; gap:8px; margin-bottom:14px;"></div>
        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
          <button id="btn-new-playlist" class="btn-secondary">${icon("plus", 15)} Crear playlist</button>
          <button id="btn-add-playlist-file" class="btn-secondary">${icon("folderOpen", 15)} Agregar archivo puntual</button>
        </div>
      </div>
      <div class="panel">
        <h2>Playlists inteligentes</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Se arman con reglas y se actualizan al reescanear. Para crear una, usá "Crear playlist".
        </div>
        <div id="smart-playlists-list" style="display:flex; flex-direction:column; gap:8px;"></div>
      </div>
    </div>

    <div class="settings-group-label tab-panel" data-tab-group="appearance" style="display:none;">Temas</div>
    <div id="tab-themes" class="tab-panel" data-tab-group="appearance" role="tabpanel" style="display:none;"></div>

    <div id="tab-lyrics" class="tab-panel" data-tab-group="playback" role="tabpanel" style="display:none;">
      <div class="settings-group-label">Letras</div>
      <div class="panel" style="display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Scroll automático de la letra</div>
          <div class="settings-desc" style="margin-top:4px;">
            Sigue la letra sincronizada línea por línea. Sin sincronía, avanza según el porcentaje de la canción.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="lyrics-autoscroll" checked /><span></span></label>
      </div>
      <div class="panel" style="margin-top:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Buscar las letras por mí</div>
          <div class="settings-desc" style="margin-top:4px;">
            Si una canción no tiene letra, la busca en internet (LRCLIB y NetEase). Apagado, solo se usan las que ya tengas.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="lyrics-search" /><span></span></label>
      </div>
      <div class="panel" style="margin-top:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Sincronizar las letras automáticamente</div>
          <div class="settings-desc" style="margin-top:4px;">
            Reparte en el tiempo las letras sin tiempos (texto plano). Apagado, las sincronizas tú.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="lyrics-online" /><span></span></label>
      </div>
      <div class="panel" id="lyrics-share-panel" style="margin-top:16px; display:flex; align-items:center; justify-content:space-between; gap:16px;">
        <div style="min-width:0;">
          <div style="font-weight:600;">Compartir las letras con otros programas</div>
          <div class="settings-desc" style="margin-top:4px;">
            Deja una copia de la letra sincronizada en la carpeta Lyrics de tu carpeta de música, para que otros programas (por ejemplo el panel del escritorio) la encuentren.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="lyrics-share" /><span></span></label>
      </div>
      <div class="panel" id="lyrics-sync-all-panel" style="margin-top:16px; display:none; align-items:center; justify-content:space-between; gap:16px;">
        <div style="min-width:0;">
          <div style="font-weight:600;">Sincronizar todas las letras</div>
          <div class="settings-desc" style="margin-top:4px;" id="lyrics-sync-all-status">
            Busca la letra de cada canción que aún no la tiene sincronizada y la guarda junto al archivo (.lrc). Usa internet mientras dura.
          </div>
        </div>
        <button class="btn-secondary" id="lyrics-sync-all-btn" style="flex:none;">Sincronizar todas</button>
      </div>
      <div class="panel" style="margin-top:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Sincronía de la letra</div>
          <div class="settings-desc" style="margin-top:4px;">
            Corrige la letra si se ve adelantada o atrasada. Depende del dispositivo de salida.
          </div>
        </div>
        <div id="lyrics-sync-offset-slot"></div>
      </div>
    </div>

    <div id="tab-cinema" class="tab-panel" data-tab-group="cinema" role="tabpanel" style="display:none;">
      <div class="panel" style="margin-bottom:16px;">
        <h2>Al abrir el modo cine</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Con qué fondo empieza. El botón del ojo, dentro del modo cine, lo cambia en cualquier momento.
        </div>
        <div id="cinema-open-with-slot" style="width:100%; max-width:280px;"></div>
      </div>
      <div class="settings-group-label">Fondos</div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Visualizador</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Completo: presets de Butterchurn (WebGL). Liviano: dibujos sencillos que no necesitan tarjeta gráfica.
        </div>
        <div id="cinema-visualizer-engine-slot" style="width:100%; max-width:280px;"></div>
        <div style="font-size:12.5px; margin:14px 0 6px;">Calidad (resolución y cuadros por segundo)</div>
        <div id="cinema-visualizer-quality-slot" style="width:100%; max-width:280px;"></div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Cambio automático de visualizador</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Cuándo pasa solo a otro. También está en la rueda de la lista de visualizadores, dentro del modo cine.
        </div>
        <div id="cinema-autoswitch-slot" style="width:100%; max-width:280px;"></div>
        <div id="cinema-autoswitch-interval-wrap" style="display:none; align-items:center; gap:10px; margin-top:12px;">
          <input type="number" id="cinema-autoswitch-interval" min="5" max="600" step="5" style="width:70px; padding:6px 8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
          <span style="font-size:12.5px; color:var(--color-text-secondary);">segundos entre cambios</span>
        </div>
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12.5px; margin-top:14px;">
          <input type="checkbox" id="cinema-autoswitch-random" />
          <span>Reproducción aleatoria</span>
        </label>
        <div class="settings-desc" style="margin-top:6px;">
          Vale también para las flechas. Apagado, siguen el orden de la lista; prendido, saltan al azar.
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Modo portada</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          La portada en grande. Lo de cada rato también está en el botón "Ajustar portada" del modo cine.
        </div>
        <div id="cinema-cover-options"></div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Modo negro</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Solo la letra sobre un fondo tranquilo. También está en el botón "Ajustar fondo" del modo cine.
        </div>
        <div id="cinema-black-options"></div>
      </div>
      <div class="settings-group-label">Controles</div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Ocultar controles</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Los controles se ocultan tras un rato sin actividad. 0 = nunca.
        </div>
        <div style="display:flex; align-items:center; gap:10px; margin-bottom:14px;">
          <input type="number" id="cinema-autohide-secs" min="0" max="60" step="1" style="width:70px; padding:6px 8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
          <span style="font-size:12.5px; color:var(--color-text-secondary);">segundos</span>
        </div>
        <div id="cinema-wake-mode-wrap" style="display:none;">
          <div style="font-size:12.5px; margin-bottom:6px;">Vuelven a aparecer con</div>
          <div id="cinema-wake-mode-slot" style="width:100%; max-width:280px;"></div>
        </div>
      </div>
      <div class="panel" id="cinema-opacity-panel" style="margin-bottom:16px; display:none;">
        <h2>Comportamiento frente al auto-ocultado</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Los controles pueden quedar siempre semitransparentes u opacos.
        </div>
        <div id="cinema-opacity-mode-slot" style="width:100%; max-width:280px;"></div>
        <div id="cinema-semi-wrap" style="display:none; align-items:center; gap:10px; margin-top:12px;">
          <span style="font-size:12.5px; color:var(--color-text-secondary);">Visibilidad</span>
          <div id="cinema-semi-slot"></div>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <h2 style="margin-bottom:4px;">Canción siempre a la vista</h2>
          <div class="settings-desc">
            La portada, el título y el artista siguen visibles cuando los controles se ocultan.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="cinema-now-playing-always" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Botones extra en el transporte</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Botones opcionales y de qué lado van.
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
        <div id="cinema-transport-side-slot" style="width:100%; max-width:280px;"></div>
      </div>
      <div class="settings-group-label">Letra</div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Desvanecido de la letra</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Líneas de distancia a las que la letra desaparece. 0 = nunca.
        </div>
        <div style="display:flex; align-items:center; gap:10px;">
          <input type="number" id="cinema-lyrics-fade-lines" min="0" max="10" step="1" style="width:70px; padding:6px 8px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
          <span style="font-size:12.5px; color:var(--color-text-secondary);">líneas</span>
        </div>
        <label style="display:flex; align-items:center; gap:8px; cursor:pointer; font-size:12.5px; margin-top:14px;">
          <input type="checkbox" id="cinema-lyrics-blur-enabled" />
          <span>Difuminar las líneas lejanas</span>
        </label>
        <div id="cinema-lyrics-blur-wrap" style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-top:10px;">
          <span style="font-size:12.5px; color:var(--color-text-secondary);">Desenfoque máximo</span>
          <div id="cinema-lyrics-blur-slot"></div>
        </div>
      </div>
      <div class="settings-group-label">Pantalla</div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <h2 style="margin-bottom:4px;">Evitar protector de pantalla</h2>
          <div class="settings-desc">
            Evita que se apague la pantalla con el modo cine abierto.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="cinema-prevent-screensaver" /><span></span></label>
      </div>
    </div>

    <div id="tab-audio" class="tab-panel" data-tab-group="sound" role="tabpanel" style="display:none;">
      <div class="settings-group-label">Audio</div>
      <div data-windows-only class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between; gap:16px;">
        <h2 style="margin-bottom:0; display:flex; align-items:center;">Salida bit-perfecta (experimental)${infoTooltip(
          `Salida exclusiva con el formato exacto del archivo, sin el mezclador de Windows. Mientras está activa: sin ecualizador ni normalización, el volumen lo maneja el dispositivo y ninguna otra app suena. Solo FLAC, WAV, ALAC y AIFF de 16 o 24 bit. Si el dispositivo no soporta el formato, suena en modo normal. El crossfade tampoco es bit-perfecto.`
        )}</h2>
        <label class="switch"><input type="checkbox" id="bit-perfect-toggle" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Dispositivo de salida</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Por defecto sigue el dispositivo del sistema. También puedes fijar uno.
        </div>
        <div id="output-device-select-slot" style="width:100%; max-width:340px; margin-bottom:14px;"></div>
        <div style="font-size:12.5px; margin-bottom:6px;">Al conectar un dispositivo</div>
        <div id="on-device-connect-slot" style="width:100%; max-width:340px; margin-bottom:14px;"></div>
        <div style="font-size:12.5px; margin-bottom:6px;">Al desconectarse el dispositivo que suena</div>
        <div id="on-device-disconnect-slot" style="width:100%; max-width:340px;"></div>
        <div id="on-device-change-hint" style="font-size:11.5px; color:var(--color-text-secondary); margin-top:6px; display:none;">
          No aplica con un dispositivo fijado.
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Normalización de volumen</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Iguala el volumen entre canciones.
        </div>
        <label class="switch"><input type="checkbox" id="volume-normalization" /><span></span></label>
        <div id="volume-normalization-gain-wrap" style="display:none; margin-top:14px;">
          <div class="settings-desc" style="margin-bottom:8px;">
            Ganancia extra sobre la normalización.
          </div>
          <div id="volume-normalization-gain-slot"></div>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>ReplayGain${infoTooltip(
          `Usa las etiquetas de volumen que algunos archivos ya traen; no analiza el audio, así que una canción sin esas etiquetas suena igual que siempre. "Por álbum" respeta las diferencias entre las canciones de un mismo disco. Se usa en lugar de la normalización de arriba.`
        )}</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Empareja el volumen con las etiquetas de cada archivo.
        </div>
        <div id="replay-gain-slot" style="width:100%; max-width:300px;"></div>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between; gap:16px;">
        <div>
          <h2 style="margin-bottom:6px;">Sin silencios entre canciones</h2>
          <div class="settings-desc">Pega el final de una con el principio de la siguiente, como en un disco en vivo.</div>
        </div>
        <label class="switch"><input type="checkbox" id="gapless-toggle" /><span></span></label>
      </div>
      <div class="panel">
        <h2>Crossfade entre canciones</h2>
        <div class="settings-desc" style="margin-bottom:10px;">0 = desactivado. Con crossfade, las canciones se cruzan en vez de pegarse.</div>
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

    <div id="tab-visual" class="tab-panel" data-tab-group="appearance" role="tabpanel" style="display:none;">
      <div class="settings-group-label">Color</div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Color según la portada</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Tiñe el panel lateral y el modo cine con el color de la portada que suena.
        </div>
        <div id="cover-color-slot" style="width:100%; max-width:280px;"></div>
      </div>

      <div class="settings-group-label">Fuente y ajustes finos</div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Fuente</h2>
        <div id="font-lock-notice" style="display:none; color:var(--color-accent); font-size:12px; margin-bottom:10px;"></div>
        <div>
          <!-- Punto 10 (ronda D): cada <option> lleva su propia fuente aplicada
               (font-family inline) — el desplegable ya ES la vista previa,
               sin necesidad de elegir una para recién ahí ver cómo se ve. -->
          <div id="font-select-slot" style="width:100%; max-width:320px; font-size:14px;"></div>
          <button id="btn-add-custom-font" class="btn-secondary" style="margin-top:10px; display:flex;">
            ${icon("plus", 14)} Agregar fuente personalizada
          </button>
          <div id="custom-fonts-list" style="display:flex; flex-direction:column; gap:4px; margin-top:10px;"></div>
        </div>
      </div>
      <div class="panel">
        <h2>Ajustes finos</h2>
        <div class="settings-desc" style="margin-bottom:12px;">
          Anulan al tema activo. Arrastra o haz clic para escribir el valor.
        </div>
        <div id="fine-tune-rows" style="display:flex; flex-direction:column; gap:2px;"></div>
      </div>
      <div class="panel" style="margin-top:16px;">
        <h2>Texto y accesibilidad</h2>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0;">
          <div>
            <span style="font-size:12.5px;">Escala de la interfaz</span>
            <div class="settings-desc" style="margin-top:2px;">Agranda toda la interfaz y la ventana. Útil en pantallas grandes.</div>
          </div>
          <div id="ui-scale-slot"></div>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0;">
          <span style="font-size:12.5px;">Fuente en negrita</span>
          <label class="switch"><input type="checkbox" id="bold-font-toggle" /><span></span></label>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0;">
          <span style="font-size:12.5px;">Scrollbars finas</span>
          <label class="switch"><input type="checkbox" id="thin-scrollbars-toggle" /><span></span></label>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0;">
          <div>
            <span style="font-size:12.5px;">Portada junto al título</span>
            <div class="settings-desc" style="margin-top:2px;">Muestra una portada pequeña al lado del título de cada canción de la lista. Usa miniaturas livianas.</div>
          </div>
          <label class="switch"><input type="checkbox" id="title-cover-toggle" /><span></span></label>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0; gap:16px;">
          <div>
            <span style="font-size:12.5px;">Iconos animados</span>
            <div class="settings-desc" style="margin-top:2px;">Los iconos se mueven al pasar el mouse o al pulsarlos. También se quedan quietos si tu sistema pide reducir el movimiento.</div>
          </div>
          <label class="switch"><input type="checkbox" id="icon-animations-toggle" /><span></span></label>
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; padding:8px 0; gap:16px;">
          <div>
            <span style="font-size:12.5px;">Rendimiento</span>
            <div class="settings-desc" style="margin-top:2px;">El modo ligero quita desenfoques y animaciones continuas para que Sonora gaste menos en equipos modestos. Automático lo activa solo cuando hace falta.</div>
          </div>
          <div id="performance-mode-slot"></div>
        </div>
        <div id="smooth-scroll-row" style="display:flex; align-items:center; justify-content:space-between; padding:8px 0;">
          <div>
            <span style="font-size:12.5px;">Scroll suave</span>
            <div class="settings-desc" style="margin-top:2px;">Con la rueda del mouse la lista se desliza con inercia. Apagado, avanza por saltos.</div>
          </div>
          <label class="switch"><input type="checkbox" id="smooth-scroll-toggle" /><span></span></label>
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

    <div id="tab-player" class="tab-panel" data-tab-group="playback" role="tabpanel" style="display:none;">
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
            <div class="settings-desc" style="font-size: var(--text-caption); margin-top:4px;">Colas muy grandes usan el azar de siempre, sin pesar.</div>
          </div>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <h2 style="margin-bottom:4px;">Modo de repetir (botón)</h2>
          <div id="repeat-button-mode-desc" class="settings-desc"></div>
          <div style="color:var(--color-text-secondary); font-size: var(--text-caption); margin-top:4px;">
            Aplica al botón y a la barra de tareas. El atajo siempre alterna los tres modos.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="repeat-button-mode" /><span></span></label>
      </div>
      <div data-windows-only class="panel" style="margin-bottom:16px;">
        <h2>Vista previa en la barra de tareas (Windows)</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Anterior, pausa y siguiente siempre están. Estos son opcionales.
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
      <div class="panel" style="margin-top:16px;">
        <h2>Info en el panel lateral</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Qué mostrar arriba del panel lateral. Marca y arrastra para ordenar.
        </div>
        <div id="side-panel-info-list" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>
    </div>

    <div id="tab-bar" class="tab-panel" data-tab-group="bar" role="tabpanel" style="display:none;">
      <div class="panel" id="settings-bar-layout" style="margin-bottom:16px;">
        <h2>Diseño de la barra</h2>
        <div class="settings-desc" style="margin-bottom:12px;">
          Cómo se reparten la portada, los botones y la onda. Se aplica al momento.
        </div>
        <div class="bar-layout-grid" id="bar-layout-grid" role="radiogroup" aria-label="Diseño de la barra"></div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Estilo del botón de reproducir</h2>
        <div class="settings-desc" style="margin-bottom:12px;">
          Cómo se ve el botón central de la barra de reproducción. Manda sobre el aspecto de cada tema.
        </div>
        <div class="play-style-grid" id="play-style-grid" role="radiogroup" aria-label="Estilo del botón de reproducir"></div>
      </div>

      <div class="settings-group-label">Barra de progreso</div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Estilo de la barra de progreso</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Cómo se ve mientras avanza la canción.
        </div>
        <div id="seek-bar-style-select-slot" style="width:100%; max-width:300px;"></div>
        <div id="reactive-viz-config-wrap" style="margin-top:14px; padding-top:14px; border-top:1px solid var(--color-border); display:none;">
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-bottom:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);" title="La cantidad de barras se calcula sola según el ancho disponible, así se ve igual sin importar el tamaño de la ventana.">Ancho de las barras</span>
            <div id="reactive-viz-bars-slot"></div>
          </div>
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-bottom:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);">Sensibilidad</span>
            <div id="reactive-viz-sensitivity-slot"></div>
          </div>
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px; margin-bottom:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);">Velocidad de caída</span>
            <div id="reactive-viz-decay-slot"></div>
          </div>
          <div style="display:flex; align-items:center; justify-content:flex-start; gap:10px;">
            <span style="font-size:12.5px; color:var(--color-text-secondary);" title="Con 30 el visualizador se ve casi igual y gasta la mitad de procesador y de tarjeta gráfica.">Cuadros por segundo</span>
            <div id="reactive-viz-fps-slot" style="width:100%; max-width:230px;"></div>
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
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Círculo para mover la canción</div>
          <div class="settings-desc" style="margin-top:4px;">
            Dial junto a la barra de progreso para cambiar la posición.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="show-seek-dial" /><span></span></label>
      </div>

      <div class="settings-group-label">Botones e información</div>
      <div class="panel" id="settings-player-bar" style="margin-bottom:16px;">
        <h2>Orden de los botones de transporte</h2>
        <div id="button-order-list" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Info extra junto a la portada</h2>
        <div class="settings-desc" style="margin-bottom:10px;">
          Qué mostrar bajo título y artista: año, álbum, género o calidad.
        </div>
        <div id="extra-info-list" style="display:flex; flex-direction:column; gap:6px;"></div>
      </div>
    </div>

    <div id="tab-shortcuts" class="tab-panel" data-tab-group="shortcuts" role="tabpanel" style="display:none;">
      <div class="settings-group-label">Atajos de teclado</div>
      <div class="panel">
        <div class="settings-desc" style="margin-bottom:12px;">
          Cada acción puede tener varias teclas. Pulsa ? en la ventana principal para ver la lista.
        </div>
        <div id="shortcuts-list"></div>
      </div>
      <div class="settings-group-label">Gestos de audífonos</div>
      <div class="panel">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:16px;">
          <div>
            <h2 style="margin-bottom:4px;">Reasignar gestos de audífonos</h2>
            <div class="settings-desc">
              Cada auricular traduce sus gestos a uno de estos 6 comandos. Apagado, cada uno hace lo de siempre.
            </div>
          </div>
          <label class="switch"><input type="checkbox" id="bluetooth-remap" /><span></span></label>
        </div>
        <div id="bluetooth-gestures-list" style="display:flex; flex-direction:column; gap:10px; margin-top:14px;"></div>
      </div>
    </div>

    <div id="tab-qol" class="tab-panel" data-tab-group="qol" role="tabpanel" style="display:none;">
      <div class="panel" style="margin-bottom:16px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:16px;">
          <div>
            <div style="font-weight:600;">Idioma</div>
            <div class="settings-desc" style="margin-top:4px;">
              Cambia al instante, sin reiniciar.
            </div>
          </div>
          <div id="language-select-slot" style="flex:none; min-width:200px;"></div>
        </div>
        <label style="display:flex; align-items:center; justify-content:space-between; gap:16px; margin-top:14px; padding-top:12px; border-top:1px solid var(--color-border); cursor:pointer;">
          <span style="font-size:13px;">Idiomas personalizados</span>
          <span class="switch"><input type="checkbox" id="lang-custom-toggle" /><span></span></span>
        </label>
        <div id="lang-custom-tools" style="display:none; gap:8px; flex-wrap:wrap; margin-top:12px;">
          <button id="btn-lang-folder" class="btn-secondary">${icon("folderOpen", 15)} Abrir carpeta de idiomas</button>
          <button id="btn-lang-reload" class="btn-secondary">${icon("refreshCw", 15)} Recargar idiomas</button>
          <button id="btn-lang-export" class="btn-secondary">${icon("image", 15)} Guardar este idioma para editarlo</button>
          <button id="btn-lang-template" class="btn-secondary">${icon("type", 15)} Plantilla para un idioma nuevo</button>
        </div>
        <div id="language-status" style="color:var(--color-accent); font-size:12px; margin-top:8px;"></div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <div style="display:flex; align-items:center; justify-content:space-between;">
          <div>
            <div style="font-weight:600;">Ícono de la app</div>
            <div class="settings-desc" style="margin-top:4px;">
              Cambia la ventana, la bandeja y los accesos directos al instante.
            </div>
            <div id="change-icon-status" style="color:var(--color-accent); font-size:12px; margin-top:6px;"></div>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button id="btn-change-icon" class="btn-secondary">${icon("image", 15)} Elegir imagen</button>
            <button id="btn-reset-icon" class="btn-secondary">${icon("rotateCcw", 15)} Original</button>
          </div>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Asistente de bienvenida</div>
          <div class="settings-desc" style="margin-top:4px;">Vuelve a mostrar los pasos de arranque: carpetas, apariencia, playlists y sonido.</div>
        </div>
        <button id="btn-open-welcome" class="btn-secondary">Abrir</button>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between; gap:16px;">
        <div>
          <div style="font-weight:600;">Copia de seguridad de los ajustes</div>
          <div class="settings-desc" style="margin-top:4px;">Guarda tus ajustes (apariencia, temas, atajos, playlists inteligentes…) en un archivo para llevarlos a otro equipo. No incluye carpetas de música, cuentas ni la sesión.</div>
        </div>
        <div style="display:flex; gap:8px; flex:none;">
          <button id="btn-export-settings" class="btn-secondary">${icon("upload", 15)} Exportar</button>
          <button id="btn-import-settings" class="btn-secondary">${icon("download", 15)} Importar</button>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between; gap:16px;">
        <div>
          <div style="font-weight:600;">Reproductor predeterminado</div>
          <div class="settings-desc" style="margin-top:4px;" id="default-player-status">Que los archivos de audio se abran con Sonora al hacerles doble clic.</div>
        </div>
        <button id="btn-default-player" class="btn-secondary" style="flex:none;">Usar Sonora</button>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between; gap:16px;">
        <div>
          <div style="font-weight:600;">Registro de la aplicación</div>
          <div class="settings-desc" style="margin-top:4px;">Si algo falla, Sonora deja el detalle (y el motivo de un cierre inesperado) en un archivo. Es chico y se renueva solo.</div>
        </div>
        <button id="btn-open-logs" class="btn-secondary" style="flex:none;">${icon("folderOpen", 15)} Abrir carpeta</button>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Confirmar antes de eliminar</div>
          <div class="settings-desc" style="margin-top:4px;">
            Pregunta antes de eliminar playlists inteligentes, temas o plantillas. Eliminar un archivo del disco siempre pregunta.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="confirm-destructive-actions" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Seguir en la bandeja al cerrar</div>
          <div class="settings-desc" style="margin-top:4px;">
            Al cerrar la ventana, Sonora sigue sonando con un ícono en la bandeja. Para salir del todo, usá "Salir de Sonora" en su menú.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="close-to-tray" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px; display:flex; align-items:center; justify-content:space-between;">
        <div>
          <div style="font-weight:600;">Abrir rápido</div>
          <div class="settings-desc" style="margin-top:4px;">
            Muestra la ventana apenas la app está lista, sin esperar a que termine la animación de la pantalla de carga.
          </div>
        </div>
        <label class="switch"><input type="checkbox" id="fast-open" /><span></span></label>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <h2>Actualizaciones</h2>
        <div class="settings-desc" style="margin-bottom:6px;">
          Compara tu versión con la última publicada. Las descargas están firmadas: si el archivo no es original, no se instala.
        </div>
        <div style="display:flex; align-items:center; justify-content:space-between; gap:16px; padding:8px 0 12px;">
          <div>
            <span style="font-size:12.5px;">Avisarme cuando haya una versión nueva</span>
            <div style="color:var(--color-text-secondary); font-size:12px; margin-top:2px;">Se revisa al abrir Sonora y cada pocas horas.</div>
          </div>
          <label class="switch"><input type="checkbox" id="app-update-notify" aria-label="Avisarme cuando haya una versión nueva" /><span></span></label>
        </div>
        <div id="app-update-version" style="font-size:12.5px; margin-bottom:10px;"></div>
        <div id="app-update-status" class="settings-desc" style="margin-bottom:12px;">
          Sin revisar todavía.
        </div>
        <div id="app-update-progress" style="display:none; height:6px; border-radius: var(--radius-xs); background:var(--color-border); overflow:hidden; margin-bottom:12px;">
          <div id="app-update-progress-fill" style="height:100%; width:0%; background:var(--color-accent); transition:width 120ms linear;"></div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button id="app-update-check-btn" class="btn-secondary">${icon("refreshCw", 15)} Buscar actualizaciones</button>
          <button id="app-update-run-btn" class="btn-secondary" style="display:none;">${icon("upload", 15)} Actualizar ahora</button>
          <button id="app-update-open-btn" class="btn-secondary" style="display:none;">${icon("externalLink", 15)} Abrir página de descargas</button>
        </div>
      </div>
      <div class="panel" style="margin-bottom:16px;">
        <div style="display:flex; align-items:center; justify-content:space-between;">
          <div>
            <div style="font-weight:600;">Prevención de burn-in</div>
            <div class="settings-desc" style="margin-top:4px;">
              Tras 5 minutos sin actividad, la interfaz se mueve unos píxeles para no marcar la pantalla.
            </div>
          </div>
          <label class="switch"><input type="checkbox" id="burn-in-prevention" /><span></span></label>
        </div>
      </div>
      <div class="panel">
        <h2>Sonora Unwrapped</h2>
        <div class="settings-desc" style="margin-top:4px; margin-bottom:12px;">
          Tu año en música. A fin de año Sonora te avisa cuando está listo.
        </div>
        <button class="btn-secondary" id="btn-open-unwrapped">${icon("sparkles", 15)} Ver mi Unwrapped</button>
      </div>
    </div>

    <div class="settings-group-label tab-panel" id="settings-mini" data-tab-group="appearance" style="display:none;">Mini reproductor</div>
    <div id="tab-mini" class="tab-panel" data-tab-group="appearance" role="tabpanel" style="display:none;">
      <div id="mini-skin-picker"></div>
      <div class="panel mini-activate" style="margin-bottom:16px;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:16px;">
          <div>
            <h2 style="margin-bottom:4px;">Al minimizar, usar el mini reproductor</h2>
            <div class="settings-desc">
              El botón de minimizar deja una ventana pequeña con lo que suena, en vez de esconderla en la barra de tareas.
            </div>
          </div>
          <label class="switch"><input type="checkbox" id="minimize-to-mini" /><span></span></label>
        </div>
        <button type="button" class="btn-secondary" id="btn-try-mini" style="margin-top:12px;">${icon("pictureInPicture2", 15)} Verlo ahora</button>
        <div class="settings-desc" style="margin-top:10px;">Para volver a la ventana grande: el botón de la esquina o Esc.</div>
      </div>
      <div id="mini-player-settings"></div>
    </div>

    <div id="tab-share" class="tab-panel" data-tab-group="share" role="tabpanel" style="display:none;">
      <div class="panel" id="sharing-panel"></div>
    </div>

    <div id="tab-credits" class="tab-panel" data-tab-group="credits" role="tabpanel" style="display:none;">
      <div class="panel" style="margin-bottom:16px;">
        <h2>Créditos</h2>
        <div class="settings-desc" id="app-credits-version"></div>
        <div class="settings-desc" style="margin-top:4px; display:flex; flex-direction:column; gap:4px;">
          <div>
            Ícono de la app: <a href="#" data-credit-url="https://www.instagram.com/raindropmemoryart"><strong>Teekatas Suwannakrua</strong></a> (raindropmemory),
            <a href="#" data-credit-url="https://www.deviantart.com/raindropmemory/art/%2BARTIFICIAL-GIRL%2B-Icon-Set-165276001">colección Artificial Girl en DeviantArt</a>
          </div>
          <div>Visualizadores: <a href="#" data-credit-url="https://github.com/jberg/butterchurn">Butterchurn</a> y <a href="#" data-credit-url="https://github.com/jberg/butterchurn-presets">presets de MilkDrop</a> (MIT)</div>
          <div>Íconos de la interfaz: <a href="#" data-credit-url="https://lucide.dev">Lucide</a> (ISC)</div>
          <div>Pantalla CRT: <a href="#" data-credit-url="https://github.com/Swordfish90/cool-retro-term">cool-retro-term</a>, de Filippo Scognamiglio (GPL-3), adaptada a Sonora</div>
          <div>Skins .wmz: <a href="#" data-credit-url="https://github.com/data-tuna/nts-desktop-wmp">nts-desktop-wmp</a>, de Ata Tuna (MIT)</div>
          <div>Animaciones: <a href="#" data-credit-url="https://motion.dev">Motion</a> (MIT)</div>
          <div>Perfiles de auriculares: <a href="#" data-credit-url="https://github.com/jaakkopasanen/AutoEq">AutoEq</a> (MIT)</div>
          <div>Audio: <a href="#" data-credit-url="https://github.com/pdeljanov/Symphonia">Symphonia</a> (MPL-2.0), <a href="#" data-credit-url="https://github.com/RustAudio/cpal">CPAL</a> y <a href="#" data-credit-url="https://github.com/Serial-ATA/lofty-rs">Lofty</a></div>
          <div>Base de datos: <a href="#" data-credit-url="https://sqlite.org">SQLite</a></div>
          <div>Tipografías (OFL): <a href="#" data-credit-url="https://rsms.me/inter/">Inter</a>, <a href="#" data-credit-url="https://github.com/ateliertriay/bricolage">Bricolage Grotesque</a>, <a href="#" data-credit-url="https://github.com/alexeiva/comfortaa">Comfortaa</a>, <a href="#" data-credit-url="https://github.com/undercasetype/Fraunces">Fraunces</a>, <a href="#" data-credit-url="https://github.com/IBM/plex">IBM Plex</a>, <a href="#" data-credit-url="https://www.jetbrains.com/lp/mono/">JetBrains Mono</a>, <a href="#" data-credit-url="https://github.com/Outfitio/Outfit-Fonts">Outfit</a> y <a href="#" data-credit-url="https://github.com/floriankarsten/space-grotesk">Space Grotesk</a></div>
          <div>Ciudades de los artistas: <a href="#" data-credit-url="https://musicbrainz.org">MusicBrainz</a>, <a href="#" data-credit-url="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> y <a href="#" data-credit-url="https://www.naturalearthdata.com/">Natural Earth</a></div>
          <div>Letras en línea: <a href="#" data-credit-url="https://lrclib.net">LRCLIB</a> y <a href="#" data-credit-url="https://music.163.com">NetEase</a></div>
          <div>Hecha con <a href="#" data-credit-url="https://tauri.app">Tauri</a></div>
        </div>
        <div class="settings-desc" style="margin-top:10px;">Sonora es software libre, con licencia GPL versión 3 o posterior y sin ninguna garantía.</div>
        <button type="button" class="btn-secondary" id="btn-licenses" style="margin-top:12px;">Licencias de terceros</button>
      </div>
    </div>

    ${TAB_GROUPS.filter((group) => group !== "share" && group !== "credits").map(
      (group) => `
    <div class="tab-panel reset-tab-footer" data-tab-group="${group}" role="tabpanel" style="${group === "library" ? "" : "display:none;"} margin-top:20px; text-align:right;">
      <button class="btn-secondary reset-tab-btn" data-group="${group}" title="Restablecer esta pestaña a sus valores por defecto">${icon("rotateCcw", 11)} Restablecer pestaña</button>
    </div>`
    ).join("")}
    </div>
    </div>
  `;

  const tabs = container.querySelectorAll<HTMLButtonElement>(".tab");

  // El marcador de la sección elegida es una sola pieza que se desliza de una a otra.
  const indicator = container.querySelector<HTMLElement>(".tabs__indicator")!;
  const placeIndicator = () => {
    const active = container.querySelector<HTMLElement>(".tab.is-active");
    if (!active || active.offsetHeight === 0) return;
    indicator.style.width = `${active.offsetWidth}px`;
    indicator.style.height = `${active.offsetHeight}px`;
    indicator.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
  };
  // La primera vez se coloca sin viajar; después, cada cambio de tamaño (idioma, ventana) la recoloca.
  new ResizeObserver(() => {
    placeIndicator();
    requestAnimationFrame(() => indicator.classList.add("is-ready"));
  }).observe(container.querySelector(".tabs")!);

  // Buscador de ajustes: con texto escrito se ven, de TODAS las pestañas, solo los paneles que lo mencionan
  // (Configuración tiene más de cuarenta paneles repartidos en ocho pestañas).
  const settingsSearch = container.querySelector<HTMLInputElement>("#settings-search")!;
  const noMatchesEl = document.createElement("div");
  noMatchesEl.className = "settings-no-matches";
  noMatchesEl.hidden = true;
  noMatchesEl.textContent = "Ningún ajuste coincide con esa búsqueda.";
  container.querySelector(".settings-content")!.prepend(noMatchesEl);
  function showActiveTabOnly() {
    const active = container.querySelector<HTMLButtonElement>(".tab.is-active")?.dataset.tab;
    container.querySelectorAll<HTMLElement>(".tab-panel").forEach((p) => {
      p.style.display = p.dataset.tabGroup === active ? "" : "none";
    });
  }
  function applySettingsSearch() {
    const q = settingsSearch.value.trim();
    container.classList.toggle("is-searching", q.length > 0);
    if (!q) {
      clearSettingsSearch(container);
      noMatchesEl.hidden = true;
      showActiveTabOnly();
      return;
    }
    noMatchesEl.hidden = searchSettings(container, q);
  }
  settingsSearch.addEventListener("input", applySettingsSearch);
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      // Con una búsqueda en curso, elegir una pestaña la deja de lado.
      if (settingsSearch.value) {
        settingsSearch.value = "";
        settingsSearch.closest(".search-bar")?.classList.remove("has-value");
        applySettingsSearch();
      }
      // Volver a tocar la pestaña en la que ya se está no la recarga.
      if (tab.classList.contains("is-active")) return;
      tabs.forEach((t) => {
        t.classList.remove("is-active");
        t.setAttribute("aria-selected", "false");
      });
      tab.classList.add("is-active");
      tab.setAttribute("aria-selected", "true");
      placeIndicator();
      // La sección nueva empieza por arriba.
      container.scrollTop = 0;
      container.querySelectorAll<HTMLDivElement>(".tab-panel").forEach((p) => (p.style.display = "none"));
      container.querySelectorAll<HTMLDivElement>(`[data-tab-group="${tab.dataset.tab}"]`).forEach((p) => {
        p.style.display = "";
        p.classList.remove("view-enter");
        void p.offsetWidth;
        p.classList.add("view-enter");
      });
    });
  });

  /** Abre una pestaña, baja hasta una de sus secciones y la marca un momento. */
  function gotoSection(group: string, selector: string) {
    container.querySelector<HTMLButtonElement>(`.tab[data-tab="${group}"]`)?.click();
    const target = container.querySelector<HTMLElement>(selector);
    if (!target) return;
    const show = () => target.scrollIntoView({ block: "start" });
    window.setTimeout(() => {
      show();
      target.animate(
        [{ boxShadow: "0 0 0 2px var(--color-accent)" }, { boxShadow: "0 0 0 2px transparent" }],
        { duration: 1400, easing: "ease-out" }
      );
    }, 60);
    // La pestaña de arriba (temas) puede terminar de llenarse después y empujar la sección.
    window.setTimeout(show, 450);
  }
  window.addEventListener("sonora:goto-mini-settings", () => gotoSection("appearance", "#settings-mini"));

  // Abrir Configuración directo en una parte (menú de la barra de reproducción → "Configuración").
  void listen<string>("settings-goto", (event) => {
    if (event.payload === "shortcuts") {
      container.querySelector<HTMLButtonElement>('.tab[data-tab="shortcuts"]')?.click();
      return;
    }
    if (event.payload === "cinema") {
      container.querySelector<HTMLButtonElement>('.tab[data-tab="cinema"]')?.click();
      return;
    }
    if (event.payload === "mini") gotoSection("appearance", "#settings-mini");
    else if (event.payload === "player-bar") gotoSection("bar", "#settings-bar-layout");
  });

  // Calentar las pestañas: la primera vez que se muestra una, el navegador calcula estilos y
  // distribución de cientos de controles ocultos (se notaba como un tirón al cambiar de pestaña).
  // Se hace en ratos libres, de a una, fuera de pantalla, para que el primer clic ya la encuentre lista.
  {
    const hidden = [...container.querySelectorAll<HTMLElement>(".tab-panel")].filter((p) => p.style.display === "none");
    const idle = (fn: () => void) => (typeof requestIdleCallback === "function" ? requestIdleCallback(fn, { timeout: 800 }) : setTimeout(fn, 120));
    let n = 0;
    const warmNext = () => {
      const p = hidden[n++];
      if (!p) return;
      if (p.isConnected && p.style.display === "none") {
        const saved = p.getAttribute("style");
        p.style.cssText = "display:block;visibility:hidden;position:absolute;left:0;right:0;pointer-events:none;";
        void p.offsetHeight;
        if (saved === null) p.removeAttribute("style");
        else p.setAttribute("style", saved);
      }
      idle(warmNext);
    };
    window.setTimeout(() => idle(warmNext), 700);
  }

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
      const label = container.querySelector<HTMLButtonElement>(`.tab[data-tab="${group}"]`)!.textContent?.trim() ?? "esta pestaña";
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
  // La bienvenida también añade carpetas, con esta página ya dibujada.
  window.addEventListener("sonora:library-roots-changed", renderRoots);
  window.addEventListener("storage", (e) => {
    if (e.key === "sonora:libraryRoots") renderRoots();
  });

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

  const startupView = createStyledSelect({
    options: [{ value: "library", label: "Biblioteca completa" }],
    value: "library",
    onChange: (value) => localStorage.setItem("sonora:startupView", value),
  });
  container.querySelector<HTMLDivElement>("#startup-view-slot")!.appendChild(startupView.el);
  registerReset("library", () => {
    startupView.setValue("library");
    localStorage.setItem("sonora:startupView", "library");
  });

  const rememberSessionToggle = container.querySelector<HTMLInputElement>("#remember-session-toggle")!;
  const autoResumeWrap = container.querySelector<HTMLDivElement>("#auto-resume-wrap")!;
  rememberSessionToggle.checked = getRememberSession();
  reveal(autoResumeWrap, rememberSessionToggle.checked, "flex");
  rememberSessionToggle.addEventListener("change", () => {
    setRememberSession(rememberSessionToggle.checked);
    // Punto (reporte del usuario): sin sesión recordada no hay nada que
    // "reanudar" — ver main.ts, que ni siquiera lee este ajuste si
    // getRememberSession() está apagado.
    reveal(autoResumeWrap, rememberSessionToggle.checked, "flex");
  });
  wireStateDescription(
    rememberSessionToggle,
    container.querySelector<HTMLDivElement>("#remember-session-desc")!,
    "Retoma desde donde quedaste: canción, cola y segundo exacto.",
    "Arranca limpia, sin retomar la sesión anterior."
  );

  const autoResumeToggle = container.querySelector<HTMLInputElement>("#auto-resume-toggle")!;
  autoResumeToggle.checked = getAutoResumePlayback();
  autoResumeToggle.addEventListener("change", () => setAutoResumePlayback(autoResumeToggle.checked));
  wireStateDescription(
    autoResumeToggle,
    container.querySelector<HTMLDivElement>("#auto-resume-desc")!,
    "Empieza a sonar apenas se abre.",
    "Arranca en pausa donde quedó."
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
  const browseCategoriesAddSlot = container.querySelector<HTMLDivElement>("#browse-categories-add-slot")!;
  const browseCategoriesAddBtn = container.querySelector<HTMLButtonElement>("#browse-categories-add-btn")!;
  const browseCategoriesAdd = createStyledSelect({ options: [], value: "", onChange: () => {} });
  browseCategoriesAddSlot.appendChild(browseCategoriesAdd.el);

  function renderStartupViewOptions(activeFields: string[]) {
    const savedValue = localStorage.getItem("sonora:startupView") ?? "library";
    const options = [
      { value: "library", label: "Biblioteca completa" },
      ...activeFields.map((f) => ({ value: `by:${f}`, label: t("settings.byField", { field: byFieldName(getBrowseFieldDef(f)?.label ?? f) }) })),
    ];
    // Si la vista guardada apuntaba a una categoría que ya no está activa,
    // cae de vuelta a "biblioteca completa" en vez de quedar en un valor
    // que no existe entre las opciones.
    const stillValid = options.some((o) => o.value === savedValue);
    startupView.setOptions(options, stillValid ? savedValue : "library");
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
    browseCategoriesAdd.setOptions(inactive.map((d) => ({ value: d.field, label: d.label })));
    browseCategoriesAdd.el.disabled = inactive.length === 0;
    browseCategoriesAddBtn.disabled = inactive.length === 0;

    renderStartupViewOptions(active);
  }
  browseCategoriesAddBtn.addEventListener("click", () => {
    const field = browseCategoriesAdd.getValue();
    if (!field) return;
    const active = getBrowseCategories();
    if (active.includes(field)) return;
    active.push(field);
    saveBrowseCategories(active);
    renderBrowseCategories();
  });
  renderBrowseCategories();
  // Hallazgo 9 (auditoría): "Restablecer pestaña" no tocaba esto — mismo
  // default que ya usa getBrowseCategories() cuando no hay nada guardado
  // (browse-categories-config.ts).
  registerReset("library", () => {
    saveBrowseCategories([...DEFAULT_BROWSE_CATEGORIES]);
    renderBrowseCategories();
  });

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
  // Hallazgo 9 (auditoría): "Restablecer pestaña" no tocaba esto — mismo
  // default que ya usa getSmartNavItems() cuando no hay nada guardado
  // (smart-nav-config.ts).
  registerReset("library", () => {
    saveSmartNavItems([...DEFAULT_SMART_NAV_IDS]);
    renderSmartNavConfig();
  });

  // Punto 2 (reporte del usuario): el orden por defecto (biblioteca y
  // playlists) que vivía acá quedó redundante, mismo criterio que columnas
  // arriba — cada vista ahora elige el suyo desde su propio menú "⋮" (ver
  // view-options-menu.ts), así cada playlist puede quedar ordenada distinto.

  // Punto (rediseño visual "Blueprint Sonora"): "Vista de biblioteca" — la
  // opción vive acá (una sola vez, no por vista), y `sonora:libraryViewMode`
  // se lee del lado de la ventana principal en cada render (ver library.ts)
  // más un puente en el listener de "storage" de main.ts para reflejar el
  // cambio ahí en el momento, aunque esta ventana sea otro proceso/ventana.
  const libraryViewMode = createStyledSelect({
    options: [
      { value: "list", label: "Lista" },
      { value: "grid", label: "Cuadrícula" },
    ],
    value: getLibraryViewMode(),
    onChange: (v) => setLibraryViewMode(v as "list" | "grid"),
  });
  container.querySelector<HTMLDivElement>("#library-view-mode-slot")!.appendChild(libraryViewMode.el);
  registerReset("library", () => {
    libraryViewMode.setValue("list");
    setLibraryViewMode("list");
  });

  const rescanInterval = container.querySelector<HTMLInputElement>("#rescan-interval")!;
  const rescanIntervalWrap = container.querySelector<HTMLSpanElement>("#rescan-interval-wrap")!;
  function applyRescanMode(mode: string) {
    localStorage.setItem("sonora:rescanMode", mode);
    reveal(rescanIntervalWrap, mode === "interval", "flex");
  }
  const rescanMode = createStyledSelect({
    options: [
      { value: "startup", label: "Al detectar cambios (recomendado)" },
      { value: "interval", label: "Además, cada cierto tiempo" },
    ],
    value: localStorage.getItem("sonora:rescanMode") ?? "startup",
    onChange: applyRescanMode,
  });
  container.querySelector<HTMLDivElement>("#rescan-mode-slot")!.appendChild(rescanMode.el);
  reveal(rescanIntervalWrap, rescanMode.getValue() === "interval", "flex");
  rescanInterval.value = localStorage.getItem("sonora:rescanIntervalSecs") ?? "120";
  rescanInterval.addEventListener("change", () =>
    localStorage.setItem("sonora:rescanIntervalSecs", rescanInterval.value)
  );
  registerReset("library", () => {
    rescanMode.setValue("startup");
    applyRescanMode("startup");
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
              (p) => `<div style="display:flex; flex-direction:column; gap:6px; padding:8px 12px;
                background:var(--color-bg); border-radius:var(--radius-sm); font-size:12.5px;">
                <div style="display:flex; align-items:center; justify-content:center; gap:8px;">
                  <input type="text" class="playlist-name-input" data-playlist-name="${p.id}" value="${p.name.replace(/"/g, "&quot;")}" maxlength="80" />
                  ${
                    p.siblingPath
                      ? `<span style="color:var(--color-text-secondary); font-size: var(--text-caption); white-space:nowrap;">(local + externa)</span>`
                      : ""
                  }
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
                  <button data-delete-playlist="${p.id}" title="Eliminar playlist (borra el archivo del disco)" style="color:var(--color-danger);">${icon("trash2", 14)}</button>
                </div>
              </div>`
            )
            .join("");
    playlistsManageList.querySelectorAll<HTMLButtonElement>("[data-reset-playlist]").forEach((btn) => {
      btn.addEventListener("click", () => {
        resetPlaylistCustomization(btn.dataset.resetPlaylist!);
        renderPlaylistsManage();
      });
    });
    // Punto (pedido del usuario): "permite borrar playlists en config" —
    // borra de verdad el archivo del disco (ver deleteNormalPlaylist), no
    // solo la personalización — con confirmación, mismo criterio que
    // eliminar un archivo de canción.
    playlistsManageList.querySelectorAll<HTMLButtonElement>("[data-delete-playlist]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pl = playlists.find((p) => p.id === btn.dataset.deletePlaylist);
        if (!pl) return;
        const ok = await confirmDestructiveAction(
          "Eliminar playlist",
          `¿Eliminar "${escapeHtml(pl.name)}"? Esto borra el archivo de la playlist del disco.`
        );
        if (!ok) return;
        try {
          await deleteNormalPlaylist(pl);
          renderPlaylistsManage();
        } catch (err) {
          alert(tr(`No se pudo eliminar la playlist: ${err}`));
        }
      });
    });
    playlistsManageList.querySelectorAll<HTMLInputElement>("[data-playlist-name]").forEach((input) => {
      input.addEventListener("change", () => {
        const name = input.value.trim();
        if (!name) {
          input.value = playlists.find((p) => p.id === input.dataset.playlistName)?.name ?? "";
          return;
        }
        setPlaylistName(input.dataset.playlistName!, name);
      });
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") input.blur();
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
  //
  // Punto (pedido del usuario): unificado con "Crear playlist inteligente"
  // — un solo botón "Crear playlist" que primero pregunta el tipo, en vez
  // de dos botones separados (uno por tipo) como antes.
  container.querySelector("#btn-new-playlist")!.addEventListener("click", async () => {
    const choice = await showCreatePlaylistDialog();
    if (!choice) return;
    if (choice.type === "smart") {
      openSmartPlaylistEditorDialog(null, () => renderSmartPlaylistsList(), choice.name);
      return;
    }
    try {
      await createNewNormalPlaylist(choice.name);
      renderPlaylistsManage();
    } catch (err) {
      alert(tr(`No se pudo crear la playlist: ${err}`));
    }
  });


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
          <span style="display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(def.name)}</span>
        </span>
        <button data-act="refresh" title="Actualizar ahora">${icon("refreshCw", 14)}</button>
        <button data-act="edit" title="Editar reglas">${icon("pencil", 14)}</button>
        <button data-act="delete" title="Eliminar" style="color:var(--color-danger);">${icon("trash2", 14)}</button>
      `;
      row.querySelector('[data-act="refresh"]')!.addEventListener("click", async (e) => {
        const btn = e.currentTarget as HTMLButtonElement;
        btn.disabled = true;
        await refreshSmartPlaylistFile(def).catch((err) => alert(tr(`No se pudo actualizar: ${err}`)));
        btn.disabled = false;
      });
      row.querySelector('[data-act="edit"]')!.addEventListener("click", () => {
        openSmartPlaylistEditorDialog(def, renderSmartPlaylistsList);
      });
      row.querySelector('[data-act="delete"]')!.addEventListener("click", async () => {
        const ok = await confirmDestructiveAction(
          "¿Eliminar esta playlist inteligente?",
          `Se borra <strong>${escapeHtml(def.name)}</strong> y sus reglas. No borra las canciones, solo la playlist.`
        );
        if (!ok) return;
        await deleteSmartPlaylistDef(def.id);
        renderSmartPlaylistsList();
      });
      smartPlaylistsListEl.appendChild(row);
    });
  }
  renderSmartPlaylistsList();

  // Punto (pedido del usuario): "Nueva playlist → Inteligente" desde el
  // menú contextual de una canción (otra ventana) no puede armar reglas
  // ahí mismo — deja el nombre elegido acá y abre esta ventana; el
  // "storage" event SÍ cruza ventanas (a diferencia de un CustomEvent
  // normal, ver el comentario grande de esto mismo en main.ts) y llega
  // incluso mientras esta ventana está oculta, así que no hace falta que
  // el usuario la haya abierto a mano de antes.
  function goToPlaylistsTab() {
    container.querySelector<HTMLButtonElement>('.tab[data-tab="playlists"]')?.click();
  }
  function checkPendingNewSmartPlaylist() {
    const pendingName = localStorage.getItem("sonora:pendingNewSmartPlaylistName");
    if (!pendingName) return;
    localStorage.removeItem("sonora:pendingNewSmartPlaylistName");
    goToPlaylistsTab();
    openSmartPlaylistEditorDialog(null, () => renderSmartPlaylistsList(), pendingName);
  }
  // "Editar" sobre una playlist (inteligente o normal) desde el panel
  // lateral ya NO pasa por acá — cada una abre su propio diálogo exclusivo
  // directo en la ventana principal (ver smart-playlist-editor-dialog.ts
  // y playlist-edit-dialog.ts, usados desde main.ts). Los flags
  // "sonora:pendingEditSmartPlaylistId"/"sonora:pendingShowPlaylistsTab"
  // quedaron sin ningún emisor; se borraron junto con este bloque.
  // Por si el flag de "nueva inteligente" ya estaba puesto cuando esto se
  // montó (la ventana estaba cerrada/oculta y recién ahora carga).
  checkPendingNewSmartPlaylist();
  window.addEventListener("storage", (e) => {
    if (e.key === "sonora:pendingNewSmartPlaylistName" && e.newValue) checkPendingNewSmartPlaylist();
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

  // Modo de las playlists: solo locales / también externas. Se aplica en el momento (con confirmación si va a borrar).
  const modeButtons = [...container.querySelectorAll<HTMLButtonElement>("#playlists-mode [data-mode]")];
  const modeNote = container.querySelector<HTMLDivElement>("#playlists-mode-note")!;
  const externalBlock = container.querySelector<HTMLDivElement>("#playlist-external-block")!;
  const paintMode = () => {
    const mode = getPlaylistsMode();
    modeButtons.forEach((b) => {
      b.classList.toggle("is-active", b.dataset.mode === mode);
      b.setAttribute("aria-checked", String(b.dataset.mode === mode));
    });
    reveal(externalBlock, mode === "external");
    const applied = getAppliedPlaylistsMode();
    modeNote.textContent =
      mode === applied
        ? mode === "local"
          ? "Tus playlists viven solo en la carpeta de la biblioteca."
          : "Cada playlist se copia también en la carpeta externa."
        : mode === "local"
          ? "Se van a borrar las playlists de la carpeta externa (las de la biblioteca quedan)."
          : "Elige la carpeta externa: ahí se creará una copia de cada playlist.";
  };
  // Pasa las playlists al modo elegido ya (si falta una carpeta o hay algo que borrar, antes avisa o pregunta).
  let applyingMode = false;
  async function switchPlaylistsMode(mode: PlaylistsMode) {
    if (applyingMode) return;
    applyingMode = true;
    try {
      if (!localStorage.getItem(LOCAL_FOLDER_KEY)) {
        await showNotice("Elige primero la carpeta de la biblioteca (.mbp) para las playlists.");
        return;
      }
      if (mode === "external") {
        setPlaylistsMode("external");
        // Sin carpeta externa todavía: se muestra para elegirla (al elegirla se hace la copia).
        if (!localStorage.getItem(EXTERNAL_FOLDER_KEY)) return;
      } else {
        const n = getAppliedPlaylistsMode() === "external" ? await countExternalPlaylistFiles().catch(() => 0) : 0;
        if (n > 0) {
          const ok = await confirmDestructiveAction(
            "¿Borrar las playlists externas?",
            `Se van a borrar ${n} ${n === 1 ? "playlist" : "playlists"} de la carpeta externa. Las de la biblioteca no se tocan.`,
            "Borrar"
          );
          if (!ok) return;
        }
        setPlaylistsMode("local");
      }
      await applyPlaylistsMode(mode);
      await rescanAndPairPlaylists();
    } catch (e) {
      console.error("No se pudo cambiar el modo de las playlists:", e);
    } finally {
      applyingMode = false;
      paintMode();
    }
  }
  modeButtons.forEach((b) => b.addEventListener("click", () => void switchPlaylistsMode(b.dataset.mode as PlaylistsMode)));
  paintMode();
  window.addEventListener("storage", paintMode);

  // Punto 14: cuando ya están las dos carpetas elegidas, empareja por
  // nombre de archivo (sin extensión, sin distinguir mayúsculas) — una
  // .mbp y una .m3u8 con el mismo nombre son la MISMA playlist lógica, y
  // de acá en más cualquier cambio se escribe en ambas rutas.
  async function rescanAndPairPlaylists() {
    const localDir = localStorage.getItem(LOCAL_FOLDER_KEY);
    const externalDir = getAppliedPlaylistsMode() === "external" ? localStorage.getItem(EXTERNAL_FOLDER_KEY) : null;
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
    // Copias que Sonora mismo escribió en estas carpetas ("incluir en mis
    // carpetas de playlists") — no son playlists nuevas que agregar.
    for (const p of existing) for (const ex of p.exportedPaths ?? []) existingBySibling.set(ex, p);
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
      addPlaylist(localFile.name, localFile.path, undefined, match?.path);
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
    if (getPlaylistsMode() === "external" && getAppliedPlaylistsMode() !== "external") await switchPlaylistsMode("external");
    else await rescanAndPairPlaylists();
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

  const lyricsSearchToggle = container.querySelector<HTMLInputElement>("#lyrics-search")!;
  lyricsSearchToggle.checked = getLyricsSearch();
  lyricsSearchToggle.addEventListener("change", () => setLyricsSearch(lyricsSearchToggle.checked));
  registerReset("playback", () => {
    lyricsSearchToggle.checked = true;
    lyricsSearchToggle.dispatchEvent(new Event("change"));
  });

  const lyricsSharePanel = container.querySelector<HTMLDivElement>("#lyrics-share-panel")!;
  if (!/linux/i.test(navigator.userAgent)) lyricsSharePanel.style.display = "none";
  const lyricsShareToggle = container.querySelector<HTMLInputElement>("#lyrics-share")!;
  void api.setShareLyrics(getShareLyricsChoice()).then((on) => (lyricsShareToggle.checked = on));
  lyricsShareToggle.addEventListener("change", () => {
    setShareLyricsChoice(lyricsShareToggle.checked);
    void api.setShareLyrics(lyricsShareToggle.checked);
  });
  registerReset("playback", () => {
    setShareLyricsChoice(null);
    void api.setShareLyrics(null).then((on) => (lyricsShareToggle.checked = on));
  });

  const lyricsOnlineToggle = container.querySelector<HTMLInputElement>("#lyrics-online")!;
  lyricsOnlineToggle.checked = getLyricsOnline();
  const syncAllPanel = container.querySelector<HTMLDivElement>("#lyrics-sync-all-panel")!;
  const syncAllBtn = container.querySelector<HTMLButtonElement>("#lyrics-sync-all-btn")!;
  const syncAllStatus = container.querySelector<HTMLDivElement>("#lyrics-sync-all-status")!;
  const syncAllIdle = syncAllStatus.textContent ?? "";
  const paintSyncAll = () => (syncAllPanel.style.display = lyricsOnlineToggle.checked ? "none" : "flex");
  lyricsOnlineToggle.addEventListener("change", () => {
    setLyricsOnline(lyricsOnlineToggle.checked);
    paintSyncAll();
  });
  paintSyncAll();
  let syncingAll = false;
  syncAllBtn.addEventListener("click", async () => {
    if (syncingAll) {
      void api.cancelLyricsSync();
      return;
    }
    syncingAll = true;
    syncAllBtn.textContent = "Cancelar";
    syncAllStatus.textContent = "Buscando letras…";
    const un = api.onLyricsSyncProgress((p) => {
      syncAllStatus.textContent = `Revisadas ${p.done} de ${p.total} canciones · ${p.written} letras guardadas`;
    });
    try {
      const r = await api.syncAllLyrics(true);
      syncAllStatus.textContent = `Listo: ${r.written} letras guardadas de ${r.total} canciones revisadas.`;
    } catch (e) {
      syncAllStatus.textContent = syncAllIdle;
      await showNotice(String(e), "No se pudo sincronizar");
    } finally {
      void un.then((fn) => fn());
      syncingAll = false;
      syncAllBtn.textContent = "Sincronizar todas";
    }
  });
  registerReset("playback", () => {
    lyricsOnlineToggle.checked = true;
    lyricsOnlineToggle.dispatchEvent(new Event("change"));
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
    reveal(smartShufflePanel, store.get().shuffleStyle === "noRepeat", "block");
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
    "Arma el orden una vez y lo recorre: anterior y siguiente siguen ese orden.",
    'Elige al azar en cada canción, sin memoria. Puede repetir.'
  );
  registerReset("playback", () => {
    shuffleNoReorderToggle.checked = true;
    shuffleNoReorderToggle.dispatchEvent(new Event("change"));
  });

  const smartShuffle = getSmartShuffleSettings();
  const smartShuffleEnabledToggle = container.querySelector<HTMLInputElement>("#smart-shuffle-enabled")!;
  const smartShuffleConfigWrap = container.querySelector<HTMLDivElement>("#smart-shuffle-config-wrap")!;
  smartShuffleEnabledToggle.checked = smartShuffle.enabled;
  reveal(smartShuffleConfigWrap, smartShuffle.enabled, "block");
  smartShuffleEnabledToggle.addEventListener("change", () => {
    saveSmartShuffleSettings({ enabled: smartShuffleEnabledToggle.checked });
    reveal(smartShuffleConfigWrap, smartShuffleEnabledToggle.checked, "block");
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
    reveal(smartShuffleConfigWrap, DEFAULT_SMART_SHUFFLE_SETTINGS.enabled, "block");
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
    deferEffect("taskbar-extra", ["sonora:taskbarBtnShuffle", "sonora:taskbarBtnRepeat"], () => {
      const { shuffle, repeat } = getTaskbarExtraButtons();
      api.taskbarMediaSetExtraButtons(shuffle, repeat);
    });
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
    const wakeModeWrap = container.querySelector<HTMLDivElement>("#cinema-wake-mode-wrap")!;
    const opacityPanel = container.querySelector<HTMLDivElement>("#cinema-opacity-panel")!;
    const fadeLines = container.querySelector<HTMLInputElement>("#cinema-lyrics-fade-lines")!;
    const blurEnabled = container.querySelector<HTMLInputElement>("#cinema-lyrics-blur-enabled")!;
    const blurWrap = container.querySelector<HTMLDivElement>("#cinema-lyrics-blur-wrap")!;
    const blurSlot = container.querySelector<HTMLDivElement>("#cinema-lyrics-blur-slot")!;
    const extraShuffle = container.querySelector<HTMLInputElement>("#cinema-extra-shuffle")!;
    const extraRepeat = container.querySelector<HTMLInputElement>("#cinema-extra-repeat")!;
    const preventScreensaver = container.querySelector<HTMLInputElement>("#cinema-prevent-screensaver")!;

    const visualizerEngine = createStyledSelect({
      options: [
        { value: "full", label: "Completo (presets, WebGL)" },
        { value: "light", label: "Liviano (19 dibujos, sin WebGL)" },
      ],
      value: s.visualizerEngine,
      onChange: (value) => saveCinemaSettings({ visualizerEngine: value as CinemaVisualizerEngine }),
    });
    container.querySelector<HTMLDivElement>("#cinema-visualizer-engine-slot")!.appendChild(visualizerEngine.el);
    const visualizerQuality = createStyledSelect({
      options: [
        { value: "high", label: "Alta (resolución completa, 60 fps)" },
        { value: "medium", label: "Media (70 % de resolución, 60 fps)" },
        { value: "low", label: "Baja (mitad de resolución, 30 fps)" },
      ],
      value: s.visualizerQuality,
      onChange: (value) => saveCinemaSettings({ visualizerQuality: value as CinemaVisualizerQuality }),
    });
    container.querySelector<HTMLDivElement>("#cinema-visualizer-quality-slot")!.appendChild(visualizerQuality.el);

    const autoSwitchIntervalWrap = container.querySelector<HTMLDivElement>("#cinema-autoswitch-interval-wrap")!;
    const autoSwitchInterval = container.querySelector<HTMLInputElement>("#cinema-autoswitch-interval")!;
    const autoSwitchRandom = container.querySelector<HTMLInputElement>("#cinema-autoswitch-random")!;
    const autoSwitchMode = createStyledSelect({
      options: [
        { value: "manual", label: "Manual (no cambia solo)" },
        { value: "time", label: "Por tiempo" },
        { value: "track", label: "Con cada canción" },
      ],
      value: s.autoSwitchMode,
      onChange: (value) => {
        saveCinemaSettings({ autoSwitchMode: value as CinemaAutoSwitchMode });
        reveal(autoSwitchIntervalWrap, value === "time", "flex");
      },
    });
    container.querySelector<HTMLDivElement>("#cinema-autoswitch-slot")!.appendChild(autoSwitchMode.el);
    const paintAutoSwitch = (next: CinemaSettings) => {
      autoSwitchMode.setValue(next.autoSwitchMode);
      autoSwitchInterval.value = String(next.autoSwitchIntervalSecs);
      autoSwitchRandom.checked = next.autoSwitchRandom;
      reveal(autoSwitchIntervalWrap, next.autoSwitchMode === "time", "flex");
    };
    paintAutoSwitch(s);
    autoSwitchInterval.addEventListener("change", () => {
      const secs = Math.max(5, Number(autoSwitchInterval.value) || 30);
      autoSwitchInterval.value = String(secs);
      saveCinemaSettings({ autoSwitchIntervalSecs: secs });
    });
    autoSwitchRandom.addEventListener("change", () => saveCinemaSettings({ autoSwitchRandom: autoSwitchRandom.checked }));

    autoHideSecs.value = String(s.autoHideSecs);
    const wakeMode = createStyledSelect({
      options: [
        { value: "move", label: "Mover el mouse" },
        { value: "click", label: "Hacer clic" },
      ],
      value: s.wakeMode,
      onChange: (value) => saveCinemaSettings({ wakeMode: value as "move" | "click" }),
    });
    container.querySelector<HTMLDivElement>("#cinema-wake-mode-slot")!.appendChild(wakeMode.el);
    const opacityMode = createStyledSelect({
      options: [
        { value: "hideWithControls", label: "Ocultar del todo (default)" },
        { value: "semiAlways", label: "Siempre semi-transparentes" },
        { value: "opaqueAlways", label: "Siempre opacos" },
      ],
      value: s.opacityMode,
      onChange: (value) => {
        reveal(semiWrap, value === "semiAlways", "flex");
        saveCinemaSettings({ opacityMode: value as "hideWithControls" | "semiAlways" | "opaqueAlways" });
      },
    });
    container.querySelector<HTMLDivElement>("#cinema-opacity-mode-slot")!.appendChild(opacityMode.el);
    // Punto (reporte del usuario): con "ocultar controles" en 0 (nunca se
    // ocultan) no hay nada que "reaparecer" ni ningún auto-ocultado del
    // que comportarse distinto — ambos controles quedan sin sentido.
    const syncAutoHideDependents = () => {
      const active = Math.max(0, Number(autoHideSecs.value) || 0) > 0;
      reveal(wakeModeWrap, active, "block");
      reveal(opacityPanel, active, "block");
    };
    syncAutoHideDependents();
    fadeLines.value = String(s.lyricsFadeLines);
    blurEnabled.checked = s.lyricsBlurEnabled;
    reveal(blurWrap, s.lyricsBlurEnabled, "flex");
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
    const transportSide = createStyledSelect({
      options: [
        { value: "left", label: "Izquierda" },
        { value: "center", label: "Centro" },
        { value: "right", label: "Derecha" },
      ],
      value: s.transportSide,
      onChange: (value) => saveCinemaSettings({ transportSide: value as "left" | "center" | "right" }),
    });
    container.querySelector<HTMLDivElement>("#cinema-transport-side-slot")!.appendChild(transportSide.el);
    preventScreensaver.checked = s.preventScreensaver;
    const npAlways = container.querySelector<HTMLInputElement>("#cinema-now-playing-always")!;
    npAlways.checked = s.keepNowPlaying;
    npAlways.addEventListener("change", () => saveCinemaSettings({ keepNowPlaying: npAlways.checked }));

    const openWith = createStyledSelect({
      options: [
        { value: "last", label: "El último que usé" },
        { value: "normal", label: "Visualizador" },
        { value: "blurred", label: "Visualizador difuminado" },
        { value: "hidden", label: "Portada grande" },
        { value: "hiddenNoCover", label: "Negro" },
      ],
      value: s.openWith,
      onChange: (value) => saveCinemaSettings({ openWith: value as CinemaSettings["openWith"] }),
    });
    container.querySelector<HTMLDivElement>("#cinema-open-with-slot")!.appendChild(openWith.el);

    // Se rearman al volver: el modo cine puede haber cambiado algo mientras tanto.
    const paintModeOptions = () => {
      container.querySelector("#cinema-cover-options")!.replaceChildren(createCinemaModeOptions("cover", "settings"));
      container.querySelector("#cinema-black-options")!.replaceChildren(createCinemaModeOptions("black", "settings"));
    };
    paintModeOptions();
    window.addEventListener("storage", (e) => {
      if (e.key !== "sonora:cinemaSettings") return;
      paintModeOptions();
      paintAutoSwitch(getCinemaSettings());
    });

    const semiWrap = container.querySelector<HTMLDivElement>("#cinema-semi-wrap")!;
    reveal(semiWrap, s.opacityMode === "semiAlways", "flex");
    let resetSemi = () => {};
    container.querySelector<HTMLDivElement>("#cinema-semi-slot")!.appendChild(
      createDragScrubber({
        min: 10,
        max: 90,
        step: 5,
        unit: "%",
        value: s.semiOpacity,
        defaultValue: DEFAULT_CINEMA_SETTINGS.semiOpacity,
        onChange: (v) => saveCinemaSettings({ semiOpacity: v }),
        onReady: ({ reset }) => (resetSemi = reset),
      })
    );

    autoHideSecs.addEventListener("change", () => {
      saveCinemaSettings({ autoHideSecs: Math.max(0, Number(autoHideSecs.value) || 0) });
      syncAutoHideDependents();
    });
    fadeLines.addEventListener("change", () => {
      saveCinemaSettings({ lyricsFadeLines: Math.max(0, Number(fadeLines.value) || 0) });
    });
    blurEnabled.addEventListener("change", () => {
      reveal(blurWrap, blurEnabled.checked, "flex");
      saveCinemaSettings({ lyricsBlurEnabled: blurEnabled.checked });
    });
    preventScreensaver.addEventListener("change", () => {
      saveCinemaSettings({ preventScreensaver: preventScreensaver.checked });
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
      paintAutoSwitch(DEFAULT_CINEMA_SETTINGS);
      visualizerEngine.setValue(DEFAULT_CINEMA_SETTINGS.visualizerEngine);
      visualizerQuality.setValue(DEFAULT_CINEMA_SETTINGS.visualizerQuality);
      autoHideSecs.value = String(DEFAULT_CINEMA_SETTINGS.autoHideSecs);
      wakeMode.setValue(DEFAULT_CINEMA_SETTINGS.wakeMode);
      opacityMode.setValue(DEFAULT_CINEMA_SETTINGS.opacityMode);
      syncAutoHideDependents();
      fadeLines.value = String(DEFAULT_CINEMA_SETTINGS.lyricsFadeLines);
      blurEnabled.checked = DEFAULT_CINEMA_SETTINGS.lyricsBlurEnabled;
      reveal(blurWrap, DEFAULT_CINEMA_SETTINGS.lyricsBlurEnabled, "flex");
      resetBlurMaxPx();
      extraShuffle.checked = DEFAULT_CINEMA_SETTINGS.transportExtras.includes("shuffle");
      extraRepeat.checked = DEFAULT_CINEMA_SETTINGS.transportExtras.includes("repeat");
      transportSide.setValue(DEFAULT_CINEMA_SETTINGS.transportSide);
      preventScreensaver.checked = DEFAULT_CINEMA_SETTINGS.preventScreensaver;
      openWith.setValue(DEFAULT_CINEMA_SETTINGS.openWith);
      npAlways.checked = DEFAULT_CINEMA_SETTINGS.keepNowPlaying;
      reveal(semiWrap, false);
      resetSemi();
      paintModeOptions();
    });
  }

  const outputDeviceSelect = createStyledSelect({
    options: [{ value: "", label: "Predeterminado del sistema" }],
    value: "",
    onChange: (value) => {
      setOutputDevice(value || null);
      syncOnDeviceChangeAvailability();
    },
  });
  container.querySelector<HTMLDivElement>("#output-device-select-slot")!.appendChild(outputDeviceSelect.el);
  const onDeviceConnectSelect = createStyledSelect({
    options: [
      { value: "follow", label: "Reproducir ahí" },
      { value: "ignore", label: "No hacer nada" },
    ],
    value: "follow",
    onChange: (value) => localStorage.setItem("sonora:onDeviceConnect", value),
  });
  container.querySelector<HTMLDivElement>("#on-device-connect-slot")!.appendChild(onDeviceConnectSelect.el);
  const onDeviceDisconnectSelect = createStyledSelect({
    options: [
      { value: "follow", label: "Seguir en el dispositivo de respaldo" },
      { value: "pause", label: "Pausar" },
      { value: "ignore", label: "No hacer nada" },
    ],
    value: "pause",
    onChange: (value) => localStorage.setItem("sonora:onDeviceDisconnect", value),
  });
  container.querySelector<HTMLDivElement>("#on-device-disconnect-slot")!.appendChild(onDeviceDisconnectSelect.el);
  const onDeviceChangeHint = container.querySelector<HTMLDivElement>("#on-device-change-hint")!;
  function syncOnDeviceChangeAvailability() {
    const hasManualDevice = !!getOutputDevice();
    onDeviceConnectSelect.setDisabled(hasManualDevice);
    onDeviceDisconnectSelect.setDisabled(hasManualDevice);
    reveal(onDeviceChangeHint, hasManualDevice, "block");
  }
  api.listOutputDevices().then((devices) => {
    const current = getOutputDevice();
    const options: StyledSelectOption[] = [
      { value: "", label: "Predeterminado del sistema" },
      ...devices.map((d) => ({ value: d.name, label: d.label })),
    ];
    // Si el dispositivo guardado ya no está en la lista (se desconectó), se
    // deja igual seleccionado a mano — así el usuario ve cuál eligió, en
    // vez de que la selección "vuelva" silenciosamente al predeterminado.
    if (current && !devices.some((d) => d.name === current)) {
      options.push({ value: current, label: `${current} (no disponible ahora)` });
    }
    outputDeviceSelect.setOptions(options, current ?? "");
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
  onDeviceConnectSelect.setValue(localStorage.getItem("sonora:onDeviceConnect") ?? "follow");
  onDeviceDisconnectSelect.setValue(localStorage.getItem("sonora:onDeviceDisconnect") ?? "pause");
  syncOnDeviceChangeAvailability();
  registerReset("sound", () => {
    setOutputDevice(null);
    outputDeviceSelect.setValue("");
    syncOnDeviceChangeAvailability();
    onDeviceConnectSelect.setValue("follow");
    localStorage.setItem("sonora:onDeviceConnect", "follow");
    onDeviceDisconnectSelect.setValue("pause");
    localStorage.setItem("sonora:onDeviceDisconnect", "pause");
  });

  const showSeekDialToggle = container.querySelector<HTMLInputElement>("#show-seek-dial")!;
  showSeekDialToggle.checked = getShowSeekDial();
  showSeekDialToggle.addEventListener("change", () => saveShowSeekDial(showSeekDialToggle.checked));
  registerReset("bar", () => {
    showSeekDialToggle.checked = DEFAULT_SHOW_SEEK_DIAL;
    showSeekDialToggle.dispatchEvent(new Event("change"));
  });

  const reactiveVizConfigWrap = container.querySelector<HTMLDivElement>("#reactive-viz-config-wrap")!;
  const waveformVizConfigWrap = container.querySelector<HTMLDivElement>("#waveform-viz-config-wrap")!;
  const lineVizConfigWrap = container.querySelector<HTMLDivElement>("#line-viz-config-wrap")!;
  function syncSeekBarStyleWraps(style: SeekBarStyle) {
    reveal(reactiveVizConfigWrap, style === "reactive", "block");
    reveal(waveformVizConfigWrap, style === "waveform", "block");
    reveal(lineVizConfigWrap, style === "line", "block");
  }
  syncSeekBarStyleWraps(getSeekBarStyle());
  const seekBarStyleSelect = createStyledSelect({
    options: [
      { value: "waveform", label: "Onda de la canción" },
      { value: "line", label: "Línea clásica" },
      { value: "reactive", label: "Mini-visualizador reactivo" },
    ],
    value: getSeekBarStyle(),
    onChange: (value) => {
      const style = value as SeekBarStyle;
      saveSeekBarStyle(style);
      syncSeekBarStyleWraps(style);
    },
  });
  container.querySelector<HTMLDivElement>("#seek-bar-style-select-slot")!.appendChild(seekBarStyleSelect.el);
  registerReset("bar", () => {
    seekBarStyleSelect.setValue(DEFAULT_SEEK_BAR_STYLE);
    saveSeekBarStyle(DEFAULT_SEEK_BAR_STYLE);
    syncSeekBarStyleWraps(DEFAULT_SEEK_BAR_STYLE);
  });

  // Diseño de la barra de reproducción: un dibujo de cada reparto.
  const barLayoutGrid = container.querySelector<HTMLDivElement>("#bar-layout-grid")!;
  function renderBarLayoutTiles() {
    const selected = getPlayerBarLayout();
    barLayoutGrid.innerHTML = PLAYER_BAR_LAYOUTS.map(
      (l) => `
        <div class="play-style-tile${l.id === selected ? " is-selected" : ""}" role="radio" aria-checked="${l.id === selected}" tabindex="0" data-layout="${l.id}">
          ${barLayoutSketch(l.id)}
          <span>${l.label}</span>
        </div>`,
    ).join("");
  }
  function chooseBarLayout(layout: PlayerBarLayout) {
    setPlayerBarLayout(layout);
    renderBarLayoutTiles();
  }
  barLayoutGrid.addEventListener("click", (e) => {
    const tile = (e.target as HTMLElement).closest<HTMLElement>(".play-style-tile");
    if (tile) chooseBarLayout(tile.dataset.layout as PlayerBarLayout);
  });
  barLayoutGrid.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const tile = (e.target as HTMLElement).closest<HTMLElement>(".play-style-tile");
    if (!tile) return;
    e.preventDefault();
    chooseBarLayout(tile.dataset.layout as PlayerBarLayout);
    barLayoutGrid.querySelector<HTMLElement>(`[data-layout="${tile.dataset.layout}"]`)?.focus();
  });
  renderBarLayoutTiles();
  registerReset("bar", () => chooseBarLayout(DEFAULT_PLAYER_BAR_LAYOUT));

  // Estilo del botón de reproducir: muestras con el botón de verdad (el atributo en la muestra aplica las mismas reglas).
  const playStyleGrid = container.querySelector<HTMLDivElement>("#play-style-grid")!;
  function renderPlayStyleTiles() {
    const selected = getPlayButtonStyle();
    playStyleGrid.innerHTML = PLAY_BUTTON_STYLES.map(
      (st) => `
        <div class="play-style-tile${st.id === selected ? " is-selected" : ""}" role="radio" aria-checked="${st.id === selected}" tabindex="0" data-style="${st.id}"${st.id === "icon" ? "" : ` data-play-style="${st.id}"`}>
          <span class="transport__play transport__play--optical-nudge">${icon("play", 18)}</span>
          <span>${st.label}</span>
        </div>`,
    ).join("");
  }
  function choosePlayStyle(style: PlayButtonStyle) {
    setPlayButtonStyle(style);
    renderPlayStyleTiles();
  }
  playStyleGrid.addEventListener("click", (e) => {
    const tile = (e.target as HTMLElement).closest<HTMLElement>(".play-style-tile");
    if (tile) choosePlayStyle(tile.dataset.style as PlayButtonStyle);
  });
  playStyleGrid.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const tile = (e.target as HTMLElement).closest<HTMLElement>(".play-style-tile");
    if (!tile) return;
    e.preventDefault();
    choosePlayStyle(tile.dataset.style as PlayButtonStyle);
    playStyleGrid.querySelector<HTMLElement>(`[data-style="${tile.dataset.style}"]`)?.focus();
  });
  renderPlayStyleTiles();
  registerReset("bar", () => choosePlayStyle(DEFAULT_PLAY_BUTTON_STYLE));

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
  const reactiveFpsSelect = createStyledSelect({
    options: [
      { value: "60", label: "60 (más fluido)" },
      { value: "30", label: "30 (gasta la mitad)" },
    ],
    value: String(reactiveViz.fps),
    onChange: (value) => saveReactiveVizSettings({ fps: value === "30" ? 30 : 60 }),
  });
  container.querySelector<HTMLDivElement>("#reactive-viz-fps-slot")!.appendChild(reactiveFpsSelect.el);
  registerReset("bar", () => {
    resetReactiveBars();
    resetReactiveSensitivity();
    resetReactiveDecay();
    reactiveFpsSelect.setValue(String(DEFAULT_REACTIVE_VIZ_SETTINGS.fps));
    saveReactiveVizSettings({ fps: DEFAULT_REACTIVE_VIZ_SETTINGS.fps });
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
  registerReset("bar", () => {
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
  registerReset("bar", () => {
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
  reveal(volNormGainWrap, volNorm.checked, "block");
  volNorm.addEventListener("change", () => {
    localStorage.setItem("sonora:volumeNormalization", String(volNorm.checked));
    deferEffect("volnorm", ["sonora:volumeNormalization"], () => api.setVolumeNormalization(localStorage.getItem("sonora:volumeNormalization") === "true"));
    // Punto (reporte del usuario): la ganancia extra es "además de la
    // normalización automática" — sin la normalización prendida no hace
    // nada (ver process() en eq.rs, corta antes de tocar ese gain), así
    // que no tiene sentido dejarla a la vista mientras está apagada.
    reveal(volNormGainWrap, volNorm.checked, "block");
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
        deferEffect("volnorm-gain", ["sonora:volumeNormalizationGainDb"], () =>
          api.setVolumeNormalizationGain(Number(localStorage.getItem("sonora:volumeNormalizationGainDb") ?? "0"))
        );
      },
      onReady: ({ reset }) => (resetVolNormGain = reset),
    })
  );
  registerReset("sound", () => {
    volNorm.checked = false;
    volNorm.dispatchEvent(new Event("change"));
    resetVolNormGain();
  });

  // ReplayGain y la normalización automática hacen lo mismo de dos formas: encender una apaga la otra.
  const replayGain = createStyledSelect({
    options: [
      { value: "off", label: "Desactivado" },
      { value: "track", label: "Por canción" },
      { value: "album", label: "Por álbum" },
    ],
    value: getReplayGainMode(),
    onChange: (mode) => {
      setReplayGainMode(mode as ReplayGainMode);
      if (mode !== "off" && volNorm.checked) {
        volNorm.checked = false;
        volNorm.dispatchEvent(new Event("change"));
      }
    },
  });
  container.querySelector<HTMLDivElement>("#replay-gain-slot")!.appendChild(replayGain.el);
  volNorm.addEventListener("change", () => {
    if (volNorm.checked && replayGain.getValue() !== "off") {
      replayGain.setValue("off");
      setReplayGainMode("off");
    }
  });

  const gaplessToggle = container.querySelector<HTMLInputElement>("#gapless-toggle")!;
  gaplessToggle.checked = getGapless();
  gaplessToggle.addEventListener("change", () => setGapless(gaplessToggle.checked));
  registerReset("sound", () => {
    replayGain.setValue("off");
    setReplayGainMode("off");
    gaplessToggle.checked = true;
    setGapless(true);
  });

  const crossfadeManualWrap = container.querySelector<HTMLDivElement>("#crossfade-manual-wrap")!;
  function syncCrossfadeManualWrapVisibility(secs: number) {
    reveal(crossfadeManualWrap, secs > 0, "flex");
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
    "Siguiente y Anterior también hacen crossfade.",
    "Siguiente y Anterior cortan seco. El crossfade es solo automático."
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
  registerReset("appearance", () => {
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

  // Unwrapped es una experiencia a pantalla completa de la ventana principal: desde
  // acá solo se le pide que lo abra (y Configuración se esconde).
  container.querySelector<HTMLButtonElement>("#btn-open-unwrapped")!.addEventListener("click", () => {
    void api.openUnwrapped().catch((e) => console.error("Sonora: no se pudo abrir el Unwrapped:", e));
  });

  const changeIconStatus = container.querySelector<HTMLDivElement>("#change-icon-status")!;
  container.querySelector("#btn-change-icon")!.addEventListener("click", async () => {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Imágenes", extensions: ["png", "ico", "jpg", "jpeg", "bmp"] }],
    });
    if (!selected) return;
    try {
      changeIconStatus.textContent = await api.setCustomIcon(selected as string);
    } catch (err) {
      changeIconStatus.textContent = `No se pudo cambiar el ícono: ${err}`;
    }
  });
  container.querySelector("#btn-reset-icon")!.addEventListener("click", async () => {
    try {
      changeIconStatus.textContent = await api.setCustomIcon(null);
    } catch (err) {
      changeIconStatus.textContent = `No se pudo restaurar: ${err}`;
    }
  });

  // --- Visual (fuente + ajustes finos, puntos 27/30/31) ---
  const coverColorSelect = createStyledSelect({
    options: [
      { value: "off", label: "Desactivado" },
      { value: "panel", label: "Panel lateral y modo cine" },
      { value: "app", label: "Toda la app (acento según la canción)" },
    ],
    value: getCoverColorMode(),
    onChange: (value) => setCoverColorMode(value as CoverColorMode),
  });
  container.querySelector<HTMLDivElement>("#cover-color-slot")!.appendChild(coverColorSelect.el);
  registerReset("appearance", () => {
    setCoverColorMode(DEFAULT_COVER_COLOR_MODE);
    coverColorSelect.setValue(DEFAULT_COVER_COLOR_MODE);
  });
  // El acento "según la canción" también se elige desde Temas y desde la bienvenida.
  const syncCoverColorSelect = () => coverColorSelect.setValue(getCoverColorMode());
  window.addEventListener("sonora:cover-color-mode-changed", syncCoverColorSelect);
  window.addEventListener("storage", (e) => e.key === "sonora:coverColorMode" && syncCoverColorSelect());

  const fontSelect = createStyledSelect({
    options: [],
    value: getFontBody() ?? "Inter",
    onChange: (value) => {
      setFontBody(value);
      document.documentElement.style.setProperty("--font-body", `"${value}", sans-serif`);
    },
  });
  container.querySelector<HTMLDivElement>("#font-select-slot")!.appendChild(fontSelect.el);
  const fontLockNotice = container.querySelector<HTMLDivElement>("#font-lock-notice")!;
  const customFontsList = container.querySelector<HTMLDivElement>("#custom-fonts-list")!;

  function renderFontOptions() {
    const custom = getCustomFonts();
    const options: StyledSelectOption[] = [
      ...FONT_OPTIONS.map((f) => ({ value: f, label: f, labelStyle: `font-family:'${f}', sans-serif;` })),
      ...(custom.length
        ? [
            { value: "separator", label: "──────────", disabled: true },
            ...custom.map((f) => ({ value: f.name, label: f.name, labelStyle: `font-family:'${f.name}', sans-serif;` })),
          ]
        : []),
    ];
    fontSelect.setOptions(options, getFontBody() ?? "Inter");
  }
  renderFontOptions();
  // Hallazgo 9 (auditoría): "Restablecer pestaña" (Apariencia) no tocaba la
  // fuente — "Inter" es el default real: `getFontBody() ?? "Inter"` arriba,
  // y `setFontBody(null)` borra lo guardado.
  registerReset("appearance", () => {
    setFontBody(null);
    fontSelect.setValue("Inter");
    document.documentElement.style.setProperty("--font-body", `"Inter", sans-serif`);
  });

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
    const imported = parseImportedThemes(importedRaw);
    const activeTheme = [...builtin, ...imported].find((t: { id: string }) => t.id === lastThemeId) ?? builtin[0];
    const lock = isFontLocked(activeTheme);
    fontSelect.setDisabled(lock.locked);
    if (lock.locked) {
      fontLockNotice.style.display = "block";
      fontLockNotice.textContent = lock.reason ?? "Este tema bloqueó el cambio de fuente.";
    }
  })();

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

  // Punto (rediseño visual, pedido del usuario: "que se adapte mejor a
  // escalas más grandes"). La ventana de Configuración es OTRO proceso —
  // esto solo cambia el valor guardado; quien de verdad aplica el zoom +
  // redimensiona la ventana real es applyUiScale() en main.ts (ventana
  // principal), disparado acá vía el puente de "storage" ya existente.
  const uiScaleSelect = createStyledSelect({
    options: UI_SCALE_OPTIONS.map((v) => ({ value: String(v), label: v === 100 ? "100% (normal)" : `${v}%` })),
    value: String(getUiScale()),
    onChange: (v) => {
      setUiScale(Number(v) as UiScale);
      window.dispatchEvent(new Event("sonora:ui-scale-staged"));
    },
  });
  container.querySelector<HTMLDivElement>("#ui-scale-slot")!.appendChild(uiScaleSelect.el);
  registerReset("appearance", () => {
    uiScaleSelect.setValue("100");
    setUiScale(100);
    window.dispatchEvent(new Event("sonora:ui-scale-staged"));
  });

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

  const titleCoverToggle = container.querySelector<HTMLInputElement>("#title-cover-toggle")!;
  titleCoverToggle.checked = getTitleCoverEnabled();
  titleCoverToggle.addEventListener("change", () => setTitleCoverEnabled(titleCoverToggle.checked));
  registerReset("appearance", () => {
    titleCoverToggle.checked = false;
    titleCoverToggle.dispatchEvent(new Event("change"));
  });

  const iconAnimationsToggle = container.querySelector<HTMLInputElement>("#icon-animations-toggle")!;
  iconAnimationsToggle.checked = getIconAnimationsEnabled();
  iconAnimationsToggle.addEventListener("change", () => setIconAnimationsEnabled(iconAnimationsToggle.checked));
  registerReset("appearance", () => {
    iconAnimationsToggle.checked = true;
    iconAnimationsToggle.dispatchEvent(new Event("change"));
  });

  container.querySelector("#btn-open-welcome")?.addEventListener("click", () => void emit("open-welcome"));
  mountSharingPanel(container.querySelector<HTMLDivElement>("#sharing-panel")!);
  container.querySelector("#btn-default-player")?.addEventListener("click", () => {
    const status = container.querySelector<HTMLElement>("#default-player-status")!;
    api.setDefaultPlayer().then((m) => (status.textContent = m), (e) => (status.textContent = String(e)));
  });
  container.querySelector("#btn-open-logs")?.addEventListener("click", () => void api.openLogsFolder().catch(() => {}));
  container.querySelector("#btn-export-settings")?.addEventListener("click", async () => {
    try {
      const path = await exportSettingsToFile();
      if (path) await showNotice(tr("Tus ajustes se guardaron en:") + "\n" + path, tr("Ajustes exportados"));
    } catch (e) {
      await showNotice(String(e), tr("No se pudo guardar el archivo"));
    }
  });
  container.querySelector("#btn-import-settings")?.addEventListener("click", async () => {
    try {
      const picked = await pickSettingsFile();
      if (!picked) return;
      if (picked === "invalid") {
        await showNotice(tr("Ese archivo no es una copia de ajustes de Sonora."), tr("No se pudo importar"));
        return;
      }
      const ok = await confirmDestructiveAction(
        tr("¿Importar los ajustes?"),
        t("settings.importBody", { count: picked.count, n: picked.count }),
        tr("Importar")
      );
      if (ok) await applySettings(picked.settings);
    } catch (e) {
      await showNotice(String(e), tr("No se pudo importar"));
    }
  });

  // --- Idioma ---
  const langSelect = createStyledSelect({ options: [], value: languageChoice(), onChange: (v) => void setLanguage(v).then(() => fillLanguages()) });
  container.querySelector<HTMLDivElement>("#language-select-slot")!.appendChild(langSelect.el);
  const langStatus = container.querySelector<HTMLDivElement>("#language-status")!;
  const langCustomToggle = container.querySelector<HTMLInputElement>("#lang-custom-toggle")!;
  const langCustomTools = container.querySelector<HTMLDivElement>("#lang-custom-tools")!;
  langCustomToggle.addEventListener("change", () => {
    reveal(langCustomTools, langCustomToggle.checked, "flex");
    if (!langCustomToggle.checked) langStatus.textContent = "";
  });
  const fillLanguages = async () => {
    const langs = await languageOptions();
    const custom = new Set((await listLanguages()).filter((l) => l.custom).map((l) => l.code));
    langSelect.setOptions(
      langs.map((l) => ({ value: l.code, label: custom.has(l.code) ? `${l.name} ✎` : l.name })),
      languageChoice()
    );
  };
  void fillLanguages();
  const langRun = (id: string, job: () => Promise<string | void>) =>
    container.querySelector(id)?.addEventListener("click", async () => {
      try {
        langStatus.textContent = (await job()) ?? "";
      } catch (e) {
        langStatus.textContent = "";
        await showNotice(String(e), "No se pudo completar");
      }
    });
  langRun("#btn-lang-folder", async () => {
    await api.openLanguagesFolder();
  });
  langRun("#btn-lang-reload", async () => {
    await reloadLanguages();
    await fillLanguages();
    return "Idiomas recargados.";
  });
  langRun("#btn-lang-export", async () => {
    const f = await buildCurrentFile();
    return `Guardado en: ${await api.writeUserLanguage(f.file, f.text)} (edítalo y pulsa "Recargar idiomas")`;
  });
  langRun("#btn-lang-template", async () => `Guardada en: ${await api.writeUserLanguage("_plantilla.json", await buildTemplate())}`);
  const performanceMode = createStyledSelect({
    options: [
      { value: "auto", label: "Automático" },
      { value: "light", label: "Ligero" },
      { value: "full", label: "Completo" },
    ],
    value: getPerformanceSetting(),
    onChange: (value) => setPerformanceSetting(value as PerformanceSetting),
  });
  container.querySelector<HTMLDivElement>("#performance-mode-slot")!.appendChild(performanceMode.el);
  registerReset("appearance", () => {
    performanceMode.setValue("auto");
    setPerformanceSetting("auto");
  });

  const smoothScrollToggle = container.querySelector<HTMLInputElement>("#smooth-scroll-toggle")!;
  // En Windows el navegador interno ya desplaza suave y no deja cambiarlo en caliente.
  if (!/linux/i.test(navigator.userAgent)) container.querySelector<HTMLElement>("#smooth-scroll-row")!.style.display = "none";
  smoothScrollToggle.checked = getSmoothScrollEnabled();
  smoothScrollToggle.addEventListener("change", () => setSmoothScrollEnabled(smoothScrollToggle.checked));
  registerReset("appearance", () => {
    smoothScrollToggle.checked = true;
    smoothScrollToggle.dispatchEvent(new Event("change"));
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
  registerReset("bar", () => {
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
    ["rating", "Calificación (estrellas)"],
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
  registerReset("bar", () => {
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
      const groupBox = document.createElement("div");
      groupBox.className = "shortcut-group";
      const groupLabel = document.createElement("div");
      groupLabel.className = "settings-group-label";
      groupLabel.textContent = group;
      groupBox.appendChild(groupLabel);
      shortcutsList.appendChild(groupBox);

      for (const def of SHORTCUT_ACTIONS.filter((a) => a.group === group)) {
        const row = document.createElement("div");
        row.className = "shortcut-row";
        row.dataset.searchRow = "";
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
          // Hallazgo 8 (auditoría): esto usaba `addBtn.disabled = true` acá
          // — probado a mano que deshabilitar un elemento ENFOCADO le saca
          // el foco de inmediato, en el mismo instante (no cuando el
          // usuario de verdad hace clic en otro lado), así que un listener
          // de "blur" agregado DESPUÉS de esa línea nunca llega a
          // dispararse de nuevo. Sin `.disabled` (con pointer-events:none
          // nomás para bloquear un segundo clic mientras se captura), el
          // botón se queda realmente enfocado y sí puede perder el foco
          // como corresponde si el usuario se va a otro campo sin llegar a
          // apretar una tecla — ahí es donde entra el "blur" de abajo, para
          // no dejar la captura global de teclado viva secuestrando la
          // primera tecla que se escriba en ese otro campo.
          if (addBtn.dataset.capturing === "true") return;
          addBtn.dataset.capturing = "true";
          addBtn.textContent = "Pulsa una tecla…";
          addBtn.style.opacity = "0.6";
          addBtn.style.pointerEvents = "none";
          addBtn.focus();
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
          // Misma limpieza que ya usaba Escape — ahora también se dispara
          // desde el blur de más abajo.
          const onBlur = () => {
            cleanup();
            renderShortcutsList();
          };
          const cleanup = () => {
            window.removeEventListener("keydown", onKey, true);
            addBtn.removeEventListener("blur", onBlur);
          };
          window.addEventListener("keydown", onKey, true);
          addBtn.addEventListener("blur", onBlur);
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
        groupBox.appendChild(row);
      }
    }
    if (settingsSearch.value) applySettingsSearch();
  }
  renderShortcutsList();
  registerReset("shortcuts", () => {
    for (const def of SHORTCUT_ACTIONS) resetShortcut(def.id);
    renderShortcutsList();
  });

  // Punto 133: un desplegable por botón SMTC (los que Windows ya separó de los gestos del auricular
  // Bluetooth), con el mismo catálogo de acciones que los atajos de teclado.
  const bluetoothGesturesList = container.querySelector<HTMLDivElement>("#bluetooth-gestures-list")!;
  const bluetoothRemap = container.querySelector<HTMLInputElement>("#bluetooth-remap")!;
  function renderBluetoothGesturesList() {
    bluetoothGesturesList.innerHTML = "";
    bluetoothRemap.checked = isBluetoothRemapOn();
    const gestures = getBluetoothGestures();
    (Object.keys(SMTC_BUTTON_LABELS) as SmtcButtonId[]).forEach((button) => {
      const row = document.createElement("div");
      row.dataset.searchRow = "";
      row.style.cssText = "display:flex; align-items:center; justify-content:space-between; gap:12px;";
      row.innerHTML = `<span style="font-size:12.5px;">${SMTC_BUTTON_LABELS[button]}</span>`;
      const action = createStyledSelect({
        options: SHORTCUT_ACTIONS.map((def) => ({ value: def.id, label: def.label })),
        value: gestures[button],
        onChange: (value) => setBluetoothGesture(button, value as ShortcutActionId),
      });
      action.el.style.cssText = "width:260px; max-width:55%; flex-shrink:0;";
      row.appendChild(action.el);
      bluetoothGesturesList.appendChild(row);
    });
    reveal(bluetoothGesturesList, bluetoothRemap.checked, "flex");
  }
  bluetoothRemap.addEventListener("change", () => {
    setBluetoothRemapOn(bluetoothRemap.checked);
    reveal(bluetoothGesturesList, bluetoothRemap.checked, "flex");
  });
  renderBluetoothGesturesList();
  registerReset("shortcuts", () => {
    (Object.keys(SMTC_BUTTON_LABELS) as SmtcButtonId[]).forEach((button) => resetBluetoothGesture(button));
    setBluetoothRemapOn(false);
    renderBluetoothGesturesList();
  });

  const miniSettingsHost = container.querySelector<HTMLDivElement>("#mini-player-settings")!;
  renderMiniPlayerSettings(miniSettingsHost);
  renderMiniSkinPicker(container.querySelector<HTMLDivElement>("#mini-skin-picker")!, () => renderMiniPlayerSettings(miniSettingsHost));
  registerReset("appearance", () => resetMiniPlayerSettings(miniSettingsHost));
  container.querySelector("#btn-try-mini")!.addEventListener("click", () => void emit("open-mini"));

  const closeToTrayToggle = container.querySelector<HTMLInputElement>("#close-to-tray")!;
  closeToTrayToggle.checked = localStorage.getItem("sonora:closeToTray") !== "false";
  closeToTrayToggle.addEventListener("change", () => {
    localStorage.setItem("sonora:closeToTray", String(closeToTrayToggle.checked));
    deferEffect("close-to-tray", ["sonora:closeToTray"], () => {
      void api.setCloseToTray(localStorage.getItem("sonora:closeToTray") !== "false").catch(() => {});
    });
  });

  const fastOpenToggle = container.querySelector<HTMLInputElement>("#fast-open")!;
  fastOpenToggle.checked = localStorage.getItem("sonora:fastOpen") === "true";
  fastOpenToggle.addEventListener("change", () => {
    localStorage.setItem("sonora:fastOpen", String(fastOpenToggle.checked));
  });

  // Los textos de licencia pesan: se cargan solo al pedirlos (los genera scripts/gen-licenses.py).
  container.querySelector("#btn-licenses")!.addEventListener("click", async () => {
    const { default: text } = await import("../assets/licenses.txt?raw");
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.innerHTML = `
      <div class="confirm-dialog licenses-dialog" role="dialog" aria-modal="true">
        <div class="confirm-dialog__title">Licencias de terceros</div>
        <pre class="licenses-dialog__text thin-scroll" data-no-i18n></pre>
        <div class="confirm-dialog__actions"><button class="btn-secondary" type="button">Cerrar</button></div>
      </div>`;
    overlay.querySelector("pre")!.textContent = text;
    const close = () => {
      overlay.remove();
      document.removeEventListener("keydown", onKey, true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      close();
    };
    overlay.querySelector("button")!.addEventListener("click", close);
    overlay.addEventListener("click", (e) => e.target === overlay && close());
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(overlay);
    overlay.querySelector("button")!.focus();
  });

  container.querySelectorAll<HTMLAnchorElement>("[data-credit-url]").forEach((a) => {
    a.addEventListener("click", (e) => {
      e.preventDefault();
      void openExternal(a.dataset.creditUrl!);
    });
  });

  // --- Actualizaciones desde el repo público de instaladores ---
  const RELEASES_PAGE_URL = "https://github.com/Amariless/Sonora/releases/latest";
  const updateVersionEl = container.querySelector<HTMLDivElement>("#app-update-version")!;
  const updateStatusEl = container.querySelector<HTMLDivElement>("#app-update-status")!;
  const updateCheckBtn = container.querySelector<HTMLButtonElement>("#app-update-check-btn")!;
  const updateRunBtn = container.querySelector<HTMLButtonElement>("#app-update-run-btn")!;
  const updateOpenBtn = container.querySelector<HTMLButtonElement>("#app-update-open-btn")!;
  const updateProgressEl = container.querySelector<HTMLDivElement>("#app-update-progress")!;
  const updateProgressFill = container.querySelector<HTMLDivElement>("#app-update-progress-fill")!;

  void getVersion().then((v) => {
    updateVersionEl.textContent = `Versión instalada: ${v}`;
    container.querySelector("#app-credits-version")!.textContent = `Sonora ${v}`;
  });

  const notifyToggle = container.querySelector<HTMLInputElement>("#app-update-notify")!;
  notifyToggle.checked = getUpdateNotify();
  notifyToggle.addEventListener("change", () => setUpdateNotify(notifyToggle.checked));

  updateOpenBtn.addEventListener("click", () => {
    void openExternal(RELEASES_PAGE_URL);
  });

  // Debajo del estado, cuando la app no puede instalarse sola: la explicación y, si hay, el comando.
  const updateExtra = document.createElement("div");
  updateStatusEl.after(updateExtra);
  updateCheckBtn.addEventListener("click", async () => {
    updateCheckBtn.disabled = true;
    updateExtra.replaceChildren();
    updateStatusEl.textContent = "Buscando actualizaciones...";
    updateRunBtn.style.display = "none";
    updateOpenBtn.style.display = "none";
    try {
      const info = await api.updateCheck();
      updateVersionEl.textContent = `Versión instalada: ${info.current_version}`;
      if (!info.available) {
        updateStatusEl.textContent = "Ya estás en la última versión.";
      } else {
        updateStatusEl.textContent = `${tr(`Hay una versión nueva: ${info.new_version}.`)}${info.notes ? "\n" + info.notes : ""}`;
        updateStatusEl.style.whiteSpace = "pre-wrap";
        if (info.can_self_install) updateRunBtn.style.display = "";
        else {
          const hint = document.createElement("div");
          hint.className = "settings-desc";
          hint.style.marginBottom = "10px";
          hint.textContent = t(info.command ? "update.commandHint" : "update.manualHint");
          updateExtra.append(hint, ...(info.command ? [createCommandBox(info.command).el] : []));
          if (!info.command) updateOpenBtn.style.display = "";
        }
      }
    } catch (e) {
      updateStatusEl.textContent = `No se pudo buscar actualizaciones: ${e}`;
    } finally {
      updateCheckBtn.disabled = false;
    }
  });

  updateRunBtn.addEventListener("click", async () => {
    updateRunBtn.disabled = true;
    updateCheckBtn.disabled = true;
    updateStatusEl.textContent = "Descargando la actualización...";
    updateProgressEl.style.display = "block";
    const unlisten = await listen<{ downloaded: number; total: number | null }>("update-progress", (ev) => {
      const { downloaded, total } = ev.payload;
      if (total) updateProgressFill.style.width = `${Math.min(100, (downloaded / total) * 100)}%`;
    });
    try {
      await api.updateInstall();
      updateStatusEl.textContent = "Instalando... Sonora se va a reiniciar sola.";
    } catch (e) {
      updateStatusEl.textContent = `No se pudo actualizar: ${e}`;
      updateRunBtn.disabled = false;
      updateCheckBtn.disabled = false;
      updateProgressEl.style.display = "none";
    } finally {
      unlisten();
    }
  });
}
