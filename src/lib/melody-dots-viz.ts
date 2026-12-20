// Punto (pedido del usuario): "en vez de una animación haz más bien que
// las bolas funcionen como un mini visualizador también" — los puntos que
// marcan un tramo instrumental (sincronizador de letra, modo cine, panel
// lateral) dejan de mover una animación CSS enlatada y en cambio reflejan
// el audio real que está sonando en ese instante, con la misma fuente de
// datos que ya usa el mini-visualizador reactivo de la barra de progreso
// (`api.getVisualizerSamples()`, ver player-bar.ts) — así cada punto salta
// de verdad con la música en vez de trazar siempre la misma onda de seno.
//
// Un solo driver compartido para las 3 pantallas donde aparecen estos
// puntos, en vez de triplicar el mismo polling + suavizado ataque/
// decaimiento en cada componente. El nivel de cada punto (0..1, ya
// suavizado) se escribe como la variable CSS `--dot-level` — el resto
// (tamaño, brillo, qué tan alto "salta") lo resuelve el CSS de cada
// pantalla con `calc()`, sin que este archivo sepa nada de esos detalles
// visuales puntuales.
import { api } from "./invoke";

export interface MelodyDotsHandle {
  stop: () => void;
}

/// Un "grupo" es un tramo de instrumental (una fila `--gap`) con sus
/// puntos — `active` indica si ESE tramo es el que está sonando ahora
/// mismo (y la canción está reproduciéndose, no en pausa).
export interface MelodyDotsGroup {
  dots: ArrayLike<HTMLElement>;
  active: boolean;
}

const IDLE_CHECK_MS = 250; // cada cuánto se mira si empezó un tramo instrumental cuando todo está quieto
const FETCH_INTERVAL_MS = 33; // mismo ritmo que el mini-visualizador reactivo (~30/s)

