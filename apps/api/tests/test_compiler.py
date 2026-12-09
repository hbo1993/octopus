"""Validator compiler tests, including the cases shared with the web app (fixtures/validation)."""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import text

from octopus.modules.ontology.compiler import (
    OptionSpec,
    PropertyDefSpec,
    compile_validator,
    get_compiled,
)
from octopus.platform.db import workspace_session
from octopus.platform.errors import NotFound, ValidationFailed
from tests.helpers import OwnerDB

CASES: list[dict[str, Any]] = json.loads(
    (
        Path(__file__).resolve().parents[3] / "fixtures" / "validation" / "property_cases.json"
    ).read_text(encoding="utf-8")
)
ALL_DATATYPES = (
    "short_text", "long_text", "number", "percentage", "money", "boolean",
    "date", "date_range", "single_select", "multi_select", "url", "user_ref",
)  # fmt: skip

TYPE_ID = uuid.uuid4()


def _spec(
    key: str,
    datatype: str,
    constraints: dict[str, Any] | None = None,
    options: list[dict[str, Any]] | None = None,
    **kw: Any,
) -> PropertyDefSpec:
    return PropertyDefSpec.model_validate(
        {
            "id": uuid.uuid4(),
            "key": key,
            "label": key.title(),
            "datatype": datatype,
            "required_for_complete": kw.pop("required_for_complete", False),
            "options": options or [],
            "constraints": constraints or {},
            "deprecated_at": None,
            **kw,
        }
    )


def _case_id(i: int, c: dict[str, Any]) -> str:
    return f"{i}-{c['datatype']}-{'ok' if c['valid'] else c.get('code', 'bad')}"


def test_fixture_covers_every_datatype() -> None:
    for dt in ALL_DATATYPES:
        subset = [c for c in CASES if c["datatype"] == dt]
        assert sum(c["valid"] for c in subset) >= 4, dt
        assert sum(not c["valid"] for c in subset) >= 4, dt
    for dt in ("money", "date_range", "user_ref"):  # M1.2 datatypes: at least 12 cases each
        assert sum(c["datatype"] == dt for c in CASES) >= 12, dt


@pytest.mark.parametrize("case", CASES, ids=[_case_id(i, c) for i, c in enumerate(CASES)])
def test_shared_fixture_cases(case: dict[str, Any]) -> None:
    compiled = compile_validator(
        TYPE_ID, [_spec("p", case["datatype"], case["constraints"], case.get("options"))]
    )
    existing = {"p": case["existing"]} if "existing" in case else None
    members = frozenset(uuid.UUID(m) for m in case.get("member_ids", []))
    if case["valid"]:
        out = compiled.validate_inputs({"p": case["input"]}, existing=existing, member_ids=members)
        assert out["p"] is not None
        assert out["p"].state == case["input"]["state"]
        return
    with pytest.raises(ValidationFailed) as exc:
        compiled.validate_inputs({"p": case["input"]}, existing=existing, member_ids=members)
    errors = exc.value.extra["errors"]
    assert len(errors) == 1
    assert errors[0]["code"] == case["code"]
    assert errors[0]["loc"][:2] == ["properties", "p"]


def test_unknown_property_rejected() -> None:
    compiled = compile_validator(TYPE_ID, [_spec("p", "short_text")])
    with pytest.raises(ValidationFailed) as exc:
        compiled.validate_inputs({"nope": {"state": "value", "value": "x"}})
    assert exc.value.extra["errors"][0]["code"] == "unknown_property"
    assert exc.value.extra["errors"][0]["loc"] == ["properties", "nope"]


def test_none_input_passes_through_as_clear() -> None:
    compiled = compile_validator(TYPE_ID, [_spec("p", "short_text")])
    assert compiled.validate_inputs({"p": None}) == {"p": None}


