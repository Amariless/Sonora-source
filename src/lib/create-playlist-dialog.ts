// Diálogo compartido "nombre + normal/inteligente" para crear una playlist
// — mismo formulario tanto desde el menú contextual de una canción
// ("Añadir a la lista de reproducción" → "Nueva playlist") como desde el
// botón "Crear playlist" de Configuración → Playlists. Usa
// `.confirm-overlay`/`.confirm-dialog` (mismo estilo que el resto de los
// diálogos de la app) — centrado por flex sobre toda la ventana, así que a
// diferencia de un menú/popover anclado a un botón, no tiene forma de
// salirse de la ventana sin importar dónde se haya disparado.
//
// Bug real (reporte del usuario, primera versión de esto): "Normal" e
// "Inteligente" eran ellos mismos los botones de acción (clic = crear de
// una), uno con `.confirm-dialog__delete` (pensada para un botón de
// TEXTO solo, sin `display:flex` — el ícono + la palabra quedaban en dos
// renglones apilados en vez de en línea) y el otro con `.btn-secondary`
// (la misma clase que "Cancelar", así que no se distinguían entre sí) —
// entre el layout roto y el `flex-wrap` de 3 botones en una fila, terminaban
// pisándose y "Inteligente" no se podía clickear.
//
// Punto (pedido del usuario, continuación): "Normal" no necesita más que
// un nombre — un solo botón "Crear" al final tiene sentido ahí. Pero
// "Inteligente" sí necesita reglas de verdad (género, calificación,
// etc.) para ser útil, y eso se edita en un editor completo aparte (ver
// `openSmartPlaylistEditor` en settings.ts) — pedir "Crear" ACÁ primero y
// recién DESPUÉS mostrar ese editor era un paso extra sin sentido.
// Elegir "Inteligente" ahora resuelve de una (con el nombre que ya se
// haya escrito, aunque esté vacío — ese editor tiene su propio campo de
// nombre para completarlo ahí), llevando derecho a armar las reglas.
import { tr } from "./i18n";
import { icon } from "./icons";

export function showCreatePlaylistDialog(): Promise<{ name: string; type: "normal" | "smart" } | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "confirm-overlay";
    overlay.innerHTML = `
      <div class="confirm-dialog" role="dialog" aria-modal="true">
        <div class="confirm-dialog__title">Nueva playlist</div>
        <input id="new-playlist-name" placeholder="Nombre..." maxlength="80"
          style="width:100%; padding:8px; margin:14px 0 12px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
        <div class="playlist-type-picker">
          <button type="button" class="playlist-type-picker__option is-selected" data-type="normal">
            <span class="playlist-type-picker__icon">${icon("listMusic", 18)}</span>
            <span>
              <span class="playlist-type-picker__label">Normal</span>
              <span class="playlist-type-picker__desc">La armas tú a mano, canción por canción.</span>
            </span>
          </button>
          <button type="button" class="playlist-type-picker__option" data-type="smart">
            <span class="playlist-type-picker__icon">${icon("slidersHorizontal", 18)}</span>
            <span>
              <span class="playlist-type-picker__label">Inteligente</span>
              <span class="playlist-type-picker__desc">Elige esto para armar las reglas (género, calificación, más escuchadas...) en el próximo paso.</span>
            </span>
          </button>
        </div>
        <div class="confirm-dialog__actions">
          <button class="btn-secondary" id="new-playlist-cancel">Cancelar</button>
          <button class="confirm-dialog__delete" id="new-playlist-create" style="background:var(--color-accent); color:var(--color-bg);">Crear normal</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const input = overlay.querySelector<HTMLInputElement>("#new-playlist-name")!;
    input.focus();

    const finish = (result: { name: string; type: "normal" | "smart" } | null) => {
      overlay.remove();
      resolve(result);
    };
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) finish(null);
    });
    overlay.querySelector("#new-playlist-cancel")!.addEventListener("click", () => finish(null));

    // "Inteligente" resuelve DE UNA al elegirla — lleva directo al editor
    // de reglas completo, no hace falta un paso de "Crear" intermedio acá.
    // Si todavía no se escribió nombre, un default razonable (se puede
    // cambiar en el editor, que tiene su propio campo) — un nombre VACÍO
    // rompería el puente entre ventanas del menú contextual de una
    // canción (localStorage.getItem de una clave vacía es falsy igual que
    // "no hay nada pendiente", ver checkPendingNewSmartPlaylist en
    // settings.ts).
    overlay.querySelector('[data-type="smart"]')!.addEventListener("click", () => {
      finish({ name: input.value.trim() || tr("Playlist inteligente"), type: "smart" });
    });

    // "Normal" sí necesita el botón "Crear normal" — un nombre es todo lo
    // que hace falta, pero vale la pena no crear el archivo hasta que haya
    // uno de verdad escrito.
    overlay.querySelector('[data-type="normal"]')!.addEventListener("click", () => input.focus());
    function submitNormal() {
      const name = input.value.trim();
      if (!name) {
        input.focus();
        return;
      }
      finish({ name, type: "normal" });
    }
    overlay.querySelector("#new-playlist-create")!.addEventListener("click", submitNormal);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submitNormal();
      if (e.key === "Escape") finish(null);
    });
  });
}
