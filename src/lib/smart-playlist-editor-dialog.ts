// Editor de reglas de playlist inteligente, como diálogo modal reusable —
// extraído de settings.ts (pedido del usuario: antes, tocar "Editar" en una
// playlist inteligente desde el panel lateral abría la ventana entera de
// Configuración y saltaba a la pestaña de Playlists solo para mostrar este
// mismo cuadro; ahora se abre acá mismo, en la ventana principal, sin pasar
// por Configuración para nada). Sigue usándose también desde adentro de
// Configuración → Playlists (mismo diálogo, dos puntos de entrada).
import { tr } from "./i18n";
import { icon } from "./icons";
import { createStyledSelect, type StyledSelectHandle, replaceNativeSelects } from "./styled-select";
import { escapeAttr, exportToggleHtml, wireExportToggle } from "./playlist-edit-dialog";
import {
  type SmartRule,
  type SmartRuleGroup,
  type SmartLeafKind,
  type SmartLimitUnit,
  type SmartMatch,
  MAX_SUBGROUP_DEPTH,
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

const RULE_KINDS: SmartLeafKind[] = [
  "min_plays",
  "max_plays",
  "played_within_days",
  "added_within_days",
  "not_played_within_days",
  "never_played",
  "rating_min",
  "rating_max",
  "genre_is",
  "genre_contains",
  "artist_is",
  "artist_contains",
  "album_is",
  "album_contains",
  "album_artist_is",
  "title_contains",
  "folder_contains",
  "format_is",
  "year_from",
  "year_to",
  "duration_under_mins",
  "duration_over_mins",
  "min_bitrate_kbps",
  "lyrics_status",
  "in_playlist",
];

const TEXT_INPUT_STYLE =
  "padding:7px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);";

function ruleValueHtml(rule: SmartRule, selfId?: string): string {
  const text = (value: string, placeholder: string) =>
    `<input type="text" class="sp-rule-val" value="${escapeAttr(value)}" placeholder="${placeholder}" style="width:160px; ${TEXT_INPUT_STYLE}" />`;
  const num = (value: number, attrs = "") =>
    `<input type="number" class="sp-rule-val" ${attrs} value="${escapeAttr(String(value))}" style="width:90px; ${TEXT_INPUT_STYLE}" />`;
  switch (rule.kind) {
    case "min_plays":
    case "max_plays":
      return num(rule.count, 'min="0"');
    case "added_within_days":
    case "not_played_within_days":
    case "played_within_days":
      return `${num(rule.days, 'min="1"')} ${tr("días")}`;
    case "never_played":
    case "group":
      return "";
    case "genre_is":
      return text(rule.value, "ej. Rock");
    case "genre_contains":
      return text(rule.value, "ej. rock");
    case "artist_is":
      return text(rule.value, "ej. Queen");
    case "artist_contains":
      return text(rule.value, "ej. queen");
    case "album_is":
      return text(rule.value, "ej. A Night at the Opera");
    case "album_contains":
      return text(rule.value, "ej. opera");
    case "album_artist_is":
      return text(rule.value, "ej. Varios artistas");
    case "title_contains":
      return text(rule.value, "ej. remix");
    case "folder_contains":
      return text(rule.value, "ej. 2024");
    case "format_is":
      return text(rule.value, "ej. flac");
    case "year_from":
    case "year_to":
      return num(rule.value);
    case "rating_min":
    case "rating_max":
      return `${num(rule.value, 'min="0" max="5" step="1"')} ★`;
    case "duration_under_mins":
    case "duration_over_mins":
      return `${num(rule.value, 'min="0" step="0.5"')} min`;
    case "min_bitrate_kbps":
      return `${num(rule.value, 'min="0" step="32"')} kbps`;
    case "lyrics_status":
      return `<select class="sp-rule-val" style="max-width:320px; ${TEXT_INPUT_STYLE}">${(Object.keys(LYRICS_STATUS_LABELS) as LyricsStatusFilter[])
        .map((k) => `<option value="${k}"${k === rule.value ? " selected" : ""}>${LYRICS_STATUS_LABELS[k]}</option>`)
        .join("")}</select>`;
    case "in_playlist": {
      const lists = getVisiblePlaylists().filter((p) => p.id !== selfId);
      if (lists.length === 0) return `<select class="sp-rule-val" disabled style="max-width:260px; ${TEXT_INPUT_STYLE}"><option value="">Aún no hay otras playlists</option></select>`;
      const current = lists.some((p) => p.id === rule.value) ? rule.value : lists[0].id;
      return `<select class="sp-rule-val" style="max-width:260px; ${TEXT_INPUT_STYLE}">${lists
        .map((p) => `<option value="${escapeAttr(p.id)}"${p.id === current ? " selected" : ""}>${escapeAttr(p.name)}</option>`)
        .join("")}</select>`;
    }
  }
}

// Cada fila de condición tiene su propio selector "tipo de condición" (se
// crean y destruyen en cantidad dinámica) — WeakMap en vez de guardar la
// instancia en el DOM porque StyledSelectHandle no es serializable a un
// atributo/dataset.
const ruleKindSelects = new WeakMap<HTMLElement, StyledSelectHandle>();

function readLeaf(kind: SmartLeafKind, valEl: HTMLInputElement | HTMLSelectElement | null): SmartRule {
  const n = (fallback: number) => {
    const v = valEl?.value ?? "";
    return v === "" || Number.isNaN(Number(v)) ? fallback : Number(v);
  };
  switch (kind) {
    case "min_plays":
    case "max_plays":
      return { kind, count: n(0) };
    case "added_within_days":
      return { kind, days: n(30) };
    case "not_played_within_days":
      return { kind, days: n(60) };
    case "played_within_days":
      return { kind, days: n(14) };
    case "never_played":
      return { kind };
    case "genre_is":
    case "genre_contains":
    case "artist_is":
    case "artist_contains":
    case "album_is":
    case "album_contains":
    case "album_artist_is":
    case "title_contains":
    case "folder_contains":
    case "format_is":
    case "in_playlist":
      return { kind, value: valEl?.value ?? "" };
    case "year_from":
      return { kind, value: n(2000) };
    case "year_to":
      return { kind, value: n(new Date().getFullYear()) };
    case "rating_min":
      return { kind, value: n(4) };
    case "rating_max":
      return { kind, value: n(2) };
    case "duration_under_mins":
      return { kind, value: n(3) };
    case "duration_over_mins":
      return { kind, value: n(6) };
    case "min_bitrate_kbps":
      return { kind, value: n(256) };
    case "lyrics_status":
      return { kind, value: (valEl?.value ?? "needs_sync") as LyricsStatusFilter };
  }
}

const isNegated = (el: HTMLElement) => el.querySelector<HTMLElement>(":scope > .sp-not, :scope > .sp-subgroup__head > .sp-not")?.getAttribute("aria-pressed") === "true";

/** Lee las condiciones que hay dentro de un contenedor (`.sp-rules`), incluidos los subgrupos. */
function readRules(container: HTMLElement): SmartRule[] {
  const out: SmartRule[] = [];
  for (const el of Array.from(container.children) as HTMLElement[]) {
    let rule: SmartRule | null = null;
    if (el.classList.contains("sp-subgroup")) {
      const match = (el.querySelector<HTMLSelectElement>(":scope > .sp-subgroup__head > .sp-match")?.value ?? "all") as SmartMatch;
      rule = { kind: "group", match, rules: readRules(el.querySelector<HTMLElement>(":scope > .sp-rules")!) };
    } else if (el.classList.contains("sp-rule")) {
      const kind = ruleKindSelects.get(el)!.getValue() as SmartLeafKind;
      rule = readLeaf(kind, el.querySelector<HTMLInputElement | HTMLSelectElement>(".sp-rule-val"));
    }
    if (!rule) continue;
    if (isNegated(el)) rule.negate = true;
    out.push(rule);
  }
  return out;
}

/** Quita una fila o subgrupo; si el contenedor se queda vacío se quita también el grupo/subgrupo que lo tenía. */
function removeNode(node: HTMLElement) {
  const container = node.parentElement;
  node.remove();
  if (container && container.children.length === 0) {
    const owner = container.closest<HTMLElement>(".sp-subgroup, .sp-group");
    if (owner) removeNode(owner);
  }
}

function notButtonHtml(negate: boolean): string {
  return `<button type="button" class="sp-not${negate ? " is-on" : ""}" aria-pressed="${negate}" title="Invertir: la condición NO debe cumplirse">NO</button>`;
}

function wireNotButton(btn: HTMLElement) {
  btn.addEventListener("click", () => {
    const on = btn.getAttribute("aria-pressed") !== "true";
    btn.setAttribute("aria-pressed", String(on));
    btn.classList.toggle("is-on", on);
  });
}

// Un grupo = varias condiciones combinadas con Y (todas) u O (alguna) + un
// "peso" propio; cada condición se puede invertir (NO) y un grupo admite
// subgrupos. Grupos con el mismo peso mezclan sus canciones; grupos con peso
// distinto quedan en bloques separados y en orden (menor peso primero).
export function openSmartPlaylistEditorDialog(existing: SmartPlaylistDef | null, onSaved: () => void, prefillName?: string) {
  // Para una playlist ya creada el interruptor de "incluir en mis carpetas"
  // actúa al instante; en una nueva se aplica recién después de crearla.
  const existingRef: PlaylistRef | undefined = existing ? getVisiblePlaylists().find((p) => p.id === existing.id) : undefined;
  const overlay = document.createElement("div");
  overlay.className = "confirm-overlay";
  overlay.innerHTML = `
    <div class="confirm-dialog smart-playlist-editor" role="dialog" aria-modal="true">
      <div class="confirm-dialog__title">${existing ? "Editar playlist inteligente" : "Nueva playlist inteligente"}</div>
      <input id="sp-name" placeholder="Nombre de la playlist..." value="${escapeAttr(existing?.name ?? prefillName ?? "")}"
        style="width:100%; padding:8px; margin-bottom:10px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
      <div style="font-size:12px; color:var(--color-text-secondary); margin-bottom:6px;">
        Cada grupo junta condiciones (todas o alguna); puedes anidar subgrupos y poner NO a una condición para invertirla. El "peso" decide el orden de los grupos (menor primero); con el mismo peso se mezclan.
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
          <div style="display:flex; gap:6px; align-items:center;">
            <input type="number" id="sp-limit" min="0" value="${existing?.limit ?? 100}"
              style="width:90px; padding:7px; background:var(--color-bg); border:1px solid var(--color-border); border-radius:var(--radius-sm); color:var(--color-text-primary);" />
            <div id="sp-limit-unit-slot"></div>
          </div>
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
  replaceNativeSelects(overlay);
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
  const limitUnitSelect = createStyledSelect({
    options: [
      { value: "songs", label: "canciones" },
      { value: "percent", label: "% de las que cumplen" },
      { value: "minutes", label: "minutos de música" },
    ],
    value: existing?.limitUnit ?? "songs",
    onChange: () => {},
  });
  overlay.querySelector<HTMLDivElement>("#sp-limit-unit-slot")!.appendChild(limitUnitSelect.el);

  const groupsContainer = overlay.querySelector<HTMLDivElement>("#sp-groups")!;

  function addRuleRow(container: HTMLElement, rule: SmartRule, depth: number) {
    if (rule.kind === "group") {
      addSubgroup(container, rule, depth + 1);
      return;
    }
    const row = document.createElement("div");
    row.className = "sp-rule";
    row.innerHTML = `
      ${notButtonHtml(!!rule.negate)}
      <div class="sp-rule-kind-slot"></div>
      <span class="sp-rule-value-slot" style="flex:1; display:flex; align-items:center; gap:6px;">${ruleValueHtml(rule, existing?.id)}</span>
      <button class="sp-rule-remove" title="Quitar condición">${icon("x", 13)}</button>
    `;
    wireNotButton(row.querySelector<HTMLElement>(".sp-not")!);
    const kindSelect = createStyledSelect({
      options: RULE_KINDS.map((k) => ({ value: k, label: RULE_LABELS[k] })),
      value: rule.kind,
      onChange: (value) => {
        row.querySelector(".sp-rule-value-slot")!.innerHTML = ruleValueHtml(defaultRuleFor(value as SmartRule["kind"]), existing?.id);
      },
    });
    ruleKindSelects.set(row, kindSelect);
    row.querySelector(".sp-rule-kind-slot")!.appendChild(kindSelect.el);
    row.querySelector(".sp-rule-remove")!.addEventListener("click", () => removeNode(row));
    container.appendChild(row);
  }

  /** Botones "+ Condición" / "+ Subgrupo" de un contenedor de condiciones. */
  function addButtons(host: HTMLElement, rulesEl: HTMLElement, depth: number) {
    const bar = document.createElement("div");
    bar.className = "sp-add-bar";
    bar.innerHTML = `<button type="button" class="sp-add-rule btn-secondary">${icon("plus", 12)} Condición</button>${
      depth < MAX_SUBGROUP_DEPTH ? `<button type="button" class="sp-add-sub btn-secondary">${icon("plus", 12)} Subgrupo</button>` : ""
    }`;
    bar.querySelector(".sp-add-rule")!.addEventListener("click", () => addRuleRow(rulesEl, defaultRuleFor("min_plays"), depth));
    bar.querySelector(".sp-add-sub")?.addEventListener("click", () => addSubgroup(rulesEl, { kind: "group", match: "any", rules: [defaultRuleFor("min_plays")] }, depth + 1));
    host.appendChild(bar);
  }

  const matchSelectHtml = (match: SmartMatch) =>
    `<select class="sp-match" style="${TEXT_INPUT_STYLE}"><option value="all"${match === "all" ? " selected" : ""}>Cumple todas</option><option value="any"${match === "any" ? " selected" : ""}>Cumple alguna</option></select>`;

  function addSubgroup(container: HTMLElement, rule: Extract<SmartRule, { kind: "group" }>, depth: number) {
    const el = document.createElement("div");
    el.className = "sp-subgroup";
    el.innerHTML = `
      <div class="sp-subgroup__head">
        ${notButtonHtml(!!rule.negate)}
        ${matchSelectHtml(rule.match)}
        <span style="flex:1;"></span>
        <button class="sp-rule-remove" title="Quitar subgrupo">${icon("x", 13)}</button>
      </div>
      <div class="sp-rules"></div>
    `;
    wireNotButton(el.querySelector<HTMLElement>(".sp-not")!);
    const rulesEl = el.querySelector<HTMLElement>(".sp-rules")!;
    (rule.rules.length > 0 ? rule.rules : [defaultRuleFor("min_plays")]).forEach((r) => addRuleRow(rulesEl, r, depth));
    addButtons(el, rulesEl, depth);
    el.querySelector(".sp-rule-remove")!.addEventListener("click", () => removeNode(el));
    container.appendChild(el);
  }

  function addGroup(group: SmartRuleGroup) {
    const groupEl = document.createElement("div");
    groupEl.className = "sp-group";
    groupEl.innerHTML = `
      <div class="sp-group__header">
        <span style="font-size:12px; color:var(--color-text-secondary);">Peso</span>
        <input type="number" class="sp-group-weight" value="${group.weight}" style="width:60px; ${TEXT_INPUT_STYLE}" />
        ${matchSelectHtml(group.match ?? "all")}
        <span style="font-size: var(--text-caption); color:var(--color-text-secondary); flex:1;">Mismo peso = se mezclan. Menor peso = primero.</span>
        <button class="sp-group-remove" title="Quitar grupo">${icon("x", 13)}</button>
      </div>
      <div class="sp-group__rules sp-rules"></div>
    `;
    const rulesEl = groupEl.querySelector<HTMLDivElement>(".sp-group__rules")!;
    (group.rules.length > 0 ? group.rules : [defaultRuleFor("min_plays")]).forEach((r) => addRuleRow(rulesEl, r, 0));
    addButtons(groupEl, rulesEl, 0);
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
    const groups: SmartRuleGroup[] = Array.from(groupsContainer.querySelectorAll<HTMLDivElement>(":scope > .sp-group")).map((groupEl, i) => ({
      id: `g${i}`,
      weight: Number(groupEl.querySelector<HTMLInputElement>(".sp-group-weight")!.value) || 0,
      match: (groupEl.querySelector<HTMLSelectElement>(".sp-group__header > .sp-match")!.value as SmartMatch) ?? "all",
      rules: readRules(groupEl.querySelector<HTMLElement>(":scope > .sp-group__rules")!),
    }));
    if (groups.length === 0) {
      alert(tr("Agrega al menos un grupo con una condición."));
      return;
    }
    const sortField = sortFieldSelect.getValue() as SmartSortField;
    const sortDir = sortDirSelect.getValue() as "asc" | "desc";
    const limit = Number(overlay.querySelector<HTMLInputElement>("#sp-limit")!.value) || 0;
    const limitUnit = limitUnitSelect.getValue() as SmartLimitUnit;

    const saveBtn = overlay.querySelector<HTMLButtonElement>("#sp-save")!;
    saveBtn.disabled = true;
    try {
      if (existing) {
        const updated: SmartPlaylistDef = { ...existing, name, description: description || undefined, groups, sortField, sortDir, limit, limitUnit };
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
        const created = await createSmartPlaylist(name, groups, sortField, sortDir, limit, description, limitUnit);
        if (overlay.querySelector<HTMLInputElement>("#ped-export")?.checked) {
          const ref = getVisiblePlaylists().find((p) => p.id === created.id);
          if (ref) await setPlaylistExportToFolders(ref, true);
        }
      }
      close();
      onSaved();
    } catch (err) {
      alert(tr(`No se pudo guardar la playlist inteligente: ${err}`));
      saveBtn.disabled = false;
    }
  });
}
