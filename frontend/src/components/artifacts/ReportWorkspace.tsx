import { useState } from 'react';
import { describeCapability, type CapabilityReport } from '../../api/capabilities';

export function ReportWorkspace({ report, checking, canEdit }: {
  report: CapabilityReport | null; checking: boolean; canEdit: boolean;
}) {
  const [title, setTitle] = useState('');
  const [notes, setNotes] = useState('');
  const [preview, setPreview] = useState<{ title: string; notes: string }>();
  const canPreview = Boolean(title.trim() && notes.trim());
  const changed = preview?.title !== title.trim() || preview?.notes !== notes.trim();

  return (
    <section aria-labelledby="report-workspace-title" className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-5xl space-y-4">
        <header>
          <h1 id="report-workspace-title" className="text-xl font-semibold">Artifacts &amp; Reports</h1>
        </header>
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-slate-800">
          Protected report generation, artifact access and publication are currently unavailable.
        </p>
        {report ? <dl className="space-y-1 text-sm text-slate-600">
          {([
            ['artifact_access', 'Artifact access'],
            ['document_rag', 'Protected document retrieval'],
            ['approval_resume', 'Task approval and resume'],
          ] as const).map(([key, label]) => {
            const status = report.capabilities?.[key];
            return <div key={key}><dt className="inline font-medium">{label}</dt>
              <dd className="inline"> · {status ? `${status.state}. ${describeCapability(status)}` : 'Status unavailable.'}</dd></div>;
          })}
        </dl> : <p role="status" className="text-sm text-slate-600">
          {checking ? 'Checking report capabilities…' : 'Could not check report capabilities. Backend status is unknown.'}
        </p>}
        {canEdit && <>
          <div>
            <h2 className="font-semibold">Temporary notes</h2>
            <p className="text-sm text-slate-600">
              Notes and the latest preview stay in this browser view and clear when you leave. Nothing is saved.
            </p>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <form className="space-y-3 rounded-lg border border-slate-200 bg-white p-4" onSubmit={event => {
              event.preventDefault();
              if (canPreview && changed) setPreview({ title: title.trim(), notes: notes.trim() });
            }}>
              <label className="block space-y-1 text-sm font-medium">
                <span>Report title</span>
                <input className="w-full rounded border border-slate-300 p-2" value={title} maxLength={160}
                  onChange={event => setTitle(event.target.value)} />
              </label>
              <label className="block space-y-1 text-sm font-medium">
                <span>Draft notes</span>
                <textarea className="w-full rounded border border-slate-300 p-2" value={notes} rows={6} maxLength={4000}
                  onChange={event => setNotes(event.target.value)} />
              </label>
              <button type="submit" disabled={!canPreview || !changed} className="rounded bg-blue-700 px-3 py-2 text-sm text-white disabled:opacity-50">
                {preview ? 'Update preview' : 'Preview notes'}
              </button>
            </form>
            <section aria-label="Draft preview" className="min-w-0 rounded-lg border border-slate-200 bg-white p-4">
              <h2 className="font-semibold">Draft preview</h2>
              {preview ? <>
                <p role="status" className="my-2 text-sm text-slate-600">
                   Temporary preview · Evidence unverified
                </p>
                {changed && <p className="mb-2 text-sm text-slate-600">Preview does not include your latest edits.</p>}
                <h3 className="break-words font-medium">{preview.title}</h3>
                <p className="mt-2 whitespace-pre-wrap break-words text-sm">{preview.notes}</p>
              </> : <p className="mt-2 text-sm text-slate-600">Enter a title and notes to preview the draft.</p>}
            </section>
          </div>
        </>}
      </div>
    </section>
  );
}
