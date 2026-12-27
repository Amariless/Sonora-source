// node --test scripts/tests/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { inPool, nextVisualizer } from "../../src/lib/visualizer-pool.ts";

const names = ["a", "b", "c", "d"];
const filter = (over = {}) => ({ hidden: new Set(), liked: new Set(), favFilter: "off", ...over });

test("la lista negra no sale nunca, ni al azar", () => {
  const f = filter({ hidden: new Set(["b"]) });
  assert.equal(nextVisualizer(names, f, "a", 1), "c");
  assert.equal(nextVisualizer(names, f, "c", -1), "a");
  for (const r of [0, 0.5, 0.999]) assert.notEqual(nextVisualizer(names, f, "a", 1, true, () => r), "b");
});

test("al ocultar el que se ve, sigue su vecino y no el primero de la lista", () => {
  const f = filter({ hidden: new Set(["b"]) });
  assert.equal(nextVisualizer(names, f, "b", 1), "c");
  assert.equal(nextVisualizer(names, f, "b", -1), "a");
});

test("solo favoritos, solo sin marcar y el filtro de reacción", () => {
  const liked = new Set(["b", "d"]);
  assert.equal(nextVisualizer(names, filter({ liked, favFilter: "favOnly" }), "b", 1), "d");
  assert.equal(nextVisualizer(names, filter({ liked, favFilter: "neutralOnly" }), "a", 1), "c");
  assert.equal(nextVisualizer(names, filter({ passes: (n) => n === "d" }), "a", 1), "d");
  // Sin ningún favorito marcado, «solo favoritos» no deja el visualizador sin nada.
  assert.ok(inPool("a", filter({ favFilter: "favOnly" })));
});

test("si nada cumple el filtro no hay siguiente", () => {
  assert.equal(nextVisualizer(names, filter({ hidden: new Set(names) }), "a", 1), undefined);
});
