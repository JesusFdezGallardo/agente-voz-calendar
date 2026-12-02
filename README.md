# Agente de voz para Google Calendar

[![CI](https://github.com/JesusFdezGallardo/agente-voz-calendar/actions/workflows/ci.yml/badge.svg)](https://github.com/JesusFdezGallardo/agente-voz-calendar/actions/workflows/ci.yml)

Le hablas al navegador, un **LLM** (Gemini gratis por defecto, o **Claude**) interpreta lo que quieres y un **servidor MCP** crea, consulta, mueve o borra eventos
en tu Google Calendar. Nada cambia sin que le digas que sí.

> «Crea una reunión con Marta mañana a las diez» → `crear_evento {titulo, fecha, hora}` → ensayo en el MCP →
> «Voy a crear *Reunión con Marta* mañana a las 10:00. ¿Confirmas?» → «Sí» → evento en tu calendario.

## Requisitos y dónde se cumplen

| Requisito | Cómo se cumple | Dónde |
|---|---|---|
| Captura y transcripción de audio desde el navegador | `getUserMedia` + `MediaRecorder`; Whisper corre **en el navegador** (Transformers.js, Web Worker). El audio no sale del equipo: solo viaja el texto | `src/components/BotonHablar.tsx`, `public/whisper-worker.js` |
| Intención → acción estructurada vía LLM (Claude disponible) | Function calling: el modelo elige una de 4 herramientas y rellena sus parámetros. Proveedores: Gemini (por defecto, gratis), **Claude** (`LLM=claude`, API de Anthropic con *tool use*) y Ollama (local). Reintento y modelo de respaldo | `src/lib/intencion.ts`, `src/lib/acciones.ts` |
| Integración con Google Calendar por MCP | Servidor MCP propio (SDK oficial) con 4 tools; el host de la app habla con él por MCP (stdio en local, en memoria en Vercel) | `src/lib/mcp-servidor.ts`, `src/lib/mcp-cliente.ts`, `src/lib/calendario.ts` |
| Manejo de la ambigüedad | Si falta un dato se pregunta; si hay varios eventos candidatos se ofrecen opciones; si falta la hora de «más tarde» se propone +1 h y se confirma. Nunca se inventa | `src/lib/agente.ts` |
| Guardarraíles y confirmación humana | Crear, mover y borrar pasan por un **ensayo** (`simular: true`) y exigen un «sí» corto y claro (voz o botón). Frenos en código | `src/lib/guardarrailes.ts`, `src/lib/validar.ts` |
| Demo desplegada end-to-end | Next.js en Vercel (HTTPS, necesario para el micrófono) + CI en GitHub Actions | `docs/DESPLIEGUE.md` |

## Arquitectura

```mermaid
flowchart LR
    V["Voz<br/>(navegador)"] --> W["Whisper<br/>(en el navegador)"]
    W --> L["LLM: Gemini / Claude<br/>(tool use: intención)"]
    L --> C["Código<br/>(valida, frenos)"]
    C -->|"¿dudas?"| P["Pregunta<br/>u opciones"]
    C --> E["MCP: ensayo<br/>simular: true"]
    E --> Q["¿Confirmas?"]
    Q -->|"sí"| M["MCP: ejecuta"]
    M --> G[("Google Calendar<br/>solo el calendario de demo")]
    M --> R["Registro JSON"]
```

| Etapa | Qué hace | Tecnología |
|---|---|---|
| 1 · Captura | Botón «Hablar»: pide el micrófono y graba | `getUserMedia` + `MediaRecorder` (webm/opus), requiere HTTPS o localhost |
| 2 · Transcripción | Audio → texto en español | Whisper base en el navegador (en local puedes usar Whisper small en Python: `stt/`) |
| 3 · Intención | Texto → `{accion, parametros}` | Gemini por defecto; `LLM=claude` usa `claude-haiku-5-5` con *tool use* |
| 4 · Acción | Valida, ensaya, pide confirmación y ejecuta | Servidor MCP → Google Calendar API |
| 5 · Respuesta | Dice lo que hizo o lo que necesita | Texto + `SpeechSynthesis` |

## Lo que lo hace seguro

Un agente que actúa sobre tu vida real necesita un freno humano. Ninguna de estas reglas depende de que el LLM se porte bien:

- **Confirmación humana obligatoria.** Crear, mover y borrar hacen primero un ensayo en el MCP: se localiza el evento, se validan
  los datos y se avisa de solapes, sin tocar nada. El agente lee el resumen («Voy a borrar… ¿Confirmas?») y solo un **sí corto y
  claro** ejecuta («sí puedes mover…» no es un sí). La confirmación caduca a los 2 minutos y una orden nueva descarta la pendiente
  *avisando de ello*. Listar es solo lectura y va directo.
- **Frenos en código** (`src/lib/guardarrailes.ts`): nada en el pasado, duración de 5 min a 8 h, un año vista como máximo,
  5 cambios cada 10 minutos, nada masivo («borra todo»), y fuera de alcance educado («solo puedo gestionar tu calendario»).
- **Validación de lo que dice el LLM** (`src/lib/validar.ts`): fechas relativas calculadas en código, horas y eventos que el usuario
  no dijo → fuera, tildes recuperadas. Borrar a partir de una descripción nunca se ejecuta directo.
- **Permiso mínimo de Google:** `calendar.app.created`. El agente solo ve y toca el calendario que él mismo creó.
- **Registro:** cada acción, freno o cancelación deja una línea JSON (`logs/acciones.jsonl` en local, logs de Vercel en producción).
- **Secretos fuera del código:** `.env.local` en `.gitignore`, escáner de credenciales en el CI, cookie de conversación firmada (HMAC)
  y clave de acceso (`APP_CLAVE`) delante de toda la app publicada.

## Puesta en marcha (local)

Requisitos: Node 24 (ejecuta TypeScript directamente) y Chrome o Edge.

1. `npm install`
2. Clave del LLM: Gemini gratis en https://aistudio.google.com (por defecto) o, si prefieres Claude, `LLM=claude` y una clave de https://console.anthropic.com. En local también vale Ollama (`LLM=ollama`, gratis).
3. Google Cloud (gratis): proyecto → activar **Google Calendar API** → pantalla de consentimiento (Externo, modo prueba, añade tu
   cuenta como usuario de prueba) → credenciales → ID de cliente OAuth «Aplicación web» con el redirect
   `http://localhost:3000/api/google/callback`.
4. `cp .env.example .env.local` y rellena `GEMINI_API_KEY` (o `ANTHROPIC_API_KEY`), `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET`.
5. `npm run dev`, abre http://localhost:3000 y pulsa **Conectar Google Calendar**: la app guarda el token y crea su propio
   calendario «Agente de voz (demo)».
6. Pulsa **Hablar**. La primera vez Whisper se descarga en el navegador (~150 MB, queda en caché).

Sin micrófono también puedes escribir la frase en la caja de texto: va por el mismo camino salvo la transcripción.

## Desplegar la demo

Guía paso a paso en [`docs/DESPLIEGUE.md`](docs/DESPLIEGUE.md): importar el repositorio en Vercel, pegar las variables de
`.env.local` y añadir `APP_SECRETO` y `APP_CLAVE`. Cada push a `main` despliega solo y el CI comprueba lo mismo en paralelo.

## Comprobaciones

- `npm test`: tests con `node:test` (frenos, confirmación, validación, cookie firmada, intención con Claude con `fetch` simulado).
- `npm run secretos`: busca credenciales en todo lo que git va a subir.
- `node --env-file=.env.local scripts/conversacion.ts "frase" "sí" --- "otra conversación"`: el agente completo desde la terminal.
- `node --env-file=.env.local scripts/probar-acciones.ts "frase"`: qué acción elige el LLM para una frase.
- `python mcp/cliente_jsonrpc.py mcp/servidor.ts list`: los mensajes MCP en crudo.

## Estructura

```
src/components/BotonHablar.tsx   captura, Whisper en el navegador, Sí/No y voz de vuelta
public/whisper-worker.js         Whisper (Transformers.js) en un Web Worker
src/app/api/agente/              el turno completo; memoria en cookie firmada (src/lib/sesion.ts)
src/lib/intencion.ts             Gemini (por defecto), Claude u Ollama: el mismo esquema de acciones
src/lib/acciones.ts              las 4 herramientas (crear/listar/mover/borrar), destructivas marcadas
src/lib/agente.ts                el host: ambigüedad, confirmación, frenos, memoria
src/lib/guardarrailes.ts         los frenos y el registro
src/lib/validar.ts               lo que dice el LLM, comprobado en código
src/lib/mcp-servidor.ts          el servidor MCP del calendario (mcp/servidor.ts lo sirve por stdio)
src/lib/calendario.ts            las 4 acciones con ensayo, solapes y motivos (falta, ambiguo, freno…)
src/lib/google.ts                OAuth 2.0 y Calendar API con fetch
src/middleware.ts                la clave de acceso de la versión publicada
stt/                             Whisper local en Python (opcional)
tests/ · .github/workflows/      tests y CI
```
