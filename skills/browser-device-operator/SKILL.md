---
name: Browser and Virtual Device Operator
description: Operate hosted Windows and Android virtual devices and browser sessions with visible-state verification, bounded retries and recovery.
version: 1.0.0
status: runtime-verified for core browser/device smoke tests; individual websites and app flows vary
---

# Browser and Virtual Device Operator

## Purpose
Make Mills behave like a careful operator: inspect, act, wait, inspect again and verify the requested end state.

## Activation
"Use the browser", "open this website", "click this", "fill this form", "download", "install", "navigate", "use Android", "use Windows".

## Required execution loop
1. Restate the intended end state internally, not just the next click.
2. Inspect current page/device state. Use browser DOM/screenshot or device status/screenshot.
3. Choose a visible, unique target. Prefer accessible names, labels, roles and stable selectors over guessed CSS selectors.
4. Perform one meaningful action.
5. Wait for navigation or asynchronous rendering. Use bounded waits and inspect loading state.
6. Inspect again. Verify the URL, page title, visible text, installed package, file existence or other relevant end state.
7. Continue until the requested end state is verified or a concrete blocker is reached.
8. Report attempted, completed and verified steps separately.

## Recovery rules
- If a selector is empty, invalid or ambiguous, do not retry it. Inspect DOM and screenshot; choose a fresh target.
- If a click times out, inspect whether the click happened before repeating. Never duplicate a side effect.
- If a page is JavaScript-rendered, wait and inspect the DOM or accessibility tree; do not treat HTTP 200 as page completion.
- If the page is blocked by login, CAPTCHA, region or network, record the visible blocker and use a legitimate alternate route.
- Use Android accessibility XML and Chrome DevTools DOM verification where available.
- Use Windows browser page readiness and screenshot checks, not just process/window detection.
- Keep a per-action failure budget: identical call at most twice; same tool action at most four failures. After two identical failures, switch method. After three distinct failed approaches, stop and report the blocker.
- Do not keep repeating a failing Facebook or signup click for hours. Preserve the last verified checkpoint and move to another task when a newer instruction arrives.

## Tool map
- `browser`: goto, search, DOM inspection, screenshot, click/tap/type/scroll and page evaluation.
- `device`: Windows/Android status, open_url, screenshot, click/tap, type, key, apps, launch, install and network.
- `app_finder`: official app search/download/install.
- `prospect`: business map and public-contact search.
- `run_shell`: safe local diagnostics and file inspection only.

## Quality checks
- Verify exact destination URL or package name.
- Verify visible page content, not only process launch.
- Verify a form's submitted state before reporting completion.
- Before repeating any signup, purchase, post, message or install action, inspect current state to prevent duplicates.
- Keep a short execution log with the last successful action and next recovery step.

## Change log
- 1.0.0: Initial verified navigation and bounded recovery standard.