def test_malformed_envelope_rejected() -> None:
    compiled = compile_validator(TYPE_ID, [_spec("p", "short_text")])
    for bad in ({"state": "bogus"}, {"state": "value"}, {"state": "empty", "value": "x"}, "x"):
        with pytest.raises(ValidationFailed) as exc:
            compiled.validate_inputs({"p": bad})  # type: ignore[dict-item]
        assert exc.value.extra["errors"][0]["code"] == "invalid_input"


def test_errors_never_echo_values() -> None:
    secret = "SECRET-synthetic-value-123"
    compiled = compile_validator(
        TYPE_ID,
        [
            _spec("t", "short_text", {"max_length": 3}),
            _spec("n", "number"),
            _spec("u", "url"),
            _spec("s", "single_select", options=[]),
            _spec("m", "multi_select", options=[]),
            _spec("d", "date"),
        ],
    )
    inputs: dict[str, Any] = {k: {"state": "value", "value": secret} for k in ("t", "n", "u", "s")}
    inputs["m"] = {"state": "value", "value": [secret, secret]}
    inputs["d"] = {"state": "value", "value": {"date": secret, "precision": secret}}
    with pytest.raises(ValidationFailed) as exc:
        compiled.validate_inputs(inputs)
    assert len(exc.value.extra["errors"]) == 6
    assert secret not in str(exc.value.extra["errors"])
    assert secret not in str(exc.value)


def test_errors_never_echo_values_even_for_unknown_keys() -> None:
    compiled = compile_validator(TYPE_ID, [_spec("p", "short_text")])
    value = "ZZ-distinct-value-731"
    key = "zz_distinct_key_731"
    with pytest.raises(ValidationFailed) as exc:
        compiled.validate_inputs(
            {"p": {"state": "value", "value": 5}, key: {"state": "value", "value": value}}
        )
    errors = exc.value.extra["errors"]
    assert {e["code"] for e in errors} == {"invalid_type", "unknown_property"}
    for e in errors:
        assert set(e) == {"loc", "code", "msg"}
    assert value not in str(errors)
    assert key not in str(errors[0]) or errors[0]["loc"][1] == key  # values never; keys only in loc


_OPTS = [
    {"key": "a", "label": "A", "order": 1, "deprecated": False},
    {"key": "old", "label": "Old", "order": 2, "deprecated": True},
]


def test_deprecated_option_allowed_when_unchanged() -> None:
    compiled = compile_validator(
        TYPE_ID,
        [_spec("s", "single_select", options=_OPTS), _spec("m", "multi_select", options=_OPTS)],
    )
    sel = {"state": "value", "value": "old"}
    multi = {"state": "value", "value": ["a", "old"]}
    out = compiled.validate_inputs({"s": sel, "m": multi}, existing={"s": "old", "m": ["old"]})
    assert out["s"] is not None
    with pytest.raises(ValidationFailed):
        compiled.validate_inputs({"s": sel}, existing={"s": "a"})
    with pytest.raises(ValidationFailed):
        compiled.validate_inputs({"s": sel})
    with pytest.raises(ValidationFailed):  # newly adding a deprecated key to a multi-select
        compiled.validate_inputs({"m": multi}, existing={"m": ["a"]})


def test_complete_counts_none_and_empty_as_answered() -> None:
    compiled = compile_validator(
        TYPE_ID,
        [
            _spec("a", "short_text", required_for_complete=True),
            _spec("b", "boolean", required_for_complete=True),
            _spec("c", "number", required_for_complete=True),
            _spec("d", "url"),
        ],
    )
    assert not compiled.is_complete({})
    active = {"a": {"state": "value"}, "b": {"state": "none"}}
    assert not compiled.is_complete(active)
    active["c"] = {"state": "empty"}
    assert compiled.is_complete(active)
    assert compiled.is_complete({**active, "d": {"state": "value"}})


