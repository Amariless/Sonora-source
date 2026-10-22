// Solo una vista de contenido de biblioteca (tabla o, desde el rediseño
// visual, cuadrícula de portadas) está montada a la vez. Antes de montar la
// próxima hay que apagar los listeners/suscripciones de la anterior — sea
// cual sea su tipo. `createTrackTable` y `createCoverGrid` comparten este
// mismo mecanismo (en vez de cada uno manejar su propio singleton, como
// hacía la tabla antes de que existiera un segundo tipo de vista) para que
// pasar de Lista a Cuadrícula (o viceversa) no deje vivo un listener de la
// vista anterior.
let activeCleanup: (() => void) | null = null;

export function swapActiveLibraryView(cleanup: () => void): void {
  activeCleanup?.();
  activeCleanup = cleanup;
}
