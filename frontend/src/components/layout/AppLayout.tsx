/**
 * frontend/src/components/layout/AppLayout.tsx
 * --------------------------------------------
 * Single-Window Engineering Console (White & Light Blue Industrial Theme)
 * Displays all 13 Core Workbench Modules with Direct Multi-Role URL Routing
 * (/admin, /manager, /user).
 */

import React, { useState, useEffect } from 'react';
import { useWorkbench } from '../../context/WorkbenchContext';
import { useAuth } from '../../context/AuthContext';
import { ToastContainer } from '../common/ToastContainer';
import { ChatView } from '../chat/ChatView';
import { LocalHistorySettings } from '../chat/LocalHistorySettings';
import { DocumentsView } from '../documents/DocumentsView';
import { ModelScanner } from '../models/ModelScanner';
import { CompanyKnowledgeGraph } from '../graph/CompanyKnowledgeGraph';
import { ToolsView } from '../tools/ToolsView';
import { SettingsView } from '../settings/SettingsView';
import { TaskHistoryView } from '../tasks/TaskHistoryView';
import { AuditDashboard } from '../audit/AuditDashboard';
import { SystemHealth } from '../health/SystemHealth';
import { SecurityDiagnostics } from '../security/SecurityDiagnostics';
import { DemoScenarioLauncher } from '../demo/DemoScenarioLauncher';
import { ReportWorkspace } from '../artifacts/ReportWorkspace';
import { RolePortalView } from '../auth/RolePortalView';
import { StatusBar } from './StatusBar';
import type { ActiveTab } from '../../types';
import {
  Zap,
  Terminal,
  FileSpreadsheet,
  BookOpen,
  History,
  Shield,
  Cpu,
  Sliders,
  User as UserIcon,
  Search,
  Network,
  Wrench,
  Lock,
  Users,
} from 'lucide-react';
import { LoginModal } from '../auth/LoginModal';

interface TabItem {
  id: ActiveTab;
  label: string;
  shortLabel: string;
  icon: React.FC<{ className?: string }>;
  count?: number;
  badge?: string;
  group: 'operations' | 'knowledge' | 'system';
}

function ChatWorkspace({ visible }: { visible: boolean }) {
  const [visited, setVisited] = useState(visible);
  useEffect(() => {
    if (!visible) return;
    setVisited(true);
    if (document.activeElement === document.body) document.getElementById('chat-input-textarea')?.focus();
  }, [visible]);
  if (!visible && !visited) return null;
  return <div hidden={!visible} className={visible ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}><ChatView /></div>;
}