async def _seed(owner_db: OwnerDB) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    user = await owner_db.insert_user(f"{uuid.uuid4().hex[:8]}@synthetic.test")
    ws = await owner_db.insert_workspace("Synthetic Compiler", user)
    nt = uuid.uuid4()
    async with owner_db.connect(ws, user) as conn:
        await conn.execute(
            text(
                "INSERT INTO node_type (workspace_id, id, key, label, created_by, updated_by) "
                "VALUES (:ws, :nt, 'person', 'Person', :u, :u)"
            ),
            {"ws": ws, "nt": nt, "u": user},
        )
        await _add_def(conn, ws, nt, user, "title")
    return user, ws, nt


async def _add_def(conn: Any, ws: uuid.UUID, nt: uuid.UUID, user: uuid.UUID, key: str) -> None:
    await conn.execute(
        text(
            "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, datatype, "
            "created_by, updated_by) VALUES (:ws, gen_random_uuid(), :nt, :k, :k, 'short_text', "
            ":u, :u)"
        ),
        {"ws": ws, "nt": nt, "u": user, "k": key},
    )


async def test_cache_invalidates_on_revision_bump(owner_db: OwnerDB) -> None:
    user, ws, nt = await _seed(owner_db)
    async with workspace_session(ws, user) as s:
        first = await get_compiled(s, ws, nt)
    async with workspace_session(ws, user) as s:
        assert await get_compiled(s, ws, nt) is first
    async with owner_db.connect(ws, user) as conn:
        await _add_def(conn, ws, nt, user, "extra")
    async with workspace_session(ws, user) as s:  # no bump yet: cached compilation is reused
        assert await get_compiled(s, ws, nt) is first
    async with owner_db.connect(ws, user) as conn:
        await conn.execute(
            text("UPDATE workspace SET ontology_revision = ontology_revision + 1 WHERE id = :ws"),
            {"ws": ws},
        )
    async with workspace_session(ws, user) as s:
        second = await get_compiled(s, ws, nt)
    assert second is not first
    second.validate_inputs({"extra": {"state": "value", "value": "x"}})
    with pytest.raises(ValidationFailed):
        first.validate_inputs({"extra": {"state": "value", "value": "x"}})


async def test_get_compiled_unknown_or_foreign_type_not_found(owner_db: OwnerDB) -> None:
    user_a, ws_a, nt_a = await _seed(owner_db)
    user_b, ws_b, _ = await _seed(owner_db)
    async with workspace_session(ws_b, user_b) as s:
        with pytest.raises(NotFound):
            await get_compiled(s, ws_b, uuid.uuid4())
        with pytest.raises(NotFound):
            await get_compiled(s, ws_b, nt_a)
    async with workspace_session(ws_a, user_a) as s:
        with pytest.raises(NotFound):
            await get_compiled(s, ws_b, nt_a)


async def test_get_compiled_skips_deprecated_defs_and_reads_options(owner_db: OwnerDB) -> None:
    user, ws, nt = await _seed(owner_db)
    async with owner_db.connect(ws, user) as conn:
        await conn.execute(
            text(
                "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, datatype, "
                "options, deprecated_at, created_by, updated_by) VALUES (:ws, gen_random_uuid(), "
                ":nt, 'gone', 'Gone', 'short_text', NULL, now(), :u, :u)"
            ),
            {"ws": ws, "nt": nt, "u": user},
        )
        await conn.execute(
            text(
                "INSERT INTO property_def (workspace_id, id, node_type_id, key, label, datatype, "
                "options, created_by, updated_by) VALUES (:ws, gen_random_uuid(), :nt, 'role', "
                "'Role', 'single_select', CAST(:o AS jsonb), :u, :u)"
            ),
            {"ws": ws, "nt": nt, "u": user, "o": json.dumps(_OPTS)},
        )
    async with workspace_session(ws, user) as s:
        compiled = await get_compiled(s, ws, nt)
    assert compiled.keys == {"title", "role"}
    assert "gone" not in compiled.keys
    assert isinstance(OptionSpec.model_validate(_OPTS[0]), OptionSpec)
    props = compiled.json_schema()["properties"]
    assert props["role"]["title"] == "Role"
    compiled.validate_inputs({"role": {"state": "value", "value": "a"}})
    with pytest.raises(ValidationFailed):
        compiled.validate_inputs({"gone": {"state": "value", "value": "x"}})


