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
if not system_prompt.is_file() or "## dynamic skill creation and use" not in system_prompt.read_text(encoding="utf-8"):
    raise SystemExit("FAIL: the primary Mills/Favour system prompt does not enable skill creation and use")
print("PASS: both agents receive dynamic skill creation, tool discovery, versioning, validation and authorized form workflow instructions.")
