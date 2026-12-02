// La intencion con Claude, sin red: se sustituye fetch y se comprueba la peticion a la API de Anthropic
// y como se traduce su respuesta (tool_use) a nuestra Intencion.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.ANTHROPIC_API_KEY = "clave-de-prueba";
process.env.LLM = "claude";
const { interpretar, intencionDeClaude } = await import("../src/lib/intencion.ts");

type Llamada = { url: string; cabeceras: Record<string, string>; cuerpo: any };
function simularFetch(respuestas: { status: number; json: unknown }[]) {
  const llamadas: Llamada[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    llamadas.push({ url, cabeceras: init.headers as Record<string, string>, cuerpo: JSON.parse(init.body as string) });
    const r = respuestas[Math.min(llamadas.length - 1, respuestas.length - 1)];
    return new Response(JSON.stringify(r.json), { status: r.status });
  }) as typeof fetch;
  return { llamadas, restaurar: () => { globalThis.fetch = original; } };
}

test("tool_use de Claude -> accion estructurada", () => {
  const i = intencionDeClaude(
    { content: [{ type: "text", text: "Lo creo." }, { type: "tool_use", name: "crear_evento", input: { titulo: "Dentista", fecha: "2030-01-10", hora: "10:00" } }] },
    1.2, "claude-haiku-5-5",
  );
  assert.equal(i.accion, "crear_evento");
  assert.deepEqual(i.parametros, { titulo: "Dentista", fecha: "2030-01-10", hora: "10:00" });
  assert.equal(i.destructiva, true);
});

test("listar no es destructiva; una tool desconocida se trata como peligrosa", () => {
  assert.equal(intencionDeClaude({ content: [{ type: "tool_use", name: "listar_eventos", input: {} }] }, 0, "m").destructiva, false);
  assert.equal(intencionDeClaude({ content: [{ type: "tool_use", name: "formatear_disco", input: {} }] }, 0, "m").destructiva, true);
});

test("sin tool_use: fuera de alcance, con la nota del modelo", () => {
  const i = intencionDeClaude({ content: [{ type: "text", text: "FUERA_DE_ALCANCE" }] }, 0.5, "m");
  assert.equal(i.accion, null);
  assert.equal(i.nota, "FUERA_DE_ALCANCE");
});

test("la peticion lleva la clave en cabecera, las 4 tools y la fecha de hoy", async () => {
  const f = simularFetch([{ status: 200, json: { content: [{ type: "tool_use", name: "borrar_evento", input: { evento: "el dentista" } }] } }]);
  try {
    const i = await interpretar("borra la cita del dentista");
    assert.equal(i.accion, "borrar_evento");
    const [l] = f.llamadas;
    assert.equal(l.url, "https://api.anthropic.com/v1/messages");
    assert.equal(l.cabeceras["x-api-key"], "clave-de-prueba");
    assert.ok(!l.url.includes("clave-de-prueba"), "la clave no puede ir en la URL");
    assert.equal(l.cabeceras["anthropic-version"], "2023-06-01");
    assert.deepEqual(l.cuerpo.tools.map((t: { name: string }) => t.name).sort(), ["borrar_evento", "crear_evento", "listar_eventos", "mover_evento"]);
    assert.ok(l.cuerpo.tools.every((t: { input_schema?: unknown }) => t.input_schema), "formato de Anthropic: input_schema");
    assert.match(l.cuerpo.system, /Hoy es /);
    assert.deepEqual(l.cuerpo.messages, [{ role: "user", content: "borra la cita del dentista" }]);
  } finally { f.restaurar(); }
});

test("ante una sobrecarga (529) reintenta y luego usa el modelo de respaldo", async () => {
  const f = simularFetch([
    { status: 529, json: { error: { message: "Overloaded" } } },
    { status: 529, json: { error: { message: "Overloaded" } } },
    { status: 200, json: { content: [{ type: "tool_use", name: "listar_eventos", input: { desde: "2030-01-10", hasta: "2030-01-10" } }] } },
  ]);
  try {
    const i = await interpretar("que tengo hoy");
    assert.equal(f.llamadas.length, 3);
    assert.equal(f.llamadas[2].cuerpo.model, "claude-sonnet-5-5");
    assert.equal(i.modelo, "claude-sonnet-5-5");
  } finally { f.restaurar(); }
});

test("una clave invalida da un error claro y no se reintenta", async () => {
  const f = simularFetch([{ status: 401, json: { error: { message: "invalid x-api-key" } } }]);
  try {
    await assert.rejects(() => interpretar("hola"), /ANTHROPIC_API_KEY no es valida/);
    assert.equal(f.llamadas.length, 1);
  } finally { f.restaurar(); }
});
