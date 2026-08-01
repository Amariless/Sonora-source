import { open } from "@tauri-apps/plugin-dialog";
import { convertFileSrc } from "@tauri-apps/api/core";
import { api, type Theme } from "../lib/invoke";
import { applyTheme } from "../lib/theme-engine";
import { icon } from "../lib/icons";
import { createColorWheel, type ColorWheelHandle } from "../components/color-wheel";
import { confirmDestructiveAction } from "../components/confirm-dialog";
import {
  getCustomizableTokens,
  getActiveRecolor,
  setActiveRecolor,
  clearActiveRecolor,
  getTemplates,
  saveTemplate,
  deleteTemplate,
  withActiveRecolor,
} from "../lib/theme-recolor-store";

const TOKEN_LABELS: Record<string, string> = {
  accent: "Acento primario",
  accent_secondary: "Acento secundario",
  background: "Fondo",
  surface: "Superficie",
  surface_elevated: "Superficie elevada",
  text_primary: "Texto principal",
  text_secondary: "Texto secundario",
  border: "Bordes",
};

// Punto 15 (ronda C): esto ya no crea un tema nuevo — guarda (o limpia) un
// override de colores atado al ID del tema base, y opcionalmente lo guarda
// también como plantilla con nombre en la misma caja (punto 17: separadas
// por tema, no un pool global). `onApply` recibe el tema YA con el override
// mezclado, listo para pintar — el llamador decide qué hacer con eso (igual
// que ya hacía con cualquier otro tema elegido de la grilla).
function openColorCustomizer(baseTheme: Theme, onApply: (theme: Theme) => void) {
  const tokens = getCustomizableTokens(baseTheme);
  const activeOverrides = getActiveRecolor(baseTheme.id);
  const startColors: Record<string, string> = { ...baseTheme.colors, ...activeOverrides };

  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.innerHTML = `
    <div class="confirm-dialog color-customizer">
      <div class="confirm-dialog__title">Personalizar "${baseTheme.name}"</div>
      ${
        tokens.length === 0
          ? `<div style="color:var(--color-text-secondary); font-size:12.5px;">Este tema no tiene colores para personalizar.</div>`
          : `<div class="color-customizer__wheels" id="customizer-wheels"></div>`
      }
      <div class="color-customizer__templates">
        <div class="color-customizer__templates-label">Plantillas guardadas</div>
        <div class="color-customizer__templates-list" id="customizer-templates-list"></div>
        <div class="color-customizer__save-row">
          <input id="customizer-template-name" placeholder="Nombre de la plantilla..." autocomplete="off" maxlength="40" />
          <button class="btn-secondary" id="customizer-save-template">${icon("plus", 14)} Guardar</button>
        </div>
      </div>
      <div class="confirm-dialog__actions">
        <button class="btn-secondary" id="customizer-reset">Restablecer</button>
        <button class="btn-secondary" id="customizer-cancel">Cancelar</button>
        <button class="confirm-dialog__delete" id="customizer-apply" style="background:var(--color-accent); color:var(--color-bg);">Aplicar</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const wheels = new Map<string, ColorWheelHandle>();
  const wheelsContainer = overlay.querySelector<HTMLDivElement>("#customizer-wheels");
  if (wheelsContainer) {
    for (const token of tokens) {
      const slot = document.createElement("div");
      slot.className = "color-customizer__slot";
      slot.innerHTML = `<div class="color-customizer__label">${TOKEN_LABELS[token] ?? token}</div>`;
      const wheel = createColorWheel(startColors[token] ?? "#888888", () => {});
      slot.appendChild(wheel.el);
      wheelsContainer.appendChild(slot);
      wheels.set(token, wheel);
    }
  }

  function currentSelection(): Record<string, string> {
    const out: Record<string, string> = {};
    wheels.forEach((wheel, token) => (out[token] = wheel.getHex()));
    return out;
  }

  function renderTemplates() {
    const list = overlay.querySelector<HTMLDivElement>("#customizer-templates-list")!;
    const templates = getTemplates(baseTheme.id);
    if (templates.length === 0) {
      list.innerHTML = `<div class="color-customizer__templates-empty">Sin plantillas guardadas todavía.</div>`;
      return;
    }
    list.innerHTML = "";
    templates.forEach((tpl) => {
      const row = document.createElement("div");
      row.className = "color-customizer__template-row";
      const swatches = Object.values(tpl.colors)
        .map((hex) => `<span class="color-customizer__swatch" style="background:${hex};"></span>`)
        .join("");
      row.innerHTML = `
        <div class="color-customizer__template-swatches">${swatches}</div>
        <span class="color-customizer__template-name">${tpl.name}</span>
        <button class="color-customizer__template-delete" title="Eliminar plantilla">${icon("x", 12)}</button>
      `;
      row.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest(".color-customizer__template-delete")) return;
        wheels.forEach((wheel, token) => {
          const hex = tpl.colors[token as keyof Theme["colors"]];
          if (hex) wheel.setHex(hex);
        });
      });
      row.querySelector(".color-customizer__template-delete")!.addEventListener("click", async (e) => {
        e.stopPropagation();
        const ok = await confirmDestructiveAction("¿Eliminar esta plantilla?", `Se borra <strong>${tpl.name}</strong>.`);
        if (!ok) return;
        deleteTemplate(baseTheme.id, tpl.id);
        renderTemplates();
      });
      list.appendChild(row);
    });
  }
  renderTemplates();

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) overlay.remove();
  });
  overlay.querySelector("#customizer-cancel")!.addEventListener("click", () => overlay.remove());
  overlay.querySelector("#customizer-reset")!.addEventListener("click", () => {
    clearActiveRecolor(baseTheme.id);
    onApply(baseTheme);
    overlay.remove();
  });
  overlay.querySelector("#customizer-apply")!.addEventListener("click", () => {
    const colors = currentSelection();
    setActiveRecolor(baseTheme.id, colors);
    onApply({ ...baseTheme, colors: { ...baseTheme.colors, ...colors } });
    overlay.remove();
  });
  overlay.querySelector("#customizer-save-template")!.addEventListener("click", () => {
    const input = overlay.querySelector<HTMLInputElement>("#customizer-template-name")!;
    const name = input.value.trim();
    if (!name) {
      input.focus();
      return;
    }
    saveTemplate(baseTheme.id, name, currentSelection());
    input.value = "";
    renderTemplates();
  });
}

interface ThemeGroup {
  groupId: string;
  groupName: string;
  variants: Theme[];
}

// Los temas nativos "Sonora Oscuro"/"Sonora Claro" son variantes del mismo
// tema, no temas distintos (punto 34) — se agrupan por este prefijo de id.
//
// Tema #5: "Sonora Oscuro (por defecto)" tiene ADEMÁS un paréntesis final
// que el regex viejo (solo " Oscuro"/" Claro" al final) no contemplaba —
// se colaba entero como texto del grupo y como label del botón de
// variante, desbordando la caja. Se limpia el paréntesis primero, y
// listo, en cualquier nombre de tema, nativo o importado.
function stripParenthetical(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, "").trim();
}

function groupThemes(themes: Theme[]): ThemeGroup[] {
  const groups = new Map<string, ThemeGroup>();
  for (const t of themes) {
    const groupId = t.id.replace(/-(dark|light)$/, "");
    if (!groups.has(groupId)) {
      const groupName = stripParenthetical(t.name).replace(/ (Oscuro|Claro)$/, "");
      groups.set(groupId, { groupId, groupName, variants: [] });
    }
    groups.get(groupId)!.variants.push(t);
  }
  return [...groups.values()];
}

function miniMockupHtml(theme: Theme): string {
  // Punto 10: si el skin trae su propia imagen de presentación (los .wmz
  // de WMP suelen incluir una), se usa esa foto real en vez del mockup de
  // bloques de color — es mucho más reconocible ("este es Headspace")
  // que una aproximación genérica.
  const previewPath = theme.extra["preview_image_path"];
  if (previewPath) {
    return `
      <div class="theme-preview theme-preview--image" style="border-radius:${theme.corner_radius_px}px;">
        <img src="${convertFileSrc(previewPath)}" alt="" />
      </div>
    `;
  }
  // Preview "en bloque": una mini versión de la propia UI (sidebar +
  // contenido + barra de reproducción) en vez de solo franjas de color
  // (punto 34), para que se entienda cómo se vería la app de verdad.
  return `
    <div class="theme-preview" style="background:${theme.colors.background}; border-radius:${theme.corner_radius_px}px;">
      <div class="theme-preview__sidebar" style="background:${theme.colors.surface};">
        <div style="width:60%; height:6px; border-radius:3px; background:${theme.colors.accent}; margin-bottom:6px;"></div>
        <div style="width:40%; height:4px; border-radius:2px; background:${theme.colors.text_secondary}; opacity:0.5;"></div>
      </div>
      <div class="theme-preview__main">
        <div style="width:70%; height:5px; border-radius:2px; background:${theme.colors.text_primary}; margin-bottom:8px;"></div>
        <div style="width:90%; height:4px; border-radius:2px; background:${theme.colors.text_secondary}; opacity:0.4; margin-bottom:4px;"></div>
        <div style="width:80%; height:4px; border-radius:2px; background:${theme.colors.text_secondary}; opacity:0.4;"></div>
        <div class="theme-preview__accent-pill" style="background:${theme.colors.accent};"></div>
      </div>
      <div class="theme-preview__playerbar" style="background:${theme.colors.surface_elevated}; border-top:1px solid ${theme.colors.border};">
        <div style="width:14px; height:14px; border-radius:50%; background:${theme.colors.accent};"></div>
        <div style="flex:1; height:3px; border-radius:2px; background:${theme.colors.accent_secondary}; margin:0 8px;"></div>
      </div>
    </div>
  `;
}

function sourceLabel(source: Theme["source"]): string {
  switch (source) {
    case "Native":
      return "Tema nativo";
    case "WinampWsz":
      return "Skin de Winamp importado";
    case "WindowsMediaPlayerWmz":
      return "Skin de WMP importado";
  }
}

// Punto 9/10: el mismo pool de temas (nativos + importados) ahora alimenta
// DOS grillas completamente independientes — una para la ventana principal,
// otra para el mini-reproductor — cada una con su propia selección activa.
// Antes solo existía la de la ventana principal, y CUALQUIER skin
// importado se aplicaba ahí automáticamente apenas se importaba (así fue
// como un skin de WMP pensado para el mini-reproductor terminó pintando
// toda la app de un color que ni siquiera era el del skin).
function renderThemeGrid(
  gridEl: HTMLElement,
  allThemes: Theme[],
  getActiveId: () => string | null,
  onSelect: (theme: Theme) => void,
  onChanged: () => void
) {
  gridEl.innerHTML = "";
  const groups = groupThemes(allThemes);

  function renderGroupCard(group: ThemeGroup) {
    const activeId = getActiveId();
    const initialVariant = group.variants.find((v) => v.id === activeId) ?? group.variants[0];
    const card = document.createElement("div");
    card.className = "panel theme-card";
    let activeVariant = initialVariant;

    function paint() {
      const isImported = activeVariant.source !== "Native";
      const isActive = activeVariant.id === getActiveId();
      card.classList.toggle("is-active", isActive);
      card.innerHTML = `
        ${miniMockupHtml(activeVariant)}
        ${isActive ? `<div class="theme-card__active-badge" title="En uso">${icon("check", 13)}</div>` : ""}
        <div class="theme-card__meta">
          <div class="theme-card__meta-text">
            <div style="font-weight:600;">${group.groupName}</div>
            <div style="font-size:11.5px; color:var(--color-text-secondary); margin-top:2px;">
              ${sourceLabel(activeVariant.source)}${activeVariant.author ? " · " + activeVariant.author : ""}
            </div>
          </div>
          ${group.variants.length > 1 ? `<div class="variant-switch" id="variant-switch"></div>` : ""}
          ${
            activeVariant.source === "Native" || isImported
              ? `<div class="theme-card__actions">
                  ${
                    activeVariant.source === "Native"
                      ? `<button class="ctx-menu__item" id="btn-customize" style="padding:6px 10px;" title="Personalizar colores">${icon("palette", 15)} Personalizar</button>`
                      : ""
                  }
                  ${
                    activeVariant.extra["skin_wmz_path"]
                      ? `<button class="ctx-menu__item" id="btn-register-wmp" style="padding:6px 10px;" title="Necesario una sola vez por skin, para el modo mini-reproductor real">${icon("monitor", 15)} Configurar WMP</button>`
                      : ""
                  }
                  ${
                    isImported
                      ? `<button class="ctx-menu__item" id="btn-delete-theme" style="padding:6px 10px; color:var(--color-danger);" title="Eliminar tema importado">${icon("trash2", 15)} Eliminar</button>`
                      : ""
                  }
                </div>`
              : ""
          }
        </div>
      `;
      const customizeBtn = card.querySelector<HTMLButtonElement>("#btn-customize");
      customizeBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        openColorCustomizer(activeVariant, (recoloredTheme) => {
          onSelect(recoloredTheme);
          onChanged();
        });
      });
      const registerWmpBtn = card.querySelector<HTMLButtonElement>("#btn-register-wmp");
      registerWmpBtn?.addEventListener("click", async (e) => {
        e.stopPropagation();
        const wmzPath = activeVariant.extra["skin_wmz_path"];
        if (!wmzPath) return;
        registerWmpBtn.disabled = true;
        const originalLabel = registerWmpBtn.innerHTML;
        try {
          await api.registerLegacyWmpSkin(wmzPath);
          // El propio Windows Media Player se abre para que el usuario
          // confirme lo que haga falta (un cartel de "¿reemplazar?" si el
          // skin ya estaba guardado de antes, nada más) — una sola vez.
          registerWmpBtn.innerHTML = `${icon("check", 15)} Confirmá en WMP`;
        } catch (err) {
          alert(`No se pudo configurar el skin: ${err}`);
          registerWmpBtn.innerHTML = originalLabel;
          registerWmpBtn.disabled = false;
        }
      });
      const deleteBtn = card.querySelector<HTMLButtonElement>("#btn-delete-theme");
      deleteBtn?.addEventListener("click", async (e) => {
        e.stopPropagation();
        const ok = await confirmDestructiveAction(
          "¿Eliminar este tema?",
          `Se borra <strong>${stripParenthetical(activeVariant.name)}</strong> de la lista de temas importados.`
        );
        if (!ok) return;
        // Tema #3: eliminar un tema importado (Winamp/WMP, o uno "guardado
        // como nuevo tema" desde el personalizador de colores) — todos
        // viven en el mismo array de localStorage, se identifican por id.
        const importedRaw = localStorage.getItem("sonora:importedThemes");
        const imported: Theme[] = importedRaw ? JSON.parse(importedRaw) : [];
        const stillThere = imported.filter((t) => t.id !== activeVariant.id);
        localStorage.setItem("sonora:importedThemes", JSON.stringify(stillThere));
        onChanged();
      });
      if (group.variants.length > 1) {
        const switchEl = card.querySelector<HTMLDivElement>("#variant-switch")!;
        group.variants.forEach((v) => {
          const btn = document.createElement("button");
          btn.className = "variant-switch__btn" + (v.id === activeVariant.id ? " is-active" : "");
          btn.title = stripParenthetical(v.name);
          btn.textContent = stripParenthetical(v.name).match(/(Oscuro|Claro)$/)?.[0] ?? "Variante";
          btn.addEventListener("click", (e) => {
            e.stopPropagation();
            activeVariant = v;
            paint();
          });
          switchEl.appendChild(btn);
        });
      }
    }
    paint();

    // Punto 1: antes esto solo repintaba ESTA tarjeta — la que tenía el
    // check puesto antes se quedaba así para siempre, porque nada le
    // avisaba que ya no era la activa. onChanged() reconstruye toda la
    // grilla, así que todas las tarjetas recalculan su propio estado.
    card.addEventListener("click", () => {
      onSelect(activeVariant);
      onChanged();
    });
    gridEl.appendChild(card);
  }

  groups.forEach(renderGroupCard);
}

export function renderThemesPage(container: HTMLElement) {
  container.innerHTML = `
    <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:18px;">
      <h1>Temas</h1>
      <button id="btn-import-skin" class="btn-secondary">
        ${icon("upload", 15)} Importar skin (.wsz / .wmz)
      </button>
    </div>
    <div style="color:var(--color-text-secondary); font-size:12.5px; margin-bottom:8px; max-width:640px;">
      Un skin de Winamp queda disponible para elegir en cualquiera de las dos listas de abajo, de forma
      independiente. Un skin de Windows Media Player es solo para el mini-reproductor (así están hechos,
      con su propia forma de ventana) y no aparece como opción para la ventana principal.
    </div>

    <h2 style="margin-top:20px;">Ventana principal</h2>
    <div class="theme-grid-section is-collapsed" id="theme-section-main">
      <div class="theme-grid-section__clip">
        <div class="grid-cards" id="theme-grid-main"></div>
        <div class="theme-grid-section__fade"></div>
      </div>
      <button class="btn-secondary theme-grid-section__toggle" id="theme-toggle-main">Mostrar todos los temas</button>
    </div>

    <h2 style="margin-top:28px;">Mini-reproductor</h2>
    <div class="theme-grid-section is-collapsed" id="theme-section-mini">
      <div class="theme-grid-section__clip">
        <div class="grid-cards" id="theme-grid-mini"></div>
        <div class="theme-grid-section__fade"></div>
      </div>
      <button class="btn-secondary theme-grid-section__toggle" id="theme-toggle-mini">Mostrar todos los temas</button>
    </div>
  `;

  const gridMain = container.querySelector<HTMLDivElement>("#theme-grid-main")!;
  const gridMini = container.querySelector<HTMLDivElement>("#theme-grid-mini")!;

  // Punto 27: la grilla arranca colapsada (se ve poco más de una fila) para
  // no abrumar con todos los temas de una — un clic la despliega entera y
  // se queda así (no se vuelve a colapsar sola) hasta salir de la página.
  function wireCollapseToggle(sectionId: string, toggleId: string) {
    const section = container.querySelector<HTMLDivElement>(sectionId)!;
    const toggle = container.querySelector<HTMLButtonElement>(toggleId)!;
    toggle.addEventListener("click", () => {
      const collapsed = section.classList.toggle("is-collapsed");
      toggle.textContent = collapsed ? "Mostrar todos los temas" : "Mostrar menos";
    });
  }
  wireCollapseToggle("#theme-section-main", "#theme-toggle-main");
  wireCollapseToggle("#theme-section-mini", "#theme-toggle-mini");

  async function loadThemes() {
    const builtin = await api.getBuiltinThemes();
    const importedRaw = localStorage.getItem("sonora:importedThemes");
    let imported: Theme[] = [];
    if (importedRaw) {
      try {
        imported = JSON.parse(importedRaw);
      } catch {
        /* datos corruptos, se ignoran */
      }
    }
    // Punto 15 (ronda C): la vista previa de la tarjeta debe reflejar el
    // recolor activo (si hay uno) — si no, personalizar un tema "andaba"
    // pero la grilla seguía mostrando los colores de fábrica hasta volver
    // a entrar a esta página.
    const allThemes = [...builtin, ...imported].map(withActiveRecolor);
    // Punto 2: un skin de WMP (.wmz) es pura ambientación del
    // mini-reproductor — ni siquiera se ofrece como opción para la ventana
    // principal. Winamp y los temas nativos sí valen para cualquiera de
    // las dos.
    const mainThemes = allThemes.filter((t) => t.source !== "WindowsMediaPlayerWmz");

    renderThemeGrid(
      gridMain,
      mainThemes,
      () => localStorage.getItem("sonora:lastThemeId"),
      (theme) => applyTheme(theme),
      loadThemes
    );
    renderThemeGrid(
      gridMini,
      allThemes,
      () => localStorage.getItem("sonora:miniPlayerThemeId"),
      (theme) => localStorage.setItem("sonora:miniPlayerThemeId", theme.id),
      loadThemes
    );
  }

  container.querySelector("#btn-import-skin")!.addEventListener("click", async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "Skins", extensions: ["wsz", "wmz"] }],
      });
      if (!selected) return;
      const theme = await api.importThemeSkin(selected as string);

      const importedRaw = localStorage.getItem("sonora:importedThemes");
      const imported: Theme[] = importedRaw ? JSON.parse(importedRaw) : [];
      imported.push(theme);
      localStorage.setItem("sonora:importedThemes", JSON.stringify(imported));

      // Punto 9: antes esto se aplicaba de una como tema de la ventana
      // PRINCIPAL — un skin de Winamp/WMP pensado para el mini-reproductor
      // terminaba pintando toda la app sin que nadie lo pidiera así. Ahora
      // un skin recién importado se ofrece para el mini-reproductor por
      // defecto (queda igual de disponible para la ventana principal si se
      // elige a mano en esa otra lista).
      localStorage.setItem("sonora:miniPlayerThemeId", theme.id);
      await loadThemes();
    } catch (err) {
      console.error("Error importando el skin:", err);
      alert(`No se pudo importar el skin: ${err}`);
    }
  });

  loadThemes();
}
