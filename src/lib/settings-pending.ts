// "Aplicar / Cancelar" de Configuración.
//
// Los controles siguen aplicando su cambio al instante (así se ve el efecto en la ventana
// principal), pero cada cambio hecho DESDE Configuración queda anotado con su valor anterior.
// Mientras haya algo distinto al valor de partida, hay "cambios sin aplicar":
//  - Aplicar: da los cambios por buenos (y corre las operaciones pendientes, como pasar las
//    playlists de "solo locales" a "también externas").
//  - Cancelar: devuelve cada ajuste a su valor anterior (y se descartan las operaciones pendientes).
// Las acciones que ya tocan archivos en el momento (agregar carpetas, importar temas, crear o
// borrar playlists…) no se anotan: no se pueden "deshacer" soltando un ajuste.

/** Claves que no son "ajustes": cambian solas o por acciones inmediatas. */
const IGNORE =
  /(playlists$|playlistsFolder|importedThemes|libraryRoots|customFonts|ratings|session|queue|debug|scrollPos|scroll-pos|scrollTop|lastGroup|groupList|pendingNew|DialogWidth|unwrapped|smartPlaylists|lastScan|recent|lastOpened|welcome)/i;

const touched = new Map<string, string | null>();
const listeners = new Set<() => void>();

export interface PendingOp {
  id: string;
  /** ¿Hay algo por hacer? */
  pending: () => boolean;
  /** Texto del problema si todavía no se puede aplicar (por ejemplo, falta elegir una carpeta). */
  validate?: () => string | null;
  /** Pregunta de confirmación si la operación borra algo (devuelve false para abortar). */
  confirm?: () => Promise<boolean>;
  run: () => Promise<void>;
}
const ops = new Map<string, PendingOp>();

const emit = () => listeners.forEach((fn) => fn());
export const onPendingChange = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export function registerPendingOp(op: PendingOp) {
  ops.set(op.id, op);
  emit();
}
export const refreshPending = emit;

export function installPendingTracking() {
  const proto = Storage.prototype;
  const set = proto.setItem;
  const remove = proto.removeItem;
  proto.setItem = function (this: Storage, key: string, value: string) {
    if (this === localStorage && !IGNORE.test(key) && !touched.has(key)) touched.set(key, localStorage.getItem(key));
    set.call(this, key, value);
    if (this === localStorage) emit();
  };
  proto.removeItem = function (this: Storage, key: string) {
    if (this === localStorage && !IGNORE.test(key) && !touched.has(key)) touched.set(key, localStorage.getItem(key));
    remove.call(this, key);
    if (this === localStorage) emit();
  };
}

export function isDirty(): boolean {
  for (const [k, orig] of touched) if (localStorage.getItem(k) !== orig) return true;
  for (const op of ops.values()) if (op.pending()) return true;
  return false;
}

export function pendingCount(): number {
  let n = 0;
  for (const [k, orig] of touched) if (localStorage.getItem(k) !== orig) n++;
  for (const op of ops.values()) if (op.pending()) n++;
  return n;
}

/** Devuelve cada ajuste a su valor anterior. */
export function revertPending() {
  for (const [k, orig] of touched) {
    if (orig === null) localStorage.removeItem(k);
    else localStorage.setItem(k, orig);
  }
  touched.clear();
  emit();
}

export type ApplyResult = { ok: true } | { ok: false; reason: string };

/** Corre las operaciones pendientes y da los cambios por aplicados. */
export async function applyPending(): Promise<ApplyResult> {
  const active = [...ops.values()].filter((op) => op.pending());
  for (const op of active) {
    const problem = op.validate?.() ?? null;
    if (problem) return { ok: false, reason: problem };
  }
  for (const op of active) {
    if (op.confirm && !(await op.confirm())) return { ok: false, reason: "" };
  }
  for (const op of active) await op.run();
  touched.clear();
  emit();
  return { ok: true };
}
