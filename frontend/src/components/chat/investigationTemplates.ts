/** Optional fields for reported observations in the transient investigation. */

import { evidenceKey, type Selection } from './InvestigationEvidence';

export const FIELD_STATES = {
  unentered: 'Not entered', known: 'Known value', unknown: 'Unknown',
  unavailable: 'Not available', notApplicable: 'Not applicable',
} as const;
export type ValueState = keyof typeof FIELD_STATES;
export type TemplateValue = { state: ValueState; raw: string; unit: string };
export const EMPTY_VALUE: TemplateValue = { state: 'unentered', raw: '', unit: '' };

type FieldDefinition = { id: string; version: number; label: string; description: string; maxLength: number };
export type TemplateField = FieldDefinition & (
  { kind: 'short-text' | 'observation' | 'date-time-text' } |
  { kind: 'measurement'; unitMaxLength: number } |
  { kind: 'status'; options: readonly string[] }
);
type Section = { id: string; label: string; fields: readonly TemplateField[] };
type TemplateDefinition = { id: string; version: number; name: string; description: string; category: string; sections: readonly Section[] };

function text(id: string, label: string, description: string, kind: 'short-text' | 'observation' | 'date-time-text' = 'short-text'): TemplateField {
  return { id, version: 1, label, description, kind, maxLength: kind === 'observation' ? 1000 : kind === 'date-time-text' ? 120 : 160 };
}

function measurement(id: string, label: string, description: string): TemplateField {
  return { id, version: 1, label, description, kind: 'measurement', maxLength: 64, unitMaxLength: 48 };
}

// Shared field definitions retain the same meaning and input contract in each template using them.
const manufacturer = text('manufacturer', 'Manufacturer', 'Record the manufacturer if known. Use Equipment type or description for the model.');
const maintenanceAt = text('intervention-time', 'Reported intervention date or time', 'Enter the reported maintenance date, time or approximate wording.', 'date-time-text');
const maintenance = text('recent-maintenance', 'Recent maintenance or intervention', 'Record any recent work as reported.', 'observation');
const changes = text('reported-changes', 'Reported operating changes', 'Describe any change in conditions reported by the operator.', 'observation');
const environment = text('environment', 'Environmental observations', 'Record surrounding conditions as reported.', 'observation');
const leakage = text('leakage', 'Reported leakage', 'Describe any reported leakage and where it was observed.', 'observation');
const vibration = measurement('observed-vibration', 'Measured vibration', 'Enter the reported reading and its original unit, if supplied.');
const operatingState: TemplateField = {
  id: 'operating-state', version: 1, label: 'Reported operating state', description: 'Choose the state reported at the observation time.',
  kind: 'status', maxLength: 32, options: ['Operating', 'Starting', 'Stopped', 'Standby', 'Intermittent', 'Other reported state'],
};

