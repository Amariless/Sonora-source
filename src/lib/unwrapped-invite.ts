import { api, type UnwrappedYear } from "./invoke";
import { currentLanguage, t, tr } from "./i18n";
import { icon } from "./icons";
import { speedFactor } from "./motion";
import { openUnwrapped } from "../components/unwrapped";

// Aviso que invita a ver el Unwrapped: aparece en los últimos días del año y,
// si la app no se abrió en esos días, la próxima vez que se abra (hasta fines
// de febrero del año siguiente: pasado eso ya no tiene gracia).
//
// Cada año se resuelve una sola vez: "Verlo ahora" lo da por visto, "No mostrar
// más" lo descarta, y "Más tarde" solo lo calla por hoy (vuelve a aparecer otro
// día mientras dure la ventana).
//
// Para probarlo sin esperar a diciembre: `localStorage["sonora:debugNow"] = "2026-12-28"`.

/** Primer día (día del mes, diciembre) desde el que se invita a ver el resumen del año en curso. */
const INVITE_FROM_DAY = 20;
/** Con menos reproducciones que esto no hay mucho que contar. */
const MIN_PLAYS = 15;

const stateKey = (year: number) => `sonora:unwrappedInvite:${year}`;
const SNOOZE_KEY = "sonora:unwrappedSnoozeDay";

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* sin almacenamiento: el aviso puede repetirse, no pasa nada grave */
  }
}

function today(): Date {
  const debug = readStorage("sonora:debugNow");
  const d = debug ? new Date(`${debug}T12:00:00`) : new Date();
  return Number.isNaN(d.getTime()) ? new Date() : d;
}
const dayStamp = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/**
 * Año del que corresponde invitar a ver el resumen en `now`, o `null`.
 * Función pura (recibe todo lo que lee) para poder razonar sobre las fechas.
 */
export function pickInviteYear(
  now: Date,
  years: UnwrappedYear[],
  handled: (year: number) => boolean,
  snoozedToday: boolean
): number | null {
  if (snoozedToday) return null;
  for (const y of [now.getFullYear(), now.getFullYear() - 1]) {
    const from = new Date(y, 11, INVITE_FROM_DAY); // 20 de diciembre de y
    const until = new Date(y + 1, 2, 1); // 1 de marzo de y+1 (excluido)
    if (now < from || now >= until) continue;
    if (handled(y)) continue;
    if ((years.find((r) => r.year === y)?.plays ?? 0) < MIN_PLAYS) continue;
    return y;
  }
  return null;
}

/** Mira si toca invitar y, si es así, muestra el aviso. No hace nada si hay otra pantalla encima. */
export async function maybeShowUnwrappedInvite() {
  try {
    const now = today();
    const snoozed = readStorage(SNOOZE_KEY) === dayStamp(now);
    // Barato: solo si la fecha cae en la ventana se le pregunta algo a la base de datos.
    const m = now.getMonth();
    if (m !== 11 && m !== 0 && m !== 1) return;
    const years = await api.getUnwrappedYears();
    const year = pickInviteYear(now, years, (y) => readStorage(stateKey(y)) !== null, snoozed);
    if (year === null) return;
    // Con el modo cine, otro aviso o el Unwrapped abiertos, no se interrumpe: se intenta en otro momento.
    if (document.querySelector(".cinema, .uw, .uw-invite, .confirm-overlay")) return;
    const plays = years.find((y) => y.year === year)?.plays ?? 0;
    showInvite(year, plays, now);
  } catch (e) {
    console.error("Sonora: no se pudo revisar el aviso de Unwrapped:", e);
  }
}

function showInvite(year: number, plays: number, now: Date) {
  const card = document.createElement("div");
  card.className = "uw-invite";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", t("invite.title", { year }));
  card.innerHTML = `
    <div class="uw-invite__glow" aria-hidden="true"></div>
    <div class="uw-invite__icon">${icon("sparkles", 20)}</div>
    <div class="uw-invite__text">
      <b>${t("invite.ready", { year })}</b>
      <span>${t("invite.plays", { n: plays.toLocaleString(currentLanguage() === "es" ? "es-AR" : currentLanguage()) })}</span>
    </div>
    <div class="uw-invite__actions">
      <button class="uw-invite__primary" data-open>Verlo ahora</button>
      <button class="uw-invite__ghost" data-later>${tr("Más tarde")}</button>
    </div>
    <button class="uw-invite__never" data-never>${tr("No mostrar más")}</button>`;
  document.body.appendChild(card);

  const k = speedFactor();
  if (k > 0) {
    card.animate(
      [
        { opacity: 0, transform: "translateY(24px) scale(0.96)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 520 * k, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }
    );
  }
  const dismiss = (after?: () => void) => {
    document.removeEventListener("keydown", onKey, true);
    const finish = () => {
      card.remove();
      after?.();
    };
    if (k === 0) return finish();
    const a = card.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(16px)" }], { duration: 220 * k, easing: "ease-in", fill: "forwards" });
    a.onfinish = finish;
  };
  const later = () => {
    writeStorage(SNOOZE_KEY, dayStamp(now));
    dismiss();
  };
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") later();
  }
  document.addEventListener("keydown", onKey, true);

  card.querySelector("[data-open]")!.addEventListener("click", (e) => {
    writeStorage(stateKey(year), "seen");
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    dismiss();
    void openUnwrapped({ year, origin: { x: r.left + r.width / 2, y: r.top + r.height / 2 } });
  });
  card.querySelector("[data-later]")!.addEventListener("click", later);
  card.querySelector("[data-never]")!.addEventListener("click", () => {
    writeStorage(stateKey(year), "dismissed");
    dismiss();
  });
}
