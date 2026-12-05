import React, { useEffect, useState } from 'react';
import {
  Activity,
  BrainCircuit,
  Cpu,
  Home,
  Layers,
  Mic,
} from 'lucide-react';
import type { ChatMessage, JarvisSystemState, MemoryItem, RoutingMode, WorkspaceTab } from './lib/types';
import { VoiceConsoleView } from './components/VoiceConsoleView';
import { RouterMqttView } from './components/RouterMqttView';
import { IntegrationsView } from './components/IntegrationsView';
import { MemoryPluginsView } from './components/MemoryPluginsView';
import { ArchitectureView } from './components/ArchitectureView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { OfflineIndicator } from './components/OfflineIndicator';

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'console', label: 'Console Vocale', shortLabel: 'Voce', icon: Mic },
  { id: 'router', label: 'Router LLM & MQTT', shortLabel: 'Router', icon: Activity },
  { id: 'integrations', label: 'Domotica, Alexa & MCP', shortLabel: 'Casa', icon: Home },
  { id: 'memory', label: 'Memoria & Plugin', shortLabel: 'Plugin', icon: BrainCircuit },
  { id: 'architecture', label: 'Architettura & Proxmox', shortLabel: 'Proxmox', icon: Layers },
];

const INITIAL_MESSAGES: ChatMessage[] = [
  {
    id: 'welcome-1',
    role: 'assistant',
    content:
      'J.A.R.V.I.S. è operativo con voce neurale 24 kHz, wake word "Jarvis", interruzione vocale mentre parla (barge-in) e ricerca web istantanea. Leggo esclusivamente sensori reali dell’host e di Home Assistant connesso, senza inventare dati.',
    timestamp: new Date().toISOString(),
    modelUsed: 'gemini-3.1-flash-lite',
    providerName: 'Google Gemini Flash Lite',
    taskProfile: 'fast_dialogue',
    thinkingTier: 'minimal (veloce)',
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('console');
  const [systemState, setSystemState] = useState<JarvisSystemState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>(INITIAL_MESSAGES);
  const [isSending, setIsSending] = useState(false);
  const [routingMode, setRoutingMode] = useState<RoutingMode>('auto');

  const fetchState = async () => {
    try {
      const resp = await fetch('/api/state');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as JarvisSystemState;
      setSystemState(data);
      setLoadError(null);
    } catch (err: unknown) {
      setLoadError(err instanceof Error ? err.message : 'Connessione al server J.A.R.V.I.S. non riuscita.');
    }
  };

  useEffect(() => {
    void fetchState();
  }, []);

  const handleSendMessage = async (text: string): Promise<string | null> => {
    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setIsSending(true);

    try {
      const resp = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          routingMode,
          history: nextHistory.slice(-6).map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await resp.json();
      if (data.state) setSystemState(data.state);

      if (!resp.ok) {
        const errText = data.error || 'Errore durante l’elaborazione della richiesta.';
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: 'assistant',
            content: errText,
            timestamp: new Date().toISOString(),
            error: true,
          },
        ]);
        return null;
      }

      const assistantMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: data.text,
        timestamp: new Date().toISOString(),
        modelUsed: data.modelUsed,
        providerName: data.providerName,
        taskProfile: data.taskProfile,
        thinkingTier: data.thinkingTier,
        latencyMs: data.latencyMs,
        toolCalls: data.toolCalls,
        sources: data.sources,
      };
      setMessages((prev) => [...prev, assistantMsg]);
      return data.text as string;
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `net-${Date.now()}`,
          role: 'assistant',
          content: 'Connessione interrotta con il core J.A.R.V.I.S. Verifica la rete e riprova.',
          timestamp: new Date().toISOString(),
          error: true,
        },
      ]);
      return null;
    } finally {
      setIsSending(false);
    }
  };

  const postAndSync = async (url: string, body?: Record<string, unknown>) => {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || `Errore richiesta ${url}`);
    }
    if (data.state) setSystemState(data.state);
    return data;
  };

  const activeNav = NAV_ITEMS.find((item) => item.id === activeTab) ?? NAV_ITEMS[0];
  const activeProvider =
    systemState?.providers.find((p) => p.id === systemState.activeProviderId) ??
    systemState?.providers[0];

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100">
      <div className="flex min-h-screen">
        {/* Desktop Sidebar (256px) */}
        <aside className="hidden w-64 shrink-0 flex-col justify-between border-r border-slate-800/90 bg-[#0E1420] lg:flex">
          <div className="p-5">
            <div className="flex items-center gap-2.5 px-2">
              <Cpu className="h-5 w-5 text-sky-400" />
              <span className="font-display text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap">
                J.A.R.V.I.S.
              </span>
            </div>

            <nav aria-label="Navigazione principale" className="mt-7 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const isActive = item.id === activeTab;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`flex min-h-[42px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                      isActive
                        ? 'bg-sky-500/15 text-sky-300'
                        : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-100'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="border-t border-slate-800/90 p-5 text-xs text-slate-400">
            <p className="font-medium text-slate-200">Proxmox Core</p>
            <p className="mt-1 font-mono text-[11px] text-slate-500">
              {systemState?.proxmoxHost || 'pve-node-01.tailnet.ts.net'}
            </p>
            {activeProvider && (
              <p className="mt-2 font-mono text-[11px] text-sky-400">
                {activeProvider.model}
              </p>
            )}
          </div>
        </aside>

        {/* Main Viewport */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Compact Top Bar (<= 56px on mobile) */}
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-4 border-b border-slate-800/90 bg-[#0B0F17]/95 px-4 backdrop-blur-md sm:px-6">
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="font-display font-bold text-slate-100 lg:hidden whitespace-nowrap shrink-0">
                J.A.R.V.I.S.
              </span>
              <span className="text-slate-600 lg:hidden" aria-hidden="true">/</span>
              <h1 className="truncate text-sm font-semibold text-slate-200 sm:text-base">
                {activeNav.label}
              </h1>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <PWAInstallButton />
            </div>
          </header>

          {/* Content Container */}
          <main className="mx-auto w-full max-w-[1320px] flex-1 px-4 pb-24 pt-6 sm:px-6 lg:pb-10">
            {loadError && !systemState && (
              <div className="rounded-xl border border-rose-800/70 bg-rose-950/40 p-6 text-sm text-rose-200">
                <p className="font-semibold">Impossibile contattare il backend J.A.R.V.I.S.</p>
                <p className="mt-1 text-xs text-rose-300">{loadError}</p>
                <button
                  type="button"
                  onClick={() => void fetchState()}
                  className="mt-4 rounded-lg bg-slate-100 px-4 py-2 text-xs font-semibold text-slate-950"
                >
                  Riprova connessione
                </button>
              </div>
            )}

            {!systemState && !loadError && (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
                <div className="h-[460px] animate-pulse rounded-xl border border-slate-800 bg-[#111827] lg:col-span-4" />
                <div className="h-[460px] animate-pulse rounded-xl border border-slate-800 bg-[#111827] lg:col-span-8" />
              </div>
            )}

            {systemState && activeTab === 'console' && (
              <VoiceConsoleView
                systemState={systemState}
                messages={messages}
                isSending={isSending}
                routingMode={routingMode}
                onRoutingModeChange={setRoutingMode}
                onSendMessage={handleSendMessage}
              />
            )}

            {systemState && activeTab === 'router' && (
              <RouterMqttView
                systemState={systemState}
                onSimulateFailover={async (providerId) => {
                  await postAndSync('/api/router/simulate-failover', { providerId });
                }}
                onResetRouter={async () => {
                  await postAndSync('/api/router/reset');
                }}
                onPublishMqtt={async (topic, payload) => {
                  await postAndSync('/api/mqtt/publish', { topic, payload });
                }}
              />
            )}

            {systemState && activeTab === 'integrations' && (
              <IntegrationsView
                systemState={systemState}
                onSyncHomeAssistant={async () => {
                  const resp = await fetch('/api/ha/sync', { method: 'POST' });
                  const data = await resp.json();
                  if (data.state) setSystemState(data.state);
                }}
                onHaCommand={async (payload) => {
                  await postAndSync('/api/ha/command', payload);
                }}
                onSendAlexaTts={async (deviceEntity, message) => {
                  await postAndSync('/api/alexa/tts', { deviceEntity, message });
                }}
                onTestAlexaWebhook={async (utterance) => {
                  const resp = await fetch('/api/alexa/webhook', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      version: '1.0',
                      session: { application: { applicationId: 'amzn1.ask.skill.jarvis-proxmox' } },
                      request: {
                        type: 'IntentRequest',
                        locale: 'it-IT',
                        intent: {
                          name: 'JarvisQueryIntent',
                          slots: { query: { name: 'query', value: utterance } },
                        },
                      },
                    }),
                  });
                  const json = (await resp.json()) as Record<string, unknown>;
                  await fetchState();
                  return json;
                }}
                onAddMcpServer={async (name, transport, target) => {
                  await postAndSync('/api/mcp/servers', { name, transport, target });
                }}
                onInvokeMcp={async (serverId, toolName) => {
                  const data = await postAndSync('/api/mcp/invoke', { serverId, toolName });
                  return (data.output || {}) as Record<string, unknown>;
                }}
              />
            )}

            {systemState && activeTab === 'memory' && (
              <MemoryPluginsView
                systemState={systemState}
                onAddMemory={async (category: MemoryItem['category'], content: string, tags: string[]) => {
                  await postAndSync('/api/memory', { category, content, tags });
                }}
                onDeleteMemory={async (id: string) => {
                  const resp = await fetch(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' });
                  const data = await resp.json();
                  if (data.state) setSystemState(data.state);
                }}
                onImportMarkdown={async (markdown: string) => {
                  const data = await postAndSync('/api/memory/import-markdown', { markdown });
                  return Number(data.importedCount || 0);
                }}
                onGeneratePlugin={async (prompt: string) => {
                  await postAndSync('/api/plugins/generate', { prompt });
                }}
                onApprovePlugin={async (id: string) => {
                  await postAndSync(`/api/plugins/${encodeURIComponent(id)}/approve`);
                }}
                onRejectPlugin={async (id: string) => {
                  await postAndSync(`/api/plugins/${encodeURIComponent(id)}/reject`);
                }}
                onSaveWorkspaceFile={async (name: string, content: string) => {
                  await postAndSync('/api/workspace/files', { name, content });
                }}
                onDeleteWorkspaceFile={async (name: string) => {
                  const resp = await fetch(`/api/workspace/files/${encodeURIComponent(name)}`, {
                    method: 'DELETE',
                  });
                  const data = await resp.json();
                  if (data.state) setSystemState(data.state);
                }}
              />
            )}

            {activeTab === 'architecture' && <ArchitectureView />}
          </main>
        </div>
      </div>

      {/* Mobile Bottom Tab Bar (56px height -> total sticky with 56px header = 112px <= 13.3% of 844px) */}
      <nav
        aria-label="Navigazione mobile"
        className="fixed bottom-0 left-0 right-0 z-40 grid h-14 grid-cols-5 border-t border-slate-800/90 bg-[#0E1420]/95 backdrop-blur-md lg:hidden"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = item.id === activeTab;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors ${
                isActive ? 'text-sky-400' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span className="truncate">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      <OfflineIndicator />
    </div>
  );
}
