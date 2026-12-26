import { open as openExternal } from "@tauri-apps/plugin-shell";
import { t, tr } from "../lib/i18n";
import { open } from "@tauri-apps/plugin-dialog";
import { escapeHtml } from "../lib/escape-html";
import { api, type Theme } from "../lib/invoke";
import { applyTheme } from "../lib/theme-engine";
import { GUIDE_URL, importedThemes, isSkinTheme } from "../lib/mini-skin";
import { openSkinExplorer } from "../components/skin-explorer";
import { icon } from "../lib/icons";
import { openThemeEditor } from "../components/theme-editor";
import { confirmDestructiveAction, confirmDialog } from "../components/confirm-dialog";
import { getActiveRecolor, clearActiveRecolor, withActiveRecolor } from "../lib/theme-recolor-store";
import { manifestOf, setThemeOption, themeOptions } from "../lib/living-themes";
import { coverThumbSrc } from "../lib/cover-src";
import { manifestTheme, parseManifest } from "../lib/theme-manifest";
import { coverFilterFor, duotoneColors, hasCoverFilterChoice, setCoverFilter, treatedCover } from "../lib/cover-filter";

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
  // tema (tick de escáner en Traza, geometría afilada/redondeada según
  // corresponda), toda con
  // color literal (nunca var(--color-...)) porque esta tarjeta vive
  // DENTRO de la ventana de Configuración, que tiene puesto el tema
  // ACTIVO de verdad en <html> — un var() acá mostraría el color del tema
  // activo, no el de la tarjeta que se está previsualizando.
  const c = theme.colors;
  const sharp = theme.corner_radius_px === 0;
  const dotRadius = sharp ? "0" : "50%";
  const rowRadius = sharp ? "0" : "5px";
  const isTraza = theme.id === "traza";

  // El marcador de "sonando ahora" de la fila activa es donde más se nota
  // la identidad de cada tema — igual criterio que ya usa de verdad
  // .track-row__now-playing-dot por tema en global.css, pero con colores
  // literales acá.
  const nowPlayingMarker = isTraza
    ? `<span style="width:11px;height:11px;border:1px solid ${c.accent};flex-shrink:0;position:relative;display:block;"><span style="position:absolute;left:1px;right:1px;top:50%;height:1px;background:${c.accent};"></span></span>`
    : `<span style="width:9px;height:9px;border-radius:${dotRadius};background:${c.accent};flex-shrink:0;"></span>`;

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
        <div style="width:14px; height:14px; border-radius:${dotRadius}; background:${c.accent}; margin-bottom:8px;"></div>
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
          dotRadius
        }; background:${c.border}; flex-shrink:0;"></span>
        <span style="flex:1; height:3px; border-radius: var(--radius-hair); background:${c.accent_secondary}; margin:0 8px;"></span>
        <span style="width:14px; height:14px; border-radius:${sharp ? "3px" : "50%"}; background:${c.accent}; flex-shrink:0;"></span>
      </div>
    </div>
  `;
}

// Capturas reales de la app con cada tema de fábrica (música de prueba).
const SHOTS = import.meta.glob("../assets/theme-previews/*.webp", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

// Dónde cae la portada en las capturas (560x350): la grande del panel y la miniatura de la barra. Las capturas
// traen ahí un recuadro neutro; encima van portadas de la biblioteca de quien las mira. Radio de las esquinas,
// en píxeles de la captura: [grande, miniatura (solo su lado izquierdo)].
const COVER_RADII: Record<string, [number, number]> = {
  musgo: [12, 12],
  traza: [0, 0],
  bit: [0, 0],
  "bit-dark": [0, 0],
  turbo: [0, 0],
};
// Temas cuyos marcos mueven las portadas: [x, y, lado] de la grande y de la miniatura.
const COVER_BOXES: Record<string, [[number, number, number], [number, number, number]]> = {
  bit: [[437.5, 37.6, 109.4], [109.4, 315.4, 22.75]],
  "bit-dark": [[437.5, 37.6, 109.4], [109.4, 315.4, 22.75]],
  turbo: [[440.1, 38.5, 103.25], [110.25, 304.9, 22.75]],
};

function coverSlot(x: number, y: number, size: number, radius: string): string {
  const pct = (v: number, of: number) => `${((v / of) * 100).toFixed(3)}%`;
  return `<img class="theme-preview__cover" alt="" draggable="false" hidden style="left:${pct(x, 560)};top:${pct(y, 350)};width:${pct(size, 560)};height:${pct(size, 350)};border-radius:${radius};">`;
}

const shotFor = (id: string) => SHOTS[`../assets/theme-previews/${id}.webp`];

/** La captura del tema de la que sale su vista previa: la suya, o la de Sonora claro u oscuro para «Sistema». */
function shotId(theme: Theme): string | undefined {
  if (theme.source !== "Native" || theme.extra.dir) return undefined;
  const id = theme.id === "system" ? `sonora-${theme.extra["scheme"] === "light" ? "light" : "dark"}` : theme.id;
  return shotFor(id) ? id : undefined;
}

/** La captura, o el dibujo en bloques cuando no la hay (temas importados). */
function previewHtml(theme: Theme): string {
  const id = shotId(theme);
  if (!id) return miniMockupHtml(theme);
  const [side, bar] = COVER_RADII[id] ?? [8, 8];
  const pct = (r: number, size: number) => `${((r / size) * 100).toFixed(1)}%`;
  const [big, small] = COVER_BOXES[id] ?? [[437, 23, 115], [101, 307, 39]];
  const thumb = coverSlot(...small, `${pct(bar, small[2])} 0 0 ${pct(bar, small[2])}`);
  return `<div class="theme-preview theme-preview--shot" style="border-radius:${theme.corner_radius_px}px;"><img src="${shotFor(id)}" alt="" draggable="false">${coverSlot(...big, pct(side, big[2]))}${thumb}</div>`;
}

const repainted = new Map<string, Promise<string>>();

const rgb = (hex: string): number[] | null => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null;
};

/**
 * La captura con otros colores: cada punto se mueve lo que se movieron los colores del tema a los que más se parece.
 * Así «Sistema» y los temas con colores cambiados tienen una captura de verdad y no un dibujo en bloques.
 */
function repaintShot(url: string, from: Theme["colors"], to: Theme["colors"]): Promise<string> {
  const anchors = (Object.keys(from) as (keyof Theme["colors"])[]).flatMap((key) => {
    const a = rgb(from[key]);
    const b = rgb(to[key]);
    return a && b ? [[...a, b[0] - a[0], b[1] - a[1], b[2] - a[2]]] : [];
  });
  if (anchors.every((c) => !c[3] && !c[4] && !c[5])) return Promise.resolve(url);
  const key = url + JSON.stringify(anchors);
  let done = repainted.get(key);
  if (done) return done;
  done = new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = pixels.data;
      for (let p = 0; p < d.length; p += 4) {
        let total = 0;
        let r = 0;
        let g = 0;
        let b = 0;
        for (const c of anchors) {
          const far = (d[p] - c[0]) ** 2 + (d[p + 1] - c[1]) ** 2 + (d[p + 2] - c[2]) ** 2 + 1;
          const weight = 1 / (far * far);
          total += weight;
          r += weight * c[3];
          g += weight * c[4];
          b += weight * c[5];
        }
        d[p] += r / total;
        d[p + 1] += g / total;
        d[p + 2] += b / total;
      }
      ctx.putImageData(pixels, 0, 0);
      resolve(canvas.toDataURL());
    };
    img.onerror = () => resolve(url);
    img.src = url;
  });
  repainted.set(key, done);
  return done;
}

/** Hasta unas pocas portadas distintas de la biblioteca (las más recientes). Sin música, ninguna. */
async function libraryCovers(): Promise<string[]> {
  const seen = new Map<string, string>();
  for (const track of await api.listTracks("", 300).catch(() => [])) {
    if (track.cover_cache_path && !seen.has(track.cover_cache_path)) seen.set(track.cover_cache_path, coverThumbSrc(track, 240));
    if (seen.size >= 12) break;
  }
  return [...seen.values()];
}

// Temas con animaciones sin fin: cuántas veces más procesador que «Sonora Oscuro» con música sonando
// (medido el 24-dic-2026: 6 % de un núcleo el normal; Traza y Musgo 21 %). Coral queda en 9-10 %: no se avisa. En pausa o en modo ligero no corren.
const ANIMATED_COST: Record<string, number> = { traza: 3, musgo: 3 };

/** Lo que pesa de más frente a un tema de fábrica, medido. `null` = consume igual: no se dice nada. */
function costLabel(theme: Theme): string | null {
  const times = ANIMATED_COST[theme.id];
  return times ? t("themes.costAnimated", { n: times }) : null;
}

function sourceLabel(theme: Theme): string {
  if (theme.extra.manifest) return theme.extra.dir ? "Tema instalado" : "Tema vivo";
  return "Tema nativo";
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
  onChanged: () => void,
  covers: Promise<string[]>
) {
  gridEl.innerHTML = "";
  const groups = groupThemes(allThemes);

  function renderGroupCard(group: ThemeGroup, index: number) {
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

    let sample = "";
    void covers.then((list) => (sample = list[index % list.length] ?? ""));
    function paint() {
      const isImported = activeVariant.source !== "Native" || !!activeVariant.extra.dir;
      const isActive = activeVariant.id === getActiveId();
      const hasRecolor = Object.keys(getActiveRecolor(activeVariant.id)).length > 0 || hasCoverFilterChoice(activeVariant.id);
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
                  <button class="ctx-menu__item" id="btn-customize" style="padding:6px 10px;" title="Cambiar los colores y el filtro de las portadas de este tema">${icon("palette", 15)} Personalizar</button>
                  ${
                    hasRecolor
                      ? `<button class="ctx-menu__item" id="btn-reset-colors" style="padding:6px 10px;" title="Volver a como venía el tema">${icon("refreshCw", 15)} Restablecer</button>`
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
      const base = shotId(activeVariant);
      const original = base ? pristineById.get(base) : undefined;
      const shot = card.querySelector<HTMLImageElement>(".theme-preview--shot > img:first-child");
      if (base && original && shot) void repaintShot(shotFor(base), original.colors, activeVariant.colors).then((url) => (shot.src = url));
      // Cada tema con una portada distinta; sus variantes comparten la misma.
      void covers.then((list) => {
        if (!list.length) return;
        card.querySelectorAll<HTMLImageElement>(".theme-preview__cover").forEach((img) => {
          img.onload = () => (img.hidden = false);
          const url = list[index % list.length];
          const filter = coverFilterFor(activeVariant.id);
          // La de 1-bit sale del CSS (tramar algo tan chico solo hace ruido).
          if (filter === "none" || filter === "atkinson") {
            if (filter === "none") img.style.filter = "none";
            return void (img.src = url);
          }
          img.style.filter = "none";
          const source = new Image();
          source.crossOrigin = "anonymous";
          source.onload = () => (img.src = treatedCover(source, filter, 180, duotoneColors(activeVariant.colors.background, activeVariant.colors.accent)));
          source.src = url;
        });
      });
      const customizeBtn = card.querySelector<HTMLButtonElement>("#btn-customize");
      customizeBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        openThemeEditor(pristineById.get(activeVariant.id) ?? activeVariant, (recoloredTheme) => {
          onSelect(recoloredTheme);
          onChanged();
        }, sample);
      });
      card.querySelector<HTMLButtonElement>("#btn-reset-colors")?.addEventListener("click", (e) => {
        e.stopPropagation();
        clearActiveRecolor(activeVariant.id);
        setCoverFilter(activeVariant.id, null);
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
        // Tema #3: eliminar un tema importado (instalado, o uno "guardado
        // como nuevo tema" desde el personalizador de colores) — todos
        // viven en el mismo array de localStorage, se identifican por id.
        const stillThere = importedThemes().filter((t) => t.id !== activeVariant.id);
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
      </div>
    </div>
    <div class="theme-grid-section is-collapsed" id="theme-section-main" >
      <div class="theme-grid-section__clip">
        <div class="grid-cards" id="theme-grid-main"></div>
        <div class="theme-grid-section__fade"></div>
      </div>
      <button class="btn-secondary theme-grid-section__toggle" id="theme-toggle-main">Mostrar todos los temas</button>
    </div>
    <div class="themes-text theme-options" id="theme-options" hidden></div>
    <p class="themes-text" style="margin-top:12px; font-size:12.5px; color:var(--color-text-secondary);">«Personalizar», en cada tema, cambia sus colores y el filtro de las portadas. <button type="button" class="btn-link" id="btn-guide">Cómo hacer temas y skins</button></p>
    <p class="themes-text" style="margin-top:12px; font-size:12.5px; color:var(--color-text-secondary);">Las skins de Winamp son solo para el mini reproductor. <button type="button" class="btn-link" id="btn-goto-skins">Elegir la skin del mini reproductor</button> · <button type="button" class="btn-link" id="btn-explore-skins">Explorar skins</button></p>
    <p class="themes-text" style="margin-top:8px; font-size:12.5px; color:var(--color-text-secondary);">El modo consola (botón del televisor o tecla G) usa unas 3 veces más procesador al sonar, sigue gastando en pausa y pide tarjeta gráfica: sin ella consume muchísimo más.</p>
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

  container
    .querySelector("#btn-goto-skins")!
    .addEventListener("click", () => window.dispatchEvent(new CustomEvent("sonora:goto-mini-settings")));

  container.querySelector("#btn-explore-skins")!.addEventListener("click", () => openSkinExplorer());
  container.querySelector("#btn-guide")!.addEventListener("click", () => void openExternal(GUIDE_URL));

  const covers = libraryCovers();

  async function loadThemes() {
    const builtin = await api.getBuiltinThemes();
    const imported = importedThemes().filter((t) => !isSkinTheme(t));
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
      loadThemes,
      covers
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
      // Si el tema ya está, Rust no toca nada y contesta con su nombre para preguntar.
      const done = await api.installTheme(selected as string).catch(async (err) => {
        const name = String(err).split("ya-instalado:")[1];
        if (name === undefined) throw err;
        const replace = await confirmDialog(t("dup.themeTitle"), escapeHtml(t("dup.themeBody", { name })), t("dup.replace"));
        return replace ? api.installTheme(selected as string, true) : null;
      });
      if (!done) return;
      try {
        const manifest = parseManifest(JSON.parse(done.manifest));
        const builtin = await api.getBuiltinThemes();
        const parent =
          builtin.find((t) => t.id === manifest.extends) ?? builtin.find((t) => t.id === `sonora-${manifest.scheme ?? "dark"}`) ?? builtin[0];
        const theme = manifestTheme(manifest, parent, done.dir, `theme-${manifest.id}`);
        const others = importedThemes().filter((t) => t.id !== theme.id);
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

  // Un tema instalado o borrado desde otra ventana.
  const onStorage = (e: StorageEvent) => {
    if (!gridMain.isConnected) window.removeEventListener("storage", onStorage);
    else if (e.key === "sonora:importedThemes") void loadThemes();
  };
  window.addEventListener("storage", onStorage);

  loadThemes();
}
