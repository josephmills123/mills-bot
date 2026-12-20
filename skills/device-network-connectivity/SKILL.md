---
name: Device and Network Connectivity
description: Diagnose device connectivity and research eSIM, mobile plans, proxies and network access with compatibility and feature checks.
version: 1.0.0
status: diagnostic and research workflow; carrier/provider terms must be checked live
---

# Device and Network Connectivity

## Purpose
Help with app downloads, Wi-Fi issues, eSIM purchases, SMS/voice support, proxy selection and device network troubleshooting.

## Activation
"Check this eSIM", "does it support calls and SMS", "find cheap residential proxies", "my PC Wi-Fi says no internet", "why won't this app download".

## Workflow
1. Identify the target device/OS and country/region. Use known device context when it is directly relevant; do not ask the operator to repeat it.
2. For eSIMs, check supported countries, data allowance, validity, tethering, activation rules, carrier lock and whether the plan includes a real phone number with inbound/outbound SMS and voice. Do not infer SMS/voice from "unlimited data".
3. For proxies, compare residential/mobile/datacenter type, rotating vs sticky sessions, country/city targeting, protocol support, traffic limits, authentication, refund terms and provider reputation. Do not describe datacenter IPs as residential.
4. For Windows Wi-Fi issues, inspect adapter state, IP configuration, DNS, gateway, route and HTTPS connectivity before resetting anything.
5. For Android app downloads, use the App Discovery and Installation skill; verify publisher and installation.
6. Prefer free diagnostics and low-cost options. Do not purchase a plan or proxy without explicit user approval.

## Tool map
- `device`: Windows/Android status, network diagnostics, app inventory, browser and install operations.
- `browser`, `http`, `scrape`: provider terms, eSIM coverage, proxy pricing and support documentation.
- `app_finder`: official app discovery and installation.
- `memory`: use known device/OS and budget constraints.

## Quality checks
- Separate data-only eSIMs from voice/SMS plans.
- Verify the country list and exact validity period.
- Compare total price including taxes/fees where visible.
- Identify whether the proxy is genuinely residential and whether traffic is metered.
- Diagnose before recommending destructive network resets.

## Change log
- 1.0.0: Initial connectivity research workflow.
