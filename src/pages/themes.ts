import { open } from "@tauri-apps/plugin-dialog";
import { escapeHtml } from "../lib/escape-html";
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
        const ok = await confirmDestructiveAction("¿Eliminar esta plantilla?", `Se borra <strong>${escapeHtml(tpl.name)}</strong>.`);
        if (!ok) return;
        deleteTemplate(baseTheme.id, tpl.id);
        renderTemplates();
      });
      list.appendChild(row);
    });
  }
  renderTemplates();

  // Hallazgo 1 (auditoría): cada wheel deja 2 listeners globales de mouse
  // vivos hasta que se llame a su destroy() — closeCustomizer() centraliza
  // eso para los 4 caminos por los que se puede cerrar este diálogo (clic
  // afuera, cancelar, restablecer, aplicar).
  // Hallazgo 13 (auditoría): este diálogo no tenía forma de cerrarse con
  // Escape (mismo criterio que otros overlays de la app) — listener global
  // en vez de en el overlay porque los color-wheel dentro capturan sus
  // propios eventos de puntero, no de teclado, así que esto no choca con
  // ellos; se remueve en closeCustomizer() junto con el resto de la
  // limpieza (hallazgo 1, arriba).
  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") closeCustomizer();
  }
  function closeCustomizer() {
    wheels.forEach((wheel) => wheel.destroy());
    document.removeEventListener("keydown", onKeydown);
    overlay.remove();
  }
  document.addEventListener("keydown", onKeydown);

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) closeCustomizer();
  });
  overlay.querySelector("#customizer-cancel")!.addEventListener("click", () => closeCustomizer());
  overlay.querySelector("#customizer-reset")!.addEventListener("click", () => {
    clearActiveRecolor(baseTheme.id);
    onApply(baseTheme);
    closeCustomizer();
  });
  overlay.querySelector("#customizer-apply")!.addEventListener("click", () => {
    const colors = currentSelection();
    setActiveRecolor(baseTheme.id, colors);
    onApply({ ...baseTheme, colors: { ...baseTheme.colors, ...colors } });
    closeCustomizer();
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
  // Punto 10: si el skin trae su propia imagen de presentación, se usa esa
  // foto real en vez del mockup de bloques de color — es mucho más
  // reconocible ("este es Headspace") que una aproximación genérica.
  const previewPath = theme.extra["preview_image_path"];
  if (previewPath) {
    return `
      <div class="theme-preview theme-preview--image" style="border-radius:${theme.corner_radius_px}px;">
        <img src="${convertFileSrc(previewPath)}" alt="" />
      </div>
    `;
  }
  // Preview "en bloque" (rediseño visual "Blueprint Sonora", pedido del
  // usuario: previews más completas "para ver mejor el tema"): antes era
  // 2 franjas de color + 3 barras de texto genéricas — ahora reconstruye
  // riel + filas de canción + dock, con la seña de identidad real de cada
  // tema (disco de vinilo en Surco, tick de escáner en Traza, resplandor
  // en Neón, geometría afilada/redondeada según corresponda), toda con
  // color literal (nunca var(--color-...)) porque esta tarjeta vive
  // DENTRO de la ventana de Configuración, que tiene puesto el tema
  // ACTIVO de verdad en <html> — un var() acá mostraría el color del tema
  // activo, no el de la tarjeta que se está previsualizando.
  const c = theme.colors;
  const sharp = theme.corner_radius_px === 0;
  const dotRadius = sharp ? "0" : "50%";
  const rowRadius = sharp ? "0" : "5px";
  const isSurco = theme.id === "surco";
  const isTraza = theme.id === "traza";
  const isNeon = theme.id === "neon";
  const glow = isNeon ? `box-shadow:0 0 8px 2px ${c.accent}77, 0 0 14px 4px ${c.accent_secondary}44;` : "";
  const vinylBg = `repeating-radial-gradient(circle at center, ${c.background} 0 1.5px, ${c.surface_elevated} 1.5px 3px), radial-gradient(circle at 35% 30%, ${c.accent}55, ${c.background} 75%)`;

  // El marcador de "sonando ahora" de la fila activa es donde más se nota
  // la identidad de cada tema — igual criterio que ya usa de verdad
  // .track-row__now-playing-dot por tema en global.css, pero con colores
  // literales acá.
  const nowPlayingMarker = isSurco
    ? `<span style="width:13px;height:13px;border-radius:50%;background:${vinylBg};flex-shrink:0;"></span>`
    : isTraza
    ? `<span style="width:11px;height:11px;border:1px solid ${c.accent};flex-shrink:0;position:relative;display:block;"><span style="position:absolute;left:1px;right:1px;top:50%;height:1px;background:${c.accent};"></span></span>`
    : `<span style="width:9px;height:9px;border-radius:${dotRadius};background:${c.accent};flex-shrink:0;${glow}"></span>`;

  function row(active: boolean, widthPct: number): string {
    return `
      <div style="display:flex; align-items:center; gap:6px; padding:4px 5px; margin-bottom:4px; border-radius:${rowRadius};${
        active ? ` background:${c.surface_elevated};` : ""
      }">
        ${active ? nowPlayingMarker : `<span style="width:13px; flex-shrink:0;"></span>`}
        <span style="width:${widthPct}%; height:5px; border-radius:2px; background:${
          active ? c.text_primary : c.text_secondary
        }; opacity:${active ? 0.85 : 0.4};"></span>
      </div>`;
  }

  return `
    <div class="theme-preview" style="background:${c.background}; border-radius:${theme.corner_radius_px}px;">
      <div class="theme-preview__sidebar" style="background:${c.surface};">
        <div style="width:14px; height:14px; border-radius:${dotRadius}; background:${c.accent}; margin-bottom:8px;${glow}"></div>
        <div style="width:14px; height:14px; border-radius:${dotRadius}; background:${c.text_secondary}; opacity:0.35; margin-bottom:8px;"></div>
        <div style="width:14px; height:14px; border-radius:${dotRadius}; background:${c.text_secondary}; opacity:0.35;"></div>
      </div>
      <div class="theme-preview__main">
        ${row(true, 55)}
        ${row(false, 70)}
        ${row(false, 45)}
      </div>
      <div class="theme-preview__playerbar" style="background:${c.surface_elevated}; ${
    isTraza ? `border-top:2px solid ${c.accent};` : `border-top:1px solid ${c.border};`
  }">
        <span style="width:16px; height:16px; border-radius:${
          isSurco ? "50%" : dotRadius
        }; background:${isSurco ? vinylBg : c.border}; flex-shrink:0;"></span>
        <span style="flex:1; height:3px; border-radius:2px; background:${c.accent_secondary}; margin:0 8px;"></span>
        <span style="width:14px; height:14px; border-radius:${sharp ? "3px" : "50%"}; background:${c.accent}; flex-shrink:0;${glow}"></span>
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
  }
}

// Punto 9/10: el mismo pool de temas (nativos + importados) ahora alimenta
// DOS grillas completamente independientes — una para la ventana principal,
// otra para el mini-reproductor — cada una con su propia selección activa.
// Antes solo existía la de la ventana principal, y CUALQUIER skin
// importado se aplicaba ahí automáticamente apenas se importaba (así fue
// como un skin pensado para el mini-reproductor terminó pintando toda la
// app de un color que ni siquiera era el del skin).
function renderThemeGrid(
  gridEl: HTMLElement,
  allThemes: Theme[],
  // Los mismos temas SIN el recolor activo encima — "restablecer" tiene que
  // volver a ESTOS colores; antes se le pasaba el tema ya recoloreado y por
  // eso "volver al por defecto" no cambiaba nada a la vista.
  pristineById: Map<string, Theme>,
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
    // Hallazgo 12 (auditoría): elegir un tema solo funcionaba con clic —
    // sin tabindex/role acá, la tarjeta ni siquiera era alcanzable con
    // teclado. Enter/Espacio disparan la misma acción, pero SOLO si el
    // evento vino de la tarjeta misma (no de un botón interno como
    // Personalizar/Eliminar/variante, que ya manejan su propio Enter/
    // Espacio de forma nativa y no deben disparar la selección también).
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.addEventListener("keydown", (e) => {
      if (e.target !== card) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onSelect(activeVariant);
        onChanged();
      }
    });
    let activeVariant = initialVariant;

    function paint() {
      const isImported = activeVariant.source !== "Native";
      const isActive = activeVariant.id === getActiveId();
      const hasRecolor = Object.keys(getActiveRecolor(activeVariant.id)).length > 0;
      card.classList.toggle("is-active", isActive);
      card.innerHTML = `
        ${miniMockupHtml(activeVariant)}
        ${isActive ? `<div class="theme-card__active-badge" title="En uso">${icon("check", 13)}</div>` : ""}
        <div class="theme-card__meta">
          <div class="theme-card__meta-text">
            <div style="font-weight:600;">${group.groupName}</div>
            <div style="font-size:11.5px; color:var(--color-text-secondary); margin-top:2px;">
              <span>${sourceLabel(activeVariant.source)}</span>${activeVariant.author ? " · " + escapeHtml(activeVariant.author) : ""}
            </div>
          </div>
          ${group.variants.length > 1 ? `<div class="variant-switch" id="variant-switch"></div>` : ""}
          ${
            activeVariant.source === "Native" || isImported
              ? `<div class="theme-card__actions">
                  <button class="ctx-menu__item" id="btn-customize" style="padding:6px 10px;" title="Cambiar el color de énfasis y otros colores de este tema">${icon("palette", 15)} Personalizar</button>
                  ${
                    hasRecolor
                      ? `<button class="ctx-menu__item" id="btn-reset-colors" style="padding:6px 10px;" title="Volver a los colores originales de este tema">${icon("refreshCw", 15)} Color por defecto</button>`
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
        openColorCustomizer(pristineById.get(activeVariant.id) ?? activeVariant, (recoloredTheme) => {
          onSelect(recoloredTheme);
          onChanged();
        });
      });
      card.querySelector<HTMLButtonElement>("#btn-reset-colors")?.addEventListener("click", (e) => {
        e.stopPropagation();
        clearActiveRecolor(activeVariant.id);
        if (isActive) onSelect(pristineById.get(activeVariant.id) ?? activeVariant);
        onChanged();
      });
      const deleteBtn = card.querySelector<HTMLButtonElement>("#btn-delete-theme");
      deleteBtn?.addEventListener("click", async (e) => {
        e.stopPropagation();
        const ok = await confirmDestructiveAction(
          "¿Eliminar este tema?",
          `Se borra <strong>${escapeHtml(stripParenthetical(activeVariant.name))}</strong> de la lista de temas importados.`
        );
        if (!ok) return;
        // Tema #3: eliminar un tema importado (Winamp, o uno "guardado
        // como nuevo tema" desde el personalizador de colores) — todos
        // viven en el mismo array de localStorage, se identifican por id.
        const importedRaw = localStorage.getItem("sonora:importedThemes");
        const imported: Theme[] = parseImportedThemes(importedRaw);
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
            // Cambiar de variante ES elegir ese tema (antes solo cambiaba la tarjeta y no contaba como cambio).
            activeVariant = v;
            onSelect(v);
            onChanged();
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
        ${icon("upload", 15)} Importar skin (.wsz)
      </button>
    </div>
    <div class="themes-text" style="color:var(--color-text-secondary); font-size:12.5px; margin-bottom:8px; max-width:640px;">
      Un skin de Winamp queda disponible para elegir en cualquiera de las dos listas de abajo, de forma
      independiente.
    </div>

    <h2 class="themes-text" style="margin-top:20px;">Ventana principal</h2>
    <div class="theme-grid-section is-collapsed" id="theme-section-main">
      <div class="theme-grid-section__clip">
        <div class="grid-cards" id="theme-grid-main"></div>
        <div class="theme-grid-section__fade"></div>
      </div>
      <button class="btn-secondary theme-grid-section__toggle" id="theme-toggle-main">Mostrar todos los temas</button>
    </div>

    <h2 class="themes-text" style="margin-top:28px;">Mini-reproductor</h2>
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
    const pristineThemes = [...builtin, ...imported];
    const pristineById = new Map(pristineThemes.map((t) => [t.id, t]));
    const allThemes = pristineThemes.map(withActiveRecolor);

    renderThemeGrid(
      gridMain,
      allThemes,
      pristineById,
      () => localStorage.getItem("sonora:lastThemeId"),
      (theme) => applyTheme(theme),
      loadThemes
    );
    renderThemeGrid(
      gridMini,
      allThemes,
      pristineById,
      () => localStorage.getItem("sonora:miniPlayerThemeId"),
      (theme) => localStorage.setItem("sonora:miniPlayerThemeId", theme.id),
      loadThemes
    );
  }

  container.querySelector("#btn-import-skin")!.addEventListener("click", async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "Skins", extensions: ["wsz"] }],
      });
      if (!selected) return;
      const theme = await api.importThemeSkin(selected as string);

      const importedRaw = localStorage.getItem("sonora:importedThemes");
      const imported: Theme[] = parseImportedThemes(importedRaw);
      imported.push(theme);
      localStorage.setItem("sonora:importedThemes", JSON.stringify(imported));

      // Punto 9: antes esto se aplicaba de una como tema de la ventana
      // PRINCIPAL — un skin de Winamp pensado para el mini-reproductor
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
