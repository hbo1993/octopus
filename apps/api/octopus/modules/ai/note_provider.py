"""Bounded note extraction contract. The model never receives graph access."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StringConstraints

NoteKind = Literal[
    "role",
    "task",
    "description",
    "pain",
    "metrics",
    "decision criteria",
    "decision process",
    "paper process",
    "competition",
    "champion",
    "economic buyer",
    "opportunity pain",
    "potential sponsor",
    "upcoming decision",
]

Excerpt = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class NoteCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    index: StrictInt
    kind: NoteKind
    subject: Excerpt
    value: Excerpt
    related: Excerpt | None
    due: Excerpt | None


class NoteExtraction(BaseModel):
    model_config = ConfigDict(extra="forbid")

    changes: list[NoteCandidate] = Field(max_length=10)
