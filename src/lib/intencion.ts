// Etapa 3: del texto transcrito a la intencion estructurada (accion + parametros).
// Todavia NO se ejecuta nada: solo entendemos. Basura entra, basura sale: si Whisper se equivoca, esto tambien.
// Proveedor por defecto: Gemini (capa gratuita, funciona en Vercel). Con LLM=claude se usa Claude (API de Anthropic,
// "tool use"): el modelo elige UNA de las 4 acciones y rellena sus parametros (sin parametros de muestreo: los modelos recientes ya no los admiten todos). Los tres
// proveedores usan EL MISMO esquema de acciones y el mismo prompt (LLM=ollama: local, sin red). El resto del agente (validacion, confirmacion, frenos) no sabe ni le importa que modelo hay detras:
// ademas, NADA de lo que diga el modelo llega al calendario sin pasar por validar.ts y guardarrailes.ts.
import { ACCIONES, comoTools, comoToolsClaude, esDestructiva } from "./acciones.ts";

const OLLAMA = process.env.OLLAMA_URL || "http://localhost:11434";
const PROVEEDOR = process.env.LLM || "gemini";
const MODELO =
  PROVEEDOR === "claude" ? process.env.ANTHROPIC_MODELO || "claude-haiku-5-5"
  : PROVEEDOR === "gemini" ? process.env.GEMINI_MODELO || "gemini-3.8-flash"
  : process.env.OLLAMA_MODELO || "llama3.1";
// Prueba real (tienda): con 3.8 y 3.5 saturados a la vez solo contestaba 3.5-flash-lite. Se prueban en orden.
const RESPALDOS = (process.env.GEMINI_RESPALDO || "gemini-3.5-flash,gemini-3.5-flash-lite").split(",").map((m) => m.trim()).filter(Boolean);
const RESPALDO_CLAUDE = process.env.ANTHROPIC_RESPALDO || "claude-sonnet-5-5";
const ZONA = "Europe/Madrid";

// Cuanto se espera a cada modelo. Hallazgo de la primera prueba real: con Gemini saturado, el principal daba 503 y el
// de respaldo tardo 50 s en contestar "hola"; con 20 s para todos se cortaba siempre. El respaldo espera mas (es la
// ultima oportunidad) y Ollama mas aun (la primera frase carga el modelo en memoria). Con dos respaldos de Gemini,
// 30 s cada uno: en el peor caso ~80 s y no ~140 s.
export const ESPERA = { principal: 20_000, respaldo: 30_000, local: 90_000 };

// Todos los modelos de Gemini saturados o mudos: el usuario oye lo mismo que con un corte por tiempo
export class ErrorSaturado extends Error {
  constructor() {
    super("Gemini: todos los modelos saturados");
    this.name = "ErrorSaturado";
  }
}

// Lo que ve y oye el usuario cuando el LLM falla: en espanol y diciendo que hacer, nunca "TimeoutError" en ingles.
export function errorLegible(e: unknown, proveedor = PROVEEDOR): string {
  const nombre = (e as Error)?.name;
  const m = (e as Error)?.message ?? String(e);
  if (nombre === "TimeoutError" || nombre === "AbortError" || nombre === "ErrorSaturado") {
    if (proveedor === "ollama") return "El modelo local tarda demasiado. ¿Está Ollama abierto y el modelo descargado?";
    return `${proveedor === "claude" ? "Claude" : "Gemini"} está saturado y no ha contestado a tiempo. Prueba otra vez en un momento.`;
  }
  if (proveedor === "ollama" && /ollama|fetch failed|ECONNREFUSED/i.test(m)) return "El modelo no responde. ¿Está Ollama abierto?";
  return `No he podido hacerlo: ${m}`;
}

export type Intencion = {
  accion: string | null;                  // crear_evento, listar_eventos... o null si no es del calendario
  parametros: Record<string, unknown>;
  destructiva: boolean;
  nota?: string;                           // lo que dijo el modelo si no eligio ninguna herramienta
  segundos: number;
  modelo: string;
};

