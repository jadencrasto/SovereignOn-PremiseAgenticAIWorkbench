import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../api/client';
import { listWorkflowTemplates, previewWorkflowTemplate, workflowRequestMessage,
  type HistoricalTemplateContext, type TemplateConfiguration, type TemplateInputs, type TemplatePreview, type TemplateSource } from '../../api/workflows';
import type { LocalSubmission } from './localTurns';

const control = 'rounded-md border border-slate-300 px-3 py-1.5 text-sm focus-visible:outline focus-visible:outline-blue-700 disabled:opacity-50';
const keyOf = (item: { id: string; version: number }) => `${item.id}@${item.version}`;
const sourceKey = ({ source_id, revision, digest }: Pick<TemplateSource, 'source_id' | 'revision' | 'digest'>) =>
  JSON.stringify([source_id, revision, digest]);
const fieldText = (value: string) => value.replaceAll('_', ' ');
const formatOf = (source: TemplateSource) => source.document?.format ?? source.label.split('.').at(-1)?.toLowerCase() ?? '';

export function WorkflowTemplates({ sources, historicalContext, knowledgeAvailable, contextKey, prepareSession, onConfirm, onClose }: {
  sources?: TemplateSource[];
  historicalContext?: HistoricalTemplateContext;
  knowledgeAvailable: boolean;
  contextKey: string;
  prepareSession: (signal: AbortSignal) => Promise<string>;
  onConfirm: (command: LocalSubmission) => boolean;
  onClose: () => void;
}) {
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof listWorkflowTemplates>>['templates']>();
  const [catalogError, setCatalogError] = useState('');
  const [reload, setReload] = useState(0);
  const [templateKey, setTemplateKey] = useState<string>();
  const template = catalog?.find(item => keyOf(item) === templateKey);
  const historicalDefinition = historicalContext && catalog?.find(item => keyOf(item) === keyOf(historicalContext.template));
  const [values, setValues] = useState<TemplateInputs>({});
  const [selected, setSelected] = useState<TemplateSource[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ result: TemplatePreview; context: string;
    session: string; turn: string; configuration: TemplateConfiguration }>();
  const request = useRef<AbortController | null>(null);
  const session = useRef<string | undefined>(undefined);
  const confirmed = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    setCatalogError('');
    setCatalog(undefined);
    void listWorkflowTemplates(controller.signal).then(result => {
      if (!controller.signal.aborted) setCatalog(result.templates);
    }).catch(failure => {
      if (!controller.signal.aborted) setCatalogError(workflowRequestMessage(failure, 'Templates could not be loaded.'));
    });
    return () => controller.abort();
  }, [reload, knowledgeAvailable]);
  useEffect(() => () => request.current?.abort(), []);

  const invalidate = useCallback(() => {
    request.current?.abort();
    request.current = null;
    setPending(false);
    setError('');
    setPreview(undefined);
    confirmed.current = false;
  }, []);

  const options = sources?.filter(source => source.passages > 0 &&
    template?.available_formats.includes(formatOf(source))) ?? [];
  const stale = Boolean(sources && selected.some(source => !options.some(row =>
    sourceKey(row) === sourceKey(source) && formatOf(row) === formatOf(source))));
  const available = knowledgeAvailable && template?.availability === 'available';
  const currentPreview = available && !stale && preview?.context === contextKey ? preview : undefined;
  const expired = !!currentPreview && Date.now() >= currentPreview.result.expires_at * 1000;
  const ready = available && !!sources;
  const busy = pending && Boolean(request.current && !request.current.signal.aborted);

  // Unknown inventory pauses confirmation. Only an authoritative mismatch retires the preparation.
  useEffect(invalidate, [available, contextKey, invalidate, stale]);
  useEffect(() => { if (currentPreview) previewHeading.current?.focus(); }, [currentPreview]);

  async function requestPreview(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || !template || !sources || (request.current && !request.current.signal.aborted)) return;
    invalidate();
    const inputs: TemplateInputs = {};
    for (const field of template.inputs) {
      const value = values[field.id]?.trim();
      if (field.required && !value) {
        setError(`${field.label} is required.`);
        return;
      }
      if (value) inputs[field.id] = value;
    }
    if (stale || selected.length !== template.source_count) {
      setError(`Select ${template.source_count} current, distinct registered document(s).`);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    try {
      const sessionId = session.current ?? await prepareSession(controller.signal);
      if (controller.signal.aborted) return;
      session.current = sessionId;
      const turn = crypto.randomUUID();
      const configuration = { template_id: template.id, version: template.version,
        sources: selected.map(({ source_id, revision, digest }) => ({ source_id, revision, digest })), ...inputs };
      const result = await previewWorkflowTemplate(configuration, sessionId, turn, controller.signal);
      if (!controller.signal.aborted && request.current === controller) {
        if (result.state === 'confirmation_required' && keyOf(result.template) === keyOf(template) &&
            result.sources.length === selected.length &&
            result.sources.every((source, index) => sourceKey(source) === sourceKey(selected[index]) &&
              source.format === formatOf(selected[index]))) {
          setPreview({ result, context: contextKey, session: sessionId, turn, configuration });
        } else setError('The response did not match the selected template version.');
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        if (failure instanceof ApiError && failure.status === 409) {
          setSelected([]);
          setError('The template or a source revision changed. Refresh Registered sources and explicitly reselect current revisions.');
        } else if (failure instanceof ApiError && (failure.status === 404 || failure.status === 503) &&
                   typeof failure.data?.detail === 'string') {
          setError(failure.data.detail);
        } else setError(workflowRequestMessage(failure, 'The preview could not be loaded.'));
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  }

  function confirm() {
    if (!currentPreview || !ready || confirmed.current) return;
    const { result, configuration, session: sessionId, turn } = currentPreview;
    if (Date.now() >= result.expires_at * 1000) {
      invalidate();
      setError('Template preview expired. Prepare a new preview.');
      return;
    }
    confirmed.current = true;
    const started = onConfirm({ session_id: sessionId, turn_id: turn, attempt: 1, message: result.objective, model: result.model ?? '',
      workflow_template: { configuration, confirmed: true, expires_at: result.expires_at, preview: result.preview } });
    // Only a declined handoff can release this preview's confirmation.
    if (started === false) confirmed.current = false;
  }

  return <section id="workflow-template-panel" aria-labelledby="workflow-template-heading"
    className="absolute inset-y-0 left-0 z-30 w-full max-w-xl space-y-4 overflow-y-auto border-r border-slate-300 bg-white p-4 text-sm shadow-xl"
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 id="workflow-template-heading" ref={heading} tabIndex={-1} className="text-lg font-semibold">Templates</h2>
      <button type="button" className={control} onClick={onClose}>Close templates</button>
    </header>
    {historicalContext && <section aria-label="Historical workflow context" className="space-y-1 border-b border-slate-200 pb-3">
      <h3 className="font-semibold">Historical workflow context</h3>
      <p>{historicalContext.template.id} · Version {historicalContext.template.version}</p>
      <p>{catalog ? historicalDefinition?.availability === 'available' ? 'This exact version is available to select.'
        : historicalDefinition?.availability === 'deprecated' ? 'This historical version is deprecated.'
        : 'This historical version is unavailable.' : 'Historical template availability is unconfirmed.'}</p>
      <p className="break-words">{historicalContext.objective}</p>
      {historicalContext.sources.length > 0 && <ul aria-label="Historical source revisions" className="list-disc pl-5">
        {historicalContext.sources.map(source => <li key={source.source_id} className="break-all">
          {source.label} · {source.source_id} · Revision {source.revision}{source.digest && <> · Digest {source.digest}</>}
          {!source.digest ? ' · Historical digest unavailable'
            : sources && !sources.some(row => row.source_id === source.source_id && row.revision === source.revision &&
              row.digest === source.digest && row.passages > 0) && ' · Historical revision unavailable'}
        </li>)}
      </ul>}
      <p>Choose a current template and sources, and enter the required fields. The previous configuration is unavailable for restoration.</p>
    </section>}
    {catalogError ? <div><p role="alert">{catalogError}</p>
      <button type="button" className={control} onClick={() => setReload(value => value + 1)}>Retry catalog</button></div>
      : !catalog ? <p role="status">Loading templates…</p> : !catalog.length ? <p>No templates are available.</p> :
      <fieldset className="space-y-3"><legend className="font-medium">Choose a template</legend>
        {catalog.map(item => <label className="flex gap-2 border-b border-slate-200 pb-2" key={keyOf(item)}>
          <input type="radio" name="workflow-template" checked={templateKey === keyOf(item)}
            onChange={() => { invalidate(); setTemplateKey(keyOf(item)); setValues({}); setSelected([]); }} />
          <span><strong>{item.name}</strong> · Version {item.version} · {item.availability}
            <span className="block">{item.purpose}</span></span>
        </label>)}
      </fieldset>}
    {template && <form noValidate onSubmit={requestPreview} className="space-y-3">
      <p>{template.output}</p><p>{template.limitations}</p>
      <p>Available registered formats · {template.available_formats.map(format => format.toUpperCase()).join(', ') || 'None'}</p>
      <fieldset disabled={!ready} className="space-y-3">
        <legend className="font-medium">Configuration</legend>
        {template.inputs.map(field => <label className="block space-y-1" key={field.id}>
          <span>{field.label}{field.required ? ' (required)' : ' (optional)'}</span>
          {field.kind === 'attribute' ? <select required={field.required} className={control + ' block'}
            value={values[field.id] ?? ''} onChange={event => { invalidate(); setValues({ ...values, [field.id]: event.target.value }); }}>
            <option value="">Choose an attribute</option>
            {template.attributes.map(attribute => <option key={attribute} value={attribute}>{fieldText(attribute)}</option>)}
          </select> : <input required={field.required} maxLength={field.max_length ?? undefined}
            className={control + ' block w-full'} value={values[field.id] ?? ''}
            onChange={event => { invalidate(); setValues({ ...values, [field.id]: event.target.value }); }} />}
        </label>)}
        <fieldset className="space-y-2"><legend className="font-medium">Select {template.source_count} registered document(s)</legend>
          {!sources ? <p role="status">Registered source inventory is loading or unavailable.</p>
            : !options.length ? <p>No eligible registered document revisions. Import a document using Registered sources.</p> : null}
          {stale && <div><p role="alert">A selected revision changed or is unavailable. Reselect the exact revisions.</p>
            <button type="button" className={control} onClick={() => { invalidate(); setSelected([]); }}>Clear selection</button></div>}
          {options.map(source => {
            const key = sourceKey(source);
            const checked = selected.some(item => sourceKey(item) === key);
            return <label className="flex gap-2 break-all" key={key}>
              <input type="checkbox" checked={checked} disabled={!checked && selected.length >= template.source_count}
                onChange={event => {
                  invalidate();
                  setSelected(event.target.checked ? [...selected, source] : selected.filter(item => sourceKey(item) !== key));
                }} />
              {source.label} · Revision {source.revision}
            </label>;
          })}
        </fieldset>
        <button type="submit" className={control} disabled={busy || stale}>Preview template</button>
      </fieldset>
      {!ready && <p role="status">Preview requires an available template and confirmed Local Knowledge inventory.</p>}
      {busy && <p role="status">Preparing preview…</p>}
      {error && <p role="alert">{error}</p>}
    </form>}
    {currentPreview && (() => {
      const { result } = currentPreview;
      return <section className="space-y-2 rounded border border-slate-300 p-3" aria-label="Template preview">
        <h3 ref={previewHeading} tabIndex={-1} className="font-semibold">{result.template.name} · Version {result.template.version}</h3>
        <p role="status">{expired ? 'Template preview expired. Prepare a new preview.' : ready
          ? 'Template preview ready. Review before confirming.' : 'Confirming requires a current registered source inventory.'}</p>
        <p>{result.objective}</p>
        <p>{result.model ? 'Configured local model · ' + result.model : 'Deterministic comparison · no model inference'}</p>
        <p>Optional context is displayed here for review. The comparison uses its selected attribute.</p>
        <dl>{result.template.inputs.map(field => result.inputs[field.id] &&
          <div key={field.id}><dt className="font-medium">{field.label}</dt><dd className="break-words">{result.inputs[field.id]}</dd></div>)}</dl>
        <ul>{result.sources.map(source => <li key={source.source_id}>{source.label} · Revision {source.revision} · {source.format.toUpperCase()}</li>)}</ul>
        <ol className="list-decimal pl-5">{result.template.stages.map(stage => <li key={stage}>{stage}</li>)}</ol>
        <p>{result.template.output}</p><p>{result.template.limitations}</p><p>{result.template.review}</p>
        <button type="button" className={control} disabled={!ready || expired} onClick={confirm}>Confirm and run template</button>
      </section>;
    })()}
  </section>;
}
