import { getUiScale } from "./ui-scale-config";

/** La escala configurada de la interfaz (1 = 100 %). Sirve para límites que se piensan en px de PANTALLA
 *  (p. ej. el ancho del panel derecho): en px de la interfaz se dividen por esto. */
export const uiZoom = (): number => getUiScale() / 100;