export const INVESTIGATION_TEMPLATES = [
  {
    id: 'general-equipment', version: 1, name: 'General Equipment Investigation', category: 'General equipment',
    description: 'Additional context for any equipment investigation.', sections: [
      { id: 'identification', label: 'Identification', fields: [manufacturer] },
      { id: 'observations', label: 'Reported observations', fields: [operatingState, environment] },
      { id: 'context', label: 'Maintenance context', fields: [maintenance, maintenanceAt, changes] },
    ],
  },
  {
    id: 'centrifugal-pump', version: 1, name: 'Centrifugal Pump Investigation', category: 'Centrifugal pump',
    description: 'Pump configuration, reported readings and operating observations.', sections: [
      { id: 'identification', label: 'Identification and configuration', fields: [manufacturer,
        text('pump-driver', 'Driver or motor identifier', 'Record the driver tag or model as supplied.'),
        text('pump-fluid', 'Service or fluid', 'Record the reported service or fluid.'),
        text('pump-connections', 'Suction and discharge configuration', 'Describe the known connection or line arrangement.', 'observation')] },
      { id: 'observations', label: 'Operating observations', fields: [operatingState,
        measurement('pump-flow', 'Pump flow', 'Enter the reported flow reading.'),
        measurement('pump-suction-pressure', 'Suction pressure', 'Enter the reported suction-side reading.'),
        measurement('pump-discharge-pressure', 'Discharge pressure', 'Enter the reported discharge-side reading.'),
        measurement('pump-fluid-temperature', 'Fluid temperature', 'Enter the reported fluid temperature.'), vibration,
        text('pump-noise', 'Pump noise', 'Record audible symptoms as reported.', 'observation'), leakage,
        text('pump-seal-bearing', 'Seal or bearing observations', 'Describe what was reported at the seal or bearings.', 'observation')] },
      { id: 'context', label: 'Operating and maintenance context', fields: [maintenance, maintenanceAt, changes] },
    ],
  },
  {
    id: 'electric-motor', version: 1, name: 'Electric Motor Investigation', category: 'Electric motor',
    description: 'Reported motor identification, electrical readings and load context.', sections: [
      { id: 'identification', label: 'Identification and ratings', fields: [manufacturer,
        measurement('motor-rated-power', 'Rated motor power', 'Copy the recorded rating and its original unit.'),
        measurement('motor-rated-voltage', 'Rated motor voltage', 'Copy the recorded rating and its original unit.'),
        text('motor-load', 'Driven equipment or load', 'Record the identified load and its reported operating condition.', 'observation')] },
      { id: 'observations', label: 'Operating observations', fields: [operatingState,
        measurement('motor-current', 'Observed motor current', 'Enter the reported current reading.'),
        measurement('motor-voltage', 'Observed motor voltage', 'Enter the reported voltage reading.'),
        measurement('motor-winding-temperature', 'Winding temperature', 'Enter the reported winding reading.'),
        measurement('motor-bearing-temperature', 'Bearing temperature', 'Enter the reported bearing reading.'), vibration,
        text('motor-visible-condition', 'Noise, smell or visible condition', 'Describe observed symptoms as reported.', 'observation'),
        text('motor-trips', 'Start, stop or trip observations', 'Record what was observed or reported.', 'observation')] },
      { id: 'context', label: 'Environment and maintenance', fields: [maintenance, maintenanceAt, environment] },
    ],
  },
  {
    id: 'heat-exchanger', version: 1, name: 'Heat Exchanger Investigation', category: 'Heat exchanger',
    description: 'Record sides explicitly and keep each side’s reported readings separate.', sections: [
      { id: 'identification', label: 'Stream identification', fields: [manufacturer,
        text('exchanger-side-a', 'Side A designation and service', 'Enter the document or site designation and reported service for the first side.'),
        text('exchanger-side-b', 'Side B designation and service', 'Enter the document or site designation and reported service for the second side.')] },
      { id: 'side-a', label: 'Side A readings', fields: [
        measurement('exchanger-side-a-inlet-temperature', 'Side A inlet temperature', 'Enter the reported inlet reading for the designated side A.'),
        measurement('exchanger-side-a-outlet-temperature', 'Side A outlet temperature', 'Enter the reported outlet reading for the designated side A.'),
        measurement('exchanger-side-a-pressure', 'Side A pressure', 'Enter the reported pressure for the designated side A.'),
        measurement('exchanger-side-a-flow', 'Side A flow', 'Enter the reported flow for the designated side A.')] },
      { id: 'side-b', label: 'Side B readings', fields: [
        measurement('exchanger-side-b-inlet-temperature', 'Side B inlet temperature', 'Enter the reported inlet reading for the designated side B.'),
        measurement('exchanger-side-b-outlet-temperature', 'Side B outlet temperature', 'Enter the reported outlet reading for the designated side B.'),
        measurement('exchanger-side-b-pressure', 'Side B pressure', 'Enter the reported pressure for the designated side B.'),
        measurement('exchanger-side-b-flow', 'Side B flow', 'Enter the reported flow for the designated side B.')] },
      { id: 'context', label: 'Operating observations and maintenance', fields: [operatingState,
        measurement('exchanger-differential-pressure', 'Reported differential pressure', 'Enter a supplied differential reading and use the existing context field for measurement locations.'),
        leakage, text('exchanger-visible-condition', 'Visible condition or fouling', 'Record reported signs or visible conditions.', 'observation'),
        maintenance, maintenanceAt, changes] },
    ],
  },
  {
    id: 'pressure-vessel', version: 1, name: 'Pressure Vessel Investigation', category: 'Pressure vessel',
    description: 'Reported vessel service, readings and observation history.', sections: [
      { id: 'identification', label: 'Identification and reference context', fields: [manufacturer,
        text('vessel-service', 'Vessel service or contents', 'Record the contents and service as reported.'),
        text('vessel-document-reference', 'Reported document references', 'Record document identifiers here. Use evidence collection for exact excerpts.', 'observation')] },
      { id: 'observations', label: 'Reported observations', fields: [operatingState,
        measurement('vessel-pressure', 'Reported vessel pressure', 'Enter the reported vessel pressure reading.'),
        measurement('vessel-temperature', 'Reported vessel temperature', 'Enter the reported vessel temperature reading.'),
        text('vessel-visible-condition', 'Corrosion or visible condition', 'Record the observed location and description as reported.', 'observation'), leakage] },
      { id: 'context', label: 'Maintenance and inspection history', fields: [maintenance, maintenanceAt,
        text('vessel-inspection-history', 'Reported inspection history', 'Record the history supplied by the investigator.', 'observation')] },
    ],
  },
] as const satisfies readonly TemplateDefinition[];

