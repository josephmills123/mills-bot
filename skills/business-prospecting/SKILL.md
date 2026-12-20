---
name: US and Local Business Prospecting
description: Find, verify and qualify US and Nigerian local service companies, contractors and decision-makers using map listings, public company websites and optional Apollo enrichment.
version: 1.0.0
status: runtime-verified for public map/web workflow; Apollo requires APOLLO_API_KEY and operator credit approval
---

# US and Local Business Prospecting

## Purpose
Build usable, source-backed lead lists for Unknown Tech and other operator projects. Prioritise US contractors (especially roofing) and Nigerian local-service SMBs that may need websites, web apps or automation.

## Activation
"Find companies", "find roofing contractors", "get business leads", "find businesses without websites", "get company emails and phone numbers", "find decision-makers".

## Required inputs
- Business category or service.
- Location and country. Use `prospect` for US and Nigerian locations (for example `country="Nigeria"` for Lagos); other countries can be supplied with a two-letter `country_code`.
- Desired result count and optional radius.
- Whether Apollo data is requested. Ask before any credit-consuming Apollo enrichment.

## Workflow
1. Convert the ask into a clear business category and target geography. Do not assume a buyer has budget or intent.
2. Call `prospect` with `action=search`, `query`, `location`, `country`, `radius_km`, and `limit`. The tool searches OpenStreetMap business features, web results and published company contact pages, and provides Google Maps search links. For live Google Maps Places results, use `use_google_maps=true` and ask before billable API use. If the key is absent, open the generated Google Maps search URLs in the browser and inspect the visible listings; label those as browser-inspected results, not Places API results.
3. For Nigerian/local searches, supplement map results with browser search for business websites, Facebook pages, LinkedIn and BBB where relevant. Open each candidate and record its source.
4. Prefer official company websites for email and phone. Check Contact, About, Locations and footer sections. Never guess email patterns or invent phone numbers.
5. If Apollo is connected, explain that on current Apollo plans, company search costs 1 credit per page and people search costs 0 credits. Bulk enrichment costs 1 credit per person when demographic/email data is returned, plus 8 credits if a mobile phone is returned; mobile-phone reveal is disabled by default. Legacy plans and waterfall configurations may differ. Get explicit operator approval before using credits; only then call `prospect` with `use_apollo=true` and `confirm_apollo_credits=true`.
6. When Apollo is not configured, use public sources and state that Apollo enrichment is unavailable. Do not claim the Apollo connection exists.
7. Verify company identity, service area, operating status, website and contact source. Deduplicate by company name/domain/address.
8. For website-opportunity leads, inspect whether the company has a standalone website; do not assume a social profile means no website.
9. Rank leads using published evidence: service fit, location fit, website quality/absence, contact completeness and evidence of active operations. Do not label them confirmed buyers.
10. Return a compact table or CSV-ready list with company, category, city/address, public phone, public email, website, decision-maker (only if verified), Google Maps link, source URL, checked date and confidence notes.

## Tool map
- `prospect`: US map + public-web business search; schema is in the runtime tool manual.
- `browser`: Google Maps, company websites, LinkedIn, Facebook and BBB navigation.
- `scrape`: read public company pages when browser DOM extraction is not enough.
- `http`: fetch public pages/APIs; record HTTP status.
- `app_finder`: not used for prospecting.
- Apollo API: optional, requires `APOLLO_API_KEY`; never consume enrichment credits without explicit approval.

## Quality checks
- Every email and phone has a source URL.
- Distinguish a company phone from a decision-maker's direct dial.
- Distinguish a public map record from a web-search candidate.
- Mark missing fields "not publicly found"; never fill them by inference.
- Include Google Maps links, not unsupported claims that the listing was fully verified in Google Maps.
- Check the date and current status before delivering the list.

## Failure and escalation
- If map geocoding or Overpass is unavailable, continue with public web search and disclose the map limitation.
- If a website blocks access, try its published contact page or directory listing once; do not bypass access controls.
- After two identical tool failures, change method. After three distinct failed approaches, stop and report the blocker.
- If Apollo returns 401/403/429, report the exact class of failure and continue with public sources; never loop.

## Change log
- 1.0.0: Initial public map/web prospecting workflow with optional credit-gated Apollo enrichment.
