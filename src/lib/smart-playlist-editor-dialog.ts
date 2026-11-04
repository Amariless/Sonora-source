// Editor de reglas de playlist inteligente, como diálogo modal reusable —
// extraído de settings.ts (pedido del usuario: antes, tocar "Editar" en una
// playlist inteligente desde el panel lateral abría la ventana entera de
// Configuración y saltaba a la pestaña de Playlists solo para mostrar este
// mismo cuadro; ahora se abre acá mismo, en la ventana principal, sin pasar
// por Configuración para nada). Sigue usándose también desde adentro de
// Configuración → Playlists (mismo diálogo, dos puntos de entrada).
import { icon } from "./icons";
import { createStyledSelect, type StyledSelectHandle } from "./styled-select";
import { escapeAttr, exportToggleHtml, wireExportToggle } from "./playlist-edit-dialog";
import {
  type SmartRule,
  type SmartRuleGroup,
  type SmartSortField,
  type SmartPlaylistDef,
  RULE_LABELS,
  LYRICS_STATUS_LABELS,
  type LyricsStatusFilter,
  defaultRuleFor,
  saveSmartPlaylistDef,
  refreshSmartPlaylistFile,
  createSmartPlaylist,
} from "./smart-playlist-store";
import {
  setPlaylistName,
  setPlaylistDescription,
  getVisiblePlaylists,
  setPlaylistExportToFolders,
  type PlaylistRef,
} from "./playlists-store";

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
  "lyrics_status",
];

const TEXT_INPUT_STYLE =
  "padding:7px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);";

function ruleValueHtml(rule: SmartRule): string {
  switch (rule.kind) {
    case "min_plays":
    case "max_plays":
      return `<input type="number" class="sp-rule-val" min="0" value="${escapeAttr(String(rule.count))}" style="width:90px; ${TEXT_INPUT_STYLE}" />`;
    case "added_within_days":
    case "not_played_within_days":
      return `<input type="number" class="sp-rule-val" min="1" value="${escapeAttr(String(rule.days))}" style="width:90px; ${TEXT_INPUT_STYLE}" /> días`;
    case "never_played":
      return "";
    case "genre_is":
      return `<input type="text" class="sp-rule-val" value="${escapeAttr(rule.value)}" placeholder="ej. Rock" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
    case "artist_is":
      return `<input type="text" class="sp-rule-val" value="${escapeAttr(rule.value)}" placeholder="ej. Queen" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
    case "album_is":
      return `<input type="text" class="sp-rule-val" value="${escapeAttr(rule.value)}" placeholder="ej. A Night at the Opera" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
    case "album_artist_is":
      return `<input type="text" class="sp-rule-val" value="${escapeAttr(rule.value)}" placeholder="ej. Varios artistas" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
    case "title_contains":
      return `<input type="text" class="sp-rule-val" value="${escapeAttr(rule.value)}" placeholder="ej. remix" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
    case "folder_contains":
      return `<input type="text" class="sp-rule-val" value="${escapeAttr(rule.value)}" placeholder="ej. 2024" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
    case "year_from":
    case "year_to":
      return `<input type="number" class="sp-rule-val" value="${escapeAttr(String(rule.value))}" style="width:90px; ${TEXT_INPUT_STYLE}" />`;
    case "duration_under_mins":
    case "duration_over_mins":
      return `<input type="number" class="sp-rule-val" min="0" step="0.5" value="${escapeAttr(String(rule.value))}" style="width:90px; ${TEXT_INPUT_STYLE}" /> min`;
    case "min_bitrate_kbps":
      return `<input type="number" class="sp-rule-val" min="0" step="32" value="${escapeAttr(String(rule.value))}" style="width:90px; ${TEXT_INPUT_STYLE}" /> kbps`;
    case "lyrics_status":
      return `<select class="sp-rule-val" style="max-width:320px; ${TEXT_INPUT_STYLE}">${(Object.keys(LYRICS_STATUS_LABELS) as LyricsStatusFilter[])
        .map((k) => `<option value="${k}"${k === rule.value ? " selected" : ""}>${LYRICS_STATUS_LABELS[k]}</option>`)
        .join("")}</select>`;
  }
}

