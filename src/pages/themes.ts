import { t, tr } from "../lib/i18n";
import { open } from "@tauri-apps/plugin-dialog";
import { emit } from "@tauri-apps/api/event";
import { open as openExternal } from "@tauri-apps/plugin-shell";
import { escapeHtml } from "../lib/escape-html";
import { api, type Theme } from "../lib/invoke";
import { activeSkinTheme, applyTheme } from "../lib/theme-engine";
import { icon } from "../lib/icons";
import { openThemeEditor } from "../components/theme-editor";
import { confirmDestructiveAction } from "../components/confirm-dialog";
import { getActiveRecolor, clearActiveRecolor, withActiveRecolor } from "../lib/theme-recolor-store";
import { manifestOf, setThemeOption, themeOptions } from "../lib/living-themes";
import { manifestTheme, parseManifest } from "../lib/theme-manifest";
import { importSkin, THEMES_IMPORTED } from "../lib/skin-import";

const SKIN_MUSEUM_URL = "https://skins.webamp.org/";

/** Los temas importados viven en localStorage; si ese texto se dañó, la página no puede romperse: se ignora. */
function parseImportedThemes(raw: string | null): any[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    // Solo quedan los formatos que la app sabe usar: una importación de un formato retirado no se muestra.
    return Array.isArray(v) ? v.filter((t) => ["Native", "WinampWsz", "WinampWal"].includes(t?.source)) : [];
  } catch {
    return [];
  }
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
        <span style="width:${widthPct}%; height:5px; border-radius: var(--radius-hair); background:${
          active ? c.text_primary : c.text_secondary
        }; opacity:${active ? 0.85 : 0.4};"></span>
      </div>`;
  }

  const backdrop = manifestOf(theme)?.backdrop?.kind;
  const scenery =
    backdrop === "glow"
      ? `radial-gradient(60% 55% at 80% 15%, ${c.accent}66, transparent), radial-gradient(55% 60% at 25% 90%, ${c.accent_secondary}77, transparent), `
      : backdrop === "horizon"
      ? `radial-gradient(circle at 105% 92%, transparent 34%, ${c.accent}88 34% 39%, transparent 39% 43%, ${c.accent_secondary}88 43% 48%, transparent 48%), `
      : backdrop === "rain"
      ? `repeating-linear-gradient(100deg, transparent 0 13px, ${c.accent}33 13px 14px), `
      : "";

  return `
    <div class="theme-preview" style="background:${scenery}${c.background}; border-radius:${theme.corner_radius_px}px;">
      <div class="theme-preview__sidebar" style="background:${c.surface};">
        <div style="width:14px; height:14px; border-radius:${dotRadius}; background:${c.accent}; margin-bottom:8px;${glow}"></div>
        <div style="width:14px; height:14px; border-radius:${dotRadius}; background:${c.text_secondary}; opacity:0.35; margin-bottom:8px;"></div>
        <div style="width:14px; height:14px; border-radius:${dotRadius}; background:${c.text_secondary}; opacity:0.35;"></div>
      </div>
      <div class="theme-preview__main"${scenery ? ' style="background:transparent"' : ""}>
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
        <span style="flex:1; height:3px; border-radius: var(--radius-hair); background:${c.accent_secondary}; margin:0 8px;"></span>
        <span style="width:14px; height:14px; border-radius:${sharp ? "3px" : "50%"}; background:${c.accent}; flex-shrink:0;${glow}"></span>
      </div>
    </div>
  `;
}

// Capturas reales de la app con cada tema de fábrica (música de prueba).
const SHOTS = import.meta.glob("../assets/theme-previews/*.webp", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

/** La captura, o el dibujo en bloques cuando no la hay o no sería fiel (tema importado, «Sistema» o colores cambiados). */
function previewHtml(theme: Theme): string {
  const recolored = Object.keys(getActiveRecolor(theme.id)).length > 0;
  const shot = !recolored && theme.source === "Native" && !theme.extra.dir ? SHOTS[`../assets/theme-previews/${theme.id}.webp`] : undefined;
  if (!shot) return miniMockupHtml(theme);
  return `<img class="theme-preview theme-preview--shot" src="${shot}" alt="" draggable="false" style="border-radius:${theme.corner_radius_px}px;">`;
}

// Temas con animaciones sin fin: cuántas veces más procesador que «Sonora Oscuro» con música sonando
// (medido, dic-2026). En pausa o en modo ligero no corren.
const ANIMATED_COST: Record<string, number> = { surco: 4, traza: 3, musgo: 3, neon: 2, "nativo-dark": 2, "nativo-light": 2 };

/** Lo que pesa de más frente a un tema de fábrica, medido. `null` = consume igual: no se dice nada. */
function costLabel(theme: Theme): string | null {
  const times = ANIMATED_COST[theme.id];
  if (times) return t("themes.costAnimated", { n: times });
  if (theme.source === "WinampWsz") return "Consume más: con el mini reproductor, unas 3 veces más procesador al sonar.";
  if (theme.source === "WinampWal")
    return "Consume bastante más: con el mini reproductor, unas 4 veces más procesador al sonar y unos 400 MB más de memoria.";
  return null;
}

function sourceLabel(theme: Theme): string {
  if (theme.extra.manifest) return theme.extra.dir ? "Tema instalado" : "Tema vivo";
  switch (theme.source) {
    case "Native":
      return "Tema nativo";
    case "WinampWsz":
      return "Skin de Winamp importado";
    case "WinampWal":
      return "Skin moderna de Winamp (experimental)";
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
      const isImported = activeVariant.source !== "Native" || !!activeVariant.extra.dir;
      const isActive = activeVariant.id === getActiveId();
      const hasRecolor = Object.keys(getActiveRecolor(activeVariant.id)).length > 0;
      card.classList.toggle("is-active", isActive);
      card.innerHTML = `
        ${previewHtml(activeVariant)}
        ${isActive ? `<div class="theme-card__active-badge" title="En uso">${icon("check", 13)}</div>` : ""}
        <div class="theme-card__meta">
          <div class="theme-card__meta-text">
            <div style="font-weight:600;">${escapeHtml(group.groupName)}</div>
            <div style="font-size:11.5px; color:var(--color-text-secondary); margin-top:2px;">
              <span>${sourceLabel(activeVariant)}</span>${activeVariant.author ? " · " + escapeHtml(activeVariant.author) : ""}
            </div>
          </div>
          ${costLabel(activeVariant) ? `<div class="theme-card__cost">${costLabel(activeVariant)}</div>` : ""}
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
        openThemeEditor(pristineById.get(activeVariant.id) ?? activeVariant, (recoloredTheme) => {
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
        const dir = activeVariant.extra.dir;
        if (dir) await api.removeInstalledTheme(dir).catch((err) => console.error("No se pudo borrar la carpeta del tema:", err));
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
      <div style="display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-end;">
        <button type="button" id="btn-install-theme" class="btn-secondary">${icon("upload", 15)} Instalar tema (.zip)</button>
        <button type="button" id="btn-install-folder" class="btn-secondary">${icon("upload", 15)} Instalar desde una carpeta</button>
        <button type="button" id="btn-import-skin" class="btn-secondary">${icon("upload", 15)} Importar skin (.wsz o .wal)</button>
      </div>
    </div>
    <div class="themes-text" style="color:var(--color-text-secondary); font-size:12.5px; margin-bottom:8px; max-width:640px;">
      Un skin de Winamp queda disponible para elegir en la lista de abajo. Con un skin elegido, el mini reproductor es el Winamp clásico: ventana principal, ecualizador y lista.
    </div>
    <div style="display:flex; gap:8px; flex-wrap:wrap;">
      <button type="button" class="btn-secondary" id="btn-open-classic" hidden>Abrir el reproductor clásico</button>
      <button type="button" class="btn-secondary" id="btn-skin-museum">Buscar skins en Winamp Skin Museum</button>
    </div>

    <div class="theme-grid-section is-collapsed" id="theme-section-main" style="margin-top:20px;">
      <div class="theme-grid-section__clip">
        <div class="grid-cards" id="theme-grid-main"></div>
        <div class="theme-grid-section__fade"></div>
      </div>
      <button class="btn-secondary theme-grid-section__toggle" id="theme-toggle-main">Mostrar todos los temas</button>
    </div>
    <div class="themes-text theme-options" id="theme-options" hidden></div>
    <p class="themes-text" style="margin-top:12px; font-size:12.5px; color:var(--color-text-secondary);">El mini reproductor usa este mismo tema. Sus botones y su diseño se eligen en Configuración → Mini reproductor.</p>
    <p class="themes-text" style="margin-top:8px; font-size:12.5px; color:var(--color-text-secondary);">El modo consola (botón del televisor o tecla G) usa unas 2 veces más procesador, también en pausa, y pide tarjeta gráfica: sin ella consume muchísimo más.</p>
  `;

  const gridMain = container.querySelector<HTMLDivElement>("#theme-grid-main")!;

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

  const classicBtn = container.querySelector<HTMLButtonElement>("#btn-open-classic")!;
  // Configuración es otra ventana: el aviso tiene que viajar hasta la principal (igual que «Verlo ahora»).
  classicBtn.addEventListener("click", () => void emit("open-mini"));
  const syncClassicButton = async () => {
    classicBtn.hidden = !(await activeSkinTheme().catch(() => null));
  };

  async function loadThemes() {
    void syncClassicButton();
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
      (theme) => {
        applyTheme(theme);
        void syncClassicButton();
      },
      loadThemes
    );
    renderOptions(allThemes.find((t) => t.id === localStorage.getItem("sonora:lastThemeId")) ?? null);
  }

  // Lo que el tema elegido deja prender o apagar.
  function renderOptions(theme: Theme | null) {
    const box = container.querySelector<HTMLDivElement>("#theme-options")!;
    const options = theme ? themeOptions(theme) : [];
    box.hidden = !options.length;
    box.replaceChildren();
    if (!theme || !options.length) return;
    const title = document.createElement("h2");
    title.textContent = "Opciones del tema";
    box.append(title);
    for (const option of options) {
      const row = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = option.value;
      input.addEventListener("change", () => {
        setThemeOption(theme.id, option.id, input.checked);
        applyTheme(theme);
      });
      const text = document.createElement("span");
      text.textContent = option.label;
      row.append(input, text);
      box.append(row);
    }
  }

  async function install(directory: boolean) {
    try {
      const selected = await open({
        multiple: false,
        directory,
        filters: directory ? undefined : [{ name: "Tema de Sonora", extensions: ["zip"] }],
      });
      if (!selected) return;
      const done = await api.installTheme(selected as string);
      try {
        const manifest = parseManifest(JSON.parse(done.manifest));
        const builtin = await api.getBuiltinThemes();
        const parent =
          builtin.find((t) => t.id === manifest.extends) ?? builtin.find((t) => t.id === `sonora-${manifest.scheme ?? "dark"}`) ?? builtin[0];
        const theme = manifestTheme(manifest, parent, done.dir, `theme-${manifest.id}`);
        const others = parseImportedThemes(localStorage.getItem("sonora:importedThemes")).filter((t) => t.id !== theme.id);
        localStorage.setItem("sonora:importedThemes", JSON.stringify([...others, theme]));
        applyTheme(theme);
      } catch (err) {
        await api.removeInstalledTheme(done.dir).catch(() => {});
        throw err;
      }
      await loadThemes();
    } catch (err) {
      console.error("Error instalando el tema:", err);
      const reason = err instanceof Error ? err.message : String(err);
      alert(`${tr("No se pudo instalar el tema")}: ${tr(reason)}`);
    }
  }
  container.querySelector("#btn-install-theme")!.addEventListener("click", () => void install(false));
  container.querySelector("#btn-install-folder")!.addEventListener("click", () => void install(true));

  container.querySelector("#btn-import-skin")!.addEventListener("click", async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "Skins", extensions: ["wsz", "wal"] }],
      });
      if (!selected) return;
      await importSkin(selected as string);
    } catch (err) {
      console.error("Error importando el skin:", err);
      alert(tr(`No se pudo importar el skin: ${err}`));
    }
  });

  container.querySelector("#btn-skin-museum")!.addEventListener("click", () => void openExternal(SKIN_MUSEUM_URL));

  // Una skin puede llegar soltándola en esta ventana o en la principal.
  const onImported = (e: Event) => {
    if (!container.isConnected || !gridMain.isConnected) {
      window.removeEventListener(THEMES_IMPORTED, onImported);
      window.removeEventListener("storage", onImported);
    } else if (!(e instanceof StorageEvent) || e.key === "sonora:importedThemes") void loadThemes();
  };
  window.addEventListener(THEMES_IMPORTED, onImported);
  window.addEventListener("storage", onImported);

  loadThemes();
}
