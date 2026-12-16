"""Turn an uploaded file into plain text lines and tables.

Every format becomes one normalized text. Source quotes are verified against that text, so a
spreadsheet row is rendered as one line (``Header: value | Header: value``) and keeps its
cells as a table for deterministic schema inference. Uploaded files are untrusted: sizes,
archive members, rows and pages are bounded before anything is parsed.
"""

from __future__ import annotations

import csv
import io
import re
import zipfile
from dataclasses import dataclass, field
from datetime import date, datetime, time
from typing import Final
from xml.etree.ElementTree import Element

from defusedxml import ElementTree as SafeTree
from defusedxml.common import DefusedXmlException

from octopus.platform.errors import ValidationFailed

MAX_FILE_BYTES: Final = 10 * 1024 * 1024
MAX_TEXT: Final = 1_000_000
MAX_UNZIPPED: Final = 30 * 1024 * 1024
MAX_MEMBER: Final = 20 * 1024 * 1024
MAX_ZIP_ENTRIES: Final = 5000
MAX_SHEETS: Final = 50
MAX_ROWS: Final = 5000
MAX_COLUMNS: Final = 60
MAX_PDF_PAGES: Final = 500
MAX_CELL: Final = 1000
SECTION_LENGTH: Final = 10_000

FORMATS: Final = ("txt", "md", "csv", "tsv", "xlsx", "docx", "pptx", "pdf")
_CONTROL = re.compile("[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff]")
_SPACES = re.compile("[ \t\u00a0]+")
_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"


@dataclass
class Table:
    name: str
    headers: list[str]
    rows: list[list[str]]
    # Offset of each rendered row line in the document text.
    row_offsets: list[int] = field(default_factory=lambda: list[int]())


@dataclass
class Document:
    text: str
    tables: list[Table]


def clean_line(value: str) -> str:
    return _SPACES.sub(" ", _CONTROL.sub(" ", value)).strip()


def _cell(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, datetime):
        return value.date().isoformat() if value.time() == time() else value.isoformat(" ")
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return clean_line(str(value).replace("\n", " "))[:MAX_CELL]


def _decode(data: bytes) -> str:
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1")


class _Builder:
    def __init__(self) -> None:
        self.parts: list[str] = []
        self.length = 0
        self.tables: list[Table] = []

    def line(self, value: str) -> int:
        offset = self.length
        self.parts.append(value + "\n")
        self.length += len(value) + 1
        if self.length > MAX_TEXT:
            raise ValidationFailed(
                f"The file has more than {MAX_TEXT:,} characters of text. Split it and import "
                "each part.",
                code="file_too_large",
            )
        return offset

    def text_block(self, raw: str) -> None:
        for line in raw.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
            self.line(clean_line(line)) if line.strip() else self.line("")

    def table(self, name: str, grid: list[list[str]]) -> None:
        grid = [row[:MAX_COLUMNS] for row in grid if any(cell for cell in row)]
        if not grid:
            return
        if len(self.tables) >= MAX_SHEETS:
            raise ValidationFailed(f"The file has more than {MAX_SHEETS} tables.")
        width = max(len(row) for row in grid)
        headers = [cell or f"Column {index + 1}" for index, cell in enumerate(grid[0])]
        headers += [f"Column {index + 1}" for index in range(len(headers), width)]
        _dedupe(headers)
        rows = [row + [""] * (width - len(row)) for row in grid[1:]]
        if len(rows) > MAX_ROWS:
            raise ValidationFailed(f"The table {name} has more than {MAX_ROWS:,} rows.")
        table = Table(name=name, headers=headers, rows=rows)
        self.line(f"## Table: {name}")
        for row in rows:
            rendered = " | ".join(
                f"{header}: {value}" for header, value in zip(headers, row, strict=True) if value
            )
            table.row_offsets.append(self.line(rendered))
        self.line("")
        self.tables.append(table)

    def build(self) -> Document:
        text = "".join(self.parts).strip("\n")
        if not text.strip():
            raise ValidationFailed("The file has no readable text.", code="empty_file")
        return Document(text=text + "\n", tables=self.tables)


def _dedupe(headers: list[str]) -> None:
    seen: dict[str, int] = {}
    for index, header in enumerate(headers):
        key = header.casefold()
        if key in seen:
            seen[key] += 1
            headers[index] = f"{header} {seen[key]}"
        else:
            seen[key] = 1


def _zip(data: bytes) -> zipfile.ZipFile:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise ValidationFailed("The file is damaged or not in the stated format.") from None
    members = archive.infolist()
    if (
        len(members) > MAX_ZIP_ENTRIES
        or sum(m.file_size for m in members) > MAX_UNZIPPED
        or any(m.file_size > MAX_MEMBER for m in members)
    ):
        raise ValidationFailed("The file expands to more content than Octopus can import.")
    return archive


def _xml(archive: zipfile.ZipFile, name: str) -> Element:
    try:
        return SafeTree.fromstring(archive.read(name), forbid_dtd=True)
    except (DefusedXmlException, SafeTree.ParseError):
        raise ValidationFailed("The file contains XML Octopus does not accept.") from None


