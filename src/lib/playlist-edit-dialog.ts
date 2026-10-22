// Diálogo exclusivo para editar UNA playlist normal (nombre, color, ícono,
// descripción) — pedido del usuario: clic derecho → "Editar" sobre una
// playlist normal en el panel lateral abría la ventana entera de
// Configuración y saltaba a "Playlists agregadas" solo para tocar estos
// mismos 4 campos. Mismo criterio que ya se usó para las inteligentes (ver
// smart-playlist-editor-dialog.ts): un menú exclusivo para ESA playlist
// puntual, en la ventana principal, sin pasar por Configuración para nada.
//
// Cada campo guarda solo (mismo patrón que la fila equivalente en
// Configuración → Playlists) — no hay un botón "Guardar" aparte. Cada
// mutador de playlists-store.ts dispara "sonora:playlists-changed" solo,
// así que el panel lateral se refresca solo sin que este diálogo necesite
// devolver ningún callback.
import { icon } from "./icons";
import {
  type PlaylistRef,
  type PlaylistIconName,
  PLAYLIST_ICON_OPTIONS,
  setPlaylistName,
  setPlaylistColor,
  setPlaylistIcon,
  setPlaylistDescription,
  resetPlaylistCustomization,
  playlistLivesInUserFolders,
  setPlaylistExportToFolders,
} from "./playlists-store";

function currentAccentHex(): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue("--color-accent").trim();
  return v || "#e8a33d";
}

export function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

/// HTML + cableado del interruptor "Incluir en mis carpetas de playlists"
/// (compartido con el editor de playlists inteligentes). `root` es el
/// elemento del diálogo donde se insertó `exportToggleHtml`.
export function exportToggleHtml(pl: PlaylistRef): string {
  const lives = playlistLivesInUserFolders(pl);
  return `
    <label class="playlist-export-toggle${lives ? " is-disabled" : ""}" title="${
      lives
        ? "Esta playlist ya está en tus carpetas de playlists"
        : "Guarda una copia en tus carpetas de playlists (Configuración → Playlists) para que aparezca junto a las demás en esos archivos"
    }">
      <span class="switch"><input type="checkbox" id="ped-export" ${pl.exportedPaths?.length || lives ? "checked" : ""} ${lives ? "disabled" : ""} /><span></span></span>
      <span class="playlist-export-toggle__text">
        <span>Incluir en mis carpetas de playlists</span>
        <small id="ped-export-hint">${
          lives ? "Ya está en tus carpetas." : "Aparece junto a las demás en los archivos (para sincronizar con otras apps o dispositivos)."
        }</small>
      </span>
    </label>`;
}

export function wireExportToggle(root: HTMLElement, pl: PlaylistRef) {
  const toggle = root.querySelector<HTMLInputElement>("#ped-export");
  const hint = root.querySelector<HTMLElement>("#ped-export-hint");
  if (!toggle || !hint || toggle.disabled) return;
  toggle.addEventListener("change", async () => {
    const wanted = toggle.checked;
    toggle.disabled = true;
    const result = await setPlaylistExportToFolders(pl, wanted);
    toggle.disabled = false;
    if (result === "no-folders") {
      toggle.checked = false;
      hint.textContent = "Primero elegí una carpeta de playlists en Configuración → Playlists.";
    } else if (result === "error") {
      toggle.checked = !wanted;
      hint.textContent = "No se pudo escribir en la carpeta. Revisá que exista y tenga permiso.";
    } else {
      hint.textContent = wanted ? "Copia guardada en tus carpetas." : "Copia quitada de tus carpetas.";
    }
  });
}

