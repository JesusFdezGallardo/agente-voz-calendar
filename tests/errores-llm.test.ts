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

test("el respaldo espera mas que el principal (Gemini saturado tardo 50 s en contestar)", () => {
  assert.ok(ESPERA.respaldo > ESPERA.principal);
  assert.ok(ESPERA.respaldo >= 55_000);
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
    assert.equal(modelos.length, 3, "principal, reintento y respaldo");
    assert.notEqual(modelos[2], modelos[0]);
  } finally { globalThis.fetch = original; }
});
