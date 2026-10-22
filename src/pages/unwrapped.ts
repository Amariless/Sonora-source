import { api, type UnwrappedStats } from "../lib/invoke";
import { escapeHtml } from "../lib/escape-html";
import { coverImageSrc } from "../lib/cover-src";
import { icon } from "../lib/icons";
import { createStyledSelect } from "../lib/styled-select";

// Punto (ronda H): antes esto era "desde que usás Sonora" nomás — no había
// un registro de CUÁNDO sonó cada reproducción, solo un contador
// acumulado. Ahora play_history (ver commands.rs) permite recortar por
// año calendario real: el año en curso se "reinicia" solo (arranca en
// cero el 1° de enero) y los años anteriores quedan disponibles para
// revisitar en el selector de acá abajo. Un año anterior a esta
// actualización se ve vacío — no hay forma de reconstruir reproducciones
// que nunca se guardaron con fecha.
function formatListeningTime(totalSecs: number): string {
  const hours = totalSecs / 3600;
  if (hours < 1) return `${Math.round(totalSecs / 60)} minutos`;
  if (hours < 24) return `${hours.toFixed(1)} horas`;
  return `${(hours / 24).toFixed(1)} días`;
}

function formatMemberSince(unixSecs: number | null): string {
  if (!unixSecs) return "";
  const date = new Date(unixSecs * 1000);
  return date.toLocaleDateString("es-AR", { year: "numeric", month: "long" });
}

export async function renderUnwrappedPage(container: HTMLElement) {
  container.innerHTML = `
    <div class="unwrapped">
      <div class="unwrapped__loading">Calculando tu resumen...</div>
    </div>
  `;
  const wrap = container.querySelector<HTMLDivElement>(".unwrapped")!;

  const currentYear = new Date().getFullYear();
  const years = await api.getUnwrappedYears().catch(() => [currentYear]);
  let selected: number | null = years.includes(currentYear) ? currentYear : (years[0] ?? currentYear);

  function renderPicker() {
    return `<div id="unwrapped-period-slot"></div>`;
  }

  function renderBody(stats: UnwrappedStats): string {
    if (stats.total_plays === 0) {
      return `<div class="unwrapped__empty">${
        stats.period_year
          ? `Sin reproducciones registradas en ${stats.period_year} todavía.`
          : "Todavía no escuchaste nada. Volvé por acá cuando le hayas dado play a algo."
      }</div>`;
    }
    return `
      <div class="unwrapped__subtitle">
        ${
          stats.period_year
            ? `Tu resumen de ${stats.period_year}.`
            : `Tu resumen desde que usás Sonora${stats.member_since ? ` (${formatMemberSince(stats.member_since)})` : ""}.`
        }
      </div>

      <div class="unwrapped__stat-grid">
        <div class="unwrapped__stat-card">
          <div class="unwrapped__stat-value">${stats.total_plays.toLocaleString("es-AR")}</div>
          <div class="unwrapped__stat-label">Reproducciones</div>
        </div>
        <div class="unwrapped__stat-card">
          <div class="unwrapped__stat-value">${formatListeningTime(stats.total_listening_secs)}</div>
          <div class="unwrapped__stat-label">Tiempo escuchado</div>
        </div>
        <div class="unwrapped__stat-card">
          <div class="unwrapped__stat-value">${stats.total_tracks.toLocaleString("es-AR")}</div>
          <div class="unwrapped__stat-label">Canciones en tu biblioteca</div>
        </div>
        ${
          stats.top_genre
            ? `<div class="unwrapped__stat-card">
                <div class="unwrapped__stat-value">${escapeHtml(stats.top_genre)}</div>
                <div class="unwrapped__stat-label">Género favorito</div>
              </div>`
            : ""
        }
      </div>

      <div class="unwrapped__columns">
        <div class="panel">
          <h2>Top canciones</h2>
          <div class="unwrapped__list">
            ${stats.top_tracks
              .map(
                (t, i) => `
              <div class="unwrapped__list-row">
                <span class="unwrapped__rank">${i + 1}</span>
                ${
                  t.cover_cache_path
                    ? `<img class="unwrapped__cover" src="${coverImageSrc(t)}" alt="" />`
                    : `<div class="unwrapped__cover unwrapped__cover--placeholder">${icon("music", 14)}</div>`
                }
                <span class="unwrapped__list-text">
                  <span class="unwrapped__list-title">${escapeHtml(t.title ?? t.path.split(/[\\/]/).pop())}</span>
                  <span class="unwrapped__list-subtitle">${escapeHtml(t.artist ?? "")}</span>
                </span>
                <span class="unwrapped__list-count">${t.play_count}×</span>
              </div>`
              )
              .join("")}
          </div>
        </div>
        <div class="panel">
          <h2>Top artistas</h2>
          <div class="unwrapped__list">
            ${stats.top_artists
              .map(
                ([artist, count], i) => `
              <div class="unwrapped__list-row">
                <span class="unwrapped__rank">${i + 1}</span>
                <span class="unwrapped__list-text">
                  <span class="unwrapped__list-title">${escapeHtml(artist)}</span>
                </span>
                <span class="unwrapped__list-count">${count}×</span>
              </div>`
              )
              .join("")}
          </div>
        </div>
      </div>
    `;
  }

  // Hallazgo 14 (auditoría): cambiar de año rápido dispara varias
  // `loadAndRender()` superpuestas — sin nada que lo evite, la que
  // resuelve última (no necesariamente la que se pidió última, si el
  // backend tarda más con un año que con otro) terminaba pintando la
  // pantalla, mostrando stats de un año que ya no es el elegido en el
  // selector. Mismo patrón de "generación" que ya usa `renderView` en
  // main.ts: cada llamada guarda su propio número al entrar, y descarta
  // su resultado si para cuando responde el backend ya hay una llamada
  // más nueva en curso.
  let loadGeneration = 0;
  async function loadAndRender() {
    const myGeneration = ++loadGeneration;
    const stats = await api.getUnwrappedStats(selected);
    if (myGeneration !== loadGeneration) return;
    wrap.innerHTML = `
      <div class="unwrapped__header">
        ${renderPicker()}
      </div>
      <div id="unwrapped-body">${renderBody(stats)}</div>
    `;
    const picker = createStyledSelect({
      className: "unwrapped__period-select",
      options: [
        ...years.map((y) => ({ value: String(y), label: y === currentYear ? `${y} (en curso)` : String(y) })),
        { value: "all", label: "Toda la vida" },
      ],
      value: selected === null ? "all" : String(selected),
      onChange: (value) => {
        selected = value === "all" ? null : Number(value);
        void loadAndRender();
      },
    });
    wrap.querySelector<HTMLDivElement>("#unwrapped-period-slot")!.appendChild(picker.el);
  }

  await loadAndRender();
}
