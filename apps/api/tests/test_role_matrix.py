from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

from octopus.modules.commands.policy import POLICY, ROLES, role_allows

FIXTURE = Path(__file__).parent / "fixtures" / "role_matrix.yaml"


def load_matrix() -> dict[str, dict[str, Any]]:
    data: dict[str, Any] = yaml.safe_load(FIXTURE.read_text())
    return data["commands"]


def test_policy_table_matches_role_matrix_fixture() -> None:
    matrix = load_matrix()
    assert set(POLICY) == set(matrix), "POLICY keys and role_matrix.yaml rows must match"
    for name, row in matrix.items():
        policy = POLICY[name]
        assert policy.ai_exposure == row["ai"], name
        if row["requires"] == "org_creator":
            assert policy.required_role == "org_creator", name
            assert all(row[role] == "allow" for role in ROLES), name
            continue
        assert row["requires"] == "workspace_role", name
        for role in ROLES:
            expected = row[role] == "allow"
            assert role_allows(role, policy.required_role) is expected, (name, role)