// Bug real (reporte del usuario): antes el selector que le pasaba cada
// pantalla solo devolvía los puntos del tramo ACTIVO — el resto de los
// tramos ni existían para este driver, así que sus puntos se quedaban
// tal cual estaban puestos por CSS (nada animado, y en cinema/panel
// lateral encima tapados con opacity:0 hasta ser el activo). Resultado:
// "pum" — de un cuadro al otro el tramo que se activa aparece con sus
// puntos ya animados de golpe, y el que deja de estar activo desaparece
// (o se congela) en vez de perder potencia despacio.
//
// Ahora `getGroups` devuelve TODOS los tramos que existen en el DOM en
// este momento, cada uno con si es el activo o no — y este driver:
// - anima el tramo activo con el audio real (igual que antes).
// - a los demás (incluido el que ACABA de dejar de ser el activo) los
//   hace perder potencia rápido hacia 0 en vez de dejarlos congelados.
// El nivel de cada punto se guarda en un WeakMap atado al elemento DOM
// mismo (no a su posición en un array) — así un tramo que nunca fue
// activo todavía arranca en 0 de verdad (se prende de manera natural en
// vez de heredar el nivel de otro tramo), y si la lista de letra se
// reconstruye entera (cambio de canción), los niveles viejos se
// descartan solos con los elementos que ya no existen.
export function driveMelodyDots(
  getGroups: () => MelodyDotsGroup[],
  opts: { sensitivity?: number; decaySpeed?: number; powerDownSpeed?: number } = {}
): MelodyDotsHandle {
  const sensitivity = opts.sensitivity ?? 2.6;
  const decaySpeed = opts.decaySpeed ?? 0.22;
  // Más rápido que el decaimiento normal a propósito: "que pierdan
  // potencia rápidamente hasta dejarlos desactivados" (pedido del
  // usuario), a diferencia del decaimiento suave que ya existía para
  // cuando el audio real baja de volumen dentro del mismo tramo activo.
  // Ojo: 0.35 (el valor original de esta ronda) resultó "demasiado
  // rápido" en la práctica (~90ms hasta quedar casi en reposo, un corte
  // más que un apagado) — 0.12 tarda su triple (~300ms), todavía bastante
  // más rápido que el decaimiento ambiente pero ya se percibe como un
  // apagado gradual en vez de un salto.
  const powerDownSpeed = opts.powerDownSpeed ?? 0.12;
  // Bug real (reporte del usuario): "todavía se siente el salto al
  // entrar" — el ataque fijo de 0.65 (pensado para que el punto YA activo
  // reaccione rápido a un golpe de batería, criterio "VU-metro") también
  // se aplicaba en el primerísimo cuadro en el que un tramo se vuelve
  // activo — si el audio ya venía fuerte en ese instante, el punto
  // saltaba a (casi) su nivel máximo en 2-3 cuadros (~40ms), un "pop" en
  // vez de una entrada natural. Acá se guarda desde CUÁNDO está activo
  // cada punto y, durante los primeros `RAMP_MS`, se interpola el ataque
  // entre el decaimiento suave (recién activado, entra despacio) y el
  // ataque rápido normal (ya establecido, vuelve a reaccionar al toque) —
  // después de la rampa, el "VU-metro" de siempre sigue intacto.
  const RAMP_MS = 280;
  const levels = new WeakMap<HTMLElement, number>();
  const activatedAt = new WeakMap<HTMLElement, number>();
  let prevActiveDots = new Set<HTMLElement>();
  let stopped = false;
  let raf: number | undefined;
  let idleTimer: number | undefined;
  let lastFetch = 0;
  const MIN_REF = 0.12; // por debajo de esto es silencio: no se amplifica el ruido
  const REF_DECAY_MS = 4000;
  const CURVE = 1.7;
  let refPeak = 0.3;
  let lastRefAt = 0;

  function levelOf(el: HTMLElement): number {
    return levels.get(el) ?? 0;
  }

  function frame(now: number) {
    if (stopped) return;
    const groups = getGroups();
    const activeGroup = groups.find((g) => g.active && g.dots.length > 0);

    const currentActiveDots = new Set<HTMLElement>();
    if (activeGroup) {
      for (let i = 0; i < activeGroup.dots.length; i++) {
        const el = activeGroup.dots[i] as HTMLElement;
        currentActiveDots.add(el);
        if (!prevActiveDots.has(el)) activatedAt.set(el, now);
      }
    }
    prevActiveDots = currentActiveDots;

    if (activeGroup && now - lastFetch >= FETCH_INTERVAL_MS) {
      lastFetch = now;
      const dots = activeGroup.dots;
      const count = dots.length;
      api
        .getVisualizerSamples()
        .then((samples) => {
          if (stopped || samples.length === 0) return;
          const perDot = Math.max(1, Math.floor(samples.length / count));
          const peaks: number[] = [];
          let framePeak = 0;
          for (let i = 0; i < count; i++) {
            let peak = 0;
            const start = i * perDot;
            for (let j = start; j < start + perDot && j < samples.length; j++) {
              peak = Math.max(peak, Math.abs(samples[j]));
            }
            peaks.push(peak);
            framePeak = Math.max(framePeak, peak);
          }
          // Ganancia automática: antes el nivel era `pico × sensibilidad` fijo, así que una canción fuerte dejaba
          // los puntos casi siempre al tope y una suave casi siempre al mínimo. Ahora el nivel es relativo a lo más
          // fuerte de los últimos segundos (la referencia sube de golpe con un pico y baja despacio) y se curva un
          // poco para que quede espacio entre lo suave y lo fuerte.
          refPeak = Math.max(framePeak, MIN_REF, refPeak * Math.exp(-(now - lastRefAt) / REF_DECAY_MS));
          lastRefAt = now;
          for (let i = 0; i < count; i++) {
            const el = dots[i] as HTMLElement;
            const peak = peaks[i]!;
            const target = Math.min(1, Math.pow(peak / refPeak, CURVE) * (sensitivity / 2.6));
            const prev = levelOf(el);
            const since = activatedAt.get(el) ?? 0;
            const rampT = Math.min(1, (now - since) / RAMP_MS);
            const attackSpeed = decaySpeed + (0.65 - decaySpeed) * rampT;
            // Ataque rápido (ya rampeado) o decaimiento configurable —
            // mismo criterio "VU-metro" que la barra de progreso
            // reactiva: sube de un salto (una vez asentado), baja
            // despacio.
            levels.set(el, prev + (target - prev) * (target > prev ? attackSpeed : decaySpeed));
          }
        })
        .catch(() => {
          /* sin reproducción activa todavía */
        });
    }

    let busy = !!activeGroup;
    for (const group of groups) {
      const dots = group.dots;
      const isActive = group === activeGroup;
      for (let i = 0; i < dots.length; i++) {
        const el = dots[i] as HTMLElement;
        if (isActive) {
          el.style.setProperty("--dot-level", String(levelOf(el)));
          continue;
        }
        const prev = levelOf(el);
        if (prev <= 0.002) continue; // ya en reposo, no hay nada que tocar
        busy = true;
        const next = prev * (1 - powerDownSpeed);
        const clamped = next < 0.002 ? 0 : next;
        levels.set(el, clamped);
        el.style.setProperty("--dot-level", String(clamped));
      }
    }

    // Sin tramo activo y con todo en reposo no hay nada que animar: se revisa
    // unas pocas veces por segundo en vez de despertar la pantalla a 60 Hz.
    if (busy) raf = requestAnimationFrame(frame);
    // Sin `requestAnimationFrame`: despertar el dibujo solo para mirar si hay algo mantenía la ventana ocupada.
    else idleTimer = window.setTimeout(() => frame(performance.now()), IDLE_CHECK_MS);
  }

  raf = requestAnimationFrame(frame);
  return {
    stop() {
      stopped = true;
      if (raf !== undefined) cancelAnimationFrame(raf);
      if (idleTimer !== undefined) clearTimeout(idleTimer);
    },
  };
}
