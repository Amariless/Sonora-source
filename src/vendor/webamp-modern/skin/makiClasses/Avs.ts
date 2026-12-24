import Vis from "./Vis";

/** El AVS/Milkdrop de la skin: aquí usa el visualizador sencillo (espectro u osciloscopio), sin butterchurn. */
export default class Avs extends Vis {
  static GUID = "OFFICIALLY-NO-GUID";

  init() {
    super.init();
    this._uiRoot._avss.push(this);
  }
}
