import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { ApiError, apiRequest } from '../../api/client';
import type { ComparisonSource } from './DocumentComparison';
import { InvestigationReport, reportReviewState, type ReportCheck, type ReportProps } from './InvestigationReport';
import { applyPlanEdit, ConclusionRecords, ConclusionWorkspace, conclusionSummary, historicalAttribution, type Entry, type Plan, type PlanEditor } from './InvestigationConclusion';
import { ConclusionSuggestionPanel, useConclusionSuggestions, type Suggestion } from './ConclusionSuggestions';
import { InvestigationLibrary, InvestigationPersistenceControls, recordFields as fields, savedFields,
  useInvestigationPersistence, type PersistenceSession, type WorkingRecord } from './InvestigationPersistence';
import { SavedComparisonPanel, SavedEvidencePanel, SavedReportInputs, useInvestigationAssociations } from './InvestigationAssociations';
import { SavedInvestigationPlan, useSavedInvestigationPlan } from './SavedInvestigationPlan';
import { SavedConclusionSuggestions, useSavedConclusionSuggestions } from './SavedConclusionSuggestions';
import { SavedFinalInvestigationReport, useFinalInvestigationReport } from './SavedFinalInvestigationReport';
import { HistoricalComparisonPanel, useHistoricalComparison, type CrossSuggestion } from './HistoricalComparison';
import { HistoricalInvestigations, useHistoricalInvestigations } from './HistoricalInvestigations';
import { CrossDocumentConsistency, type ComparisonProgress } from './CrossDocumentConsistency';
import { InvestigationTemplateForm, ReportTemplateDetails, hasTemplateEntry } from './InvestigationTemplateForm';
import { DEFAULT_TEMPLATE, EMPTY_VALUE, MAX_FIELD_ASSOCIATIONS, MAX_TEMPLATE_ASSOCIATIONS, fieldKey, inspectTemplate,
  updateTemplateValue, type TemplateField, type TemplateIdentity, type TemplateValues, type ValueEdit } from './investigationTemplates';
import { applicableEventChecks, EventReviewControls, newMaintenanceEvent, TimelineEditor, TimelineEvents,
  type EventReview, type MaintenanceEvent, type TimelineEvidenceStatus } from './MaintenanceTimeline';

import { base, MAX_ATTACHED, sourceKey, evidenceKey, matchesPassage, matchesCitedPassage, revalidateEvidence, searchEvidence, position, Passage,
  type SourceRef, type Hit, type Selection, type EvidenceVerification } from './InvestigationEvidence';
import type { CitationCue } from './EvidenceInspection';

const analysisLabels = {
  possible_cause: 'Possible-cause wording',
  documented_check: 'Documented check wording',
  precaution: 'Documented precaution',
  context_needed: 'Context needed',
};
type Finding = { evidence: number; category: keyof typeof analysisLabels; explanation: string; uncertainty: string };
type AnalysisResult = { model: string; findings: Finding[]; missing: string[]; questions: string[] };
type AnalysisState = { key: string } & ({ kind: 'loading' } | { kind: 'ready'; result: AnalysisResult } |
  { kind: 'error'; message: string });
type ReportPreview = {
  key: string;
  generatedAt?: string;
  evidence?: EvidenceVerification | null;
  analysis?: AnalysisResult;
  reviews: Record<number, string>;
  checks: Partial<Record<ReportCheck, boolean>>;
  findingsInvalidated?: boolean;
  timelineInvalidated?: boolean;
  templateInvalidated?: boolean;
  evidenceInvalidated?: boolean;
  conclusionInvalidated?: boolean;
};

function invalidateReportFindings(preview: ReportPreview): ReportPreview {
  return { ...preview, analysis: undefined, reviews: {}, checks: {},
    findingsInvalidated: preview.findingsInvalidated || Boolean(preview.analysis?.findings.length) };
}

const workAreas = {
  overview: 'Overview', equipment: 'Equipment details', evidence: 'Evidence', troubleshooting: 'Troubleshooting',
  timeline: 'Timeline', historical: 'Historical Investigations', conclusion: 'Conclusion and Actions', report: 'Report', comparison: 'Document comparison',
} as const;
type WorkArea = keyof typeof workAreas;
const count = (amount: number, noun: string, plural = `${noun}s`) => `${amount} ${amount === 1 ? noun : plural}`;

function WorkspaceArea({ name, active, prefix, heading, children }: {
  name: WorkArea; active: WorkArea; prefix: string; heading: Ref<HTMLHeadingElement>; children: ReactNode;
}) {
  const id = `${prefix}-${name}`;
  return <section id={id} hidden={name !== active} aria-labelledby={`${id}-heading`}>
    <div className="space-y-3">
      <h3 id={`${id}-heading`} tabIndex={-1} ref={name === active ? heading : undefined} className="text-base font-semibold">
        {workAreas[name]}
      </h3>
      {children}
    </div>
  </section>;
}

type WorkspaceProps = { sources?: ComparisonSource[]; checking: boolean; model?: string };

export function SavedMaintenanceInvestigation({ citationHandoff, ...props }: WorkspaceProps & { citationHandoff?: CitationCue }) {
  return <InvestigationLibrary citationHandoff={citationHandoff}>{(session, key) =>
    <MaintenanceInvestigation key={key} {...props} session={session} />}</InvestigationLibrary>;
}