def test_json_schema_per_mode() -> None:
    compiled = compile_validator(
        TYPE_ID,
        [
            _spec("title", "short_text", required_for_complete=True),
            _spec("score", "percentage"),
            _spec("kind", "single_select", options=_OPTS),
            _spec("tags", "multi_select", options=_OPTS),
            _spec("start", "date"),
            _spec("site", "url"),
            _spec("active", "boolean"),
        ],
    )
    draft, complete = compiled.json_schema("draft"), compiled.json_schema("complete")
    assert set(draft["properties"]) == {"title", "score", "kind", "tags", "start", "site", "active"}
    assert not draft.get("required")
    assert complete["required"] == ["title"]

    def value_schema(schema: dict[str, Any], key: str) -> dict[str, Any]:
        node = schema["properties"][key]
        if "anyOf" in node:
            node = next(n for n in node["anyOf"] if "discriminator" in n)
        ref = node["discriminator"]["mapping"]["value"]
        return schema["$defs"][ref.rsplit("/", 1)[1]]["properties"]["value"]

    assert value_schema(draft, "title")["maxLength"] == 500
    assert value_schema(draft, "score")["pattern"] == "^-?[0-9]+(\\.[0-9]+)?$"
    assert value_schema(draft, "kind")["enum"] == ["a"]
    assert value_schema(draft, "tags")["type"] == "array"
    assert value_schema(draft, "start")["required"] == ["date", "precision"]
    assert value_schema(draft, "site")["format"] == "uri"
    assert value_schema(draft, "active")["type"] == "boolean"


def test_complete_mode_requires_required_properties() -> None:
    compiled = compile_validator(
        TYPE_ID, [_spec("title", "short_text", required_for_complete=True)]
    )
    compiled.validate_inputs({})
    with pytest.raises(ValidationFailed) as exc:
        compiled.validate_inputs({}, mode="complete")
    assert exc.value.extra["errors"][0]["code"] == "required"
    compiled.validate_inputs({"title": {"state": "none"}}, mode="complete")


@pytest.mark.parametrize(
    ("datatype", "raw", "canonical"),
    [
        ("number", "007", "7"),
        ("number", "-0", "0"),
        ("number", "-0.0", "0"),
        ("number", "-00.00", "0"),
        ("number", "1.50", "1.5"),
        ("number", "2.0", "2"),
        ("number", "0.0", "0"),
        ("number", "00.5", "0.5"),
        ("number", "-0.50", "-0.5"),
        ("number", "100", "100"),
        ("number", "10.010", "10.01"),
        ("percentage", "100.0", "100"),
        ("percentage", "007.50", "7.5"),
        ("percentage", "-0", "0"),
    ],
)
def test_decimals_are_canonicalized(datatype: str, raw: str, canonical: str) -> None:
    compiled = compile_validator(TYPE_ID, [_spec("p", datatype)])
    out = compiled.validate_inputs({"p": {"state": "value", "value": raw}})["p"]
    assert out is not None and out.model_dump() == {"state": "value", "value": canonical}


def test_text_values_are_not_canonicalized() -> None:
    compiled = compile_validator(TYPE_ID, [_spec("p", "short_text")])
    out = compiled.validate_inputs({"p": {"state": "value", "value": "007.50"}})["p"]
    assert out is not None and out.model_dump()["value"] == "007.50"


