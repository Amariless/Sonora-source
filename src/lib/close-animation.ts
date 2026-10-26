import { speedFactor } from "./motion";

/**
 * Cierre rápido de la ventana: en Linux (ventana transparente) la interfaz se
 * recoge hasta el tamaño del panel de carga y se desvanece, al revés de como
 * entró; en el resto, un fundido corto. Devuelve cómo dejar todo como estaba
 * (la ventana puede quedar solo escondida en la bandeja).
 */
export async function playCloseAnimation(): Promise<() => void> {
  const shell = document.querySelector<HTMLElement>(".app-shell");
  const k = speedFactor();
  if (!shell || k === 0) return () => {};
  const html = document.documentElement;
  const transparent = html.classList.contains("boot-transparent");
  let anim: Animation;
  if (transparent) {
    html.classList.add("closing");
    const px = Math.max(0, (window.innerWidth - 520) / 2);
    const py = Math.max(0, (window.innerHeight - 300) / 2);
    anim = shell.animate(
      [
        { clipPath: "inset(0px 0px 0px 0px round 0px)", transform: "scale(1)", opacity: 1 },
        { clipPath: `inset(${py}px ${px}px ${py}px ${px}px round 14px)`, transform: "scale(0.92)", opacity: 0 },
      ],
      { duration: 230 * k, easing: "cubic-bezier(0.5, 0, 0.8, 0.4)", fill: "forwards" }
    );
  } else {
    anim = shell.animate(
      [
        { opacity: 1, transform: "scale(1)" },
        { opacity: 0, transform: "scale(0.97)" },
      ],
      { duration: 150 * k, easing: "ease-in", fill: "forwards" }
    );
  }
  await anim.finished.catch(() => {});
  return () => {
    anim.cancel();
    html.classList.remove("closing");
  };
}