def _docx(data: bytes, out: _Builder) -> None:
    archive = _zip(data)
    try:
        body = _xml(archive, "word/document.xml").find(f"{_W}body")
    except KeyError:
        raise ValidationFailed("The file is not a Word document.") from None
    if body is None:
        return
    tables = 0
    for block in body:
        if block.tag == f"{_W}p":
            out.text_block("".join(node.text or "" for node in block.iter(f"{_W}t")))
        elif block.tag == f"{_W}tbl":
            tables += 1
            grid = [
                [
                    clean_line(" ".join(node.text or "" for node in cell.iter(f"{_W}t")))[:MAX_CELL]
                    for cell in row.iter(f"{_W}tc")
                ]
                for row in block.iter(f"{_W}tr")
            ]
            out.table(f"Table {tables}", grid)


def _slide_number(name: str) -> int:
    match = re.search(r"(\d+)\.xml$", name)
    return int(match.group(1)) if match else 0


def _pptx(data: bytes, out: _Builder) -> None:
    archive = _zip(data)
    slides = sorted(
        (n for n in archive.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)),
        key=_slide_number,
    )
    if not slides:
        raise ValidationFailed("The file is not a PowerPoint presentation.")
    for name in slides:
        out.line(f"## Slide {_slide_number(name)}")
        for paragraph in _xml(archive, name).iter(f"{_A}p"):
            out.text_block("".join(node.text or "" for node in paragraph.iter(f"{_A}t")))
        out.line("")


def _xlsx(data: bytes, out: _Builder) -> None:
    from openpyxl import load_workbook

    _zip(data).close()  # bound the archive before openpyxl expands it
    try:
        book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception:
        raise ValidationFailed("The file is damaged or not an Excel workbook.") from None
    try:
        for sheet in book.worksheets[: MAX_SHEETS + 1]:
            grid: list[list[str]] = []
            for row in sheet.iter_rows(values_only=True):
                if len(grid) > MAX_ROWS + 1:
                    raise ValidationFailed(
                        f"The sheet {sheet.title} has more than {MAX_ROWS:,} rows."
                    )
                grid.append([_cell(value) for value in row[:MAX_COLUMNS]])
            out.table(clean_line(sheet.title) or "Sheet", grid)
    finally:
        book.close()


_SENTENCE_END: Final = re.compile(r"[.!?:;]\s*$")
_CONTINUES: Final = (",", "(", "/", "&", "-", "\u2013")


def unwrap_lines(raw: str) -> str:
    """Join lines a PDF wrapped mid-sentence, so each sentence is one line.

    PDF text keeps the page's visual line breaks. A line joins the previous one only when the
    previous line does not end a sentence and the new line starts in lower case, or the
    previous line ends with a connector. Headings, names and list items stay on their own lines.
    """
    out: list[str] = []
    for line in raw.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        stripped = line.strip()
        previous = out[-1].rstrip() if out else ""
        if (
            stripped
            and previous
            and not _SENTENCE_END.search(previous)
            and (stripped[:1].islower() or previous.endswith(_CONTINUES))
        ):
            out[-1] = f"{previous} {stripped}"
        else:
            out.append(line)
    return "\n".join(out)


def _pdf(data: bytes, out: _Builder) -> None:
    from pypdf import PdfReader

    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            raise ValidationFailed("Remove the password from the PDF before importing it.")
        if len(reader.pages) > MAX_PDF_PAGES:
            raise ValidationFailed(f"The PDF has more than {MAX_PDF_PAGES} pages.")
        for number, page in enumerate(reader.pages, start=1):
            out.line(f"## Page {number}")
            out.text_block(unwrap_lines(page.extract_text() or ""))
            out.line("")
    except ValidationFailed:
        raise
    except Exception:
        raise ValidationFailed("The PDF is damaged or cannot be read.") from None


def file_format(filename: str) -> str:
    extension = filename.rsplit(".", 1)[-1].casefold() if "." in filename else ""
    if extension == "markdown":
        extension = "md"
    if extension not in FORMATS:
        raise ValidationFailed(
            "Import a .txt, .md, .csv, .tsv, .xlsx, .docx, .pptx or .pdf file.",
            code="unsupported_format",
        )
    return extension


def parse(filename: str, data: bytes) -> Document:
    if not data:
        raise ValidationFailed("The file is empty.", code="empty_file")
    if len(data) > MAX_FILE_BYTES:
        raise ValidationFailed("Import a file of 10 MB or less.", code="file_too_large")
    kind = file_format(filename)
    out = _Builder()
    if kind in ("txt", "md"):
        out.text_block(_decode(data))
    elif kind in ("csv", "tsv"):
        text = _decode(data)
        delimiter = "\t" if kind == "tsv" else _sniff(text)
        grid = [
            [_cell(cell) for cell in row]
            for row in csv.reader(io.StringIO(text), delimiter=delimiter)
        ]
        out.table(filename.rsplit(".", 1)[0] or "Table", grid)
    elif kind == "xlsx":
        _xlsx(data, out)
    elif kind == "docx":
        _docx(data, out)
    elif kind == "pptx":
        _pptx(data, out)
    else:
        _pdf(data, out)
    return out.build()


def _sniff(text: str) -> str:
    try:
        return csv.Sniffer().sniff(text[:4096], delimiters=",;\t").delimiter
    except csv.Error:
        return ","


def sections(text: str, length: int = SECTION_LENGTH) -> list[tuple[int, str]]:
    """Split at line boundaries; offsets are code points in the document text."""
    out: list[tuple[int, str]] = []
    start = 0
    while start < len(text):
        end = min(start + length, len(text))
        if end < len(text):
            boundary = text.rfind("\n", start + length // 2, end)
            if boundary != -1:
                end = boundary + 1
        out.append((start, text[start:end]))
        start = end
    return out
