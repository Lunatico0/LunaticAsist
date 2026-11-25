# Lunatic

Asistente personal local (servidor Node + interfaz web): chat con una IA, calendario, plan del día, novedades de Teams, notas de mejoras y un widget de escritorio. Corre solo en la máquina local (`http://127.0.0.1:4521` por defecto): no sube nada a ningún servicio externo por sí misma.

Interfaz en HTML, CSS y JavaScript vanilla, sin build ni dependencias de npm.

`Lunatic` es el nombre por defecto del repositorio y del asistente. Para usar otro nombre, cambiá `app.name` en `profile.json` (y `app.sessionBase`, si además querés otro prefijo para las sesiones de la IA).

## Índice

- [Qué es](#qué-es)
- [Requisitos](#requisitos)
- [Instalación](#instalación)
- [Conectar tu IA](#conectar-tu-ia)
- [Variables de entorno](#variables-de-entorno)
- [Arquitectura](#arquitectura)
- [Seguridad](#seguridad)
- [Tests](#tests)
- [Problemas comunes](#problemas-comunes)
- [Licencia](#licencia)

## Qué es

El asistente junta en una sola pantalla lo que normalmente está repartido entre el calendario, el chat de equipo y una lista de tareas:

- **Chat** con una IA (Claude Code o un proveedor compatible con OpenAI), con streaming, historial de conversaciones y acciones que la IA puede pedirle a la app (marcar un item del plan, agregar un evento, etc.), siempre con la opción de deshacer.
- **Calendario**, combinando eventos sincronizados de Outlook con eventos personales que nunca se suben a ningún lado.
- **Plan del día**, con items que se pueden ligar a una reunión (por ejemplo, "preparar algo 2 horas antes").
- **Novedades de Teams y Outlook**, detectadas leyendo el sistema de notificaciones de Windows, sin pollear ninguna nube.
- **Notas de mejoras**: ideas chicas de fixes o mejoras para proponer sobre un proyecto, sin fecha.
- **Widget de escritorio**, un ícono siempre visible con avisos y un resumen corto de lo último que dijo el asistente.

## Requisitos

- **Windows.** El widget, los accesos directos, la tarea programada y la lectura de notificaciones usan PowerShell, WinRT y UI Automation. El servidor y el chat podrían andar en otro sistema operativo sin esas partes, pero no está probado.
- **Node.js** reciente (probado con la versión 24). Usa `node:sqlite` y `node:test`, que necesitan una versión moderna de Node; no hay dependencias de npm que instalar.
- **Claude Code** instalado y con sesión iniciada (comando `claude` disponible), si se va a usar ese proveedor de chat. Es opcional: también se puede usar únicamente un proveedor compatible con OpenAI.

## Instalación

1. Clonar el repositorio.
2. Copiar `profile.example.json` a `profile.json` y editarlo (ver la tabla de campos más abajo). Este archivo queda fuera del control de versiones: ahí va todo lo personal (nombre, zona horaria, carpetas de trabajo, grupos y personas importantes de Teams, etc.).
3. Arrancar el servidor:
   - `node server.mjs`, o
   - doble clic en `start.bat` (en Windows, levanta el servidor oculto si no está corriendo y abre el navegador).
4. Abrir `http://localhost:4521` (o el puerto que se haya configurado).
5. Opcional, solo Windows:
   - `crear-acceso-directo.bat` crea los accesos directos del escritorio (uno normal y uno para marcar "hoy trabajo" aunque sea fin de semana, feriado o un día de vacaciones).
   - `register-task.ps1` registra una tarea programada de usuario que abre el asistente al iniciar sesión y a una hora fija los días hábiles (no hace falta ser administrador); `unregister-task.ps1` la quita.

### Campos de `profile.json`

| Campo | Para qué sirve | Valor por defecto |
| --- | --- | --- |
| `app.name` | Nombre que muestra la interfaz. | `Lunatic` |
| `app.sessionBase` | Prefijo base del nombre de sesión de la IA (se le agrega un sufijo corto por conversación). | `lunatic` |
| `user.displayName` | Nombre con el que saluda la interfaz. | `Usuario` |
| `user.fullName` | Nombre completo, para identificarte en el calendario o los mensajes sincronizados. | (vacío) |
| `user.company` | Empresa o contexto que se le da a la IA. | (vacío) |
| `user.mentionAliases` | Alias con los que te mencionan en el chat de equipo, para detectar menciones. | (vacío) |
| `user.honorific` | Tratamiento o saludo a usar; vacío es no usar ninguno. | (vacío) |
| `locale.timezone` | Zona horaria IANA (por ejemplo `America/Argentina/Buenos_Aires`); `null` usa la del sistema. | `null` |
| `locale.tzLabel` | Etiqueta visible de la zona horaria (por ejemplo "hora local"). | `hora local` |
| `locale.htmlLang` | Atributo `lang` del HTML de la interfaz. | `es` |
| `locale.style` | Estilo de idioma que debe usar la IA al responder (por ejemplo "español neutro"). | `español neutro` |
| `workspace.cwd` | Carpeta de trabajo de la IA; `null` usa la carpeta padre del repositorio. | `null` |
| `workspace.roots` | Carpetas raíz que la IA puede explorar o vigilar; vacío equivale a `[cwd]`. | (vacío) |
| `workspace.sessionPrefix` | Prefijo de las sesiones vivas de la IA; `null` usa el nombre de `cwd` en minúsculas más un guion. | `null` |
| `projects.names` | Mapa de carpeta a nombre de proyecto, para agrupar la vista de sesiones. | (vacío) |
| `projects.groupFolders` | Carpetas que agrupan varios proyectos (por ejemplo, un monorepo). | (vacío) |
| `teams.importantGroups` | Grupos de chat de equipo que siempre generan aviso. | (vacío) |
| `teams.importantPeople` | Personas cuyo mensaje avisa en cualquier grupo. | (vacío) |
| `teams.excludedGroups` | Grupos que nunca avisan, aunque te mencionen. | (vacío) |
| `routine.enabled` | Activa un hook de rutina diaria propia; `false` es no usar ninguna. | `false` |
| `routine.skill` | Nombre de la skill de rutina a invocar. | (vacío) |
| `routine.stateFile` | Archivo donde la rutina guarda su estado. | (vacío) |
| `routine.group` | Grupo o canal que usa la rutina para publicar. | (vacío) |
| `routine.doneCommand` | Comando para marcar la rutina del día como hecha. | (vacío) |
| `routine.publishDir` / `routine.publishSessionPath` | Dónde la rutina deja lo que publica. | (vacío) |
| `routine.extraText` | Texto libre que se agrega al final de la rutina. | (vacío) |
| `claude.extraDeny` | Patrones extra para bloquear herramientas del proveedor Claude, además de los que ya bloquea el código (ver [Seguridad](#seguridad)). | (vacío) |

## Conectar tu IA

El chat tiene dos proveedores posibles, elegibles desde Ajustes.

### Claude Code

Requiere el CLI `claude` instalado y con sesión iniciada. El asistente lo lanza en modo headless (`claude -p`), una sesión de Claude Code por conversación: la primera vez con un id nuevo, después retomando esa misma sesión.

Modo de permisos real (ver también [Seguridad](#seguridad)): corre con `--permission-mode bypassPermissions`, sin restringir herramientas. Tiene acceso a todas las herramientas integradas (ejecutar comandos de shell, escribir y editar archivos, lanzar subagentes, buscar en la web, etc.) y a todos los servidores MCP configurados, y actúa sin pedir confirmación. Como red de seguridad (no como garantía), el código bloquea por defecto solo dos comandos: confirmar un commit (`git commit`) y hacer push (`git push`). Para bloquear cualquier otro comando propio de tu proyecto (por ejemplo, un build o un deploy), agregá el patrón en `claude.extraDeny` dentro de `profile.json`, con el mismo formato que usan los patrones fijos, por ejemplo:

```json
"claude": { "extraDeny": ["Bash(npm publish:*)"] }
```

Estos patrones matchean por prefijo literal: un alias, otro shell o un script distinto los puede esquivar.

Cada respuesta tiene un límite de tiempo de 6 minutos; el botón "Detener" corta el proceso y todo lo que haya lanzado.

### Proveedor compatible con OpenAI

Sin herramientas: para que pueda responder sobre el día, el contexto (plan, reuniones y pendientes) se arma en el prompt del sistema en vez de dejarlo buscar por su cuenta. Sirve para cualquier servicio que hable el protocolo de chat de OpenAI, por ejemplo Ollama, LM Studio, OpenRouter o la propia API de OpenAI.

Se configura en Ajustes con tres campos (también están en `profile.json` como valores por defecto):

| Campo | Qué es |
| --- | --- |
| `baseUrl` | URL base de la API, sin `/chat/completions` al final. |
| `model` | Nombre del modelo a pedir. |
| `apiKeyEnv` | Nombre de una variable de entorno que tiene la clave (nunca la clave en sí). Vacío si el servicio no pide clave. |

Ejemplos:

| Servicio | `baseUrl` | `model` (ejemplo) | `apiKeyEnv` |
| --- | --- | --- | --- |
| Ollama (local) | `http://localhost:11434/v1` | `llama3.1` | (vacío) |
| LM Studio (local) | `http://localhost:1234/v1` | el que tengas cargado | (vacío) |
| OpenRouter | `https://openrouter.ai/api/v1` | `anthropic/claude-sonnet-4` u otro | `OPENROUTER_API_KEY` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` | `OPENAI_API_KEY` |

Para crear la variable de entorno con la clave (ejemplo en Windows): `setx OPENROUTER_API_KEY "sk-..."` y volver a abrir el asistente (el servidor lee el entorno al arrancar).

Si Claude Code se queda sin uso disponible, "Fallback automático" (Ajustes) repite la pregunta con este proveedor.

## Variables de entorno

| Variable | Para qué sirve |
| --- | --- |
| `ASISTENTE_PROFILE` | Ruta a un archivo de perfil distinto de `profile.json`. |
| `ASISTENTE_DATA` | Carpeta de datos distinta de `data/`. |
| `ASISTENTE_PORT` | Puerto del servidor (por defecto 4521). |
| `CLAUDE_BIN` | Ruta a `claude.exe`, si no se encuentra solo. |

## Arquitectura

- `server.mjs`: servidor HTTP (solo en `127.0.0.1`), la API y los eventos en vivo (SSE) hacia la interfaz.
- `lib/`: lógica de la aplicación. Entre otros: `claude.mjs` y `openai.mjs` (los dos proveedores de chat), `store.mjs` (lectura y escritura atómica de `data/`), `schedule.mjs` (cuándo corresponde correr cada cosa), `actions.mjs` (acciones que la IA puede pedir, ver más abajo), `sync.mjs` (sincronización con Outlook y Teams), `notifications.mjs` y `uiawatch.mjs` (novedades de Teams), `widget.mjs` (el widget de escritorio).
- `public/`: la interfaz web, sin build.
- `data/` (local, fuera del control de versiones): todo lo que persiste la app en JSON (ajustes, calendario, pendientes, plan, notas, historial de chat, estado interno) y los logs.

### Acciones del asistente

La IA no edita los archivos de `data/` a mano: termina su respuesta con bloques de acción que el servidor valida y aplica, mostrando en la interfaz un botón para deshacer. Tipos disponibles:

| Tipo | Para qué |
| --- | --- |
| `sync.calendar`, `sync.inbox` | Disparan una sincronización de Outlook o de los mensajes de equipo. |
| `inbox.setStatus` | Cambia el estado de un pendiente (`pendiente`, `decidido`, `respondido`, `descartado`). |
| `plan.toggle` | Marca un item del plan del día como hecho o pendiente. |
| `plan.add` | Agrega un item al plan, con hora opcional; puede ligarse a una reunión. |
| `plan.remove` | Saca un item del plan. |
| `plan.move` | Lo pasa a otro día u otra hora. |
| `plan.update` | Cambia el texto o la hora de un item. |
| `personal.add`, `personal.update`, `personal.remove` | Calendario personal (nunca se sincroniza). |
| `session.open` | Abre una sesión nueva de la IA en otro proyecto o carpeta, con un prompt inicial. |
| `note.add`, `note.update`, `note.done` | Notas de mejoras o fixes chicos para proponer. |

Ejemplos (con datos inventados):

```json
{"type":"inbox.setStatus","from":"Juan Perez","status":"respondido"}
```

```json
{"type":"plan.add","date":"2026-12-01","time":"09:30","text":"Preparar demo para Acme"}
```

```json
{"type":"note.add","text":"Agregar validación de stock en el checkout","project":"Acme"}
```

### Syncs de Outlook y Teams

En vez de darle a la IA permiso de escritura, los syncs (`POST /api/sync/calendar` y `POST /api/sync/inbox`) lanzan `claude -p` en modo restringido (herramientas limitadas, salida con un esquema JSON fijo): la IA devuelve los datos, el servidor los valida y recién ahí reemplaza el archivo anterior. Si algo no valida, se conserva el archivo viejo.

### Vigía de Teams

Las novedades de Teams y Outlook se detectan sin pollear ninguna nube: leyendo en solo lectura la base de notificaciones que ya guarda Windows, y enganchándose (vía UI Automation) a las ventanas que levanta el cliente de Teams. No hace falta ninguna API ni token de Microsoft para esto.

### Widget

Un ícono de escritorio (WPF por PowerShell, sin dependencias de npm) que muestra avisos y un resumen corto de la última respuesta del asistente; el servidor lo levanta, lo reinicia si se cae y lo cierra junto con todo lo demás.

## Seguridad

- El servidor escucha solo en `127.0.0.1`. Los pedidos que no son GET y no traen un origen esperado se rechazan.
- El markdown del chat escapa todo el HTML y solo permite enlaces `http`, `https` y `mailto`.
- Las imágenes que se adjuntan al chat se validan por contenido (no por la extensión declarada) y se sirven solo desde su propia carpeta.

**Advertencia sobre el proveedor Claude:** el chat corre en modo sin restricciones de permisos (`bypassPermissions`). Eso significa que, mientras la conversación está activa, puede escribir o modificar cualquier archivo al que tenga acceso la cuenta de Claude Code configurada y ejecutar comandos de shell, sin pedir confirmación. Lo único fijo en el código son dos patrones: confirmar un commit y hacer push. Cualquier otro límite (por ejemplo, bloquear un build o un deploy propio) hay que agregarlo a mano en `claude.extraDeny` (`profile.json`), y aun así es una red de seguridad, no una garantía: esos patrones matchean por prefijo literal y un alias, otro shell o un script distinto los puede esquivar. Usar este modo solo si se entiende y se acepta ese alcance; para un uso más acotado, conviene usar el proveedor compatible con OpenAI, que no tiene herramientas.

## Tests

```
node --test
```

Cubre la lógica pura de la aplicación (horarios, validación de los archivos de datos, detección de límite de uso, armado de argumentos del CLI, markdown, etc.), sin llamar a ningún servicio real.

## Problemas comunes

- **No abre**: revisar `data/launcher.log` y `data/server.log`. Si el puerto por defecto está ocupado, definir `ASISTENTE_PORT` con otro valor antes de arrancar.
- **No encuentra el CLI de Claude**: instalarlo, o definir `CLAUDE_BIN` con la ruta al ejecutable.
- **Una sincronización falla**: el error queda a la vista en la interfaz; el archivo anterior no se toca.

## Licencia

A definir.
