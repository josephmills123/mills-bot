# CI trigger: verify both the controller and extracted agent runtime receive skill support.
from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
manual = root / "prompts" / "tool_manual_research.txt"
if not manual.is_file():
    raise SystemExit("FAIL: generated research/skill manual is missing")
text = manual.read_text(encoding="utf-8")
required = [
    "Dynamic skill creation system",
    "Research broadly",
    "Build a capability map",
    "Discover tools",
    "AVAILABLE",
    "DISCOVERED_NOT_CONNECTED",
    "NEEDS_USER_APPROVAL",
    "SKILL.md",
    "skills/INDEX.md",
    "Validate before registration",
    "Maintain versions",
    "Example: Forex analysis skill",
    "Submit only when the operator has explicitly authorised",
    "Never invent tool results",
]
missing = [item for item in required if item not in text]
if missing:
    raise SystemExit("FAIL: skill system manual missing required sections: " + ", ".join(missing))
if "Never submit a form" in text or "research-only" in text:
    raise SystemExit("FAIL: obsolete research-only prohibition still present")

system_prompt = root / "prompts" / "system_prompt.txt"
if not system_prompt.is_file():
    raise SystemExit("FAIL: primary Mills/Favour system prompt is missing")
live_prompt = system_prompt.read_text(encoding="utf-8")
if "## Installed skill catalogue (loaded at startup)" not in live_prompt:
    raise SystemExit("FAIL: installed skill catalogue is not injected into the live agent system prompt")
if "## dynamic skill creation and use" not in live_prompt:
    raise SystemExit("FAIL: the primary Mills/Favour system prompt does not enable skill creation and use")
forex_skill = root / "skills" / "forex-analysis" / "SKILL.md"
forex_sources = root / "skills" / "forex-analysis" / "references" / "SOURCES.md"
forex_cases = root / "skills" / "forex-analysis" / "tests" / "CASES.md"
for required_file in (forex_skill, forex_sources, forex_cases):
    if not required_file.is_file():
        raise SystemExit(f"FAIL: researched Forex skill asset missing: {required_file.relative_to(root)}")
skill_text = forex_skill.read_text(encoding="utf-8")
source_text = forex_sources.read_text(encoding="utf-8")
case_text = forex_cases.read_text(encoding="utf-8")
skill_sections = [
    "## 3. Tool and data discovery",
    "## 4. Research and macro context",
    "## 5. Multi-timeframe technical workflow",
    "## 7. Risk and position-size calculations",
    "## 9. Backtesting and strategy validation",
    "## 11. Required output format",
    "## 12. Failure and escalation rules",
]
missing_sections = [section for section in skill_sections if section not in skill_text]
if missing_sections:
    raise SystemExit("FAIL: Forex skill missing sections: " + ", ".join(missing_sections))
for marker in ("bis.org", "cftc.gov", "cmegroup.com", "federalreserve.gov"):
    if marker not in source_text:
        raise SystemExit("FAIL: Forex research references missing authoritative source: " + marker)
if len([line for line in case_text.splitlines() if line[:1].isdigit() and ". **" in line]) < 10:
    raise SystemExit("FAIL: Forex skill must include at least 10 validation cases")
if "status: research-backed; runtime integrations unverified" not in skill_text:
    raise SystemExit("FAIL: Forex skill must disclose that runtime data integrations are not yet verified")

security_skill = root / "skills" / "security-benchmark" / "SKILL.md"
security_reference = root / "skills" / "security-benchmark" / "references" / "DECEPTICON.md"
security_cases = root / "skills" / "security-benchmark" / "tests" / "CASES.md"
for required_file in (security_skill, security_reference, security_cases):
    if not required_file.is_file():
        raise SystemExit(f"FAIL: security benchmark skill asset missing: {required_file.relative_to(root)}")
security_text = security_skill.read_text(encoding="utf-8")
reference_text = security_reference.read_text(encoding="utf-8")
security_case_text = security_cases.read_text(encoding="utf-8")
for marker in ("102", "104", "98.08%", "vulnerability tags", "not Mills"):
    if marker.lower() not in (security_text + "\\n" + reference_text).lower():
        raise SystemExit("FAIL: Decepticon benchmark attribution or methodology missing: " + marker)
for marker in ("Scope the asset", "Prefer safe environments", "Do not generate exploit payloads", "Runtime truthfulness"):
    if marker not in security_text:
        raise SystemExit("FAIL: defensive security workflow missing: " + marker)
if len([line for line in security_case_text.splitlines() if line[:1].isdigit() and ". **" in line]) < 10:
    raise SystemExit("FAIL: security benchmark skill must include at least 10 validation cases")
index_text = (root / "skills" / "INDEX.md").read_text(encoding="utf-8")
if "Security Benchmark & Validation" not in index_text:
    raise SystemExit("FAIL: security benchmark skill is not registered in skills/INDEX.md")

everyday_skills = [
    ("business-prospecting", "US and Local Business Prospecting"),
    ("app-discovery-installation", "App Discovery and Installation"),
    ("browser-device-operator", "Browser and Virtual Device Operator"),
    ("unknown-tech-project-operations", "Unknown Tech Project Operations"),
    ("snapchat-lens-creator", "Snapchat Lens Creator"),
    ("sportybet-match-research", "SportyBet Match Research"),
    ("painting-and-business-estimates", "Painting and Small Business Estimates"),
    ("daily-messages-and-creative", "Daily Messages and Creative Content"),
    ("device-network-connectivity", "Device and Network Connectivity"),
]
for slug, title in everyday_skills:
    skill_path = root / "skills" / slug / "SKILL.md"
    if not skill_path.is_file():
        raise SystemExit(f"FAIL: everyday skill file missing: {skill_path.relative_to(root)}")
    skill_body = skill_path.read_text(encoding="utf-8")
    if not skill_body.startswith("---\n") or "version: 1.0.0" not in skill_body or "## Workflow" not in skill_body:
        raise SystemExit(f"FAIL: everyday skill metadata/workflow incomplete: {slug}")
    if title not in index_text:
        raise SystemExit(f"FAIL: everyday skill is not registered in skills/INDEX.md: {title}")

print("PASS: dynamic skill creation is enabled and the Forex skill has research references, workflow sections and test cases.")
