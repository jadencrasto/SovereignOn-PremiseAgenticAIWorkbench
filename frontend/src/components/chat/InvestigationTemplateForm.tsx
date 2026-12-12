import type { ReactNode } from 'react';
import { evidenceKey, position, type Selection } from './InvestigationEvidence';
import { FIELD_STATES, INVESTIGATION_TEMPLATES, MAX_FIELD_ASSOCIATIONS, MAX_TEMPLATE_ASSOCIATIONS, fieldKey, templateKey,
  type TemplateIdentity, type TemplateField, type TemplateInspection, type TemplateValue, type ValueEdit, type ValueState } from './investigationTemplates';

const controlClass = 'min-w-0 rounded border p-1';

function FieldControl({ field, value, warning, onEdit, children }: {
  field: TemplateField; value: TemplateValue; warning?: string; onEdit: (edit: ValueEdit) => void; children?: ReactNode;
}) {
  const editable = value.state === 'known' || (value.state === 'unentered' && !value.raw.trim());
  return <fieldset className="min-w-0 space-y-1 rounded border p-2">
    <legend className="font-medium">{field.label}</legend>
    <p>{field.description}</p>
    <label className="grid gap-1">{field.label} status
      <select className={controlClass} value={value.state} onChange={event => {
        const state = event.target.value;
        if (Object.hasOwn(FIELD_STATES, state)) onEdit({ kind: 'state', state: state as ValueState });
      }}>
        {(Object.keys(FIELD_STATES) as ValueState[]).map(state => <option key={state} value={state}
          disabled={state === 'known' && !value.raw.trim()}>{FIELD_STATES[state]}</option>)}
      </select>
    </label>
    {editable ? <>
      <label className="grid gap-1">{field.label} value
        {field.kind === 'status' ? <select className={controlClass} value={value.raw}
          onChange={event => onEdit({ kind: 'raw', text: event.target.value })}>
          <option value="">Choose a reported state</option>
          {field.options.map(option => <option key={option}>{option}</option>)}
        </select> : field.kind === 'observation' ? <textarea className={controlClass} rows={2} maxLength={field.maxLength}
          value={value.raw} onChange={event => onEdit({ kind: 'raw', text: event.target.value })} />
          : <input className={controlClass} maxLength={field.maxLength} value={value.raw} aria-invalid={Boolean(warning) || undefined}
            inputMode={field.kind === 'measurement' ? 'decimal' : undefined}
            onChange={event => onEdit({ kind: 'raw', text: event.target.value })} />}
      </label>
      {field.kind === 'measurement' && <label className="grid gap-1">{field.label} unit (optional)
        <input className={controlClass} maxLength={field.unitMaxLength} value={value.unit}
          onChange={event => onEdit({ kind: 'unit', text: event.target.value })} />
      </label>}
    </> : (value.raw || value.unit) && <p className="whitespace-pre-wrap break-words">
      Earlier entry retained · {value.raw}{value.unit && ` · unit ${value.unit}`}
    </p>}
    {warning && <p role="status">{warning}</p>}
    {children}
  </fieldset>;
}

function FieldValue({ value, warning }: { value: TemplateValue; warning?: string }) {
  return <>
    <p className="whitespace-pre-wrap break-words">{warning ? 'Invalid input' : FIELD_STATES[value.state]}
      {(value.raw || value.unit) && ` · ${value.state === 'known' ? 'Entered value' : 'Retained text'} ${value.raw}`}
      {value.unit && ` · unit ${value.unit}`}</p>
    {warning && <p role="status">{warning}</p>}
  </>;
}

function RetainedFields({ inspection, associations }: { inspection: TemplateInspection;
  associations: (field: TemplateField, items: Selection[]) => ReactNode }) {
  return inspection.retained.length > 0 && <details className="rounded border p-2">
    <summary className="cursor-pointer font-medium">Retained values from other templates ({inspection.retained.length})</summary>
    <dl className="space-y-2">
      {inspection.retained.map(item => <div key={fieldKey(item.field)} className="break-words">
        <dt className="font-medium">{item.field.label} · {item.template.name} · Version {item.template.version}</dt>
        <dd><FieldValue value={item.value} warning={item.warning} />{associations(item.field, item.associations)}</dd>
      </div>)}
    </dl>
  </details>;
}

function AssociationRows({ items, render, onRemove }: { items: Selection[]; render: (item: Selection) => ReactNode;
  onRemove?: (key: string) => void }) {
  return items.length > 0 && <ul className="space-y-1">{items.map(item => <li key={evidenceKey(item.reference)}>
    {render(item)}
    {onRemove && <button className="underline" type="button" onClick={() => onRemove(evidenceKey(item.reference))}>Remove association</button>}
  </li>)}</ul>;
}