def test_unknown_key_errors_do_not_echo_long_or_odd_keys() -> None:
    compiled = compile_validator(TYPE_ID, [_spec("p", "short_text")])
    long_key = "k" * 5000
    odd_key = "Bad Key\u0000!"
    with pytest.raises(ValidationFailed) as exc:
        compiled.validate_inputs(
            {long_key: {"state": "none"}, odd_key: {"state": "none"}, "ok_key": {"state": "none"}}
        )
    errors = exc.value.extra["errors"]
    assert {e["code"] for e in errors} == {"unknown_property"}
    text = str(errors)
    assert long_key not in text and "Bad Key" not in text
    assert all(len(part) <= 63 for e in errors for part in e["loc"])
    assert any(e["loc"] == ["properties", "ok_key"] for e in errors)  # legitimate key is kept


@pytest.mark.parametrize(
    ("raw", "canonical"),
    [("1250000.00", "1250000"), ("007.50", "7.5"), ("-0.00", "0"), ("1500.0", "1500")],
)
def test_money_amount_is_canonicalized(raw: str, canonical: str) -> None:
    compiled = compile_validator(TYPE_ID, [_spec("p", "money")])
    currency = "JPY" if raw == "1500.0" else "CHF"  # trailing zeros never count as decimals
    out = compiled.validate_inputs(
        {"p": {"state": "value", "value": {"amount": raw, "currency": currency}}}
    )["p"]
    assert out is not None
    assert out.model_dump()["value"] == {"amount": canonical, "currency": currency}


def test_user_ref_without_member_ids_is_never_a_member() -> None:
    compiled = compile_validator(TYPE_ID, [_spec("p", "user_ref")])
    assert compiled.has_user_ref
    member = uuid.uuid4()
    value = {"state": "value", "value": str(member)}
    with pytest.raises(ValidationFailed) as exc:
        compiled.validate_inputs({"p": value})
    assert exc.value.extra["errors"][0]["code"] == "not_a_member"
    compiled.validate_inputs({"p": value}, member_ids=frozenset({member}))
    assert not compile_validator(TYPE_ID, [_spec("p", "money")]).has_user_ref


def test_new_datatype_errors_never_echo_values() -> None:
    secret = "SECRET-synthetic-value-456"
    compiled = compile_validator(
        TYPE_ID, [_spec("m", "money"), _spec("r", "date_range"), _spec("u", "user_ref")]
    )
    with pytest.raises(ValidationFailed) as exc:
        compiled.validate_inputs(
            {
                "m": {"state": "value", "value": {"amount": secret, "currency": secret}},
                "r": {"state": "value", "value": {"from": {"status": secret}, "to": secret}},
                "u": {"state": "value", "value": secret},
            }
        )
    assert len(exc.value.extra["errors"]) == 3
    assert secret not in str(exc.value.extra["errors"])


def test_json_schema_for_money_date_range_user_ref() -> None:
    compiled = compile_validator(
        TYPE_ID,
        [
            _spec("fee", "money", {"currencies": ["CHF", "EUR"]}),
            _spec("any_fee", "money"),
            _spec("period", "date_range"),
            _spec("owner", "user_ref"),
        ],
    )
    schema = compiled.json_schema()

    def value_schema(key: str) -> dict[str, Any]:
        node = schema["properties"][key]
        node = next(n for n in node["anyOf"] if "discriminator" in n)
        ref = node["discriminator"]["mapping"]["value"]
        return schema["$defs"][ref.rsplit("/", 1)[1]]["properties"]["value"]

    fee = value_schema("fee")
    assert fee["required"] == ["amount", "currency"]
    assert fee["additionalProperties"] is False
    assert fee["properties"]["currency"]["enum"] == ["CHF", "EUR"]
    assert value_schema("any_fee")["properties"]["currency"]["pattern"] == "^[A-Z]{3}$"
    period = value_schema("period")
    assert period["required"] == ["from", "to"]
    to_statuses = period["properties"]["to"]["anyOf"][1]["properties"]["status"]["enum"]
    assert to_statuses == ["open", "unknown"]
    from_statuses = period["properties"]["from"]["anyOf"][1]["properties"]["status"]["enum"]
    assert from_statuses == ["unknown"]
    assert value_schema("owner")["format"] == "uuid"
