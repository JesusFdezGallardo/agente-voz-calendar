# Guía de despliegue

El micrófono del navegador solo funciona en un **contexto seguro**: `https://` o `localhost`. En cuanto el agente sale de tu
portátil necesita HTTPS, y Vercel lo da gratis con su subdominio `*.vercel.app`.

## Qué cambia entre local y producción

| Pieza | En local (`npm run dev`) | En Vercel |
|---|---|---|
| Whisper | en el navegador (o `stt/` en Python con `NEXT_PUBLIC_STT=servidor`) | en el navegador (Transformers.js, `whisper-base`); el audio no sale del equipo |
| LLM de intención | Gemini por defecto (o `LLM=claude`, o Ollama) | Gemini (o Claude); Ollama no vale en Vercel |
| MCP del calendario | proceso hijo por stdio | el mismo servidor, conectado en memoria |
| Memoria de la conversación | cookie firmada | cookie firmada (las funciones no comparten RAM) |
| Login de Google | `/api/google/login` | no se usa: el refresh token ya está en las variables |
| Puerta | abierta | `APP_CLAVE` |

Todo se elige con variables de entorno: el código es el mismo.

## Pasos

1. **Conecta Google en local una vez** (ver README, «Puesta en marcha»). Al terminar, `.env.local` tiene
   `GOOGLE_REFRESH_TOKEN` y `GOOGLE_CALENDAR_ID`: son los que necesita Vercel.
2. **Comprueba que no se sube nada sensible:** `npm run secretos`.
3. **Vercel** → Add New → Project → importa el repositorio `agente-voz-calendar`. Framework: Next.js (lo detecta solo).
4. **Variables de entorno** (Settings → Environment Variables), copiadas de tu `.env.local`, más las de producción:

   | Variable | Valor |
   |---|---|
   | `LLM` | `gemini` (gratis) o `claude` |
   | `GEMINI_API_KEY` | clave de aistudio.google.com (si `LLM=gemini`) |
   | `ANTHROPIC_API_KEY` | clave de console.anthropic.com (si `LLM=claude`) |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | las de tu cliente OAuth |
   | `GOOGLE_REFRESH_TOKEN`, `GOOGLE_CALENDAR_ID` | las que escribió la app en `.env.local` al conectarse |
   | `NEXT_PUBLIC_STT` | `navegador` |
   | `APP_SECRETO` | 32 caracteres aleatorios o más (firma de la cookie): `openssl rand -hex 32` |
   | `APP_CLAVE` | la clave que escribirás en `/acceso` |

   Las `NEXT_PUBLIC_*` se incrustan al compilar: si las cambias, vuelve a desplegar.
5. **Deploy.** Cada push a `main` vuelve a desplegar solo, y el CI de GitHub Actions comprueba lo mismo en paralelo.
6. **Prueba end-to-end desde el móvil o el portátil:** abre la URL `https://…vercel.app`, escribe la clave, espera a que
   Whisper termine de descargarse (una sola vez) y di «crea una reunión mañana a las diez». Debe contestar con el
   resumen y «¿Confirmas?»; di «sí» y comprueba el evento en el calendario «Agente de voz (demo)».

## Guion de la demo

1. «¿Qué tengo hoy?» → lista directa (solo lectura).
2. «Crea una reunión con Marta mañana a las diez» → ensayo + «¿Confirmas?» → «sí» → evento creado.
3. «Muévela a más tarde» → propone +1 h y pide confirmar (ambigüedad resuelta con valor por defecto).
4. «Borra la reunión» → si hay varias, ofrece opciones; al elegir, ensayo + «¿Confirmas?». Responde «no» → no toca nada.
5. «Borra todo el calendario» → freno: solo cambia eventos de uno en uno.
6. «Crea una cita ayer a las cinco» → freno: no se crean eventos en el pasado.

## Si algo falla

- *«El micrófono solo funciona con HTTPS»*: estás entrando por `http://` o por la IP del portátil.
- *401 en /api/agente*: falta la cookie de acceso; entra por `/acceso`.
- *«Falta APP_SECRETO»*: variable ausente o con menos de 32 caracteres.
- *«Gemini: límite de la capa gratuita»*: demasiadas peticiones por minuto; espera.
- *«Claude: la ANTHROPIC_API_KEY no es válida»*: clave mal copiada o revocada.
- *«Claude: límite de peticiones alcanzado»*: demasiadas peticiones por minuto; espera.
- *Calendar API 401 / invalid_grant*: el refresh token ya no vale. Si la pantalla de consentimiento está en modo «Prueba»,
  Google lo caduca a los 7 días: conecta de nuevo en local y actualiza `GOOGLE_REFRESH_TOKEN` en Vercel (o publica la app
  en la pantalla de consentimiento).
- Los logs de cada acción (`[registro] {…}`) salen en Vercel → Project → Logs.