export function InvestigationTemplateForm({ selected, inspection, choices, count, checking, error, canRevalidate, renderAssociation,
  onSelect, onEdit, onAssociate, onRemove, onRevalidate }: {
  selected: TemplateIdentity | null; inspection: TemplateInspection; choices: Selection[]; count: number;
  checking: boolean; error: boolean; canRevalidate: boolean; renderAssociation: (item: Selection) => ReactNode;
  onSelect: (identity: TemplateIdentity | null) => void; onEdit: (field: TemplateField, edit: ValueEdit) => void;
  onAssociate: (field: TemplateField, key: string) => void; onRemove: (field: TemplateField, key: string) => void;
  onRevalidate: () => void;
}) {
  const { template, issue, sections, isolated } = inspection;
  const associations = (field: TemplateField, items: Selection[]) => <AssociationRows items={items}
    render={renderAssociation} onRemove={key => onRemove(field, key)} />;
  return <section aria-label="Equipment investigation template" className="space-y-2 border-t pt-2">
    <h3 className="font-semibold">Equipment investigation template</h3>
    <label className="grid max-w-md gap-1">Select investigation template
      <select className={controlClass} value={selected ? templateKey(selected) : ''} onChange={event => {
        const next = INVESTIGATION_TEMPLATES.find(item => templateKey(item) === event.target.value);
        if (next) onSelect({ id: next.id, version: next.version });
        else if (!event.target.value) onSelect(null);
      }}>
        <option value="">No template</option>
        {issue && selected && !template && <option value={templateKey(selected)}>Unavailable template</option>}
        {INVESTIGATION_TEMPLATES.map(item => <option key={templateKey(item)} value={templateKey(item)}>{item.name}</option>)}
      </select>
    </label>
    {issue && <p role="alert">{issue} Choose a supported template before generating a report.</p>}
    {!!isolated && <p role="alert">{isolated} unsupported or out-of-bounds field records are isolated.</p>}
    {count > 0 && <button type="button" className="underline disabled:opacity-50" disabled={checking || !canRevalidate}
      onClick={onRevalidate}>Revalidate template evidence</button>}
    {checking && <p role="status">Checking exact template evidence…</p>}
    {error && <p role="alert">Template evidence could not be verified. Unconfirmed excerpts are withheld.</p>}
    {template && !issue && <div className="space-y-2" key={templateKey(template)}>
      <p><strong>{template.name}</strong> · Version {template.version}</p>
      <p>{template.description} These fields are optional and record unverified information.</p>
      <p>Link current collected passages only when they are relevant to a field. A link does not verify the entered value.</p>
      {sections.map(section => <details className="rounded border p-2" key={section.id}>
        <summary className="cursor-pointer font-medium">{section.label}</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          {section.fields.map(row => <FieldControl key={fieldKey(row.field)} field={row.field}
            value={row.value} warning={row.warning} onEdit={edit => onEdit(row.field, edit)}>
            {associations(row.field, row.associations)}
            {choices.length > 0 && <details><summary className="cursor-pointer">Link collected evidence</summary>
              <p>Up to {MAX_FIELD_ASSOCIATIONS} links per field and {MAX_TEMPLATE_ASSOCIATIONS} in this investigation.</p>
              {choices.map(item => {
                const key = evidenceKey(item.reference);
                const linked = row.associations.some(prior => evidenceKey(prior.reference) === key);
                return <label key={key} className="block"><input type="checkbox" checked={linked}
                  disabled={linked || count >= MAX_TEMPLATE_ASSOCIATIONS || row.associations.length >= MAX_FIELD_ASSOCIATIONS}
                  onChange={event => { if (event.target.checked) onAssociate(row.field, key); }} />{' '}
                  Link {row.field.label} to {item.citation.label} · revision {item.reference.revision} · {position(item.citation)}</label>;
              })}
            </details>}
          </FieldControl>)}
        </div>
      </details>)}
    </div>}
    <RetainedFields inspection={inspection} associations={associations} />
  </section>;
}

export function hasTemplateEntry(row: TemplateInspection['sections'][number]['fields'][number]) {
  return row.value.state !== 'unentered' || Boolean(row.value.raw || row.value.unit || row.associations.length || row.warning);
}

export function ReportTemplateDetails({ inspection, renderAssociation }: { inspection: TemplateInspection;
  renderAssociation: (item: Selection) => ReactNode }) {
  const { template, sections, retained, isolated } = inspection;
  if (!template && !retained.length && !isolated) return null;
  const notEntered = sections.flatMap(section => section.fields.filter(row => !hasTemplateEntry(row))
    .map(row => ({ key: fieldKey(row.field), label: `${section.label} · ${row.field.label}` })));
  return <section className="space-y-2 border-t pt-2">
    <h4 className="font-semibold">Equipment-Specific Investigation Details</h4>
    {template && <p>{template.name} · {template.id} · Version {template.version}</p>}
    <p>Investigator-entered information is unverified. Associated passages are document references.</p>
    {!!isolated && <p role="status">{isolated} unsupported or out-of-bounds field records were isolated from this report.</p>}
    {sections.map(section => {
      const rows = section.fields.filter(hasTemplateEntry);
      return rows.length > 0 && <section key={section.id}><h5 className="font-medium">{section.label}</h5>
        <dl className="space-y-2">{rows.map(row => <div key={fieldKey(row.field)}>
          <dt className="font-medium">{row.field.label}</dt><dd><FieldValue value={row.value} warning={row.warning} />
            <AssociationRows items={row.associations} render={renderAssociation} /></dd>
        </div>)}</dl>
      </section>;
    })}
    {notEntered.length > 0 && <details><summary className="cursor-pointer">Optional fields not entered ({notEntered.length})</summary>
      <ul>{notEntered.map(item => <li key={item.key}>{item.label}</li>)}</ul>
    </details>}
    <RetainedFields inspection={inspection} associations={(_, items) => <AssociationRows items={items} render={renderAssociation} />} />
  </section>;
}
