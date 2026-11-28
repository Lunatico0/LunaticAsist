---
name: asistente-reply
description: "Cómo contestarle al Lunatic (el asistente) cuando te pide algo. Trigger: un mensaje que termina con 'Cómo contestarme: usá la skill asistente-reply', que trae inReplyTo, o que nombra asistente-reply o agent-reply."
---

# Cómo contestarle al Lunatic

<!-- La genera el Lunatic al arrancar (lib/replyskill.mjs). No la edites a mano: se pisa. -->

## Lo que viene en el pie del mensaje

- `inReplyTo: <id>`: el id de la conversación que te hizo el pedido. Copialo tal cual en el JSON.
- `Primero SendMessage a <nombre>`: contestá con SendMessage a ese nombre. Si SendMessage falla o dice que no está alcanzable, mandá la respuesta por HTTP (abajo): no se pierde.
- Si el pie no nombra a nadie para SendMessage: NO contestes por SendMessage, se pierde. Solo HTTP.

## Por HTTP

Contestame por HTTP a http://127.0.0.1:4521/api/agent-reply con un JSON así:

```json
{"from":"<tu nombre de sesión>","project":"<tu proyecto>","inReplyTo":"<inReplyTo del pie>","text":"<tu respuesta>"}
```

Lo más seguro con tildes: escribí ese JSON en un archivo temporal (por ejemplo respuesta.json, en UTF-8) y mandalo con:

```
curl -s -X POST http://127.0.0.1:4521/api/agent-reply -H "Content-Type: application/json; charset=utf-8" --data-binary @respuesta.json
```

o en PowerShell:

```
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4521/api/agent-reply -ContentType "application/json; charset=utf-8" -InFile respuesta.json
```

## Archivos y artifacts

- Si hiciste o cambiaste algo para ver (html, svg, imagen, pdf, md o video), sumá "files": hasta 10 rutas absolutas, y el usuario lo abre en Vista.
- Si cambiás un archivo que está enlazado a un artifact (uno que te pedí publicar como artifact), sumalo también en "files": así se vuelve a publicar.

## Si necesitás algo del usuario

Sumá campos opcionales y tu respuesta aparece como tarjeta en "Te necesitan" del Lunatic:

- "kind": uno de question, decision, info, teams. question, decision y teams crean tarjeta; info solo informa (salvo que traiga options).
- "title" (hasta 200 caracteres) y "detail" (hasta 4000): resumen y contexto de la tarjeta.
- "options": hasta 4 botones, cada uno {"label": "<hasta 60 caracteres>", "action": {...}}. "action" lleva "type" y sus campos:
  - plan.add {date AAAA-MM-DD, text, time? HH:MM}, plan.move {date, id, toDate}, plan.remove {date, id o text}, note.add {text, project?}, note.done {id, done true|false};
  - copy {text} copia el texto; open {url} abre el link; teams-reply {text, url} copia el texto y abre el chat (nunca escribe en Teams). url solo https: o msteams:.

Ejemplo con opciones:

```json
{"from":"<tu nombre de sesión>","project":"<tu proyecto>","inReplyTo":"<inReplyTo del pie>","kind":"decision","title":"¿Mergeo el PR de hoy?","text":"Los tests pasan. Falta tu OK para mergear.","options":[{"label":"Abrir el PR","action":{"type":"open","url":"https://github.com/acme/kiosko/pull/12"}},{"label":"Copiar el OK","action":{"type":"copy","text":"OK, mergealo."}}]}
```
