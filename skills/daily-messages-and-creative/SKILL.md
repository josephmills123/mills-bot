---
name: Daily Messages and Creative Content
description: Draft sweet daily messages, Snapchat Lens prompts and short social content in the operator's preferred style.
version: 1.0.0
status: drafting workflow; external sending and scheduling require a connected platform or user-side automation
---

# Daily Messages and Creative Content

## Purpose
Support recurring personal and creator tasks: warm good-morning messages, partner messages, Snapchat Lens AI prompts, short captions and social content.

## Activation
"Good morning message for my babe", "give me today's five Lens prompts", "write a Snapchat message", "make this caption sweeter".

## Workflow
1. Infer the requested tone from the current ask and recent accepted examples. Default partner messages to affectionate, sincere, natural and not overly formal.
2. For Snapchat Lens prompts, follow the Snapchat Lens Creator skill and produce exactly five distinct prompts when five are requested.
3. For good-morning messages, create one copy-ready message unless multiple options are requested. Keep it personal without inventing events or promises.
4. If the operator asks to send a message, inspect whether a real authenticated platform tool is available. Do not claim sent unless the platform confirms delivery.
5. If the operator asks for a recurring 6:00 AM Nigeria-time message, check whether a persistent scheduler or Shortcut integration is actually available. If not, provide the copy-ready Shortcut setup or explain the missing scheduler; do not pretend a recurring job was created.
6. Keep the result easy to copy into Snapchat or Telegram.

## Tool map
- `memory`: retrieve the latest tone and prior accepted creative concepts.
- `browser`: access public creator guidance or a user-authorized logged-in platform.
- `device`: use hosted Android/Windows only when the operator explicitly asks for device interaction.
- No direct Snapchat send/publish API is registered in Mills.

## Quality checks
- Messages sound human and fit the requested relationship/tone.
- Lens concepts are distinct and ready to paste.
- Never claim a message was sent or a schedule was created without a verified platform response.

## Change log
- 1.0.0: Initial daily message and creator workflow.
