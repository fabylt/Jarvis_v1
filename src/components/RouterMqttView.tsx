import React, { useState } from 'react';
import { RefreshCw, Radio, Send, AlertTriangle } from 'lucide-react';
import type { JarvisSystemState } from '../lib/types';
import { computeRemainingQuotaPct } from '../lib/llmRouter';

interface RouterMqttViewProps {
  systemState: JarvisSystemState;
  onSimulateFailover: (providerId: string) => Promise<void>;
  onResetRouter: () => Promise<void>;
  onPublishMqtt: (topic: string, payload: string) => Promise<void>;
}

export const RouterMqttView: React.FC<RouterMqttViewProps> = ({
  systemState,
  onSimulateFailover,
  onResetRouter,
  onPublishMqtt,
}) => {
  const [topic, setTopic] = useState('jarvis/commands/proxmox_snapshot');
  const [payload, setPayload] = useState('{"node":"pve-node-01","vmid":104,"label":"pre-update"}');
  const [busy, setBusy] = useState(false);
  const [mqttError, setMqttError] = useState<string | null>(null);

  const handlePublish = async (e: React.FormEvent) => {
    e.preventDefault();
    setMqttError(null);
    if (!topic.trim() || !payload.trim()) {
      setMqttError('Compila sia il topic MQTT sia il payload.');
      return;
    }
    setBusy(true);
    try {
      await onPublishMqtt(topic.trim(), payload.trim());
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* LLM Router Free-Tier Cascade */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111827] p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              Router LLM Dinamico per Compito & Voce Neurale
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Usa modelli Flash leggeri (Gemini Flash Lite / Groq 8B) per dialogo rapido e domotica, riservando modelli più potenti a ricerca web, MCP e generazione codice Python.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onResetRouter()}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-sky-500/50 hover:text-white whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5 text-sky-400" />
            <span>Ripristina quote</span>
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 border-y border-slate-800/80 py-4 text-xs sm:grid-cols-4">
          <div>
            <p className="text-slate-400">Dialogo & Domotica</p>
            <p className="mt-0.5 font-mono text-sky-300">gemini-3.1-flash-lite</p>
            <p className="mt-0.5 text-slate-500">Thinking minimal · ~390 ms</p>
          </div>
          <div>
            <p className="text-slate-400">Ricerca Web & MCP</p>
            <p className="mt-0.5 font-mono text-sky-300">gemini-4-hydrogen</p>
            <p className="mt-0.5 text-slate-500">Thinking low + Search</p>
          </div>
          <div>
            <p className="text-slate-400">Coding & Plugin Python</p>
            <p className="mt-0.5 font-mono text-sky-300">gemini-4-hydrogen</p>
            <p className="mt-0.5 text-slate-500">Thinking high · AST safe</p>
          </div>
          <div>
            <p className="text-slate-400">Sintesi Vocale Neurale</p>
            <p className="mt-0.5 font-mono text-emerald-400">gemini-3.8-flash-lite-tts</p>
            <p className="mt-0.5 text-slate-500">WAV 24 kHz umano (non metallico)</p>
          </div>
        </div>

        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-800 text-xs font-medium text-slate-400">
                <th className="py-3 pr-4">Priorità</th>
                <th className="py-3 pr-4">Provider & Modello</th>
                <th className="py-3 pr-4">Compiti assegnati</th>
                <th className="py-3 pr-4">Stato</th>
                <th className="py-3 pr-4 text-right">RPM</th>
                <th className="py-3 pr-4 text-right">RPD residuo</th>
                <th className="py-3 pr-4 text-right">Latenza</th>
                <th className="py-3 text-right">Test Failover</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {systemState.providers.map((prov) => {
                const isActive = prov.id === systemState.activeProviderId;
                const remPct = computeRemainingQuotaPct(prov);
                const taskLabels = prov.bestFor
                  .map((t) =>
                    t === 'fast_dialogue'
                      ? 'Dialogo'
                      : t === 'search_tools'
                        ? 'Ricerca/MCP'
                        : 'Coding',
                  )
                  .join(' · ');
                return (
                  <tr
                    key={prov.id}
                    className={`transition-colors ${isActive ? 'bg-sky-500/[0.06]' : 'hover:bg-slate-800/30'}`}
                  >
                    <td className="py-3.5 pr-4 font-mono text-xs tabular-nums text-slate-400">
                      0{prov.priority}
                    </td>
                    <td className="py-3.5 pr-4">
                      <div className="flex items-baseline gap-2">
                        <span className="font-medium text-slate-100">{prov.name}</span>
                        {isActive && (
                          <span className="text-xs font-medium text-sky-400">· Primario dialogo</span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-xs text-slate-400">
                        <span>{prov.model}</span>
                        <span aria-hidden="true">·</span>
                        <span>{prov.tier}</span>
                      </div>
                    </td>
                    <td className="py-3.5 pr-4 text-xs text-slate-300">{taskLabels}</td>
                    <td className="py-3.5 pr-4 text-xs font-medium">
                      {prov.status === 'ready' ? (
                        <span className="text-emerald-400">Operativo</span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-400">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          <span>Cooldown 429</span>
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 pr-4 text-right font-mono text-xs tabular-nums text-slate-200">
                      {prov.rpmUsed}/{prov.rpmLimit}
                    </td>
                    <td className="py-3.5 pr-4 text-right font-mono text-xs tabular-nums">
                      <div className="flex flex-col items-end gap-1">
                        <span className="text-slate-200">
                          {prov.rpdLimit - prov.rpdUsed}/{prov.rpdLimit} ({remPct}%)
                        </span>
                        <div className="h-1 w-24 overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={`h-full rounded-full ${
                              remPct > 40 ? 'bg-sky-400' : remPct > 15 ? 'bg-amber-400' : 'bg-rose-400'
                            }`}
                            style={{ width: `${Math.max(4, remPct)}%` }}
                          />
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 pr-4 text-right font-mono text-xs tabular-nums text-slate-300">
                      {prov.avgLatencyMs} ms
                    </td>
                    <td className="py-3.5 text-right">
                      <button
                        type="button"
                        disabled={prov.status !== 'ready'}
                        onClick={() => void onSimulateFailover(prov.id)}
                        className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-amber-500/60 hover:text-amber-300 disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
                      >
                        Simula 429
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* MQTT Broker Event Bus */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-800/90 bg-[#111827] p-6 lg:col-span-5">
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-sky-400" />
            <h2 className="text-base font-semibold text-slate-100">Broker MQTT Multi-Nodo</h2>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">
            Eclipse Mosquitto coordina telemetria Proxmox, comandi Home Assistant, annunci Alexa e satelliti locali su namespace{' '}
            <span className="font-mono text-slate-300">jarvis/#</span>.
          </p>

          <form onSubmit={handlePublish} className="mt-5 space-y-4">
            <div>
              <label htmlFor="mqtt-topic-input" className="block text-xs font-medium text-slate-300">
                Topic MQTT
              </label>
              <input
                id="mqtt-topic-input"
                type="text"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="mqtt-payload-input" className="block text-xs font-medium text-slate-300">
                Payload JSON
              </label>
              <textarea
                id="mqtt-payload-input"
                rows={4}
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
                className="mt-1.5 w-full rounded-lg border border-slate-700 bg-[#0B0F17] p-3 font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            </div>

            {mqttError && <p className="text-xs text-rose-400">{mqttError}</p>}

            <button
              type="submit"
              disabled={busy}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-medium text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50"
            >
              <Send className="h-4 w-4" />
              <span>Pubblica su broker MQTT</span>
            </button>
          </form>
        </div>

        <div className="rounded-xl border border-slate-800/90 bg-[#111827] p-6 lg:col-span-7">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-100">Flusso Eventi MQTT</h2>
            <span className="font-mono text-xs tabular-nums text-slate-400">
              {systemState.mqttMessages.length} messaggi registrati
            </span>
          </div>

          <div className="mt-4 max-h-[340px] divide-y divide-slate-800/80 overflow-y-auto pr-1">
            {systemState.mqttMessages.map((msg) => (
              <div key={msg.id} className="py-3 first:pt-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                  <span className="font-mono font-medium text-sky-400">{msg.topic}</span>
                  <span className="font-mono text-[11px] tabular-nums text-slate-500">
                    {msg.direction.toUpperCase()} · QoS {msg.qos} · {msg.node}
                  </span>
                </div>
                <p className="mt-1 break-all font-mono text-xs text-slate-300">{msg.payload}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
};