export function MaintenanceInvestigation({ sources, checking, model, session }: WorkspaceProps & {
  session?: PersistenceSession;
}) {
  const [created, setCreated] = useState(Boolean(session?.initial));
  const historical = useHistoricalInvestigations(sources, checking, created);
  const [plan, setPlan] = useState<Plan>({ entries: [], actions: [] });
  const [planEditor, setPlanEditor] = useState<PlanEditor>();
  const nextPlanId = useRef(1);
  const [adoption, setAdoption] = useState<{ requestId: string; key: string; historical?: boolean }>();
  const [record, setRecord] = useState<WorkingRecord>(savedFields(session?.initial));
  const [selectedTemplate, setSelectedTemplate] = useState<TemplateIdentity | null>(session?.initial
    ? session.initial.content.template : DEFAULT_TEMPLATE);
  const persistence = useInvestigationPersistence(session, { ...record, template: selectedTemplate }, item => {
    setRecord(savedFields(item));
    setSelectedTemplate(item.content.template);
    if (!created) { setCreated(true); navigate('overview'); }
  });
  const evidenceInventory = JSON.stringify([checking, sources?.map(sourceKey).sort()]);
  const associations = useInvestigationAssociations(persistence.saved, evidenceInventory, persistence.observeVersion, model);
  const [templateValues, setTemplateValues] = useState<TemplateValues>({});
  const [templateProof, setTemplateProof] = useState<EvidenceVerification>({});
  const [templateChecking, setTemplateChecking] = useState(false);
  const [templateError, setTemplateError] = useState(false);
  const templateRequest = useRef<AbortController | null>(null);
  const [transientStatus, setStatus] = useState('Open');
  const status = persistence.saved?.lifecycle ?? transientStatus;
  const [query, setQuery] = useState('');
  const [sourceChoice, setSourceChoice] = useState('');
  const [ordinarySearch, setOrdinarySearch] = useState(false);
  const [results, setResults] = useState<Hit[]>();
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [attached, setAttached] = useState<Selection[]>([]);
  const collectionRequest = useRef<AbortController | null>(null);
  const withdrawEvidence = useRef<(checked: Selection[], verification: EvidenceVerification | undefined, origin: AbortController) => void>(() => {});
  const [verified, setVerified] = useState<EvidenceVerification>({});
  const [verifyError, setVerifyError] = useState(false);
  const [recheck, setRecheck] = useState(0);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const searchRequest = useRef<AbortController | null>(null);
  const analysisRequest = useRef<AbortController | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisState>();
  const [reviews, setReviews] = useState<Record<number, string>>({});
  const [report, setReport] = useState<ReportPreview>();
  const [hasGeneratedReport, setHasGeneratedReport] = useState(false);
  const [investigationOpen, setInvestigationOpen] = useState(false);
  const [area, setArea] = useState<WorkArea>(session?.initialArea ?? 'overview');
  const savedPlan = useSavedInvestigationPlan(persistence.saved, area === 'conclusion', evidenceInventory, persistence.observeVersion);
  const savedSuggestions = useSavedConclusionSuggestions(persistence.saved, model, evidenceInventory, persistence.observeVersion);
  const finalReport = useFinalInvestigationReport(persistence.saved, area === 'report', evidenceInventory, persistence.observeVersion);
  const hasUnsavedWork = Boolean(savedPlan.draft || savedSuggestions.draft || finalReport.draft ||
    Object.keys(associations.drafts).length);
  useEffect(() => {
    session?.onDirty(persistence.dirty || hasUnsavedWork);
  }, [persistence.dirty, hasUnsavedWork, session?.onDirty]);
  const [comparisonProgress, setComparisonProgress] = useState<ComparisonProgress>();
  const heading = useRef<HTMLHeadingElement>(null);
  const focusArea = useRef(Boolean(session?.initialArea));
  const prefix = useId();
  const reportRequest = useRef<AbortController | null>(null);
  const reportChecking = Boolean(report && report.evidence === undefined);
  const [events, setEvents] = useState<MaintenanceEvent[]>([]);
  const [eventReviews, setEventReviews] = useState<Record<number, EventReview>>({});
  const [eventDraft, setEventDraft] = useState<MaintenanceEvent>();
  const nextEventId = useRef(1);
  const timelineRequest = useRef<AbortController | null>(null);
  const [timelineCheck, setTimelineCheck] = useState<{ pending?: boolean; failed?: boolean; evidence: EvidenceVerification }>({ evidence: {} });
  const inventoryReady = Boolean(sources && !checking);
  const exactCue = ordinarySearch ? undefined : session?.citationSearch;
  const scopeChoice = exactCue ? sourceKey(exactCue.citation) : sourceChoice;
  const chosen = sources?.find(source => sourceKey(source) === scopeChoice);
  const sourceMissing = inventoryReady && Boolean(sourceChoice && !chosen);
  const isCurrent = (ref: SourceRef) => inventoryReady && sources?.some(source => sourceKey(source) === sourceKey(ref));
  const exactAvailable = !!exactCue && !!session?.citationSearchAvailable && !exactCue.signal.aborted &&
    persistence.saved?.owner_id === exactCue.owner &&
    !!chosen?.passages && chosen.document?.format === exactCue.citation.document_locator?.format && inventoryReady;
  const exactVersion = exactCue ? persistence.saved?.version : undefined;
  const [searchedVersion, setSearchedVersion] = useState<number>();
  const latestExact = useRef({ cue: exactCue, available: exactAvailable, version: exactVersion });
  latestExact.current = { cue: exactCue, available: exactAvailable, version: exactVersion };

  const navigate = (next: WorkArea) => {
    if (next === area) return;
    focusArea.current = true;
    setArea(next);
  };

  useEffect(() => {
    if (!focusArea.current) return;
    focusArea.current = false;
    heading.current?.focus();
  }, [area]);
  const inspection = inspectTemplate(selectedTemplate, templateValues);
  const activeTemplateFields = inspection.sections.flatMap(section => section.fields);
  const templateLinks = [...activeTemplateFields, ...inspection.retained].flatMap(row => row.associations);
  const templateKeys = new Set(templateLinks.map(item => evidenceKey(item.reference)));
  const templateSnapshot = JSON.stringify([selectedTemplate && [selectedTemplate.id, selectedTemplate.version],
    Object.entries(templateValues).sort(([a], [b]) => a.localeCompare(b)).map(([key, row]) =>
      [key, row?.template?.id, row?.template?.version, row?.value, row?.associations])]);

  useEffect(() => {
    setResults(undefined);
    setSearching(false);
    return () => {
      searchRequest.current?.abort();
      searchRequest.current = null;
    };
    // An unconfirmed or changed citation must clear any displayed and outstanding exact search.
  }, [sources, checking, exactCue, exactAvailable, exactVersion]);

  useEffect(() => {
    setVerified({});
    setVerifyError(false);
    if (!attached.length || !inventoryReady) return;
    const controller = new AbortController();
    collectionRequest.current = controller;
    void revalidateEvidence(attached, controller.signal).then(evidence => {
      if (!controller.signal.aborted) {
        setVerified(evidence);
        withdrawEvidence.current(attached, evidence, controller);
      }
    }).catch(() => {
      if (!controller.signal.aborted) {
        setVerifyError(true);
        withdrawEvidence.current(attached, undefined, controller);
      }
    }).finally(() => {
      if (collectionRequest.current === controller) collectionRequest.current = null;
    });
    return () => {
      controller.abort();
      if (collectionRequest.current === controller) collectionRequest.current = null;
    };
  }, [attached, inventoryReady, sources, recheck]);

  const clearSearch = () => {
    searchRequest.current?.abort();
    searchRequest.current = null;
    setResults(undefined);
    setSearching(false);
    setSearchError('');
  };

  const search = async () => {
    if (!inventoryReady || sourceMissing || !query.trim() || searchRequest.current ||
        exactCue && (exactCue.signal.aborted || latestExact.current.cue !== exactCue ||
          !latestExact.current.available || latestExact.current.version !== exactVersion)) return;
    const controller = new AbortController();
    searchRequest.current = controller;
    setSearching(true);
    setSearchError('');
    setResults(undefined);
    try {
      const source = chosen && { source_id: chosen.source_id, revision: chosen.revision, digest: chosen.digest };
      const hits = await searchEvidence(query.trim(), source, controller.signal);
      if (controller.signal.aborted) return;
      if (exactCue) {
        if (exactCue.signal.aborted || latestExact.current.cue !== exactCue ||
            !latestExact.current.available || latestExact.current.version !== exactVersion) return;
        setSearchedVersion(exactVersion);
        setResults(hits.filter(hit => matchesCitedPassage(hit, exactCue) && isCurrent(hit.reference)));
        return;
      }
      if (hits.some(hit => !isCurrent(hit.reference) || !matchesPassage(hit, hit) ||
          (source && sourceKey(hit.reference) !== sourceKey(source)))) {
        throw new Error('Unexpected search evidence identity');
      }
      setResults(hits);
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error instanceof ApiError ? error.status : undefined;
      setSearchError(code === 404 || code === 409
        ? 'The selected source is unavailable or changed. Refresh and explicitly choose a current revision.'
        : 'Evidence retrieval is unavailable. Check your session and the source list.');
    } finally {
      if (searchRequest.current === controller) {
        searchRequest.current = null;
        setSearching(false);
      }
    }
  };

  const collected = attached.filter(item => isCurrent(item.reference) && verified[evidenceKey(item.reference)]);
  const stale = attached.filter(item => inventoryReady && (!isCurrent(item.reference) || verified[evidenceKey(item.reference)] === null));
  const currentResults = results?.filter(hit => isCurrent(hit.reference) &&
    (!exactCue || exactAvailable && searchedVersion === exactVersion && matchesCitedPassage(hit, exactCue)));
  const context = {
    title: record.title?.trim() ?? '', problem: record.problem?.trim() ?? '',
    equipment: record.equipment?.trim() ?? '', description: record.description?.trim() ?? '',
    symptoms: record.symptoms?.trim() ?? '', measurements: record.measurements?.trim() ?? '',
    context: record.context?.trim() ?? '', unknowns: record.unknowns?.trim() ?? '',
  };
  const analysisPayload = { model, context, references: attached.map(item => item.reference) };
  const analysisKey = JSON.stringify(analysisPayload);
  const analysisReady = Boolean(model && context.title && context.problem && attached.length && collected.length === attached.length);
  const activeAnalysis = analysisReady ? analysisKey : undefined;
  const latestAnalysis = useRef(activeAnalysis);
  latestAnalysis.current = activeAnalysis;
  useEffect(() => {
    setAnalysis(current => current?.key === analysisKey && current.kind === 'error' ? current : undefined);
    setReviews({});
    return () => {
      analysisRequest.current?.abort();
      analysisRequest.current = null;
    };
  }, [analysisKey, analysisReady]);

  const analyze = async () => {
    if (!analysisReady || analysisRequest.current) return;
    invalidateReportSnapshot();
    const controller = new AbortController();
    analysisRequest.current = controller;
    setAnalysis({ key: analysisKey, kind: 'loading' });
    setReviews({});
    try {
      const result = await apiRequest<AnalysisResult>(base + '/analyze', {
        method: 'POST', body: analysisKey, signal: controller.signal, cache: 'no-store',
      });
      if (controller.signal.aborted || latestAnalysis.current !== analysisKey) return;
      if (result?.model !== model || !Array.isArray(result?.findings) ||
          !Array.isArray(result.missing) || result.missing.some(item => typeof item !== 'string') ||
          !Array.isArray(result.questions) || result.questions.some(item => typeof item !== 'string') ||
          result.findings.some(item => !item || !Number.isInteger(item.evidence) || !attached[item.evidence - 1] ||
            !Object.hasOwn(analysisLabels, item.category) || typeof item.explanation !== 'string' ||
            typeof item.uncertainty !== 'string') ||
          new Set(result.findings.map(item => item.evidence)).size !== result.findings.length) {
        setAnalysis({ key: analysisKey, kind: 'error', message: 'The local model returned an invalid or incomplete response.' });
        return;
      }
      setAnalysis({ key: analysisKey, kind: 'ready', result });
    } catch (error) {
      if (controller.signal.aborted || latestAnalysis.current !== analysisKey) return;
      const code = error instanceof ApiError ? error.code : undefined;
      const changed = error instanceof ApiError && error.status === 409;
      const messages: Record<string, string> = {
        MODEL_UNAVAILABLE: 'Choose an available local text model.',
        OLLAMA_UNAVAILABLE: 'The local model service is unavailable.',
        MODEL_TIMEOUT: 'The local model timed out. Your investigation remains available.',
        MODEL_INCOMPLETE: 'The local model returned an invalid or incomplete response.',
        ANALYSIS_INVALID: 'The model response could not be verified against the selected evidence.',
        ANALYSIS_LIMIT: 'The investigation input exceeds the analysis limit. Shorten the reported fields or select fewer passages.',
      };
      setAnalysis({ key: analysisKey, kind: 'error', message: changed
        ? 'Selected evidence changed or is unavailable. Revalidate or explicitly reselect passages, then request analysis again.'
        : (code && Object.hasOwn(messages, code) ? messages[code] : 'Analysis failed. Your investigation remains available.') });
      if (changed) {
        clearTimelineCheck();
        setVerified({});
        setRecheck(value => value + 1);
      }
    } finally {
      if (analysisRequest.current === controller) analysisRequest.current = null;
    }
  };
  const visibleAnalysis = analysis?.key === analysisKey && (analysisReady || analysis.kind === 'error') ? analysis : undefined;
  const attachedKeys = new Set(attached.map(item => evidenceKey(item.reference)));
  const eventEvidenceKeys = new Set(events.flatMap(event => event.evidence ? [evidenceKey(event.evidence.reference)] : []));
  const timelineSelected = attached.filter(item => eventEvidenceKeys.has(evidenceKey(item.reference)));

  const clearEventReviews = (ids: number[]) => {
    if (!ids.length) return;
    setEventReviews(previous => {
      if (!ids.some(id => previous[id])) return previous;
      const remaining = { ...previous };
      for (const id of ids) delete remaining[id];
      return remaining;
    });
  };

  const clearUnverifiedEventReviews = (verification?: EvidenceVerification) => {
    clearEventReviews(events.filter(event => {
      if (!event.evidence) return false;
      const key = evidenceKey(event.evidence.reference);
      const checked = verification?.[key];
      return !attachedKeys.has(key) || !isCurrent(event.evidence.reference) || !checked || !matchesPassage(checked, event.evidence);
    }).map(event => event.id));
  };

  const withdrawSearchResults = (keys: Set<string>) => {
    if (!keys.size) return;
    searchRequest.current?.abort();
    searchRequest.current = null;
    setSearching(false);
    setResults(previous => {
      if (!previous?.length) return previous;
      const remaining = previous.filter(hit => !keys.has(evidenceKey(hit.reference)));
      return remaining.length ? remaining : undefined;
    });
  };

  // A failed exact check withdraws this investigation's cached proof, including any hidden report.
  withdrawEvidence.current = (checked, verification, origin) => {
    const affected = new Set(checked.map(item => evidenceKey(item.reference)).filter(key => !verification?.[key]));
    if (!affected.size) return;
    withdrawSearchResults(affected);
    if (collectionRequest.current !== origin) collectionRequest.current?.abort();
    if (templateRequest.current !== origin) templateRequest.current?.abort();
    if (timelineRequest.current !== origin && timelineRequest.current) {
      timelineRequest.current.abort();
      timelineRequest.current = null;
      setTimelineCheck(previous => ({ evidence: previous.evidence }));
    }
    const withdraw = (previous: EvidenceVerification): EvidenceVerification => {
      const next = { ...previous };
      for (const key of affected) {
        if (verification?.[key] === null) next[key] = null;
        else delete next[key];
      }
      return next;
    };
    setVerified(withdraw);
    setTemplateProof(withdraw);
    setTimelineCheck(previous => ({ ...previous, evidence: withdraw(previous.evidence) }));
    clearEventReviews(events.filter(event => event.evidence && affected.has(evidenceKey(event.evidence.reference)))
      .map(event => event.id));
    if (analysisRequest.current) analysisRequest.current.abort();
    analysisRequest.current = null;
    setAnalysis(previous => previous?.kind === 'error' ? previous : undefined);
    setReviews({});
    setReport(preview => preview?.evidence ? {
      ...invalidateReportFindings(preview),
      evidenceInvalidated: true,
      evidence: withdraw(preview.evidence),
      timelineInvalidated: preview.timelineInvalidated || [...affected].some(key => eventEvidenceKeys.has(key)),
      templateInvalidated: preview.templateInvalidated || [...affected].some(key => templateKeys.has(key)),
    } : preview);
  };

  // Manual review edits discard the preview in savePlanEdit. Automatic withdrawal keeps its reference history visible.
  const reportKey = JSON.stringify([record, status, analysisKey, notes, templateSnapshot, plan.actions, plan.entries.map(({ review, reviewNote, ...entry }) => entry), events.map(({ evidence, ...event }) =>
    [event, evidence?.reference])]);
  const latestReportKey = useRef(reportKey);
  latestReportKey.current = reportKey;
  const currentReport = report?.key === reportKey ? report : undefined;
  useEffect(() => {
    setReport(preview => preview?.key === reportKey ? preview : undefined);
    return () => {
      reportRequest.current?.abort();
      reportRequest.current = null;
    };
  }, [reportKey]);

  const invalidateReportSnapshot = () => {
    reportRequest.current?.abort();
    reportRequest.current = null;
    setReport(undefined);
  };

  const unavailableKeys = attached.filter(item => !isCurrent(item.reference)).map(item => evidenceKey(item.reference));
  useEffect(() => {
    const unavailable = attached.filter(item => !inventoryReady ||
      !sources?.some(source => sourceKey(source) === sourceKey(item.reference))).map(item => evidenceKey(item.reference));
    if (!unavailable.length) return;
    reportRequest.current?.abort();
    reportRequest.current = null;
    setReport(preview => preview && ({ ...invalidateReportFindings(preview),
      timelineInvalidated: preview.timelineInvalidated || unavailable.some(key => eventEvidenceKeys.has(key)),
      templateInvalidated: preview.templateInvalidated || unavailable.some(key => templateKeys.has(key)),
      evidence: inventoryReady ? {
        ...preview.evidence,
        ...Object.fromEntries(unavailable.map(key => [key, null])),
      } : null,
    }));
  }, [attached, inventoryReady, sources]);

  const eligibleTemplateKeys = new Set(templateLinks.filter(item => attachedKeys.has(evidenceKey(item.reference)) &&
    isCurrent(item.reference)).map(item => evidenceKey(item.reference)));
  const templateScope = JSON.stringify([templateSnapshot, inventoryReady, recheck, [...templateKeys].sort().map(key =>
    [key, attachedKeys.has(key), eligibleTemplateKeys.has(key)])]);
  const latestTemplateScope = useRef(templateScope);
  latestTemplateScope.current = templateScope;
  useEffect(() => {
    setTemplateChecking(false);
    setTemplateError(false);
    setTemplateProof(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => eligibleTemplateKeys.has(key))));
    return () => {
      templateRequest.current?.abort();
      templateRequest.current = null;
    };
  }, [templateScope, attached, sources]);

  const eligibleTimelineKeys = new Set(timelineSelected.filter(item => isCurrent(item.reference)).map(item => evidenceKey(item.reference)));
  const timelineScope = JSON.stringify([...eventEvidenceKeys].sort().map(key =>
    [key, attachedKeys.has(key), eligibleTimelineKeys.has(key)]));
  useEffect(() => {
    clearEventReviews(events.filter(event => event.evidence && !eligibleTimelineKeys.has(evidenceKey(event.evidence.reference)))
      .map(event => event.id));
    setTimelineCheck(previous => ({ evidence: Object.fromEntries(
      Object.entries(previous.evidence).filter(([key]) => eligibleTimelineKeys.has(key)),
    ) }));
    return () => {
      timelineRequest.current?.abort();
      timelineRequest.current = null;
    };
  }, [timelineScope]);

  const clearTimelineCheck = (invalidate = true) => {
    timelineRequest.current?.abort();
    timelineRequest.current = null;
    if (invalidate) clearUnverifiedEventReviews();
    setTimelineCheck(previous => ({ evidence: invalidate ? {} : previous.evidence }));
  };
  const checkTimeline = async () => {
    if (!inventoryReady || !timelineSelected.length || timelineRequest.current || reportRequest.current) return;
    const controller = new AbortController();
    timelineRequest.current = controller;
    setTimelineCheck(previous => ({ evidence: previous.evidence, pending: true }));
    try {
      const evidence = await revalidateEvidence(timelineSelected, controller.signal);
      if (!controller.signal.aborted) {
        clearUnverifiedEventReviews(evidence);
        setTimelineCheck({ evidence });
        withdrawEvidence.current(timelineSelected, evidence, controller);
      }
    } catch {
      if (!controller.signal.aborted) {
        clearUnverifiedEventReviews();
        setTimelineCheck({ evidence: {}, failed: true });
        withdrawEvidence.current(timelineSelected, undefined, controller);
      }
    } finally {
      if (timelineRequest.current === controller) timelineRequest.current = null;
    }
  };

  const timelineEvidenceStatus = (item: Selection, verification?: EvidenceVerification | null): TimelineEvidenceStatus => {
    const key = evidenceKey(item.reference);
    const checked = verification?.[key];
    if (!attachedKeys.has(key) || (inventoryReady && !isCurrent(item.reference)) || checked === null) return 'Stale or unavailable';
    return isCurrent(item.reference) && checked && matchesPassage(checked, item) ? 'Verified at last check' : 'Unconfirmed';
  };

  const timelineVerification = timelineCheck.pending ? undefined : timelineCheck.evidence;
  const eventEvidenceCurrent = (event: MaintenanceEvent, verification?: EvidenceVerification | null) =>
    !event.evidence || timelineEvidenceStatus(event.evidence, verification) === 'Verified at last check';
  const eventReviewStatus = (event: MaintenanceEvent, verification?: EvidenceVerification | null) => {
    const status = eventReviews[event.id]?.status ?? 'Unreviewed';
    return status === 'Reviewed' && !eventEvidenceCurrent(event, verification) ? 'Unreviewed' : status;
  };

  const updateEventReview = (event: MaintenanceEvent, review: EventReview) => {
    if (review.status === 'Reviewed' && (!eventEvidenceCurrent(event, timelineVerification) ||
        !applicableEventChecks(event).every(([key]) => review.checks[key]))) return;
    if ((eventReviews[event.id]?.status ?? 'Unreviewed') !== review.status) invalidateReportSnapshot();
    setEventReviews(previous => ({ ...previous, [event.id]: review }));
  };

  const renderLinkedEvidence = (item: Selection, verification?: EvidenceVerification | null, context: 'event' | 'template' | 'conclusion' = 'event') => {
    const { reference, citation } = item;
    const key = evidenceKey(reference);
    const state = timelineEvidenceStatus(item, verification);
    const hit = state === 'Verified at last check' && verification?.[key];
    return <div className="space-y-1 border-t pt-1">
      <p className="break-words">Document evidence · {citation.label} · revision {reference.revision} · {position(citation)} · {state}</p>
      <p className="break-all">Source ID {reference.source_id} · Passage {citation.passage_id} · Index {reference.passage}</p>
      <p className="break-all">Source digest {reference.digest} · Excerpt digest {reference.excerpt_digest}</p>
      {hit ? <Passage hit={hit} showIdentity={false} /> : <p>{!attachedKeys.has(key)
        ? (context === 'event' ? 'The passage is no longer collected. Edit the event to change its association.' :
          'The passage is no longer collected. Relink or remove this association.')
        : 'The original reference is retained. Its excerpt is withheld.'}</p>}
    </div>;
  };

  const renderTimelineEvidence = (item: Selection, evidence?: EvidenceVerification | null) => renderLinkedEvidence(item, evidence);
  const templateChoices = attached.filter(item => timelineEvidenceStatus(item, verified) === 'Verified at last check');
  const entryUnavailable = (entry: Entry, verification: EvidenceVerification | null = verified) =>
    entry.evidence.some(item => timelineEvidenceStatus(item, verification) !== 'Verified at last check');
  const conclusionProgress = conclusionSummary(plan, entry => entryUnavailable(entry));
  const conclusionEvidenceIssue = conclusionProgress.attention > 0;
  const invalidAcceptances = plan.entries.filter(entry => entry.review === 'Accepted for this investigation' && entryUnavailable(entry));
  useEffect(() => {
    if (invalidAcceptances.length) {
      const affected = new Set(invalidAcceptances);
      setPlan(previous => ({ ...previous, entries: previous.entries.map(entry => affected.has(entry)
        ? { ...entry, review: 'Unreviewed' } : entry) }));
    }
    if (conclusionEvidenceIssue) {
      setPlanEditor(editor => editor?.kind === 'review' && editor.acknowledged &&
        plan.entries.some(entry => entry.id === editor.id && entryUnavailable(entry))
        ? { ...editor, acknowledged: false } : editor);
      setReport(preview => preview?.evidence !== undefined && !preview.conclusionInvalidated
        ? { ...preview, conclusionInvalidated: true, checks: {} } : preview);
    }
  }, [plan.entries, attached, sources, inventoryReady, verified, conclusionEvidenceIssue]);

  const suggestions = useConclusionSuggestions(model, context, templateChoices);
  const comparisonChoices = { current: templateChoices, historical: historical.verifiedReferences };
  const historicalComparison = useHistoricalComparison({
    model, enabled: created,
    context: { title: context.title, equipment: context.equipment, description: context.description,
      problem: context.problem, symptoms: context.symptoms },
    choices: comparisonChoices,
    investigationScope: JSON.stringify([attached.map(item => [evidenceKey(item.reference), timelineEvidenceStatus(item, verified)]),
      historical.referenceScope]),
    onEvidenceChanged: (current, past, origin) => {
      if (reportRequest.current) invalidateReportSnapshot();
      withdrawEvidence.current(current, undefined, origin);
      historical.revoke(past);
    },
  });
  const adoptionState = adoption?.historical ? historicalComparison.current : suggestions.current;
  const canAdopt = Boolean(adoption && adoptionState?.result.request_id === adoption.requestId &&
    adoptionState.reviews[adoption.key] === 'Accepted for investigation');
  useEffect(() => {
    if (adoption && !canAdopt) {
      setAdoption(undefined);
      setPlanEditor(undefined);
    }
  }, [adoption, canAdopt]);

  const adaptSuggestion = (item: Suggestion, requestId: string) => {
    if (planEditor || suggestions.current?.result.request_id !== requestId ||
        suggestions.current.reviews[item.key] !== 'Accepted for investigation') return;
    setAdoption({ requestId, key: item.key });
    if (item.category === 'action') {
      setPlanEditor({ kind: 'action', input: { id: 0, description: item.text,
        rationale: 'Follow up on an AI-assisted investigation suggestion.', entryId: null, entryRevision: null,
        priority: item.priority ?? 'Normal', role: item.role ?? 'Investigator', due: '', notes: '',
        status: 'Proposed', review: 'Unreviewed', aiAssisted: true } });
      return;
    }
    const categories = {
      observation: 'Confirmed observations', finding: 'Supported findings', hypothesis: 'Unresolved hypotheses',
      contradiction: 'Contradictions and inconsistencies', missing_information: 'Missing information and limitations',
    } as const;
    setPlanEditor({ kind: 'entry', input: { category: categories[item.category],
      description: item.category === 'observation' && item.context ? item.context.text : item.text,
      context: item.clarification ?? '', origin: item.origin ?? 'User-reported', resolution: '',
      evidence: item.evidence, aiAssisted: true } });
  };

  const adaptHistoricalSuggestion = (item: CrossSuggestion, requestId: string, kind: 'entry' | 'action') => {
    const active = historicalComparison.current;
    if (planEditor || active?.result.request_id !== requestId || active.reviews[item.key] !== 'Accepted for investigation') return;
    const attribution = historicalAttribution(item.historical);
    setAdoption({ requestId, key: item.key, historical: true });
    if (kind === 'action') {
      setPlanEditor({ kind: 'action', input: { id: 0, description: '', rationale: '', entryId: null, entryRevision: null,
        priority: 'Normal', role: '', due: '', notes: '', status: 'Proposed', review: 'Unreviewed',
        aiAssisted: true, historicalAttribution: attribution } });
    } else {
      const category = item.category === 'contradiction' ? 'Contradictions and inconsistencies' :
        item.category === 'missing_context' || item.category === 'insufficient_evidence' ? 'Missing information and limitations' :
          item.category === 'historical_approach' || item.category === 'recurring_pattern' ? 'Unresolved hypotheses' : 'Supported findings';
      setPlanEditor({ kind: 'entry', input: { category, description: '', context: '', origin: 'User-reported', resolution: '',
        evidence: item.current, aiAssisted: true, historicalAttribution: attribution } });
    }
    navigate('conclusion');
  };

  const savePlanEdit = () => {
    if (!planEditor || (adoption && !canAdopt)) return;
    const next = applyPlanEdit(plan, planEditor, nextPlanId.current, templateChoices, entry => entryUnavailable(entry));
    if (next === plan) return;
    if (next.entries.length > plan.entries.length || next.actions.length > plan.actions.length) nextPlanId.current++;
    invalidateReportSnapshot();
    setPlan(next);
    setPlanEditor(undefined);
    setAdoption(undefined);
  };
  const templateTargets = [...new Map(templateLinks.filter(item => attachedKeys.has(evidenceKey(item.reference)))
    .map(item => [evidenceKey(item.reference), item])).values()];
  const templateEvidenceUnavailable = (verification?: EvidenceVerification | null) => templateLinks.some(item =>
    timelineEvidenceStatus(item, verification) !== 'Verified at last check');

  const editTemplateField = (field: TemplateField, edit: ValueEdit) => {
    const key = fieldKey(field);
    const template = inspection.template;
    if (!template || !activeTemplateFields.some(row => fieldKey(row.field) === key)) return;
    setTemplateValues(previous => {
      const origin = previous[key];
      const value = updateTemplateValue(field, origin?.value ?? EMPTY_VALUE, edit);
      return { ...previous, [key]: { field, template: origin?.template ?? template, value, associations: origin?.associations } };
    });
  };

  const associateTemplateField = (field: TemplateField, key: string) => {
    const template = inspection.template;
    const id = fieldKey(field);
    const selected = templateChoices.find(item => evidenceKey(item.reference) === key);
    const checked = verified[key];
    const fieldRow = activeTemplateFields.find(row => fieldKey(row.field) === id);
    if (!template || !selected || !checked || !fieldRow || templateLinks.length >= MAX_TEMPLATE_ASSOCIATIONS ||
        fieldRow.associations.length >= MAX_FIELD_ASSOCIATIONS || fieldRow.associations.some(item => evidenceKey(item.reference) === key)) return;
    setTemplateValues(previous => {
      const row = previous[id];
      const associations = row?.associations ?? [];
      const count = Object.values(previous).reduce((total, value) => total + (value.associations?.length ?? 0), 0);
      if (associations.length >= MAX_FIELD_ASSOCIATIONS || count >= MAX_TEMPLATE_ASSOCIATIONS ||
          associations.some(item => evidenceKey(item.reference) === key)) return previous;
      return { ...previous, [id]: { field, template: row?.template ?? template, value: row?.value ?? EMPTY_VALUE,
        associations: [...associations, selected] } };
    });
    setTemplateProof(previous => ({ ...previous, [key]: checked }));
  };

  const removeTemplateAssociation = (field: TemplateField, key: string) => setTemplateValues(previous => {
    const id = fieldKey(field);
    const row = previous[id];
    if (!row?.associations?.some(item => evidenceKey(item.reference) === key)) return previous;
    return { ...previous, [id]: { ...row, associations: row.associations.filter(item => evidenceKey(item.reference) !== key) } };
  });

  const checkTemplateEvidence = async () => {
    if (!inventoryReady || !templateTargets.length || templateRequest.current || reportRequest.current) return;
    const controller = new AbortController();
    templateRequest.current = controller;
    setTemplateChecking(true);
    setTemplateError(false);
    setTemplateProof({});
    try {
      const evidence = await revalidateEvidence(templateTargets, controller.signal);
      if (!controller.signal.aborted && latestTemplateScope.current === templateScope) {
        setTemplateProof(evidence);
        withdrawEvidence.current(templateTargets, evidence, controller);
      }
    } catch {
      if (!controller.signal.aborted && latestTemplateScope.current === templateScope) {
        setTemplateError(true);
        withdrawEvidence.current(templateTargets, undefined, controller);
      }
    } finally {
      if (templateRequest.current === controller) {
        templateRequest.current = null;
        setTemplateChecking(false);
      }
    }
  };

  const saveEvent = () => {
    if (!eventDraft?.description.trim()) return;
    if (eventDraft.id === 0) {
      const event = { ...eventDraft, id: nextEventId.current++ };
      setEvents(items => [...items, event]);
    } else {
      const original = events.find(event => event.id === eventDraft.id);
      if (original && JSON.stringify(original) !== JSON.stringify(eventDraft)) {
        clearEventReviews([eventDraft.id]);
        setEvents(items => items.map(event => event.id === eventDraft.id ? eventDraft : event));
      }
    }
    setEventDraft(undefined);
  };

  const closeReport = () => {
    if (currentReport?.evidence === undefined) {
      reportRequest.current?.abort();
      reportRequest.current = null;
      setReport(undefined);
    }
    navigate('overview');
  };

  const generateReport = async (revalidateOnly = false) => {
    if (!created || !context.title || !context.problem || analysisRequest.current || inspection.issue) return;
    collectionRequest.current?.abort();
    collectionRequest.current = null;
    templateRequest.current?.abort();
    templateRequest.current = null;
    setTemplateChecking(false);
    clearTimelineCheck(false);
    reportRequest.current?.abort();
    const controller = new AbortController();
    reportRequest.current = controller;
    const preview: ReportPreview = revalidateOnly && currentReport ? {
      ...currentReport, evidence: undefined, checks: {},
    } : {
      key: reportKey,
      analysis: visibleAnalysis?.kind === 'ready' ? visibleAnalysis.result : undefined,
      reviews, checks: {},
    };
    setReport(preview);
    navigate('report');
    try {
      if (attached.length && !inventoryReady) throw new Error('Source inventory unavailable');
      const evidence = attached.length ? await revalidateEvidence(attached, controller.signal) : {};
      if (!controller.signal.aborted && latestReportKey.current === reportKey) {
        const allCurrent = !unavailableKeys.length && attached.every(item => evidence[evidenceKey(item.reference)]);
        setVerified(evidence);
        setTemplateProof(Object.fromEntries(Object.entries(evidence).filter(([key]) => templateKeys.has(key))));
        clearUnverifiedEventReviews(evidence);
        setTimelineCheck({ evidence: Object.fromEntries(Object.entries(evidence).filter(([key]) => eventEvidenceKeys.has(key))) });
        if (!allCurrent) {
          const unavailable = new Set(attached.map(item => evidenceKey(item.reference)).filter(key => !evidence[key]));
          withdrawSearchResults(unavailable);
          setAnalysis(undefined);
          setReviews({});
        }
        setReport({ ...(allCurrent ? preview : invalidateReportFindings(preview)),
          timelineInvalidated: preview.timelineInvalidated || events.some(event => event.evidence &&
            timelineEvidenceStatus(event.evidence, evidence) !== 'Verified at last check'),
          templateInvalidated: preview.templateInvalidated || templateEvidenceUnavailable(evidence),
          conclusionInvalidated: preview.conclusionInvalidated || plan.entries.some(entry => entryUnavailable(entry, evidence)),
          generatedAt: preview.generatedAt ?? new Date().toISOString(), evidence });
        setHasGeneratedReport(true);
      }
    } catch {
      if (!controller.signal.aborted && latestReportKey.current === reportKey) {
        clearTimelineCheck();
        setVerified({});
        setTemplateProof({});
        withdrawSearchResults(attachedKeys);
        setAnalysis(undefined);
        setReviews({});
        setReport({ ...invalidateReportFindings(preview), timelineInvalidated: Boolean(eventEvidenceKeys.size),
          templateInvalidated: Boolean(templateKeys.size),
          conclusionInvalidated: plan.entries.some(entry => entry.evidence.length > 0) || preview.conclusionInvalidated,
          generatedAt: preview.generatedAt ?? new Date().toISOString(), evidence: null });
        setHasGeneratedReport(true);
      }
    } finally {
      if (reportRequest.current === controller) reportRequest.current = null;
    }
  };

  const getReportProps = (): ReportProps | undefined => {
    if (!currentReport) return;
    const evidence = attached.map((item, index) => {
      const key = evidenceKey(item.reference);
      const checked = currentReport.evidence?.[key];
      const hit = checked && isCurrent(item.reference) ? checked : undefined;
      const state: 'Current' | 'Stale or unavailable' | 'Unconfirmed' = hit ? 'Current' :
        checked === null || (inventoryReady && !isCurrent(item.reference))
        ? 'Stale or unavailable' : 'Unconfirmed';
      return {
        key, label: `Evidence ${index + 1} · ${item.citation.label} · revision ${item.reference.revision} · ${position(item.citation)}`,
        identity: `Source ID ${item.reference.source_id} · Passage ${item.citation.passage_id} · Index ${item.reference.passage}`,
        digests: `Source digest ${item.reference.digest} · Excerpt digest ${item.reference.excerpt_digest}`,
        state,
        note: notes[key],
        passage: hit && <Passage hit={hit} showIdentity={false} />,
      };
    });
    const allEvidenceCurrent = evidence.every(item => item.state === 'Current');
    const analysisResult = currentReport.analysis;
    const findings = allEvidenceCurrent ? (analysisResult?.findings ?? []).map(item => ({
      key: item.evidence, label: analysisLabels[item.category], explanation: item.explanation,
      uncertainty: item.uncertainty, review: currentReport.reviews[item.evidence],
    })) : [];
    const missing = [...new Set([
      ...(['equipment', 'description', 'area', 'symptoms', 'measurements', 'context'] as const).flatMap(field =>
        record[field]?.trim() ? [] : [fields.find(item => item[0] === field)![1]]),
      ...(record.unknowns?.trim() ? [record.unknowns] : []),
    ])];
    return {
      title: record.title ?? '', status, generatedAt: currentReport.generatedAt,
      checking: currentReport.evidence === undefined, verificationFailed: currentReport.evidence === null,
      evidenceInvalidated: Boolean(currentReport.evidenceInvalidated),
      overview: [[ 'Equipment identifier', record.equipment], ['Equipment description', record.description],
        ['Plant area', record.area], ['Reported problem', record.problem]],
      observations: [[ 'Symptoms', record.symptoms], ['Measurements', record.measurements], ['Operating context', record.context]],
      notes: ([['Investigator notes', record.notes], ['Unverified hypotheses', record.hypotheses]] as [string, string | undefined][])
        .filter(([, value]) => value?.trim()),
      evidence, findings, findingsWithheld: Boolean(currentReport.findingsInvalidated ||
        (analysisResult?.findings.length && !allEvidenceCurrent && currentReport.evidence !== undefined)),
      missing, questions: analysisResult?.questions ?? [],
      timeline: events.length > 0 && <TimelineEvents events={events}
        evidence={item => renderTimelineEvidence(item, currentReport.evidence)}
        evidenceStatus={item => timelineEvidenceStatus(item, currentReport.evidence)}
        reviewStatus={event => eventReviewStatus(event, currentReport.evidence)} />,
      timelineInvalidated: Boolean(currentReport.timelineInvalidated),
      timelineEvidenceUnavailable: events.some(event => !eventEvidenceCurrent(event, currentReport.evidence)),
      templateDetails: (inspection.template || inspection.retained.length > 0 || inspection.isolated > 0) &&
        <ReportTemplateDetails inspection={inspection} renderAssociation={item => renderLinkedEvidence(item, currentReport.evidence, 'template')} />,
      templateReviewApplicable: activeTemplateFields.some(hasTemplateEntry) || inspection.retained.length > 0 || inspection.isolated > 0,
      templateEvidenceIssue: Boolean(currentReport.templateInvalidated || templateEvidenceUnavailable(currentReport.evidence)),
      conclusionDetails: (plan.entries.length > 0 || plan.actions.length > 0) &&
        <ConclusionRecords plan={plan} unavailable={entry => entryUnavailable(entry) || entryUnavailable(entry, currentReport.evidence ?? null)}
          renderEvidence={item => renderLinkedEvidence(item,
            timelineEvidenceStatus(item, verified) === 'Verified at last check' ? currentReport.evidence : verified, 'conclusion')} />,
      conclusionEvidenceIssue: Boolean(currentReport.conclusionInvalidated || conclusionEvidenceIssue ||
        plan.entries.some(entry => entryUnavailable(entry, currentReport.evidence ?? null))),
      checks: currentReport.checks,
      onCheck: (key, checked) => setReport(preview => preview === currentReport ? {
        ...preview, checks: { ...preview.checks, [key]: checked },
      } : preview),
      onBack: closeReport, onRevalidate: () => void generateReport(true), onRegenerate: () => void generateReport(),
    };
  };
  const reportProps = getReportProps();
  const review = reportProps && reportReviewState(reportProps);
  const reportText = review?.reviewStatus === 'Checking evidence' ? 'Checking report evidence.'
    : review?.needsAttention ? 'Report evidence needs attention.'
      : review?.reviewStatus === 'Reviewed' ? 'Report reviewed.'
        : review ? `Report preview available · ${review.checked} of ${review.applicableChecks.length} acknowledgements recorded.`
          : hasGeneratedReport ? 'Report requires regeneration.' : 'Report not generated.';
  const findings = visibleAnalysis?.kind === 'ready' ? visibleAnalysis.result.findings : undefined;
  const analysisText = visibleAnalysis?.kind === 'loading' ? 'Analysis running.' : visibleAnalysis?.kind === 'error'
    ? visibleAnalysis.message : findings ? `${count(findings.length, 'AI suggestion')} · ${findings.filter(item => !reviews[item.evidence]).length} unreviewed.`
      : 'No current analysis.';
  const reviewedEvents = events.filter(event => eventReviewStatus(event, timelineVerification) === 'Reviewed').length;
  const flaggedEvents = events.filter(event => eventReviewStatus(event, timelineVerification) === 'Needs clarification').length;
  const templateAssociated = [...templateKeys].filter(key => attachedKeys.has(key)).length;
  const templateNeedsCheck = new Set(templateLinks.filter(item => attachedKeys.has(evidenceKey(item.reference)) &&
    timelineEvidenceStatus(item, templateProof) !== 'Verified at last check').map(item => evidenceKey(item.reference))).size;
  const panels = { active: area, prefix, heading };
  const needsInvestigation = <p>Enter a title and reported problem in Equipment details to start the investigation.</p>;
  const navigateButton = (target: WorkArea, label: string) =>
    <button type="button" className="underline" onClick={() => navigate(target)}>{label}</button>;
  return <details className="border-t pt-2" open={investigationOpen}
    onToggle={event => setInvestigationOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium focus-visible:outline">Maintenance investigation</summary>
    <div className="space-y-3 py-2">
      <header className="space-y-1">
        <p className="break-words font-semibold">{record.title?.trim() || 'Untitled investigation'}</p>
        <p className="break-words">Equipment identifier · {record.equipment?.trim() || 'Unspecified'}{record.description?.trim() && ` · ${record.description}`}</p>
        {session ? <InvestigationPersistenceControls state={persistence} valid={Boolean(record.title?.trim() && record.problem?.trim())} /> :
          <p>This transient workspace stays in the current conversation. Saved investigations require durable local history.</p>}
      </header>
      <nav aria-label="Investigation work areas" className="flex flex-wrap gap-2 border-b pb-2">
        {(Object.keys(workAreas) as WorkArea[]).map(name => <button key={name} type="button" aria-controls={`${prefix}-${name}`}
          aria-current={area === name ? 'location' : undefined}
          className={`rounded border px-2 py-1 focus-visible:outline ${area === name ? 'border-slate-500 bg-slate-100 font-semibold' : ''}`}
          onClick={() => navigate(name)}>{workAreas[name]}</button>)}
      </nav>
      <fieldset className="min-w-0" disabled={Boolean(persistence.busy || persistence.readOnly)}>
      <WorkspaceArea {...panels} name="overview">
        <dl className="grid gap-2 sm:grid-cols-2">
          {([['Equipment type or description', record.description], ['Area', record.area], ['Reported problem', record.problem],
            ['Reported symptoms', record.symptoms], ['Investigator notes', record.notes], ['Missing information', record.unknowns]] as const)
            .map(([label, value]) => <div className="min-w-0" key={label}>
              <dt className="font-medium">{label}</dt><dd className="whitespace-pre-wrap break-words">{value?.trim() ? value : 'Unspecified'}</dd>
            </div>)}
        </dl>
        <dl className="grid gap-3 border-t pt-2 sm:grid-cols-2">
          <div><dt className="font-medium">Investigation record</dt><dd>{created ? 'Investigation started.' : 'Investigation not started.'}{' '}
            {navigateButton('equipment', 'Edit investigation details')}</dd></div>
          <div><dt className="font-medium">Equipment template</dt><dd>{inspection.issue || (inspection.template
            ? `${inspection.template.name} · Version ${inspection.template.version} · ${activeTemplateFields.filter(hasTemplateEntry).length} fields with entries or links.`
            : 'No active template.')}</dd></div>
          <div><dt className="font-medium">Document evidence</dt><dd>{session ?
            <>{associations.items ? `${associations.items.filter(item => item.role === 'current').length} saved current · ${associations.items.filter(item => item.role === 'historical').length} saved historical.`
              : 'Saved evidence has not been loaded.'}{' '}{navigateButton('evidence', 'Inspect saved evidence')}</> :
            <>{attachedKeys.size} collected · {collected.length} verified at last check · {stale.length} stale or unavailable · {attachedKeys.size - collected.length - stale.length} unconfirmed.
            <br />{count(templateAssociated, 'collected passage')} linked to template fields{templateKeys.size > templateAssociated &&
              ` · ${count(templateKeys.size - templateAssociated, 'linked reference')} no longer collected`}{templateNeedsCheck > 0 &&
              ` · ${templateNeedsCheck} linked ${templateNeedsCheck === 1 ? 'passage needs' : 'passages need'} revalidation`}.{created && (!attached.length || collected.length !== attached.length) &&
              <> {navigateButton('evidence', attached.length ? 'Inspect evidence state' : 'Find document evidence')}</>}</>}</dd></div>
          <div><dt className="font-medium">AI troubleshooting</dt><dd>{analysisText}{' '}
            {created && attached.length > 0 && !visibleAnalysis && navigateButton('troubleshooting', 'Open troubleshooting')}</dd></div>
          <div><dt className="font-medium">Maintenance timeline</dt><dd>{count(events.length, 'event')} · {reviewedEvents} reviewed · {flaggedEvents} flagged for clarification.{' '}
            {created && !events.length && navigateButton('timeline', 'Open timeline')}</dd></div>
          <div><dt className="font-medium">Conclusion and actions</dt><dd>
            {session ? savedPlan.plan
              ? `${savedPlan.plan.conclusions.length} saved conclusions · ${savedPlan.plan.actions.length} saved actions.`
              : 'Open Conclusion and Actions to load the saved plan.' : <>
            {plan.entries.length} entries · {conclusionProgress.accepted} accepted · {conclusionProgress.pending} pending · {conclusionProgress.rejected} rejected.
            <br />{conclusionProgress.attention} entries with evidence requiring attention.
            <br />{conclusionProgress.actionCounts.map(([state, total]) => `${state} ${total}`).join(' · ')}.</>}{' '}
            {navigateButton('conclusion', 'Open conclusion and actions')}</dd></div>
          <div><dt className="font-medium">Investigation report</dt><dd>{session
            ? finalReport.page?.current_id ? 'Current final report available.'
              : finalReport.page?.items.length ? 'Final report requires regeneration.' : 'Open Report to inspect saved report history.'
            : reportText}{' '}
            {created && review?.reviewStatus !== 'Reviewed' && navigateButton('report', 'Open report area')}</dd></div>
          <div><dt className="font-medium">Cross-document comparison</dt><dd>{comparisonProgress?.revisions || comparisonProgress?.entries || comparisonProgress?.passages
            ? `${count(comparisonProgress.documents, 'selected source document')} · ${count(comparisonProgress.revisions, 'revision')} · ${count(comparisonProgress.passages, 'collected passage')} · ${count(comparisonProgress.entries, 'comparison entry', 'comparison entries')}.`
            : 'No comparison selections or entries recorded.'}{' '}{navigateButton('comparison', 'Open comparison area')}</dd></div>
        </dl>
      </WorkspaceArea>
      <WorkspaceArea {...panels} name="equipment">
      <section aria-label="User-reported problem" className="space-y-2">
        <h3 className="font-semibold">User-reported problem</h3>
        <p>Empty fields are unknown. Reported observations and measurements are unverified.</p>
        <p>Use the general measurements and context fields for details outside the structured template fields.</p>
        <div className="grid gap-2 md:grid-cols-2">
          {fields.slice(0, 8).map(([key, label, max]) => <label key={key} className="grid gap-1">
            {label}{key === 'title' || key === 'problem' ? ' (required)' : ' (optional)'}
            {max > 240 ? <textarea className="rounded border p-1" maxLength={max} rows={2}
              value={record[key] ?? ''} onChange={event => setRecord({ ...record, [key]: event.target.value })} />
              : <input className="rounded border p-1" maxLength={max} value={record[key] ?? ''}
                onChange={event => setRecord({ ...record, [key]: event.target.value })} />}
          </label>)}
        </div>
        {!created && <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
          disabled={!record.title?.trim() || !record.problem?.trim() || Boolean(persistence.busy || persistence.conflict)}
          onClick={() => {
            if (session) persistence.create();
            else { setCreated(true); navigate('overview'); }
          }}>{session ? 'Create saved investigation' : 'Create investigation'}</button>}
        {!created && <p>Enter a title and reported problem to create an investigation before generating a report.</p>}
      </section>
      <p>Equipment template field values stay in this workspace and do not persist when you reopen the saved record.</p>
      <InvestigationTemplateForm selected={selectedTemplate} inspection={inspection} onSelect={setSelectedTemplate}
        choices={templateChoices} count={templateLinks.length} checking={templateChecking} error={templateError}
        canRevalidate={!reportChecking && inventoryReady && templateTargets.length > 0}
        renderAssociation={item => renderLinkedEvidence(item, templateProof, 'template')} onEdit={editTemplateField}
        onAssociate={associateTemplateField} onRemove={removeTemplateAssociation} onRevalidate={() => void checkTemplateEvidence()} />
      {created && <section aria-label="Investigator assessment" className="space-y-2 border-t pt-2">
          {!session && <label>Investigation status{' '}
            <select value={status} onChange={event => setStatus(event.target.value)}>
              {['Open', 'Evidence collection', 'Under review', 'Completed'].map(value => <option key={value}>{value}</option>)}
            </select>
          </label>}
          <p>Investigation status describes review progress only.</p>
          <div className="grid gap-2 md:grid-cols-3">
            {fields.slice(8).map(([key, label, max]) => <label key={key} className="grid gap-1">
              {label}
              <textarea className="rounded border p-1" rows={2} maxLength={max} value={record[key] ?? ''}
                onChange={event => setRecord({ ...record, [key]: event.target.value })} />
            </label>)}
          </div>
        </section>}
      </WorkspaceArea>
      </fieldset>
      <WorkspaceArea {...panels} name="report">
        {session && created ? <>
          <SavedFinalInvestigationReport state={finalReport} dirty={persistence.dirty}
            readOnly={persistence.saved?.lifecycle === 'archived' || !!persistence.busy} reloadInvestigation={persistence.reload} />
          <details><summary>Report input diagnostics</summary>
            <fieldset disabled={persistence.readOnly || !!persistence.busy}>
              <SavedReportInputs state={associations} dirty={persistence.dirty} />
            </fieldset>
          </details>
        </> : created ? (reportProps ? <InvestigationReport {...reportProps} /> : <div className="space-y-2">
          <p>{reportText}</p>
          {inspection.issue && <p role="alert">{inspection.issue}</p>}
          <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
            disabled={!context.title || !context.problem || visibleAnalysis?.kind === 'loading' || Boolean(inspection.issue)}
            onClick={() => void generateReport()}>Generate investigation report</button>
        </div>) : needsInvestigation}
      </WorkspaceArea>
      <fieldset className="min-w-0" disabled={Boolean(persistence.busy || persistence.readOnly)}>
      <WorkspaceArea {...panels} name="timeline">
        {!created ? needsInvestigation :
        <section aria-label="Maintenance event timeline" className="space-y-2 border-t pt-2">
          <h3 className="font-semibold">Maintenance event timeline</h3>
          <p>Timeline edits stay in this workspace and do not persist when you reopen the saved record.</p>
          <TimelineEvents events={events} evidence={item => renderTimelineEvidence(item, timelineVerification)}
            evidenceStatus={item => timelineEvidenceStatus(item, timelineVerification)}
            reviewStatus={event => eventReviewStatus(event, timelineVerification)}
            actions={event => <>
            <EventReviewControls event={event} review={eventReviews[event.id]}
              evidenceCurrent={eventEvidenceCurrent(event, timelineVerification)} onReview={review => updateEventReview(event, review)} />
            <div className="flex flex-wrap gap-3">
              <button type="button" className="underline" aria-label={`Edit event ${event.description}`}
                onClick={() => setEventDraft(event)}>Edit event</button>
              <button type="button" className="underline" aria-label={`Remove event ${event.description}`} onClick={() => {
                setEvents(items => items.filter(item => item.id !== event.id));
                clearEventReviews([event.id]);
                if (eventDraft?.id === event.id) setEventDraft(undefined);
              }}>Remove event</button>
            </div></>} />
          {!!timelineSelected.length && <button type="button" className="underline disabled:opacity-50"
            disabled={!inventoryReady || timelineCheck.pending || reportChecking}
            onClick={() => void checkTimeline()}>Revalidate timeline evidence</button>}
          {timelineCheck.pending && <p role="status">Checking timeline evidence…</p>}
          {timelineCheck.failed && <p role="alert">Timeline evidence could not be verified.</p>}
          {eventDraft ? <TimelineEditor draft={eventDraft} editing={eventDraft.id !== 0}
            choices={[...attached, ...(eventDraft.evidence && !attachedKeys.has(evidenceKey(eventDraft.evidence.reference))
              ? [eventDraft.evidence] : [])].map(item => ({ key: evidenceKey(item.reference),
              label: `${item.citation.label} · revision ${item.reference.revision} · ${position(item.citation)}${
                !isCurrent(item.reference) || !attachedKeys.has(evidenceKey(item.reference)) ? ' · unavailable or unconfirmed' : ''}` }))}
            selectedKey={eventDraft.evidence ? evidenceKey(eventDraft.evidence.reference) : ''}
            onSelect={key => setEventDraft({ ...eventDraft, evidence: attached.find(item => evidenceKey(item.reference) === key) ??
              (eventDraft.evidence && evidenceKey(eventDraft.evidence.reference) === key ? eventDraft.evidence : undefined) })}
            onChange={setEventDraft} onSave={saveEvent} onCancel={() => setEventDraft(undefined)} />
            : <button type="button" className="rounded border px-2 py-1" onClick={() => setEventDraft(newMaintenanceEvent(0))}>Add event</button>}
        </section>}
      </WorkspaceArea>
      <WorkspaceArea {...panels} name="evidence">
        {!created ? needsInvestigation : <>
        <section aria-label="Search registered evidence" className="space-y-2 border-t pt-2">
          <h3 className="font-semibold">Search registered evidence</h3>
          {exactCue && <div className="space-y-1">
            <p>{exactAvailable ? <>Exact citation search · {chosen?.label} · Revision {exactCue.citation.revision}
              {' '}· {position(exactCue.citation)}</> : 'The cited passage is unavailable for exact search.'}</p>
            <button type="button" className="underline focus-visible:outline" onClick={() => {
              clearSearch(); setOrdinarySearch(true); setQuery(''); setSourceChoice('');
            }}>Use ordinary evidence search</button>
          </div>}
          <p>Use an equipment tag, symptom or procedure term. Results are bounded lexical matches.</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid">Search terms
              <input className="rounded border p-1" maxLength={600} value={query}
                onChange={event => { clearSearch(); setQuery(event.target.value); }} />
            </label>
            {record.equipment?.trim() && <button type="button" className="underline" onClick={() => {
              clearSearch(); setQuery(record.equipment!.trim());
            }}>Use equipment identifier</button>}
            {!exactCue && <label className="grid">Source scope
              <select className="rounded border p-1" value={sourceChoice}
                onChange={event => { clearSearch(); setSourceChoice(event.target.value); }}>
                <option value="">All registered sources</option>
                {sourceChoice && !chosen && <option value={sourceChoice} disabled>Selected revision unavailable</option>}
                {sources?.map(source => <option key={sourceKey(source)} value={sourceKey(source)}>{source.label} · rev. {source.revision}</option>)}
              </select>
            </label>}
            <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
              disabled={!inventoryReady || sourceMissing || !query.trim() || searching || !!exactCue && !exactAvailable}
              onClick={() => void search()}>Search passages</button>
          </div>
          {!inventoryReady && <p role="status">{checking ? 'Checking source availability…' : 'Source inventory unavailable.'}</p>}
          {sourceMissing && <p role="status">The selected source revision is unavailable. Choose a current source explicitly.</p>}
          {chosen?.document?.status === 'partial' && <p>Extraction incomplete for this source. Only extracted passages can match.</p>}
          {searching && <p role="status">Searching registered passages…</p>}
          {searchError && <p role="alert">{searchError}</p>}
          {inventoryReady && results?.length === 0 && <p>{exactCue ? 'The exact cited passage was not found. Try another search term.'
            : 'No matching evidence. Try a different term or source scope.'}</p>}
          {inventoryReady && results && currentResults && currentResults.length < results.length &&
            <p role="status">Some search matches are no longer current. Search again for current passages.</p>}
          {inventoryReady && [...new Set(currentResults?.map(hit => hit.citation.source_id))].map(id => {
            const hits = currentResults!.filter(hit => hit.citation.source_id === id);
            return <section key={id} className="rounded border p-2">
              <h4 className="font-semibold">{hits[0].citation.label} · revision {hits[0].citation.revision}</h4>
              {hits.map(hit => {
                const key = evidenceKey(hit.reference);
                const selected = session ? associations.items?.some(item => item.role === 'current' && evidenceKey(item.reference) === key) :
                  attached.some(item => evidenceKey(item.reference) === key);
                return <details key={key} className="py-1">
                  <summary className="cursor-pointer">Inspect {position(hit.citation)}</summary>
                  <Passage hit={hit} />
                  <button type="button" className="underline disabled:opacity-50" disabled={selected || (session
                    ? persistence.readOnly || !associations.items || !!associations.busy : attached.length >= MAX_ATTACHED)}
                    onClick={() => {
                      if (exactCue && (latestExact.current.cue !== exactCue || !latestExact.current.available ||
                          latestExact.current.version !== searchedVersion || !matchesCitedPassage(hit, exactCue))) return;
                      if (session) void associations.add('current', hit);
                      else setAttached(current => current.length >= MAX_ATTACHED || current.some(item => evidenceKey(item.reference) === key)
                        ? current : [...current, { reference: hit.reference, citation: hit.citation }]);
                    }}>
                    {selected ? 'Evidence collected' : 'Add passage'}
                  </button>
                </details>;
              })}
            </section>;
          })}
        </section>
        {session ? <SavedEvidencePanel state={associations} role="current" readOnly={persistence.readOnly} /> :
        <section aria-label="Collected document evidence" className="space-y-2 border-t pt-2">
          <h3 className="font-semibold">Collected document evidence</h3>
          {attached.length === MAX_ATTACHED && <p>Maximum of 12 collected passages reached.</p>}
          {!attached.length && <p>Search and select passages to add evidence.</p>}
          {attached.length > 0 && <button type="button" className="underline" disabled={!inventoryReady || reportChecking}
            onClick={() => { if (!reportRequest.current) { clearTimelineCheck(); setVerified({}); setRecheck(value => value + 1); } }}>Revalidate collected evidence</button>}
          {verifyError && <p role="alert">Collected evidence could not be verified. Revalidate before relying on it.</p>}
          {attached.map(({ reference, citation }) => {
            const key = evidenceKey(reference);
            const hit = isCurrent(reference) && verified[key];
            const unavailable = inventoryReady && (!isCurrent(reference) || verified[key] === null);
            return <details key={key} className="rounded border p-2" onToggle={event => {
              if (event.currentTarget.open && isCurrent(reference) && !reportRequest.current) {
                setVerified({});
                setRecheck(value => value + 1);
              }
            }}>
              <summary className="cursor-pointer">{citation.label} · revision {citation.revision} · {position(citation)}
                {unavailable ? ' · unavailable' : !hit ? ' · unconfirmed' : ' · current'}</summary>
              {hit ? <Passage hit={hit} /> : <p>
                {unavailable ? 'This exact passage is unavailable. Search and explicitly select replacement evidence if needed.'
                  : 'Current evidence is unconfirmed.'} Source ID {reference.source_id} · Passage {citation.passage_id}
              </p>}
              <label className="grid">Investigator relevance note
                <textarea className="rounded border p-1" maxLength={1000} value={notes[key] ?? ''} onChange={event => {
                  const value = event.target.value;
                  setNotes(current => ({ ...current, [key]: value }));
                }} />
              </label>
              <button type="button" className="underline" onClick={() => {
                setAttached(current => current.filter(item => evidenceKey(item.reference) !== key));
                setNotes(current => Object.fromEntries(Object.entries(current).filter(([id]) => id !== key)));
              }}>Remove passage</button>
            </details>;
          })}
        </section>}
        </>}
      </WorkspaceArea>
      <WorkspaceArea {...panels} name="troubleshooting">
        {session && created ? <p>Saved investigations use the server-authorized comparison in Historical Investigations.</p> :
          !created ? needsInvestigation : <section aria-label="AI-assisted investigation" className="space-y-2 border-t pt-2">
          <h3 className="font-semibold">AI-assisted investigation</h3>
          <p>Review aid for qualified personnel. Use the full approved site procedure for any work on equipment.</p>
          <details className="rounded border p-2">
            <summary className="cursor-pointer">Review analysis inputs</summary>
            <dl className="grid gap-1 whitespace-pre-wrap break-words">
              {(['problem', 'equipment', 'description', 'symptoms', 'measurements', 'context', 'unknowns'] as const).map(key =>
                <div key={key}><dt className="font-medium">{fields.find(field => field[0] === key)?.[1]}</dt>
                  <dd>{context[key] || 'Unknown'}</dd></div>)}
            </dl>
            <ul className="break-all">{attached.map(item => <li key={evidenceKey(item.reference)}>
              {item.citation.label} · revision {item.reference.revision} · {position(item.citation)} · ID {item.reference.source_id}
              {!isCurrent(item.reference) || !verified[evidenceKey(item.reference)] ? ' · unconfirmed or unavailable' : ''}
            </li>)}</ul>
            <p>Analysis sends these reported fields and selected excerpts to the chosen local model.</p>
          </details>
          {!model && <p role="status">Choose an available local text model for analysis. Passage search and review remain available.</p>}
          {!attached.length && <p>Collect relevant document evidence before requesting analysis.</p>}
          {attached.length > 0 && collected.length !== attached.length &&
            <p role="status">Revalidate or remove unavailable passages before requesting analysis.</p>}
          <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
            disabled={!analysisReady || visibleAnalysis?.kind === 'loading'} onClick={() => void analyze()}>
            Analyze investigation with local AI
          </button>
          {visibleAnalysis?.kind === 'loading' && <p role="status">Analyzing selected passages…{' '}
            <button type="button" className="underline" onClick={() => {
              analysisRequest.current?.abort();
              analysisRequest.current = null;
              setAnalysis({ key: analysisKey, kind: 'error', message: 'Analysis cancelled.' });
            }}>Cancel analysis</button></p>}
          {visibleAnalysis?.kind === 'error' && <p role="alert">{visibleAnalysis.message}</p>}
          {visibleAnalysis?.kind === 'ready' && <div className="space-y-2">
            <p>User-reported problem · {context.problem}</p>
            <p>Model · {visibleAnalysis.result.model}</p>
            {!visibleAnalysis.result.findings.some(item => item.category === 'precaution') &&
              <p>Relevant precautions were not established by the selected evidence.</p>}
            {!visibleAnalysis.result.findings.length && <p>The selected passages did not yield a grounded finding.</p>}
            {visibleAnalysis.result.findings.map(item => {
              const hit = verified[evidenceKey(attached[item.evidence - 1].reference)];
              if (!hit) return null;
              return <article key={item.evidence} className="rounded border p-2">
                <h4 className="font-medium">{analysisLabels[item.category]}</h4>
                <p>{item.explanation}</p><p>{item.uncertainty}</p>
                <details>
                  <summary className="cursor-pointer">{hit.citation.label} · revision {hit.reference.revision} · {position(hit.citation)}</summary>
                  <Passage hit={hit} />
                </details>
                <label>Finding review{' '}
                  <select value={reviews[item.evidence] ?? ''} onChange={event => {
                    const value = event.target.value;
                    if ((reviews[item.evidence] ?? '') !== value) invalidateReportSnapshot();
                    setReviews(current => ({ ...current, [item.evidence]: value }));
                  }}>
                    <option value="">No review note</option><option>Reviewed</option>
                    <option>Needs further investigation</option><option>Not relevant</option>
                  </select>
                </label>
              </article>;
            })}
            {visibleAnalysis.result.missing.length > 0 && <>
              <h4 className="font-medium">Missing from reported fields</h4>
              <p>{visibleAnalysis.result.missing.join(' · ')}</p>
              <h4 className="font-medium">Follow-up questions</h4>
              <ul className="list-disc pl-4">{visibleAnalysis.result.questions.map(question => <li key={question}>{question}</li>)}</ul>
            </>}
          </div>}
        </section>}
      </WorkspaceArea>
      </fieldset>
      <WorkspaceArea {...panels} name="conclusion">
        {!created ? needsInvestigation : session ? <>
          {persistence.dirty && <p>Save investigation details before requesting or reviewing saved AI suggestions.</p>}
          <SavedConclusionSuggestions state={savedSuggestions} model={model} associations={associations.items}
            readOnly={persistence.readOnly || persistence.dirty || !!persistence.busy}
            reloadInvestigation={persistence.reload} conclusions={savedPlan.plan?.conclusions.filter(row =>
              row.review !== 'rejected' && row.review !== 'needs_clarification' &&
              row.evidence.every(link => link.verification === 'verified') &&
              (row.content.category !== 'Contradictions and inconsistencies' || row.content.resolution.trim()))} />
          <SavedInvestigationPlan state={savedPlan} associations={associations.items} readOnly={persistence.readOnly || !!persistence.busy}
            reloadInvestigation={persistence.reload} />
        </> : <>
          <ConclusionSuggestionPanel state={suggestions} model={model} choices={templateChoices} disabled={Boolean(planEditor)}
            onAdapt={adaptSuggestion} renderEvidence={item => renderLinkedEvidence(item, verified, 'conclusion')} />
          <ConclusionWorkspace plan={plan} editor={adoption && !canAdopt ? undefined : planEditor} choices={templateChoices}
            unavailable={entry => entryUnavailable(entry)} renderEvidence={item => renderLinkedEvidence(item, verified, 'conclusion')}
            adopting={Boolean(adoption)} onEdit={editor => {
              if (!editor) setAdoption(undefined);
              setPlanEditor(editor);
            }} onSave={savePlanEdit} />
        </>}
      </WorkspaceArea>
      <fieldset className="min-w-0" disabled={Boolean(persistence.busy || persistence.readOnly)}>
      <WorkspaceArea {...panels} name="historical">
        <HistoricalInvestigations library={historical} created={created} equipment={record.equipment} symptoms={record.symptoms}
          savedLink={session ? { busy: !!associations.busy || !associations.items,
            add: (hit, rationale) => associations.add('historical', hit, rationale) } : undefined} />
        {session ? created && <>
          <SavedEvidencePanel state={associations} role="historical" readOnly={persistence.readOnly} />
          {persistence.dirty && <p>Save investigation edits before starting server-authorized analysis.</p>}
          <SavedComparisonPanel state={associations} model={model} readOnly={persistence.readOnly || persistence.dirty} />
        </> : <HistoricalComparisonPanel state={historicalComparison} model={model} title={context.title} choices={comparisonChoices}
          editorOpen={Boolean(planEditor)} onAdapt={adaptHistoricalSuggestion} />}
      </WorkspaceArea>
      <WorkspaceArea {...panels} name="comparison">
        <p>Use the current investigation as context. Comparison entries record investigator observations and have their own sources and review.</p>
        <CrossDocumentConsistency sources={sources} model={model} checking={checking} onProgress={setComparisonProgress} />
      </WorkspaceArea>
      </fieldset>
    </div>
  </details>;
}