// El LLM no tiene reloj: le decimos hoy, el dia de la semana y la hora, o "manana" y "el jueves" no significan nada
export function contextoFecha(ahora = new Date()): string {
  const dia = ahora.toLocaleDateString("sv-SE", { timeZone: ZONA });
  const semana = ahora.toLocaleDateString("es-ES", { timeZone: ZONA, weekday: "long" });
  const hora = ahora.toLocaleTimeString("es-ES", { timeZone: ZONA, hour: "2-digit", minute: "2-digit" });
  return `Hoy es ${semana} ${dia} y son las ${hora} (zona ${ZONA}).`;
}

const SISTEMA = (fecha: string, contexto?: string) =>
  `Eres el asistente de voz de un calendario. ${fecha}${contexto ? `
CONVERSACION EN CURSO: ${contexto}` : ""}
Te llega lo que el usuario ha dicho, ya transcrito. Elige UNA de las herramientas y rellena sus parametros.
Resuelve las fechas relativas (manana, el jueves) a AAAA-MM-DD y las horas a HH:MM de 24 horas.
Si el usuario habla de otra cosa ademas del calendario, ignora esa parte.
Si lo que pide no es del calendario, no uses ninguna herramienta y responde solo: FUERA_DE_ALCANCE.`;

// contexto (S3): lo que se esta construyendo o el ultimo evento creado, para que "mejor a las once" tenga sentido
export async function interpretar(texto: string, contexto?: string): Promise<Intencion> {
  return PROVEEDOR === "claude" ? conClaude(texto, contexto) : PROVEEDOR === "gemini" ? conGemini(texto, contexto) : conOllama(texto, contexto);
}

type BloqueClaude = { type: string; text?: string; name?: string; input?: Record<string, unknown> };

// Lo que devuelve la API de mensajes de Anthropic -> nuestra Intencion. Funcion pura (se prueba sin red):
// si Claude llama a una herramienta, esa es la accion; si solo contesta con texto, no es del calendario.
export function intencionDeClaude(datos: { content?: BloqueClaude[]; stop_reason?: string }, segundos: number, modelo: string): Intencion {
  const bloques = datos.content ?? [];
  const llamada = bloques.find((b) => b.type === "tool_use" && b.name);
  if (!llamada) {
    const nota = bloques.map((b) => b.text ?? "").join("").trim() || `(vacia, stop_reason ${datos.stop_reason})`;
    return { accion: null, parametros: {}, destructiva: false, nota, segundos, modelo };
  }
  return { accion: llamada.name!, parametros: llamada.input ?? {}, destructiva: esDestructiva(llamada.name!), segundos, modelo };
}

// Claude: la API de mensajes con "tool use". La clave va en una cabecera (nunca en la URL: acabaria en los logs).
// 529 (sobrecarga) o 503: un reintento y, si sigue, el modelo de respaldo. El 429 (limite de ritmo) NO se
// reintenta. max_tokens corto: solo hay que elegir una herramienta.
async function conClaude(texto: string, contexto?: string): Promise<Intencion> {
  const clave = process.env.ANTHROPIC_API_KEY;
  if (!clave) throw new Error("Falta ANTHROPIC_API_KEY");
  const t0 = Date.now();
  const pedir = (modelo: string) => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": clave, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: modelo,
      max_tokens: 512,
      system: SISTEMA(contextoFecha(), contexto),
      tools: comoToolsClaude(),
      tool_choice: { type: "auto" },
      messages: [{ role: "user", content: texto }],
    }),
    signal: AbortSignal.timeout(modelo === MODELO ? ESPERA.principal : ESPERA.respaldo),
  });
  let modelo = MODELO;
  let r = await pedir(modelo);
  if (r.status === 529 || r.status === 503) { await new Promise((ok) => setTimeout(ok, 1500)); r = await pedir(modelo); }
  if ((r.status === 529 || r.status === 503) && RESPALDO_CLAUDE !== modelo) { modelo = RESPALDO_CLAUDE; r = await pedir(modelo); }
  const datos = await r.json();
  if (!r.ok) {
    const motivo = r.status === 401 ? "la ANTHROPIC_API_KEY no es valida"
      : r.status === 429 ? "limite de peticiones alcanzado, espera un minuto"
      : `respondio ${r.status}: ${datos.error?.message ?? ""}`;
    throw new Error(`Claude: ${motivo}`);
  }
  return intencionDeClaude(datos, Math.round((Date.now() - t0) / 100) / 10, modelo);
}

