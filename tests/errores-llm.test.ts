// Hallazgo de la primera prueba real: con Gemini saturado (503 en el principal, 50 s en el de respaldo) el corte por
// tiempo llegaba a la pantalla como "The operation was aborted due to timeout". Ahora: mensaje en espanol que se
// entiende, y el modelo de respaldo espera mas que el principal.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.GEMINI_API_KEY = "clave-de-prueba";
process.env.LLM = "gemini";
const { interpretar, errorLegible, ESPERA } = await import("../src/lib/intencion.ts");

const corte = () => new DOMException("The operation was aborted due to timeout", "TimeoutError");

test("un corte por tiempo se traduce a un mensaje en espanol, segun el proveedor", () => {
  assert.equal(errorLegible(corte(), "gemini"), "Gemini está saturado y no ha contestado a tiempo. Prueba otra vez en un momento.");
  assert.equal(errorLegible(corte(), "claude"), "Claude está saturado y no ha contestado a tiempo. Prueba otra vez en un momento.");
  assert.equal(errorLegible(corte(), "ollama"), "El modelo local tarda demasiado. ¿Está Ollama abierto y el modelo descargado?");
});

test("Ollama cerrado: se dice que se abra", () => {
  assert.equal(errorLegible(new TypeError("fetch failed"), "ollama"), "El modelo no responde. ¿Está Ollama abierto?");
});

test("cualquier otro error conserva su motivo", () => {
  assert.equal(errorLegible(new Error("Gemini: limite de la capa gratuita alcanzado, espera un minuto"), "gemini"),
    "No he podido hacerlo: Gemini: limite de la capa gratuita alcanzado, espera un minuto");
});

test("el respaldo espera mas que el principal, pero con dos respaldos no mas de 30 s cada uno", () => {
  assert.ok(ESPERA.respaldo > ESPERA.principal);
  assert.ok(ESPERA.respaldo <= 30_000, "peor caso ~80 s, no ~140 s");
  assert.ok(ESPERA.local >= ESPERA.respaldo, "Ollama carga el modelo en la primera frase");
});

test("503 en el principal y corte en el respaldo: error legible, no TimeoutError en ingles", async () => {
  const original = globalThis.fetch;
  const modelos: string[] = [];
  globalThis.fetch = (async (url: string) => {
    modelos.push(String(url).split("/models/")[1].split(":")[0]);
    if (modelos.length <= 2) return new Response(JSON.stringify({ error: { message: "high demand" } }), { status: 503 });
    throw corte();
  }) as typeof fetch;
  try {
    await assert.rejects(interpretar("que tengo hoy"), (e: Error) => errorLegible(e, "gemini").startsWith("Gemini está saturado"));
    assert.equal(modelos.length, 4, "principal, reintento y los dos respaldos");
    assert.equal(new Set(modelos.slice(1)).size, 3);
  } finally { globalThis.fetch = original; }
});

// Simula Gemini: cada llamada consume una respuesta (la ultima se repite). "corte" = el modelo no contesta.
function simularGemini(respuestas: (number | "corte" | "ok")[]) {
  const original = globalThis.fetch;
  const modelos: string[] = [];
  globalThis.fetch = (async (url: string) => {
    modelos.push(String(url).split("/models/")[1].split(":")[0]);
    const r = respuestas[Math.min(modelos.length - 1, respuestas.length - 1)];
    if (r === "corte") throw corte();
    if (r === "ok") return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ functionCall: { name: "listar_eventos", args: { desde: "2030-01-01", hasta: "2030-01-01" } } }] } }] }), { status: 200 });
    return new Response(JSON.stringify({ error: { message: "high demand" } }), { status: r });
  }) as typeof fetch;
  return { modelos, restaurar: () => { globalThis.fetch = original; } };
}

test("el principal no contesta a tiempo (prueba real: gemini-3.8-flash mudo): pasa al respaldo", async () => {
  const g = simularGemini(["corte", "ok"]);
  try {
    assert.equal((await interpretar("que tengo hoy")).accion, "listar_eventos");
    assert.equal(g.modelos.length, 2);
    assert.notEqual(g.modelos[1], g.modelos[0]);
  } finally { g.restaurar(); }
});

test("principal y primer respaldo saturados (prueba real): contesta gemini-3.5-flash-lite", async () => {
  const g = simularGemini([503, 503, 503, "ok"]);
  try {
    const i = await interpretar("que tengo hoy");
    assert.equal(i.accion, "listar_eventos");
    assert.equal(i.modelo, "gemini-3.5-flash-lite");
  } finally { g.restaurar(); }
});

test("todos saturados: mensaje de saturado, no 'respondio 503'", async () => {
  const g = simularGemini([503]);
  try {
    const e = await interpretar("que tengo hoy").catch((x) => x);
    assert.equal(errorLegible(e, "gemini"), "Gemini está saturado y no ha contestado a tiempo. Prueba otra vez en un momento.");
  } finally { g.restaurar(); }
});
