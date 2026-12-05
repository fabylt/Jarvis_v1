import React, { useState } from 'react';
import { Cpu, Home, Info, Play, Plug, Plus, RefreshCw, Speaker } from 'lucide-react';
import type { JarvisSystemState } from '../lib/types';

interface IntegrationsViewProps {
  systemState: JarvisSystemState;
  onSyncHomeAssistant: () => Promise<void>;
  onHaCommand: (payload: {
    entityId: string;
    action: string;
    brightnessPct?: number;
    targetTemperature?: number;
  }) => Promise<void>;
  onSendAlexaTts: (deviceEntity: string, message: string) => Promise<void>;
  onTestAlexaWebhook: (utterance: string) => Promise<Record<string, unknown>>;
  onAddMcpServer: (name: string, transport: 'stdio' | 'sse', target: string) => Promise<void>;
  onInvokeMcp: (serverId: string, toolName: string) => Promise<Record<string, unknown>>;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}g ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m`;
  return `${mins}m`;
}

export const IntegrationsView: React.FC<IntegrationsViewProps> = ({
  systemState,
  onSyncHomeAssistant,
  onHaCommand,
  onSendAlexaTts,
  onTestAlexaWebhook,
  onAddMcpServer,
  onInvokeMcp,
}) => {
  const [syncingHa, setSyncingHa] = useState(false);
  const [selectedEcho, setSelectedEcho] = useState(systemState.echoDevices[0]?.entityId || '');
  const [ttsText, setTtsText] = useState('');
  const [ttsError, setTtsError] = useState<string | null>(null);
  const [alexaUtterance, setAlexaUtterance] = useState('leggi le risorse reali del server adesso');
  const [webhookResult, setWebhookResult] = useState<string | null>(null);
  const [webhookLoading, setWebhookLoading] = useState(false);

  const [mcpName, setMcpName] = useState('');
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'sse'>('sse');
  const [mcpTarget, setMcpTarget] = useState('');
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [mcpOutput, setMcpOutput] = useState<string | null>(null);

  const host = systemState.hostTelemetry;
  const haConn = systemState.haConnection;

  const handleSyncHa = async () => {
    setSyncingHa(true);
    try {
      await onSyncHomeAssistant();
    } finally {
      setSyncingHa(false);
    }
  };

  const handleSendTts = async (e: React.FormEvent) => {
    e.preventDefault();
    setTtsError(null);
    const target = selectedEcho || systemState.echoDevices[0]?.entityId || '';
    if (!target || !ttsText.trim()) return;
    try {
      await onSendAlexaTts(target, ttsText.trim());
      setTtsText('');
    } catch (err: unknown) {
      setTtsError(err instanceof Error ? err.message : 'Errore invio TTS su Echo.');
    }
  };

  const handleWebhookTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!alexaUtterance.trim()) return;
    setWebhookLoading(true);
    try {
      const json = await onTestAlexaWebhook(alexaUtterance.trim());
      setWebhookResult(JSON.stringify(json, null, 2));
    } finally {
      setWebhookLoading(false);
    }
  };

  const handleAddMcp = async (e: React.FormEvent) => {
    e.preventDefault();
    setMcpError(null);
    if (!mcpName.trim() || !mcpTarget.trim()) {
      setMcpError('Inserisci nome del server MCP e comando stdio oppure URL SSE.');
      return;
    }
    await onAddMcpServer(mcpName.trim(), mcpTransport, mcpTarget.trim());
    setMcpName('');
    setMcpTarget('');
  };

  const handleRunMcp = async (serverId: string, toolName: string) => {
    const out = await onInvokeMcp(serverId, toolName);
    setMcpOutput(JSON.stringify(out, null, 2));
  };

  return (
    <div className="space-y-6">
      {/* Real Live Host Telemetry (Zero Invented Sensors) */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111827] p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-sky-400" />
            <h2 className="text-lg font-semibold text-slate-100">
              Sensori & Telemetria Host Reale (Live OS)
            </h2>
          </div>
          <span className="font-mono text-xs text-emerald-400">
            {host.hostname} · lettura diretta kernel/OS
          </span>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-4 border-t border-slate-800/80 pt-4 lg:grid-cols-4">
          <div>
            <p className="text-xs text-slate-400">Sistema & CPU</p>
            <p className="mt-1 font-mono text-xs text-slate-100">{host.platform}</p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {host.cpuCores} core ({host.arch}) · load {host.loadAvg1m}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Memoria RAM reale</p>
            <p className="mt-1 font-mono text-xs tabular-nums text-sky-400">
              {host.memUsedMb} / {host.memTotalMb} MB ({host.memUsedPct}%)
            </p>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
              <div className="h-full rounded-full bg-sky-400" style={{ width: `${host.memUsedPct}%` }} />
            </div>
          </div>
          <div>
            <p className="text-xs text-slate-400">Uptime sistema</p>
            <p className="mt-1 font-mono text-xs tabular-nums text-slate-100">
              {formatUptime(host.uptimeSec)}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">Campionamento reale</p>
          </div>
          <div>
            <p className="text-xs text-slate-400">Sensore termico CPU</p>
            <p className="mt-1 font-mono text-xs tabular-nums text-slate-100">
              {host.cpuTempC !== null ? `${host.cpuTempC} °C` : 'Non esposto dal kernel'}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              {host.cpuTempC !== null ? '/sys/class/thermal' : 'Nessun valore simulato'}
            </p>
          </div>
        </div>
      </section>

      {/* Home Assistant Real Entities Only */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111827] p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Home className="h-4 w-4 text-sky-400" />
              <h2 className="text-lg font-semibold text-slate-100">Home Assistant · Solo Sensori Reali</h2>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {haConn.connected
                ? `Connesso a ${haConn.url} · ${systemState.haEntities.length} entità lette`
                : haConn.error || 'Home Assistant non connesso'}
            </p>
          </div>
          <button
            type="button"
            disabled={syncingHa}
            onClick={() => void handleSyncHa()}
            className="inline-flex min-h-[38px] items-center gap-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-sky-500/60 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-sky-400 ${syncingHa ? 'animate-spin' : ''}`} />
            <span>{syncingHa ? 'Sincronizzazione...' : 'Sincronizza sensori reali'}</span>
          </button>
        </div>

        {systemState.haEntities.length === 0 ? (
          <div className="mt-5 rounded-lg border border-slate-800 bg-[#0B0F17] p-5 text-xs leading-relaxed text-slate-400">
            <p className="font-medium text-slate-200">
              Nessun sensore domotico finto caricato.
            </p>
            <p className="mt-1.5">
              J.A.R.V.I.S. mostra e controlla esclusivamente entità realmente lette da Home Assistant. Per collegare i tuoi sensori reali, imposta nel file{' '}
              <span className="font-mono text-sky-300">.env</span> le variabili{' '}
              <span className="font-mono text-slate-200">HOME_ASSISTANT_URL</span> e{' '}
              <span className="font-mono text-slate-200">HOME_ASSISTANT_TOKEN</span>, poi clicca{' '}
              <strong className="text-slate-200">Sincronizza sensori reali</strong>.
            </p>
          </div>
        ) : (
          <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {systemState.haEntities.map((entity) => {
              const isOn = entity.state === 'on' || entity.state === 'heat';
              return (
                <div
                  key={entity.entityId}
                  className="flex flex-col justify-between rounded-lg border border-slate-800 bg-[#0B0F17] p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-100">{entity.friendlyName}</h3>
                      <p className="mt-0.5 font-mono text-[11px] text-slate-500">
                        {entity.entityId} · {entity.area}
                      </p>
                    </div>
                    <span
                      className={`font-mono text-xs font-medium tabular-nums ${
                        entity.domain === 'sensor'
                          ? 'text-sky-400'
                          : isOn
                            ? 'text-emerald-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {entity.domain === 'sensor'
                        ? `${entity.state}${entity.attributes.unit || ''}`
                        : entity.state}
                    </span>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-3 border-t border-slate-800/70 pt-3">
                    {entity.domain === 'light' && (
                      <>
                        <div className="flex flex-1 items-center gap-2">
                          <label htmlFor={`br-${entity.entityId}`} className="sr-only">
                            Luminosità {entity.friendlyName}
                          </label>
                          <input
                            id={`br-${entity.entityId}`}
                            type="range"
                            min={0}
                            max={100}
                            value={entity.attributes.brightnessPct ?? 0}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              void onHaCommand({
                                entityId: entity.entityId,
                                action: val === 0 ? 'turn_off' : 'turn_on',
                                brightnessPct: val,
                              });
                            }}
                            className="h-1.5 flex-1 accent-sky-400"
                          />
                          <span className="w-9 text-right font-mono text-xs tabular-nums text-slate-300">
                            {entity.attributes.brightnessPct ?? 0}%
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            void onHaCommand({
                              entityId: entity.entityId,
                              action: isOn ? 'turn_off' : 'turn_on',
                              brightnessPct: isOn ? 0 : 75,
                            })
                          }
                          className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/60 whitespace-nowrap"
                        >
                          {isOn ? 'Spegni' : 'Accendi'}
                        </button>
                      </>
                    )}

                    {entity.domain === 'climate' && (
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="font-mono text-xs tabular-nums text-slate-300">
                          Attuale {entity.attributes.temperature ?? '—'}°C · Target {entity.attributes.targetTemperature ?? '—'}°C
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            aria-label="Riduci temperatura target"
                            onClick={() =>
                              void onHaCommand({
                                entityId: entity.entityId,
                                action: 'set_temperature',
                                targetTemperature: Number(((entity.attributes.targetTemperature ?? 21) - 0.5).toFixed(1)),
                              })
                            }
                            className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-700 text-sm text-slate-200 hover:border-sky-500/60"
                          >
                            -
                          </button>
                          <button
                            type="button"
                            aria-label="Aumenta temperatura target"
                            onClick={() =>
                              void onHaCommand({
                                entityId: entity.entityId,
                                action: 'set_temperature',
                                targetTemperature: Number(((entity.attributes.targetTemperature ?? 21) + 0.5).toFixed(1)),
                              })
                            }
                            className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-700 text-sm text-slate-200 hover:border-sky-500/60"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    )}

                    {entity.domain === 'switch' && (
                      <div className="flex w-full items-center justify-between">
                        <span className="font-mono text-xs tabular-nums text-slate-400">
                          {entity.attributes.powerWatts !== undefined
                            ? `Assorbimento ${entity.attributes.powerWatts} W`
                            : 'Interruttore reale'}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            void onHaCommand({
                              entityId: entity.entityId,
                              action: isOn ? 'turn_off' : 'turn_on',
                            })
                          }
                          className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/60"
                        >
                          {isOn ? 'Disattiva' : 'Attiva'}
                        </button>
                      </div>
                    )}

                    {entity.domain === 'sensor' && (
                      <span className="font-mono text-xs tabular-nums text-slate-400">
                        Lettura reale Home Assistant
                      </span>
                    )}

                    {entity.domain === 'script' && (
                      <div className="flex w-full items-center justify-between">
                        <span className="text-xs text-slate-400">Automazione Home Assistant</span>
                        <button
                          type="button"
                          onClick={() => void onHaCommand({ entityId: entity.entityId, action: 'trigger' })}
                          className="inline-flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20"
                        >
                          <Play className="h-3 w-3" />
                          <span>Esegui</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Bidirectional Amazon Alexa Integration */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-800/90 bg-[#111827] p-6 lg:col-span-6">
          <div className="flex items-center gap-2">
            <Speaker className="h-4 w-4 text-sky-400" />
            <h2 className="text-base font-semibold text-slate-100">
              Alexa Output (TTS su Dispositivi Echo)
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Invia annunci vocali tramite Home Assistant <span className="font-mono text-slate-300">notify.alexa_media_*</span>.
          </p>

          {systemState.echoDevices.length === 0 ? (
            <div className="mt-4 rounded-lg border border-slate-800 bg-[#0B0F17] p-4 text-xs text-slate-400">
              Nessun dispositivo Amazon Echo reale rilevato. Collega Home Assistant con l’integrazione{' '}
              <span className="font-mono text-slate-300">alexa_media_player</span> per abilitare gli annunci sui tuoi Echo.
            </div>
          ) : (
            <form onSubmit={handleSendTts} className="mt-4 space-y-3">
              <div>
                <label htmlFor="echo-select" className="block text-xs font-medium text-slate-300">
                  Dispositivo Amazon Echo
                </label>
                <select
                  id="echo-select"
                  value={selectedEcho || systemState.echoDevices[0]?.entityId || ''}
                  onChange={(e) => setSelectedEcho(e.target.value)}
                  className="mt-1.5 min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
                >
                  {systemState.echoDevices.map((d) => (
                    <option key={d.entityId} value={d.entityId}>
                      {d.name} — {d.entityId}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="echo-tts-input" className="block text-xs font-medium text-slate-300">
                  Messaggio vocale
                </label>
                <textarea
                  id="echo-tts-input"
                  rows={2}
                  value={ttsText}
                  onChange={(e) => setTtsText(e.target.value)}
                  placeholder="Testo che Jarvis pronuncerà dagli speaker Echo..."
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0B0F17] p-3 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>

              {ttsError && <p className="text-xs text-rose-400">{ttsError}</p>}

              <button
                type="submit"
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950 transition-colors hover:bg-sky-400"
              >
                <span>Invia annuncio TTS su Echo</span>
              </button>
            </form>
          )}

          <div className="mt-5 border-t border-slate-800 pt-4">
            <div className="flex items-start gap-2.5 text-xs leading-relaxed text-slate-400">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div>
                <p className="font-medium text-slate-200">Limiti hardware Amazon Echo</p>
                <p className="mt-1">
                  Amazon blocca l’accesso diretto al flusso audio grezzo (raw PCM) e non consente wake-word personalizzate diverse da{' '}
                  <em>Alexa / Echo / Ziggy / Computer</em>. Per questo l’input da Echo usa una Custom Skill HTTPS (
                  <span className="font-mono text-slate-300">&quot;Alexa, chiedi a Jarvis di...&quot;</span>), mentre questa PWA usa la wake word{' '}
                  <span className="font-mono text-slate-300">Jarvis</span> e barge-in diretto.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Alexa Inbound Custom Skill Webhook Tester */}
        <div className="rounded-xl border border-slate-800/90 bg-[#111827] p-6 lg:col-span-6">
          <h2 className="text-base font-semibold text-slate-100">
            Alexa Input · Test Webhook Custom Skill
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Testa in tempo reale l’endpoint <span className="font-mono text-slate-300">POST /api/alexa/webhook</span> con un payload JSON Alexa v1.0.
          </p>

          <form onSubmit={handleWebhookTest} className="mt-4 flex flex-col gap-3 sm:flex-row">
            <label htmlFor="alexa-utterance" className="sr-only">
              Frase vocale Alexa
            </label>
            <input
              id="alexa-utterance"
              type="text"
              value={alexaUtterance}
              onChange={(e) => setAlexaUtterance(e.target.value)}
              placeholder='Es. "leggi le risorse reali del server"'
              className="min-h-[42px] flex-1 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={webhookLoading}
              className="inline-flex min-h-[42px] items-center justify-center rounded-lg border border-sky-500/50 bg-sky-500/15 px-4 py-2 text-xs font-medium text-sky-300 transition-colors hover:bg-sky-500/25 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {webhookLoading ? 'Elaborazione...' : 'Testa Webhook Alexa'}
            </button>
          </form>

          {webhookResult && (
            <div className="mt-4">
              <p className="text-xs font-medium text-slate-400">Risposta Alexa Skill Envelope (SSML v1.0)</p>
              <pre className="mt-1.5 max-h-[160px] overflow-auto rounded-lg border border-slate-800 bg-[#0B0F17] p-3 font-mono text-[11px] text-emerald-300">
                {webhookResult}
              </pre>
            </div>
          )}

          <div className="mt-4 border-t border-slate-800 pt-4">
            <p className="text-xs font-medium text-slate-400">Ultimi scambi Alexa</p>
            {systemState.alexaLogs.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">Nessuno scambio registrato in questa sessione.</p>
            ) : (
              <ul className="mt-2 max-h-[140px] space-y-2 overflow-y-auto text-xs">
                {systemState.alexaLogs.slice(0, 5).map((log) => (
                  <li key={log.id} className="flex flex-col gap-0.5 text-slate-300">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="font-medium text-slate-200">
                        {log.direction === 'inbound_skill' ? 'Echo -> Jarvis' : 'Jarvis -> Echo TTS'}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">{log.device}</span>
                    </div>
                    <p className="text-slate-400">{log.text}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      {/* MCP Client (stdio & SSE) */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111827] p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Plug className="h-4 w-4 text-sky-400" />
            <h2 className="text-lg font-semibold text-slate-100">
              Client MCP (Model Context Protocol · stdio & SSE)
            </h2>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-400">
            {systemState.mcpServers.filter((s) => s.status === 'connected').length}/{systemState.mcpServers.length} attivi
          </span>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 lg:grid-cols-3">
          {systemState.mcpServers.map((srv) => (
            <div key={srv.id} className="rounded-lg border border-slate-800 bg-[#0B0F17] p-4">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">{srv.name}</h3>
                <span
                  className={`font-mono text-xs ${
                    srv.status === 'connected' ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {srv.status === 'connected' ? `${srv.transport.toUpperCase()} · ${srv.lastPingMs} ms` : 'non connesso'}
                </span>
              </div>
              <p className="mt-1 truncate font-mono text-[11px] text-slate-500" title={srv.target}>
                {srv.target}
              </p>

              <div className="mt-3 space-y-2 border-t border-slate-800/80 pt-3">
                {srv.tools.map((tool) => (
                  <div key={tool.name} className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-mono text-xs text-sky-300">{tool.name}</p>
                      <p className="truncate text-[11px] text-slate-400">{tool.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRunMcp(srv.id, tool.name)}
                      className="rounded border border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-500/60 whitespace-nowrap shrink-0"
                    >
                      Esegui
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {mcpOutput && (
          <div className="mt-4">
            <p className="text-xs font-medium text-slate-400">Risultato invocazione MCP (dati reali)</p>
            <pre className="mt-1.5 overflow-x-auto rounded-lg border border-slate-800 bg-[#0B0F17] p-3 font-mono text-xs text-sky-300">
              {mcpOutput}
            </pre>
          </div>
        )}

        <form onSubmit={handleAddMcp} className="mt-5 grid grid-cols-1 gap-3 border-t border-slate-800 pt-5 md:grid-cols-12">
          <div className="md:col-span-3">
            <label htmlFor="mcp-name" className="sr-only">Nome server MCP</label>
            <input
              id="mcp-name"
              type="text"
              value={mcpName}
              onChange={(e) => setMcpName(e.target.value)}
              placeholder="Nome server (es. GitHub MCP)"
              className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="md:col-span-2">
            <label htmlFor="mcp-transport" className="sr-only">Trasporto MCP</label>
            <select
              id="mcp-transport"
              value={mcpTransport}
              onChange={(e) => setMcpTransport(e.target.value as 'stdio' | 'sse')}
              className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              <option value="sse">SSE (HTTP)</option>
              <option value="stdio">stdio (Locale)</option>
            </select>
          </div>
          <div className="md:col-span-5">
            <label htmlFor="mcp-target" className="sr-only">URL o comando MCP</label>
            <input
              id="mcp-target"
              type="text"
              value={mcpTarget}
              onChange={(e) => setMcpTarget(e.target.value)}
              placeholder="http://host:port/sse oppure uvx mcp-server-..."
              className="min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              className="inline-flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-white whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Connetti MCP</span>
            </button>
          </div>
          {mcpError && <p className="text-xs text-rose-400 md:col-span-12">{mcpError}</p>}
        </form>
      </section>
    </div>
  );
};