export const AppLayout: React.FC = () => {
  const { activeTab, setActiveTab, isBackendConnected, documents, selectedModel, capabilities, runProfile,
    historyRetention, isCheckingHealth } = useWorkbench();
  const local = (runProfile ?? capabilities?.run_profile) === 'local_dev';
  const visibleTab = local ? 'chat' : activeTab;
  const { user, isLoading } = useAuth();
  const [isLoginOpen, setIsLoginOpen] = useState(false);

  // Check URL pathname on mount and on history changes (/admin, /manager, /user)
  useEffect(() => {
    const checkRoute = () => {
      const path = window.location.pathname.toLowerCase();
      if (
        path.includes('/admin') ||
        path.includes('/aadmin') ||
        path.includes('/manager') ||
        path.includes('/operator') ||
        path.includes('/user') ||
        path.includes('/viewer')
      ) {
        setActiveTab('roles');
      }
    };

    checkRoute();
    window.addEventListener('popstate', checkRoute);
    return () => window.removeEventListener('popstate', checkRoute);
  }, [setActiveTab]);

  const allTabs: TabItem[] = [
    // 1. Operations & Execution
    { id: 'demo', label: 'Demo Scenarios', shortLabel: 'PROCEDURES', icon: Zap, group: 'operations' },
    { id: 'chat', label: 'Agent Chat', shortLabel: 'TERMINAL', icon: Terminal, group: 'operations' },
    { id: 'tasks', label: 'Agent Tasks', shortLabel: 'TASKS', icon: History, group: 'operations' },
    { id: 'artifacts', label: 'Artifacts & Reports', shortLabel: 'REPORTS', icon: FileSpreadsheet, group: 'operations' },

    // 2. Knowledge & Models
    { id: 'documents', label: 'Documents & RAG', shortLabel: 'DOCS', icon: BookOpen, count: documents.length, group: 'knowledge' },
    { id: 'graph', label: 'Knowledge Graph', shortLabel: 'GRAPH', icon: Network, group: 'knowledge' },
    { id: 'models', label: 'Local Models', shortLabel: 'MODELS', icon: Search, group: 'knowledge' },
    { id: 'tools', label: 'Tool Registry', shortLabel: 'TOOLS', icon: Wrench, group: 'knowledge' },

    // 3. Security, Health & System
    { id: 'roles', label: 'RBAC Portals', shortLabel: 'ROLES (/admin)', icon: Users, group: 'system' },
    { id: 'audit', label: 'Audit Log', shortLabel: 'AUDIT', icon: Shield, group: 'system' },
    { id: 'health', label: 'System Health', shortLabel: 'HEALTH', icon: Cpu, group: 'system' },
    { id: 'security', label: 'Security Posture', shortLabel: 'SECURITY', icon: Lock, group: 'system' },
    { id: 'settings', label: 'Settings', shortLabel: 'CONFIG', icon: Sliders, group: 'system' },
  ];

  const handleNavigateToRole = (path: string) => {
    window.history.pushState({}, '', path);
    setActiveTab('roles');
  };

  return (
    <div className="flex h-dvh w-full min-h-0 flex-col bg-[#f0f7ff] text-[#0f172a] overflow-hidden font-sans select-text">
      <ToastContainer />

      {/* Top Header Bar */}
      <header className="border-b border-slate-200 bg-white px-3 py-1 flex flex-col gap-1 sm:px-4 shrink-0 select-none shadow-sm z-20 font-sans">
        {/* Top Row: Brand & Quick Role Route Switcher */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 shrink-0 bg-blue-500 rounded-lg flex items-center justify-center text-white font-bold font-display text-lg shadow-sm">
              S
            </div>
            <div>
              <div className="font-display font-semibold text-lg text-slate-800 tracking-tight leading-none">
                Sovereign Dashboard
              </div>
              <div className="text-[10px] text-slate-500 font-medium tracking-wide uppercase">
                {local ? 'Local development · Non-production · Chat, Vision when ready, Local Knowledge, Workflows & Drafts' : 'On-premise workbench'}
              </div>
            </div>
          </div>

          {/* Quick Role View Direct Links (/admin, /manager, /user) */}
          {!local && <nav aria-label="Role information links" className="flex items-center gap-1 bg-slate-50 p-1 border border-slate-200 rounded-lg">
            <span className="text-[10px] font-medium text-slate-500 px-1 uppercase">Roles:</span>
            <button
              onClick={() => handleNavigateToRole('/admin')}
              className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-white text-slate-700 hover:bg-slate-100 border border-slate-200 transition-all shadow-sm"
              title="Open administrator role portal information"
            >
              👑 Admin
            </button>
            <button
              onClick={() => handleNavigateToRole('/manager')}
              className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-white text-slate-700 hover:bg-slate-100 border border-slate-200 transition-all shadow-sm"
              title="Open operations manager role portal information"
            >
              🛠️ Manager
            </button>
            <button
              onClick={() => handleNavigateToRole('/user')}
              className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-white text-slate-700 hover:bg-slate-100 border border-slate-200 transition-all shadow-sm"
              title="Open standard user role portal information"
            >
              👤 User
            </button>
          </nav>}

          {/* Active Model Indicator Chip */}
          <div className="flex max-w-full min-w-0 items-center gap-2 px-2.5 py-1 bg-blue-50 border border-blue-100 rounded-full text-xs font-medium text-blue-700">
            <span className="text-blue-400">Model:</span>
            <span className="truncate" title={selectedModel || 'QWEN2.5:7B'}>{selectedModel || 'QWEN2.5:7B'}</span>
          </div>

          {/* User Profile & Airgap Status */}
          <div className="ml-auto flex min-w-0 items-center gap-2">
            <div className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-full text-[10px] font-medium flex items-center gap-1.5 text-slate-600">
              <span className={`w-2 h-2 rounded-full ${isBackendConnected ? 'bg-emerald-500' : 'bg-rose-500'}`} />
              <span>{isBackendConnected ? 'Connected' : 'Offline'}</span>
            </div>

            <button
              onClick={() => setIsLoginOpen(true)}
              className="px-3 py-1.5 bg-white border border-slate-200 hover:border-blue-300 hover:text-blue-600 rounded-full text-slate-700 font-medium text-xs flex items-center gap-1.5 transition-colors shadow-sm"
            >
              <UserIcon className="w-3.5 h-3.5 text-blue-500" />
              <span>{user?.username ?? 'Sign In'}</span>
            </button>
          </div>
        </div>

        {/* Navigation Tabs Strip */}
        <nav aria-label="Workbench modules" tabIndex={0} className="flex min-w-0 items-center gap-1 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-1 focus-visible:outline-2 focus-visible:outline-blue-600">
          {allTabs.filter(tab => !local || tab.id === 'chat').map((tab) => {
            const isActive = visibleTab === tab.id;
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                title={tab.label}
                aria-current={isActive ? 'page' : undefined}
                className={`flex shrink-0 items-center gap-1 px-2 py-1 text-xs font-medium rounded-md transition-all whitespace-nowrap ${
                  isActive
                    ? 'bg-white text-blue-600 shadow-sm border border-slate-200'
                    : 'text-slate-600 hover:text-blue-600 hover:bg-slate-100/50 border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
                {tab.count !== undefined && tab.count > 0 && (
                  <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${isActive ? 'bg-blue-100 text-blue-700' : 'bg-slate-200 text-slate-600'}`}>
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
        {local && user && <LocalHistorySettings key={user.id} currentMode={historyRetention} />}
      </header>

      {/* Main Full-Screen Native Studio Workspace */}
      <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-[#f0f7ff]">
        {isLoading ? <p role="status" className="m-6 text-sm text-slate-700">Checking your session…</p>
          : !user ? <div className="m-6 space-y-2 text-sm text-slate-700">
            <p>{local ? 'Sign in as local_dev with the password printed in the backend terminal.' :
              'Sign in to open the workbench.'}
              {local && historyRetention === 'durable' ? ' Saved conversations are available after sign-in.' :
                local && historyRetention === 'disposable' ? ' Chat history lasts for this run.' : ''}
            </p>
            <button type="button" onClick={() => setIsLoginOpen(true)} className="font-medium text-blue-700 underline">Sign In</button>
          </div>
          : <React.Fragment key={user.id}>
            {local && <div className="max-h-[42dvh] shrink-0 overflow-auto border-b border-slate-200 bg-white">
              <details id="models-runtime-panel">
                <summary className="cursor-pointer px-5 py-2 text-sm font-medium text-slate-700 focus-visible:outline">Models and runtime</summary>
                <ModelScanner compact />
              </details>
              <details id="local-tools-panel">
                <summary className="cursor-pointer px-5 py-2 text-sm font-medium text-slate-700 focus-visible:outline">Local agent tools</summary>
                <ToolsView local />
              </details>
              <details>
                <summary className="cursor-pointer px-5 py-2 text-sm font-medium text-slate-700 focus-visible:outline">Runtime diagnostics</summary>
                <SystemHealth compact />
              </details>
            </div>}
            {visibleTab === 'demo' && <DemoScenarioLauncher />}
            <ChatWorkspace key={local ? 'local' : 'standard'} visible={visibleTab === 'chat'} />
            {visibleTab === 'tasks' && <TaskHistoryView />}
            {visibleTab === 'artifacts' && <ReportWorkspace report={capabilities}
              checking={isCheckingHealth}
              canEdit={['dev', 'development'].includes(capabilities?.environment.toLowerCase() ?? '')} />}
            {visibleTab === 'documents' && <DocumentsView />}
            {visibleTab === 'graph' && <CompanyKnowledgeGraph />}
            {visibleTab === 'models' && <ModelScanner />}
            {visibleTab === 'tools' && <ToolsView />}
            {visibleTab === 'roles' && <RolePortalView />}
            {visibleTab === 'audit' && <AuditDashboard />}
            {visibleTab === 'health' && <SystemHealth />}
            {visibleTab === 'security' && <SecurityDiagnostics />}
            {visibleTab === 'settings' && <SettingsView />}
          </React.Fragment>}
      </main>

      {/* Persistent Bottom Status Telemetry Bar */}
      {user && <StatusBar key={user.id} />}

      <LoginModal isOpen={isLoginOpen} onClose={() => setIsLoginOpen(false)} localDev={local} />
    </div>
  );
};
