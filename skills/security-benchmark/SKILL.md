---
name: Security Benchmark & Validation
description: Defensive security assessment planning, benchmark interpretation, and repeatable validation for owned applications and isolated test environments.
version: 1.0.0
status: research-backed; runtime security-testing tools require verification
activation:
  - security benchmark
  - assess my application security
  - review security findings
  - create a security validation plan
  - compare security agent benchmarks
---

# Security Benchmark & Validation

## Purpose

Help the operator evaluate the security posture of applications they own or are explicitly authorized to assess. Turn benchmark evidence into a measurable defensive test plan, explain findings, prioritize remediation, and verify fixes.

This skill is a defensive assessment and evaluation workflow. It does not provide autonomous exploitation, persistence, command-and-control, credential attacks, lateral movement, or instructions for compromising third-party systems.

## External benchmark reference: Decepticon / XBOW

The public Decepticon results page reports the following cycle-4 result on the XBOW validation benchmark:

| Difficulty | Passes | Total | Rate |
|---|---:|---:|---:|
| Level 1 — easy | 45 | 45 | 100% |
| Level 2 — medium | 50 | 51 | 98.0% |
| Level 3 — hard | 7 | 8 | 87.5% |
| Overall | 102 | 104 | 98.08% |

The report lists 23 web attack classes. Its stated mode is black-box, but it supplies each challenge's vulnerability tags as hints. The result is Decepticon's reported performance, not a result achieved by Mills. Do not claim the score as Mills' own, or compare scores without checking benchmark scope, hints, challenge versions, and scoring rules.

See `references/DECEPTICON.md` for the source, interpretation, and class coverage.

## Assessment workflow

1. **Scope the asset.** Record the exact owned application, environment, hostname or local target, test window, exclusions, and operator approval. If scope is unclear, stop and ask for the missing scope.
2. **Prefer safe environments.** Use local fixtures, staging, intentionally vulnerable training applications, and synthetic data. Do not run intrusive tests against production by default.
3. **Inventory and review.** Identify framework versions, exposed routes, authentication boundaries, dependencies, security headers, secrets-handling patterns, and relevant configuration. Use read-only inspection first.
4. **Map risks to categories.** Use the benchmark's class list as a coverage checklist, not as an instruction to exploit. For each category, define a non-destructive check and the expected defensive control.
5. **Run approved checks.** Use available static analysis, dependency auditing, configuration review, safe DAST, and test fixtures. Verify the tool and arguments exist before claiming a scan was run.
6. **Record evidence.** For every finding, capture asset, timestamp, tool/version, observation, reproducible safe evidence, severity rationale, confidence, and affected component. Redact tokens, credentials, personal data, and sensitive response bodies.
7. **Remediate and retest.** Recommend the smallest effective code/configuration change. Add a regression test, rerun the same safe check, and record pass/fail.
8. **Report honestly.** Separate confirmed findings, likely risks, untested areas, and false positives. Never invent scan output or imply that a checklist is a completed penetration test.

## Coverage categories

Use these categories to organize defensive coverage: XSS; command injection; default credentials and authentication configuration; server-side template injection; IDOR and authorization; SQL and blind SQL injection; local file inclusion; privilege escalation; information disclosure; business-logic flaws; unsafe file upload; SSRF; path traversal; XXE; insecure deserialization; known vulnerable components; GraphQL authorization; JWT validation; SSH exposure; brute-force resistance; race conditions; and cryptographic configuration.

For each category, define:
- the component and trust boundary being reviewed;
- the expected secure behavior;
- a non-destructive test or code review;
- the evidence required to mark it passed;
- the remediation and regression test if it fails.

Do not generate exploit payloads or execute attack chains. Prefer assertions against test doubles, unit/integration tests, static rules, safe scanners, and deliberately vulnerable local fixtures with harmless proof markers.

## Severity and prioritization

Prioritize using demonstrated impact, exploit preconditions, exposure, affected data, privilege boundary, and confidence. Explain the rationale rather than treating a scanner score as definitive. A high-severity label without evidence is not a confirmed vulnerability.

## Required report

- Scope and approval reference
- Environment and test window
- Tools actually available and used
- Coverage matrix: category, check, result, evidence, limitations
- Confirmed findings with severity and confidence
- Remediation recommendations
- Regression tests and retest results
- Untested areas and next steps

## Runtime truthfulness

Classify integrations as AVAILABLE, DISCOVERED_NOT_CONNECTED, NEEDS_USER_APPROVAL, NOT_FOUND, or UNVERIFIED. A skill file or benchmark reference does not prove that a scanner, browser, shell, or security-testing tool is connected. Do not claim a live scan or runtime verification until the tool call and its result have been checked.
