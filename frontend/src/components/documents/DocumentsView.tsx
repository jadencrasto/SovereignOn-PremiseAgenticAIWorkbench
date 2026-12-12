import React, { useState } from 'react';
import { useWorkbench } from '../../context/WorkbenchContext';
import { DropZone } from './DropZone';
import { DocumentList } from './DocumentList';
import { DocumentDetailModal } from './DocumentDetailModal';
import { uploadDocument, deleteDocument } from '../../api/documents';
import { capabilityFor, describeCapability } from '../../api/capabilities';
import { FileText, RefreshCw, Database, Shield, Layers } from 'lucide-react';

export const DocumentsView: React.FC = () => {
  const { documents, isDocsLoading, documentsError, refreshDocuments, addToast, capabilities,
    isCheckingHealth, setActiveTab, runProfile } = useWorkbench();
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);

  const handleUpload = async (file: File) => {
    setIsUploading(true);
    try {
      const res = await uploadDocument(file);
      addToast('success', `Indexed "${res.filename}" into ${res.chunks} vector chunks.`);
      await refreshDocuments();
    } catch (err: any) {
      addToast('error', err.message || 'Failed to ingest document.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleDelete = async (documentId: string) => {
    try {
      const res = await deleteDocument(documentId);
      addToast('success', `Deleted document (${res.chunks_deleted} chunks purged).`);
      if (selectedDocId === documentId) {
        setSelectedDocId(null);
      }
      await refreshDocuments();
    } catch (err: any) {
      addToast('error', err.message || 'Failed to delete document.');
    }
  };

  const status = capabilityFor(capabilities, 'document_rag', !isCheckingHealth);
  const local = (runProfile ?? capabilities?.run_profile) === 'local_dev';
  if (status.state !== 'available') {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto bg-white p-6 text-slate-800">
        <div className="mx-auto max-w-5xl space-y-5">
          <h1 className="text-xl font-bold text-slate-900">Documents &amp; Knowledge</h1>
          <section aria-label="Protected document library" className="rounded-lg border border-slate-200 p-4">
            <h2 className="font-semibold">Protected document library</h2>
            <p role="status" className="mt-2 text-sm">
              Document ingestion and retrieval are {status.state}. {describeCapability(status)}
            </p>
            <p className="mt-1 text-sm">No documents can be indexed or searched here while this capability is unavailable.</p>
          </section>
          <section aria-label="Chat file analysis" className="rounded-lg border border-slate-200 p-4">
            <h2 className="font-semibold">Chat file analysis</h2>
            {!capabilities ? <p className="mt-2 text-sm">
              {isCheckingHealth ? 'Checking file analysis availability…' : 'File analysis status could not be confirmed.'}
            </p> : capabilities.text_file_understanding === true && !local ? <>
              <p className="mt-2 text-sm">Attach UTF-8 TXT, CSV or JSON in Chat to preview the file and ask a question.
                File analysis is request-scoped and does not add sources to the document library.</p>
              <button type="button" onClick={() => setActiveTab('chat')}
                className="mt-3 rounded-md bg-blue-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-800">
                Open Chat to attach a file
              </button>
            </> : <p className="mt-2 text-sm">TXT, CSV and JSON attachment analysis is unavailable in this session.</p>}
            <p className="mt-2 text-sm">Direct PDF, DOCX and XLSX Chat attachments are unavailable.</p>
          </section>
          <section aria-label="Registered local sources" className="rounded-lg border border-slate-200 p-4">
            <h2 className="font-semibold">Registered local sources</h2>
            {local ? capabilities?.local_knowledge?.available === true ? <>
              <p className="mt-2 text-sm">Use Local knowledge in Chat to register a supported file and check its extraction result. Choose a registered source to ask about it.</p>
              <button type="button" onClick={() => setActiveTab('chat')} className="mt-3 text-sm font-medium text-blue-700 underline focus-visible:outline">
                Open Chat for local sources
              </button>
            </> : <p role="status" className="mt-2 text-sm">{isCheckingHealth ? 'Checking local knowledge availability…' : 'Local knowledge is unavailable in this session.'}</p>
              : <p className="mt-2 text-sm">Source registration and questions about registered sources are available in Chat in the local development profile.</p>}
          </section>
        </div>
      </div>
    );
  }

  if (documentsError) {
    return <div className="flex-1 bg-white p-6">
      <h1 className="text-xl font-bold text-slate-900">Document Knowledge &amp; Local RAG</h1>
      <p role="alert" className="mt-3 text-sm text-slate-700">{documentsError}</p>
      <button className="mt-3 text-sm underline" onClick={() => refreshDocuments()} disabled={isDocsLoading}>Retry</button>
    </div>;
  }

  if (isDocsLoading && documents.length === 0) {
    return <div className="flex-1 bg-white p-6">
      <h1 className="text-xl font-bold text-slate-900">Documents &amp; Knowledge</h1>
      <p role="status" className="mt-3 text-sm text-slate-700">Loading the document library…</p>
    </div>;
  }

  const totalChunks = documents.reduce((acc, d) => acc + d.chunk_count, 0);

  return (
    <div className="flex-1 flex flex-col h-full overflow-y-auto bg-white p-6">
      <div className="max-w-5xl mx-auto w-full space-y-6">
        {/* Header */}
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
              <FileText className="w-5 h-5 text-blue-600" />
              Document Knowledge & Local RAG
            </h1>
            <p className="text-xs text-slate-500 mt-1 max-w-xl">
              Ingest enterprise documents into the local ChromaDB vector store. Text is chunked with metadata preservation and embedded using Ollama's <code className="text-blue-600">nomic-embed-text</code>. Click any document to inspect stored chunks.
            </p>
          </div>

          <button
            onClick={() => refreshDocuments()}
            disabled={isDocsLoading}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-mono text-slate-600 transition-colors disabled:opacity-50 shadow-sm"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isDocsLoading ? 'animate-spin text-blue-600' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {/* Stats Row */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl border border-slate-200 bg-white shadow-sm space-y-1">
            <div className="flex items-center justify-between text-xs text-slate-500 font-mono">
              <span>Indexed Documents</span>
              <Database className="w-4 h-4 text-blue-600" />
            </div>
            <div className="text-2xl font-bold text-slate-900 font-mono">{documents.length}</div>
            <div className="text-[11px] text-slate-500 font-mono">Storage: data/chromadb</div>
          </div>

          <div className="p-4 rounded-xl border border-slate-200 bg-white shadow-sm space-y-1">
            <div className="flex items-center justify-between text-xs text-slate-500 font-mono">
              <span>Total Vector Chunks</span>
              <Layers className="w-4 h-4 text-indigo-500" />
            </div>
            <div className="text-2xl font-bold text-slate-900 font-mono">{totalChunks}</div>
            <div className="text-[11px] text-slate-500 font-mono">Model: nomic-embed-text</div>
          </div>

          <div className="p-4 rounded-xl border border-slate-200 bg-white shadow-sm space-y-1">
            <div className="flex items-center justify-between text-xs text-slate-500 font-mono">
              <span>Supported Ingestion</span>
              <Shield className="w-4 h-4 text-blue-600" />
            </div>
            <div className="text-sm font-semibold text-blue-600 font-mono mt-1">PDF, DOCX, TXT, MD</div>
            <div className="text-[11px] text-slate-500 font-mono">Local workspace</div>
          </div>
        </div>

        {/* Drag & Drop Upload */}
        <div>
          <h2 className="text-sm font-semibold text-slate-800 mb-2">Upload New Document</h2>
          <DropZone onUpload={handleUpload} isUploading={isUploading} />
        </div>

        {/* Document Table */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-slate-800">Indexed Knowledge Base</h2>
            <span className="text-xs font-mono text-slate-500">{documents.length} files (click row to inspect)</span>
          </div>
          <DocumentList
            documents={documents}
            onDelete={handleDelete}
            onSelectDocument={setSelectedDocId}
            isLoading={isDocsLoading}
          />
        </div>
      </div>

      {/* Document Detail / Chunk Inspector Modal */}
      <DocumentDetailModal
        documentId={selectedDocId}
        onClose={() => setSelectedDocId(null)}
      />
    </div>
  );
};

