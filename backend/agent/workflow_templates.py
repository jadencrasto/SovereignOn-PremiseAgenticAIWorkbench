"""Immutable built-in workflow definitions and read-only preview."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from backend.rag.local_documents import available_formats
from backend.rag.local_knowledge import KnowledgeConflict, Revision

Recipe = Literal['technical_document_analysis', 'compare_documented_requirements']
Attribute = Literal['temperature', 'pressure', 'inspection_interval', 'torque', 'requirements']
Format = Literal['txt', 'md', 'pdf', 'docx', 'xlsx']
Stage = Literal['Locate relevant passages', 'Check exact citations', 'Compare documented values',
                'Identify gaps and conflicts', 'Review the findings']
Copy = Annotated[str, StringConstraints(min_length=1, max_length=480)]
Question = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600)]
Equipment = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Version = Annotated[int, Field(ge=1, le=2**31 - 1)]
ATTRIBUTES = ('temperature', 'pressure', 'inspection_interval', 'torque', 'requirements')
FORMATS = ('txt', 'md', 'pdf', 'docx', 'xlsx')


class StrictModel(BaseModel):
    model_config = ConfigDict(strict=True, extra='forbid', frozen=True)


class Input(StrictModel):
    id: Literal['question', 'equipment', 'attribute']
    label: Copy
    kind: Literal['text', 'attribute']
    required: bool
    max_length: Literal[80, 600] | None = None

    @model_validator(mode='after')
    def validate_kind(self):
        expected = {'question': ('text', 600), 'equipment': ('text', 80), 'attribute': ('attribute', None)}
        if (self.kind, self.max_length) != expected[self.id]:
            raise ValueError('Invalid field type or bound.')
        return self


class Template(StrictModel):
    id: Recipe
    version: Version
    name: Copy
    purpose: Copy
    category: Literal['Technical documents'] = 'Technical documents'
    inputs: tuple[Input, ...] = Field(min_length=3, max_length=3)
    source_count: Literal[1, 2]
    formats: tuple[Format, ...] = Field(min_length=1, max_length=5)
    stages: tuple[Stage, ...] = Field(min_length=1, max_length=5)
    output: Copy
    limitations: Copy
    review: Copy
    deprecated: bool = False

    @model_validator(mode='after')
    def validate_recipe(self):
        compare = self.id == 'compare_documented_requirements'
        fields = {field.id: field.required for field in self.inputs}
        if fields != {'question': not compare, 'equipment': False, 'attribute': compare}:
            raise ValueError('Duplicate fields or invalid recipe requirements.')
        if self.source_count != (2 if compare else 1) or len(set(self.formats)) != len(self.formats):
            raise ValueError('Invalid source constraints.')
        if len(set(self.stages)) != len(self.stages):
            raise ValueError('Duplicate stages.')
        return self


def validated_catalog(*definitions: Template) -> tuple[Template, ...]:
    if len({row.id for row in definitions}) != len(definitions):
        raise ValueError('Duplicate workflow template ID.')
    return definitions


def _inputs(compare: bool) -> tuple[Input, ...]:
    return (
        Input(id='question', label='Technical question', kind='text', max_length=600, required=not compare),
        Input(id='attribute', label='Technical attribute', kind='attribute', required=compare),
        Input(id='equipment', label='Equipment identifier or context', kind='text', max_length=80, required=False),
    )


# Behavior changes require a new version. Definitions contain no dispatch instructions.
CATALOG = validated_catalog(
    Template(id='technical_document_analysis', version=1, name='Technical Document Analysis',
             purpose='Ask a bounded technical question about one registered document revision.',
             inputs=_inputs(False), source_count=1, formats=FORMATS,
             stages=('Locate relevant passages', 'Check exact citations', 'Identify gaps and conflicts', 'Review the findings'),
             output='Relevant documented information, exact citation locators, and gaps or conflicts where detected.',
             limitations='Bounded document analysis only. Engineering verification requires independent review.',
             review='Confirm the selected revision and review its evidence before using any findings.'),
    Template(id='compare_documented_requirements', version=1, name='Compare Documented Requirements',
             purpose='Compare a documented value, interval, limit or requirement across two registered revisions.',
             inputs=_inputs(True), source_count=2, formats=FORMATS,
             stages=('Locate relevant passages', 'Check exact citations', 'Compare documented values',
                     'Identify gaps and conflicts', 'Review the findings'),
             output='Values or requirements from each source, units and context where available, differences, and missing or conflicting information.',
             limitations='Documented differences do not establish non-compliance or confer authority on either source.',
             review='Review both exact sources, units and applicability before using any comparison.'),
)


class TemplateConfiguration(StrictModel):
    template_id: Recipe
    version: Version
    sources: tuple[Revision, ...] = Field(min_length=1, max_length=2, strict=False)
    question: Question | None = None
    equipment: Equipment | None = None
    attribute: Attribute | None = None


class TemplatePreparation(StrictModel):
    session_id: Annotated[str, StringConstraints(min_length=1, max_length=80)]
    turn_id: Annotated[str, StringConstraints(min_length=36, max_length=36)]
    configuration: TemplateConfiguration


class TemplateInvocation(StrictModel):
    configuration: TemplateConfiguration
    confirmed: bool
    expires_at: Annotated[int, Field(ge=1, le=2**53 - 1)]
    preview: Annotated[str, StringConstraints(pattern=r'^[0-9a-f]{64}$')]


class TemplateHistory(StrictModel):
    id: Recipe
    version: Version
    configuration_digest: Annotated[str, StringConstraints(pattern=r'^[0-9a-f]{64}$')]


class PreviewError(Exception):
    def __init__(self, status: int, detail: str):
        self.status = status
        self.detail = detail


def _public(template: Template, formats: set[str], knowledge_available: bool):
    supported = [kind for kind in template.formats if kind in formats]
    return {
        **template.model_dump(mode='json'), 'available_formats': supported,
        'availability': ('deprecated' if template.deprecated else
                         'available' if knowledge_available and supported else 'unavailable'),
        'attributes': ATTRIBUTES, 'execution': 'confirmation_required',
    }


def catalog_projection(knowledge_available: bool):
    formats = {'txt', 'md', *available_formats()}
    return [_public(template, formats, knowledge_available) for template in CATALOG]


def resolve_configuration(configuration: TemplateConfiguration, corpus, owner: str):
    template = next((item for item in CATALOG if item.id == configuration.template_id
                     and item.version == configuration.version), None)
    if template is None:
        raise PreviewError(404, 'This exact template version is unavailable.')
    descriptor = _public(template, {'txt', 'md', *available_formats()}, corpus is not None)
    if descriptor['availability'] != 'available':
        raise PreviewError(409, 'This template is unavailable for preview.')
    ids = [source.source_id for source in configuration.sources]
    if len(ids) != template.source_count or len(set(ids)) != len(ids):
        raise PreviewError(422, f'Select exactly {template.source_count} distinct registered document(s).')
    normalized = configuration.model_dump(exclude={'template_id', 'version', 'sources'}, exclude_none=True)
    for field in template.inputs:
        if field.required and field.id not in normalized:
            raise PreviewError(422, f'{field.label} is required.')

    try:
        scope = corpus.bind_scope(owner, ids)
        canonical = {source.source_id: source for source in scope.sources}
        inventory = {row['source_id']: row for row in corpus.status(owner)['sources']}
        selected = []
        for expected in configuration.sources:
            current = canonical[expected.source_id]
            row = inventory[expected.source_id]
            if ((current.revision, current.digest) != (expected.revision, expected.digest)
                    or (row['revision'], row['digest']) != (current.revision, current.digest)):
                raise KnowledgeConflict('Source changed')
            document = row.get('document')
            kind = document['format'] if document else row['label'].rsplit('.', 1)[-1].lower()
            if kind not in descriptor['available_formats'] or not row['passages']:
                raise PreviewError(422, 'Select a supported registered document with extractable passages.')
            selected.append({**current.model_dump(), 'format': kind})
        corpus.check_scope(owner, scope)
    except PermissionError:
        raise PreviewError(404, 'The selected registered documents are unavailable.') from None
    except (KeyError, KnowledgeConflict):
        raise PreviewError(409, 'A selected revision is absent or changed. Refresh the source list and explicitly reselect it.') from None
    return {'template': descriptor, 'inputs': normalized, 'sources': selected, 'state': 'preview_only'}, scope


def preview_configuration(configuration: TemplateConfiguration, corpus, owner: str):
    return resolve_configuration(configuration, corpus, owner)[0]


def recipe_question(configuration: TemplateConfiguration) -> str:
    if configuration.template_id == 'technical_document_analysis':
        return configuration.question
    attribute = {
        'temperature': 'operating temperatures', 'pressure': 'operating pressures',
        'inspection_interval': 'inspection intervals', 'torque': 'torque limits', 'requirements': 'requirements',
    }[configuration.attribute]
    return f'Compare {attribute} in the two registered documents.'
