"""Pick a graph icon for each proposed node type.

Claude chooses an icon key from the curated set while it scans the file; the local analyser,
and any type Claude left without one, get an icon from the type's name. Built-in kinds always
use their own icon. An administrator can still change it in the schema review.
"""

from __future__ import annotations

import re
from typing import Final

from octopus.modules.bootstrap.models import NodeTypeProposal, SchemaProposal
from octopus.platform.icons import ICON_KEYS

# First match wins: more specific words come before general ones.
_BY_WORD: Final[tuple[tuple[tuple[str, ...], str], ...]] = (
    (("ministry", "government", "authority", "agency", "department", "regulator"), "landmark"),
    (
        (
            "person",
            "people",
            "contact",
            "employee",
            "stakeholder",
            "consultant",
            "contractor",
            "member",
            "staff",
            "worker",
            "sponsor",
            "champion",
            "lead",
            "manager",
            "director",
            "executive",
        ),
        "user",
    ),
    (("partner", "alliance", "vendor", "supplier"), "handshake"),
    (
        ("company", "organization", "organisation", "client", "firm", "account", "employer"),
        "building-2",
    ),
    (("team", "committee", "board", "group", "unit", "squad"), "users"),
    (("role", "position", "function"), "user-cog"),
    (
        ("project", "workstream", "programme", "program", "engagement", "initiative"),
        "folder-kanban",
    ),
    (("use case", "usecase", "ai", "model", "agent"), "sparkles"),
    (("database", "dataset", "data source", "table"), "database"),
    (("system", "platform", "server", "infrastructure"), "server"),
    (("application", "app", "tool", "software"), "app-window"),
    (("product", "deliverable", "asset"), "package"),
    (("contract", "agreement", "sow", "nda"), "file-signature"),
    (("invoice", "purchase order"), "receipt"),
    (("budget", "cost", "price", "funding", "payment"), "banknote"),
    (("kpi", "metric", "indicator", "measure"), "chart-line"),
    (("risk", "threat", "security"), "shield"),
    (("issue", "problem", "incident", "defect", "bug", "blocker"), "triangle-alert"),
    (("policy", "policies", "regulation", "law", "compliance", "standard"), "scale"),
    (("decision", "ruling"), "gavel"),
    (("requirement", "criteria", "checklist", "action item"), "clipboard-list"),
    (("document", "report", "memo", "proposal", "presentation", "deck"), "file-text"),
    (("knowledge", "documentation", "wiki", "guideline"), "book-open"),
    (("training", "course", "education", "school", "university"), "graduation-cap"),
    (("certification", "award", "achievement"), "award"),
    (("interaction", "conversation", "relationship", "collaboration"), "message-square"),
    (("email", "communication", "newsletter"), "mail"),
    (("call",), "phone"),
    (("idea", "insight", "hypothesis"), "lightbulb"),
    (("goal", "objective", "target"), "target"),
    (("country", "countries", "region", "market"), "globe"),
    (("location", "site", "office", "city", "cities", "address"), "map-pin"),
    (("plant", "factory", "factories", "facility", "facilities", "operations"), "factory"),
    (("service", "maintenance", "support"), "wrench"),
    (("launch", "release", "rollout"), "rocket"),
    (("cloud",), "cloud"),
    (("network", "integration", "interface", "api"), "network"),
    (("category", "categories", "label", "topic", "theme", "tag"), "tag"),
    (("layer", "capability", "capabilities", "domain"), "layers"),
)


def guess_icon(node: NodeTypeProposal) -> str | None:
    """An icon from the type's kind or name; None when nothing fits."""
    if node.is_event:
        return "calendar"
    if node.is_milestone:
        return "flag"
    if node.ref == "opportunity":
        return "target"
    text = node.label.casefold()
    for words, icon in _BY_WORD:
        if any(re.search(rf"\b{re.escape(w)}(s|es)?\b", text) for w in words):
            return icon
    if node.has_power_interest:
        return "user"
    return None


def suggest_icons(proposal: SchemaProposal) -> None:
    """Fix built-in icons and fill in an icon for each new type that has none."""
    for node in proposal.node_types:
        if (
            node.is_event
            or node.is_milestone
            or node.ref == "opportunity"
            or node.icon is None
            or node.icon not in ICON_KEYS
        ):
            node.icon = guess_icon(node)