// Cada fila de condición tiene su propio selector "tipo de condición" (se
// crean y destruyen en cantidad dinámica) — WeakMap en vez de guardar la
// instancia en el DOM porque StyledSelectHandle no es serializable a un
// atributo/dataset.
const ruleKindSelects = new WeakMap<HTMLElement, StyledSelectHandle>();

function readRuleFromRow(row: HTMLElement): SmartRule {
  const kind = ruleKindSelects.get(row)!.getValue() as SmartRule["kind"];
  const valEl = row.querySelector<HTMLInputElement | HTMLSelectElement>(".sp-rule-val");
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
    case "lyrics_status":
      return { kind, value: (valEl?.value ?? "needs_sync") as LyricsStatusFilter };
  }
}

// Un grupo = varias condiciones combinadas con Y + un "peso" propio. Grupos
// con el mismo peso mezclan sus canciones; grupos con peso distinto quedan
// en bloques separados y en orden (menor peso primero).
export function openSmartPlaylistEditorDialog(existing: SmartPlaylistDef | null, onSaved: () => void, prefillName?: string) {
  // Para una playlist ya creada el interruptor de "incluir en mis carpetas"
  // actúa al instante; en una nueva se aplica recién después de crearla.
  const existingRef: PlaylistRef | undefined = existing ? getVisiblePlaylists().find((p) => p.id === existing.id) : undefined;
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.innerHTML = `
    <div class="confirm-dialog smart-playlist-editor" role="dialog" aria-modal="true">
      <div class="confirm-dialog__title">${existing ? "Editar" : "Nueva"} playlist inteligente</div>
      <input id="sp-name" placeholder="Nombre de la playlist..." value="${escapeAttr(existing?.name ?? prefillName ?? "")}"
        style="width:100%; padding:8px; margin-bottom:10px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
      <div style="font-size:12px; color:var(--color-text-secondary); margin-bottom:6px;">
        Grupos de condiciones: dentro de un grupo se combinan con Y. El "peso" decide el orden (menor primero); con el mismo peso se mezclan.
      </div>
      <div id="sp-groups" style="display:flex; flex-direction:column; gap:12px; margin-bottom:10px;"></div>
      <button id="sp-add-group" class="btn-secondary" style="margin-bottom:16px;">${icon("plus", 13)} Agregar grupo</button>
      <div style="display:flex; gap:10px; margin-bottom:14px; flex-wrap:wrap;">
        <div>
          <div style="font-size:11.5px; color:var(--color-text-secondary); margin-bottom:4px;">Ordenar cada bloque por</div>
          <div id="sp-sort-field-slot"></div>
        </div>
        <div>
          <div style="font-size:11.5px; color:var(--color-text-secondary); margin-bottom:4px;">Dirección</div>
          <div id="sp-sort-dir-slot"></div>
        </div>
        <div>
          <div style="font-size:11.5px; color:var(--color-text-secondary); margin-bottom:4px;">Límite (0 = sin límite)</div>
          <input type="number" id="sp-limit" min="0" value="${existing?.limit ?? 100}"
            style="width:90px; padding:7px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
        </div>
      </div>
      ${exportToggleHtml(existingRef ?? { id: "", name: "", path: "" })}
      <div class="confirm-dialog__actions">
        <button class="btn-secondary" id="sp-cancel">Cancelar</button>
        <button class="confirm-dialog__delete" id="sp-save" style="background:var(--color-accent); color:var(--color-bg);">${existing ? "Guardar" : "Crear"}</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.querySelector<HTMLInputElement>("#sp-name")!.focus();
  if (existingRef) wireExportToggle(overlay, existingRef);

  // Punto 7 (hallazgo de auditoría): a diferencia de create-playlist-dialog.ts
  // y playlist-edit-dialog.ts, este editor no cerraba con Escape — mismo
  // patrón que ya usa playlist-edit-dialog.ts (listener con cleanup al cerrar).
  function close() {
    overlay.remove();
    document.removeEventListener("keydown", onKeydown);
  }
  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") close();
  }
  document.addEventListener("keydown", onKeydown);

  const sortFieldSelect = createStyledSelect({
    options: [
      { value: "play_count", label: "Reproducciones" },
      { value: "date_added_at", label: "Fecha de adición" },
      { value: "last_played_at", label: "Última vez sonada" },
      { value: "title", label: "Título" },
      { value: "random", label: "Al azar" },
    ],
    value: existing?.sortField ?? "play_count",
    onChange: () => {},
  });
  overlay.querySelector<HTMLDivElement>("#sp-sort-field-slot")!.appendChild(sortFieldSelect.el);
  const sortDirSelect = createStyledSelect({
    options: [
      { value: "desc", label: "Descendente" },
      { value: "asc", label: "Ascendente" },
    ],
    value: existing?.sortDir ?? "desc",
    onChange: () => {},
  });
  overlay.querySelector<HTMLDivElement>("#sp-sort-dir-slot")!.appendChild(sortDirSelect.el);

  const groupsContainer = overlay.querySelector<HTMLDivElement>("#sp-groups")!;

  function addRuleRowToGroup(rulesEl: HTMLDivElement, rule: SmartRule) {
    const row = document.createElement("div");
    row.style.cssText = "display:flex; align-items:center; gap:8px;";
    row.innerHTML = `
      <div class="sp-rule-kind-slot"></div>
      <span class="sp-rule-value-slot" style="flex:1; display:flex; align-items:center; gap:6px;">${ruleValueHtml(rule)}</span>
      <button class="sp-rule-remove" title="Quitar condición">${icon("x", 13)}</button>
    `;
    const kindSelect = createStyledSelect({
      options: RULE_KINDS.map((k) => ({ value: k, label: RULE_LABELS[k] })),
      value: rule.kind,
      onChange: (value) => {
        row.querySelector(".sp-rule-value-slot")!.innerHTML = ruleValueHtml(defaultRuleFor(value as SmartRule["kind"]));
      },
    });
    ruleKindSelects.set(row, kindSelect);
    row.querySelector(".sp-rule-kind-slot")!.appendChild(kindSelect.el);
    row.querySelector(".sp-rule-remove")!.addEventListener("click", () => {
      // Un grupo sin ninguna condición no filtra nada con sentido — no se
      // deja quedar vacío, se quita el grupo entero directo.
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

  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelector("#sp-cancel")!.addEventListener("click", () => close());
  overlay.querySelector("#sp-save")!.addEventListener("click", async () => {
    const name = overlay.querySelector<HTMLInputElement>("#sp-name")!.value.trim();
    if (!name) return;
    const description = "";
    const groups: SmartRuleGroup[] = Array.from(groupsContainer.querySelectorAll<HTMLDivElement>(".sp-group")).map((groupEl, i) => ({
      id: `g${i}`,
      weight: Number(groupEl.querySelector<HTMLInputElement>(".sp-group-weight")!.value) || 0,
      rules: Array.from(groupEl.querySelectorAll<HTMLElement>(".sp-group__rules > div")).map((row) => readRuleFromRow(row)),
    }));
    if (groups.length === 0) {
      alert("Agregá al menos un grupo con una condición.");
      return;
    }
    const sortField = sortFieldSelect.getValue() as SmartSortField;
    const sortDir = sortDirSelect.getValue() as "asc" | "desc";
    const limit = Number(overlay.querySelector<HTMLInputElement>("#sp-limit")!.value) || 0;

    const saveBtn = overlay.querySelector<HTMLButtonElement>("#sp-save")!;
    saveBtn.disabled = true;
    try {
      if (existing) {
        const updated: SmartPlaylistDef = { ...existing, name, description: description || undefined, groups, sortField, sortDir, limit };
        saveSmartPlaylistDef(updated);
        await refreshSmartPlaylistFile(updated);
        // Bug real (encontrado al mover este diálogo acá): el registro de
        // playlists (panel lateral, Configuración → "Playlists agregadas")
        // guarda su PROPIO nombre/descripción por separado del
        // SmartPlaylistDef — sin esto, renombrar una inteligente desde
        // acá dejaba el nombre viejo en el panel lateral hasta el próximo
        // cambio que tocara ese registro por otro lado.
        setPlaylistName(existing.id, name);
        setPlaylistDescription(existing.id, description);
      } else {
        const created = await createSmartPlaylist(name, groups, sortField, sortDir, limit, description);
        if (overlay.querySelector<HTMLInputElement>("#ped-export")?.checked) {
          const ref = getVisiblePlaylists().find((p) => p.id === created.id);
          if (ref) await setPlaylistExportToFolders(ref, true);
        }
      }
      close();
      onSaved();
    } catch (err) {
      alert(`No se pudo guardar la playlist inteligente: ${err}`);
      saveBtn.disabled = false;
    }
  });
}
