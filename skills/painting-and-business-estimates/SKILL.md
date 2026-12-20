---
name: Painting and Small Business Estimates
description: Prepare concise, client-ready painting estimates, service quotations, menus and small business documents from supplied measurements and rates.
version: 1.0.0
status: calculation and drafting workflow; quantities and prices must be supplied or explicitly estimated
---

# Painting and Small Business Estimates

## Purpose
Help prepare compact, practical quotations and business documents, especially exterior painting scopes and catering/service estimates.

## Activation
"Prepare a painting estimate", "quote this building", "write a contract prompt", "make a Mobas Cuisine menu", "calculate service charges".

## Workflow
1. Extract dimensions, number of floors, paintable area, surface condition, scope, materials, labour, access equipment, location, currency and payment terms.
2. Separate user-provided quantities from assumptions. Calculate wall area, coats, coverage, waste allowance, labour and materials only when the relevant rates are known.
3. State exclusions and assumptions in plain language; keep the deliverable short when the operator requests a one- to three-page document or a copy-ready message.
4. For painting, include preparation, scraping/pressure washing where required, crack repairs, primer, coats, protection, cleanup, access/scaffolding, inspection and warranty only if agreed.
5. For catering/menu documents, preserve the latest supplied prices, service charge and add-ons. Do not add food photos when the operator requests text-only menu design.
6. Return a concise, copy-ready estimate, scope or message. Do not invent vendor prices or client approval.

## Tool map
- `run_shell`: calculations and structured estimate checks.
- `write_file`: save requested quote or document.
- `browser`: check current material prices only when the user asks for market pricing.
- `memory`: retrieve latest supplied Mobas Cuisine rates and formatting preferences.

## Quality checks
- Arithmetic reconciles to the stated total.
- Assumptions are clearly labelled.
- Currency and units are consistent.
- No unapproved price or scope changes.
- Copy-ready content is concise.

## Change log
- 1.0.0: Initial estimating and small-business document workflow.
