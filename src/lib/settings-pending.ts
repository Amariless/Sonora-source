// "Aplicar / Cancelar" de Configuración.
//
// Nada de lo que se toque en Configuración llega al resto de la app hasta pulsar "Aplicar":
// los ajustes se guardan en una capa aparte (`staged`) que solo ve la propia ventana de
// Configuración (por eso allí los controles se ven cambiar), y recién al aplicar se escriben de
// verdad en `localStorage` — que es lo que hace reaccionar a la ventana principal.
//  - Aplicar: escribe esos ajustes, corre las operaciones pendientes (pasar las playlists de
//    "solo locales" a "también externas", avisar al motor de audio…).
//  - Cancelar: descarta la capa (la página se recarga con los valores de siempre).
// Las acciones que ya tocan archivos en el momento (agregar carpetas, importar temas, crear o
// borrar playlists…) no pasan por la capa: no se pueden "deshacer" soltando un ajuste.

/** Claves que no son "ajustes": cambian solas o por acciones inmediatas. */
const IGNORE =
  /(playlists$|playlistsFolder|importedThemes|libraryRoots|customFonts|ratings|session|queue|debug|scrollPos|scroll-pos|scrollTop|lastGroup|groupList|pendingNew|DialogWidth|unwrapped|smartPlaylists|lastScan|recent|lastOpened|welcome)/i;

/** Ajustes tocados y todavía sin escribir: clave → valor nuevo (null = borrado). */
const staged = new Map<string, string | null>();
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

let realSet: Storage["setItem"] | null = null;
let realRemove: Storage["removeItem"] | null = null;
let realGet: Storage["getItem"] | null = null;

export function installPendingTracking() {
  const proto = Storage.prototype;
  realSet = proto.setItem;
  realRemove = proto.removeItem;
  realGet = proto.getItem;
  const set = realSet, remove = realRemove, get = realGet;
  proto.setItem = function (this: Storage, key: string, value: string) {
    if (this === localStorage && !IGNORE.test(key)) {
      staged.set(key, String(value));
      emit();
      return;
    }
    set.call(this, key, value);
  };
  proto.removeItem = function (this: Storage, key: string) {
    if (this === localStorage && !IGNORE.test(key)) {
      staged.set(key, null);
      emit();
      return;
    }
    remove.call(this, key);
  };
  proto.getItem = function (this: Storage, key: string) {
    if (this === localStorage && staged.has(key)) return staged.get(key) ?? null;
    return get.call(this, key);
  };
  // Si la app cambia un ajuste por su cuenta (el asistente de bienvenida, la barra, el panel…), lo suyo es
  // lo más reciente: se suelta lo que hubiera aquí sin aplicar para esa clave. En captura, para que quien
  // escuche el mismo aviso ya lea el valor nuevo.
  window.addEventListener(
    "storage",
    (e) => {
      if (e.key === null) staged.clear();
      else if (!staged.delete(e.key)) return;
      emit();
    },
    true,
  );
}

/** ¿Este ajuste quedó distinto a lo que ya está guardado de verdad? */
const differs = (k: string) => staged.has(k) && (staged.get(k) ?? null) !== (realGet ? realGet.call(localStorage, k) : localStorage.getItem(k));

export function isDirty(): boolean {
  for (const k of staged.keys()) if (differs(k)) return true;
  for (const op of ops.values()) if (op.pending()) return true;
  return false;
}

export function pendingCount(): number {
  let n = 0;
  for (const k of staged.keys()) if (differs(k)) n++;
  for (const op of ops.values()) if (op.pending()) n++;
  return n;
}

/** Descarta los ajustes sin aplicar. */
export function revertPending() {
  staged.clear();
  emit();
}

/**
 * Un efecto que no es solo un valor guardado (avisarle al motor de audio, a la bandeja…):
 * se anota y corre al aplicar, solo si alguno de esos ajustes cambió.
 */
export function deferEffect(id: string, keys: string[], run: () => void | Promise<void>) {
  registerPendingOp({ id: `fx:${id}`, pending: () => keys.some(differs), run: async () => void (await run()) });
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
  // Recién ahora los ajustes llegan a `localStorage` (y con eso a la ventana principal).
  const write = realSet ?? Storage.prototype.setItem;
  const del = realRemove ?? Storage.prototype.removeItem;
  for (const [k, v] of staged) {
    if (v === null) del.call(localStorage, k);
    else write.call(localStorage, k, v);
  }
  staged.clear();
  emit();
  return { ok: true };
}
