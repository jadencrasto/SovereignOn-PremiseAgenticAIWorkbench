"""Deterministic comparison of bounded, already-extracted local source text."""

from difflib import SequenceMatcher
from typing import TYPE_CHECKING

from backend.multimodal.text_file import TextFileError

if TYPE_CHECKING:
    from backend.rag.local_knowledge import Source


MAX_COMPARISON_LINES = 512
_KINDS = {'insert': 'added', 'delete': 'removed', 'replace': 'modified'}


def _source_lines(source: 'Source') -> list[str]:
    if source.document and source.document.format == 'xlsx':
        raise TextFileError('Spreadsheet comparison is unavailable. Worksheet-aware alignment is required.', status=422)
    if source.document and source.document.warnings:
        raise TextFileError('Comparison requires complete extraction. Review the source extraction warnings.', status=422)
    if not source.text.strip() or not source.passages:
        raise TextFileError('The source has no comparable text.', status=422)
    lines = source.text.split('\n')
    if len(lines) > MAX_COMPARISON_LINES:
        raise TextFileError('The source exceeds the 512-line comparison limit.', status=422)
    return lines


def _identity(source: 'Source') -> dict:
    format_name = source.document.format if source.document else (
        'md' if source.label.lower().endswith('.md') else 'txt'
    )
    return {**source.reference(), 'label': source.label, 'format': format_name}


def _excerpt(source: 'Source', lines: list[str], start: int, end: int) -> list[dict]:
    rows = []
    for index in range(start, end):
        line = index + 1
        locator = source.locator(line)
        rows.append({'line': line, 'text': lines[index], **({'document_locator': locator} if locator else {})})
    return rows


def compare_extracted_sources(first: 'Source', second: 'Source') -> dict:
    before, after = _source_lines(first), _source_lines(second)
    changes = []
    unchanged_lines = 0
    for tag, a_start, a_end, b_start, b_end in SequenceMatcher(None, before, after, autojunk=False).get_opcodes():
        if tag == 'equal':
            unchanged_lines += a_end - a_start
            continue
        changes.append({
            'id': f'change-{len(changes) + 1}',
            'kind': _KINDS[tag],
            'first': _excerpt(first, before, a_start, a_end),
            'second': _excerpt(second, after, b_start, b_end),
        })
    return {'first': _identity(first), 'second': _identity(second), 'changes': changes,
            'unchanged_lines': unchanged_lines}