export type InvestigationTemplate = typeof INVESTIGATION_TEMPLATES[number];
export const DEFAULT_TEMPLATE = INVESTIGATION_TEMPLATES[0];
export const DEFAULT_TEMPLATE_ID = DEFAULT_TEMPLATE.id;
export type TemplateIdentity = { id: string; version: number };
type StoredValue = { field: TemplateField; template: TemplateIdentity; value: TemplateValue; associations?: Selection[] };
export type TemplateValues = Record<string, StoredValue>;
export const MAX_FIELD_ASSOCIATIONS = 3;
export const MAX_TEMPLATE_ASSOCIATIONS = 12;
export type ValueEdit = { kind: 'state'; state: ValueState } | { kind: 'raw' | 'unit'; text: string };

export const fieldKey = (field: TemplateField) => `${field.id}@${field.version}:${field.kind}`;

export function updateTemplateValue(field: TemplateField, current: TemplateValue, edit: ValueEdit): TemplateValue {
  if (edit.kind === 'state') {
    return { ...current, state: edit.state === 'known' && !current.raw.trim() ? 'unentered' : edit.state };
  }
  if (edit.kind === 'unit') {
    return field.kind === 'measurement' ? { ...current, unit: edit.text.slice(0, field.unitMaxLength) } : current;
  }
  const raw = edit.text.slice(0, field.maxLength);
  if (field.kind === 'status' && raw && !field.options.includes(raw)) return current;
  return { ...current, raw, state: raw.trim() ? 'known' : 'unentered' };
}

export function invalidMeasurement(field: TemplateField, value: TemplateValue) {
  if (field.kind !== 'measurement' || value.state !== 'known') return false;
  const raw = value.raw.trim();
  return !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(Number(raw));
}

export const templateKey = (template: TemplateIdentity) => `${template.id}@${template.version}`;

function fieldIssue(field: TemplateField, value: TemplateValue) {
  if (!value || !Object.hasOwn(FIELD_STATES, value.state) || typeof value.raw !== 'string' || typeof value.unit !== 'string' ||
      value.raw.length > field.maxLength || value.unit.length > (field.kind === 'measurement' ? field.unitMaxLength : 0) ||
      (field.kind === 'status' && value.raw && !field.options.includes(value.raw)) ||
      (value.state === 'known' && !value.raw.trim())) return 'The field state or value was outside its supported format.';
  return invalidMeasurement(field, value) ? 'Enter a finite number without units in the value field. The original text is retained for correction.' : undefined;
}

export function inspectTemplate(selected: TemplateIdentity | null, values: TemplateValues,
  catalog: readonly TemplateDefinition[] = INVESTIGATION_TEMPLATES) {
  const matches = selected ? catalog.filter(template => template.id === selected.id && template.version === selected.version) : [];
  const template = matches.length === 1 ? matches[0] : undefined;
  const active = template?.sections.flatMap(section => section.fields) ?? [];
  const issue = selected !== null && !template ? 'The selected template ID or version is unavailable.'
    : new Set(active.map(field => field.id)).size !== active.length ? 'The selected template contains duplicate field IDs.' : undefined;
  const activeKeys = new Set(active.map(fieldKey));
  const validRows = new Map<string, { field: TemplateField; template: TemplateDefinition; value: TemplateValue; associations: Selection[] }>();
  let isolated = 0;
  let associationCount = 0;
  for (const [key, row] of Object.entries(values)) {
    const origin = catalog.find(item => item.id === row?.template?.id && item.version === row?.template?.version);
    const field = origin?.sections.flatMap(section => section.fields).find(item => fieldKey(item) === key);
    const links = row?.associations ?? [];
    if (!origin || !field || !row?.field || fieldKey(row.field) !== key || !row.value ||
        typeof row.value.raw !== 'string' || typeof row.value.unit !== 'string' || !Object.hasOwn(FIELD_STATES, row.value.state) ||
        row.value.raw.length > field.maxLength || row.value.unit.length > (field.kind === 'measurement' ? field.unitMaxLength : 0) ||
        !Array.isArray(links) || links.length > MAX_FIELD_ASSOCIATIONS || associationCount + links.length > MAX_TEMPLATE_ASSOCIATIONS ||
        links.some(item => !item?.reference || !item.citation) || new Set(links.map(item => evidenceKey(item.reference))).size !== links.length) {
      isolated++;
      continue;
    }
    associationCount += links.length;
    validRows.set(key, { field, template: origin, value: row.value, associations: links });
  }
  const sections = (issue ? [] : template?.sections ?? []).map(section => ({ ...section, fields: section.fields.map(field => {
    const row = validRows.get(fieldKey(field));
    const value = row?.value ?? EMPTY_VALUE;
    return { field, value, warning: fieldIssue(field, value), associations: row?.associations ?? [] };
  }) }));
  const retained = [...validRows].sort(([a], [b]) => a.localeCompare(b)).filter(([key, { value, associations }]) => !activeKeys.has(key) &&
    (value.state !== 'unentered' || value.raw || value.unit || associations.length)).map(([, row]) => ({
      ...row, warning: fieldIssue(row.field, row.value),
    }));
  return { template, issue, sections, retained, isolated };
}

export type TemplateInspection = ReturnType<typeof inspectTemplate>;