async function conOllama(texto: string, contexto?: string): Promise<Intencion> {
  const t0 = Date.now();
  const r = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    body: JSON.stringify({
      model: MODELO,
      stream: false,
      keep_alive: process.env.OLLAMA_KEEP_ALIVE || "5m", // caliente entre frases; al acabar: ollama stop
      options: { temperature: 0, num_predict: 200 },
      tools: comoTools(),
      messages: [
        { role: "system", content: SISTEMA(contextoFecha(), contexto) },
        { role: "user", content: texto },
      ],
    }),
    signal: AbortSignal.timeout(ESPERA.local),
  });
  if (!r.ok) throw new Error(`Ollama respondio ${r.status}`);
  const datos = await r.json();
  const llamada = datos.message?.tool_calls?.[0]?.function;
  const segundos = Math.round((Date.now() - t0) / 100) / 10;
  if (!llamada) {
    return { accion: null, parametros: {}, destructiva: false, nota: (datos.message?.content ?? "").trim(), segundos, modelo: MODELO };
  }
  return { accion: llamada.name, parametros: llamada.arguments ?? {}, destructiva: esDestructiva(llamada.name), segundos, modelo: MODELO };
}

// Gemini: la API REST de generateContent con function calling. La clave va en una cabecera, nunca en la URL
// (las URLs acaban en los logs). Las mismas 4 acciones, traducidas a "functionDeclarations".
async function conGemini(texto: string, contexto?: string): Promise<Intencion> {
  const clave = process.env.GEMINI_API_KEY;
  if (!clave) throw new Error("Falta GEMINI_API_KEY");
  const t0 = Date.now();
  const pedir = (modelo: string) => fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": clave },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SISTEMA(contextoFecha(), contexto) }] },
      contents: [{ role: "user", parts: [{ text: texto }] }],
      tools: [{ functionDeclarations: ACCIONES.map((a) => ({ name: a.nombre, description: a.descripcion, parameters: a.parametros })) }],
      // Hallazgo S4: gemini-3.8-flash "piensa" aunque se le pida que no (thinkingBudget: 0 lo ignora) y los tokens
      // de pensamiento cuentan dentro de maxOutputTokens. Con 200 se quedaba sin sitio y devolvia una respuesta vacia.
      generationConfig: { temperature: 0, maxOutputTokens: 2048 },
    }),
    signal: AbortSignal.timeout(modelo === MODELO ? ESPERA.principal : ESPERA.respaldo),
  });
  // Hallazgo S4: en la capa gratuita, un 503 "high demand" de vez en cuando. Un reintento y, si sigue, el modelo de
  // respaldo (tambien gratuito). El 429 (limite por minuto) NO se reintenta: seria gastar mas cupo.
  // Prueba real: el principal tambien puede quedarse mudo (sin 503): un corte por tiempo pasa al siguiente modelo.
  const intentar = async (m: string) => {
    try {
      return await pedir(m);
    } catch (e) {
      if ((e as Error)?.name === "TimeoutError") return null;
      throw e;
    }
  };
  let modelo = MODELO;
  let r = await intentar(modelo);
  if (r?.status === 503) { await new Promise((ok) => setTimeout(ok, 1500)); r = await intentar(modelo); }
  for (const m of RESPALDOS) {
    if (r && r.status !== 503) break;
    modelo = m;
    r = await intentar(m);
  }
  if (!r || r.status === 503) throw new ErrorSaturado();
  const datos = await r.json();
  if (!r.ok) throw new Error(r.status === 429 ? "Gemini: limite de la capa gratuita alcanzado, espera un minuto" : `Gemini respondio ${r.status}: ${datos.error?.message ?? ""}`);
  const partes: { text?: string; functionCall?: { name: string; args?: Record<string, unknown> } }[] = datos.candidates?.[0]?.content?.parts ?? [];
  const llamada = partes.find((p) => p.functionCall)?.functionCall;
  const segundos = Math.round((Date.now() - t0) / 100) / 10;
  if (!llamada) {
    const fin = datos.candidates?.[0]?.finishReason;
    const nota = partes.map((p) => p.text ?? "").join("").trim() || `(vacia, finishReason ${fin})`;
    return { accion: null, parametros: {}, destructiva: false, nota, segundos, modelo };
  }
  return { accion: llamada.name, parametros: llamada.args ?? {}, destructiva: esDestructiva(llamada.name), segundos, modelo };
}