export function openPlaylistEditDialog(pl: PlaylistRef) {
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.innerHTML = `
    <div class="confirm-dialog playlist-edit-dialog" role="dialog" aria-modal="true">
      <div class="confirm-dialog__title">Editar playlist</div>
      <div class="playlist-edit-dialog__row">
        <input type="text" id="ped-name" value="${escapeAttr(pl.name)}" maxlength="80" placeholder="Nombre..." autocomplete="off" />
        <input type="color" id="ped-color" value="${pl.color ?? currentAccentHex()}" title="Color" />
        <div class="playlist-icon-picker" id="ped-icon-picker">
          <button type="button" class="playlist-icon-picker__trigger" id="ped-icon-trigger" title="Elegir ícono">
            ${
              pl.iconName
                ? icon(pl.iconName, 15)
                : `<span class="playlist-icon-picker__dot" style="background:${pl.color ?? currentAccentHex()}"></span>`
            }
          </button>
          <div class="playlist-icon-picker__popover" id="ped-icon-popover" role="group" aria-label="Ícono de la playlist" hidden>
            <button type="button" data-icon-choice="" class="playlist-icon-picker__btn${!pl.iconName ? " is-active" : ""}" title="Punto de color (sin ícono)">
              <span class="playlist-icon-picker__dot" style="background:${pl.color ?? currentAccentHex()}"></span>
            </button>
            ${PLAYLIST_ICON_OPTIONS.map(
              (name) =>
                `<button type="button" data-icon-choice="${name}" class="playlist-icon-picker__btn${pl.iconName === name ? " is-active" : ""}" title="${name}">${icon(name, 14)}</button>`
            ).join("")}
          </div>
        </div>
      </div>
      <input type="text" id="ped-description" value="${escapeAttr(pl.description ?? "")}" maxlength="140" placeholder="Descripción (opcional)..." class="playlist-edit-dialog__description" autocomplete="off" />
      ${exportToggleHtml(pl)}
      <div class="confirm-dialog__actions" style="justify-content:space-between;">
        <button class="btn-secondary" id="ped-reset" title="Restaurar color e ícono por defecto">${icon("refreshCw", 13)} Restaurar</button>
        <button class="btn-secondary" id="ped-close">Listo</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const nameInput = overlay.querySelector<HTMLInputElement>("#ped-name")!;
  const colorInput = overlay.querySelector<HTMLInputElement>("#ped-color")!;
  const descInput = overlay.querySelector<HTMLInputElement>("#ped-description")!;
  const iconPicker = overlay.querySelector<HTMLDivElement>("#ped-icon-picker")!;
  const iconTrigger = overlay.querySelector<HTMLButtonElement>("#ped-icon-trigger")!;
  const iconPopover = overlay.querySelector<HTMLDivElement>("#ped-icon-popover")!;
  const resetBtn = overlay.querySelector<HTMLButtonElement>("#ped-reset")!;

  nameInput.focus();
  wireExportToggle(overlay, pl);

  function close() {
    overlay.remove();
    document.removeEventListener("keydown", onKeydown);
    document.removeEventListener("click", onDocClickClosePopover);
  }
  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") close();
  }
  // Hallazgo de auditoría: el único "clic afuera cierra" era sobre el
  // overlay entero (cierra el diálogo completo) — el popover de íconos no
  // tenía forma de cerrarse solo con un clic en otro campo del mismo
  // diálogo. El trigger hace stopPropagation() en su propio click, así que
  // este listener no lo ve y no se cierra apenas se abre.
  function onDocClickClosePopover(e: MouseEvent) {
    if (!iconPopover.hidden && !iconPicker.contains(e.target as Node)) iconPopover.hidden = true;
  }
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("click", onDocClickClosePopover);
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelector("#ped-close")!.addEventListener("click", close);

  nameInput.addEventListener("change", () => {
    const name = nameInput.value.trim();
    if (!name) {
      nameInput.value = pl.name;
      return;
    }
    setPlaylistName(pl.id, name);
  });
  nameInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") nameInput.blur();
  });

  descInput.addEventListener("change", () => setPlaylistDescription(pl.id, descInput.value.trim()));

  colorInput.addEventListener("change", () => {
    setPlaylistColor(pl.id, colorInput.value);
    // El punto de color adentro del picker de ícono (cuando no hay ícono
    // elegido) usa este mismo color — sin volver a pintarlo, quedaba
    // mostrando el color viejo hasta cerrar y reabrir el diálogo.
    overlay.querySelectorAll<HTMLSpanElement>(".playlist-icon-picker__dot").forEach((dot) => {
      dot.style.background = colorInput.value;
    });
  });

  iconTrigger.addEventListener("click", (e) => {
    e.stopPropagation();
    iconPopover.hidden = !iconPopover.hidden;
  });
  iconPopover.querySelectorAll<HTMLButtonElement>("[data-icon-choice]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const chosen = (btn.dataset.iconChoice ?? "") as PlaylistIconName | "";
      setPlaylistIcon(pl.id, chosen);
      iconTrigger.innerHTML = chosen
        ? icon(chosen, 15)
        : `<span class="playlist-icon-picker__dot" style="background:${colorInput.value}"></span>`;
      iconPopover.querySelectorAll<HTMLButtonElement>("[data-icon-choice]").forEach((b) => {
        b.classList.toggle("is-active", b.dataset.iconChoice === chosen);
      });
      iconPopover.hidden = true;
    });
  });

  resetBtn.addEventListener("click", () => {
    resetPlaylistCustomization(pl.id);
    close();
  });
}
