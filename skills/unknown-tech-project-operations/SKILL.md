---
name: Unknown Tech Project Operations
description: Diagnose, test, deploy and maintain Unknown Tech Inc websites, APIs, bots and automation projects using repository and hosting workflows.
version: 1.0.0
status: operational playbook; live provider integrations must be verified per task
---

# Unknown Tech Project Operations

## Purpose
Support recurring work on Unknown Tech Inc projects, including eunknowntech.com, Vercel sites, Cloudflare DNS/Workers, Render services, GitHub repositories, Mills/Favour and Forex APIs.

## Activation
"Fix my website", "debug the API", "check Render", "deploy", "inspect GitHub", "fix Mills", "check Cloudflare", "continue the project".

## Workflow
1. Identify the exact project/repository/service from the user's message or saved project context. Do not guess between similarly named repos.
2. Inspect current branch, recent commits, workflow status, deployment state and relevant logs before editing.
3. Reproduce the issue and record the exact error, timestamp and affected route/action.
4. Trace the request through client, API, worker, data source and hosting layer. Check DNS/TLS, status codes, secrets presence (never reveal values), logs and resource limits.
5. Make the smallest targeted change. Preserve existing working features and configuration.
6. Add a regression test for the reported failure and a smoke test for the intended end state.
7. Run syntax checks, unit tests, smoke tests and provider-specific validation.
8. Commit to the intended branch, verify the pushed SHA, then verify the workflow/deployment for that exact SHA.
9. Inspect runtime health and logs after deployment. Do not equate "workflow started" with "service deployed".
10. Report changed files, commit, test results, deployment status and anything still blocked.

## Project constraints
- Prefer free/low-cost paths and avoid unnecessary paid credits.
- Do not make production Aurora/Lovibu changes unless the operator explicitly asks for that production change.
- Keep broker execution disabled unless explicitly requested. Research, analysis and demo-only validation are separate from live trading.
- Preserve Mills' Telegram controller and hosted Windows/Android workers. Do not ask about physical devices when the user requested hosted workers.
- Avoid long migration plans when a small targeted fix will do.

## Tool map
- `browser`, `http`, `scrape`: external service and public documentation inspection.
- `run_shell`, `list_files`, `read_file`, `write_file`: repository/runtime work.
- `device`: hosted Windows and Android actions.
- GitHub/hosting connectors: use only when the exact connector is available in the Mills runtime; otherwise use the configured GitHub/Cloudflare/Render/Vercel API integration or report missing credentials.
- `memory`: retrieve prior project decisions before continuing a saved project.

## Quality checks
- Every deployment claim references the exact commit/run.
- No secret values in logs or messages.
- No production change without explicit scope.
- Every reported fix has a regression test or a clearly stated reason it cannot be tested.

## Change log
- 1.0.0: Initial Unknown Tech project operations playbook.
