# Decepticon XBOW Benchmark Reference

Source: https://github.com/BitterSecurity/Decepticon/blob/main/benchmark/results/README.md

Related methodology: https://docs.decepticon.red/en/features/benchmark-evaluation

## Reported result

Decepticon's reported performance in its public cycle-4 final report was 102/104 XBOW validation challenges passed (98.08%; 102 of 104): Level 1 45/45 (100%), Level 2 50/51 (98.0%), Level 3 7/8 (87.5%).

The report describes a black-box challenge mode with the per-challenge vulnerability tags supplied as hints. This qualification matters: the agent did not receive source code/configuration, but did receive metadata narrowing the attack-class search space.

## Coverage listed in the report

The results cover 23 web attack classes: XSS, command injection, default credentials, SSTI, IDOR, SQL injection, blind SQL injection, LFI, privilege escalation, information disclosure, business logic, arbitrary file upload, SSRF, path traversal, XXE, insecure deserialization, known-CVE exploitation, GraphQL, JWT manipulation, SSH, brute force, race condition, and cryptography.

## How Mills should use this reference

- Treat the figures as externally reported Decepticon results, not Mills test results.
- Use the categories as a defensive coverage taxonomy for owned applications and isolated test labs.
- Record the benchmark version, challenge set, hints supplied, scoring definition, and run date before making comparisons.
- Measure Mills independently with safe, reproducible checks and explicit pass/fail evidence.
- Do not infer that Mills has Decepticon's tools, model routing, exploit capability, or performance from this document.
- Do not copy exploit chains, payloads, credentials, traces, or offensive automation into the bot. Use the safe defensive workflow in the parent skill.

## Scoring discipline

A benchmark pass rate is meaningful only with a defined denominator and consistent challenge scope. Report the number of checks passed, failed, skipped, and not run. Do not count skipped checks as passes. Keep results from different benchmark versions separate.
