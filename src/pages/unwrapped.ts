import { api, type UnwrappedStats } from "../lib/invoke";
import { coverImageSrc } from "../lib/cover-src";
import { icon } from "../lib/icons";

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
    const options = [
      ...years.map(
        (y) =>
          `<option value="${y}" ${y === selected ? "selected" : ""}>${y === currentYear ? `${y} (en curso)` : String(y)}</option>`
      ),
      `<option value="all" ${selected === null ? "selected" : ""}>Toda la vida</option>`,
    ].join("");
    return `<select id="unwrapped-period" class="unwrapped__period-select">${options}</select>`;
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
                <div class="unwrapped__stat-value">${stats.top_genre}</div>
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
                  <span class="unwrapped__list-title">${t.title ?? t.path.split(/[\\/]/).pop()}</span>
                  <span class="unwrapped__list-subtitle">${t.artist ?? ""}</span>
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
                  <span class="unwrapped__list-title">${artist}</span>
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

  async function loadAndRender() {
    const stats = await api.getUnwrappedStats(selected);
    wrap.innerHTML = `
      <div class="unwrapped__header">
        ${renderPicker()}
      </div>
      <div id="unwrapped-body">${renderBody(stats)}</div>
    `;
    wrap.querySelector<HTMLSelectElement>("#unwrapped-period")!.addEventListener("change", (e) => {
      const value = (e.target as HTMLSelectElement).value;
      selected = value === "all" ? null : Number(value);
      void loadAndRender();
    });
  }

  await loadAndRender();
}
