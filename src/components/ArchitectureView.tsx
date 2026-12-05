import React, { useMemo, useState } from 'react';
import { Check, Copy, Download, FileCode2, Server, Terminal } from 'lucide-react';
import {
  ARCHITECTURE_ASCII_DIAGRAM,
  ARCHITECTURE_COMPARISON,
  PROXMOX_BLUEPRINT_FILES,
  buildProxmoxInstallerScript,
} from '../data/proxmoxBlueprint';
import type { BlueprintFile } from '../lib/types';

export const ArchitectureView: React.FC = () => {
  const [categoryFilter, setCategoryFilter] = useState<'all' | BlueprintFile['category']>('all');
  const [selectedPath, setSelectedPath] = useState<string>(PROXMOX_BLUEPRINT_FILES[0].path);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const filteredFiles = useMemo(() => {
    if (categoryFilter === 'all') return PROXMOX_BLUEPRINT_FILES;
    return PROXMOX_BLUEPRINT_FILES.filter((f) => f.category === categoryFilter);
  }, [categoryFilter]);

  const activeFile =
    PROXMOX_BLUEPRINT_FILES.find((f) => f.path === selectedPath) ?? PROXMOX_BLUEPRINT_FILES[0];

  const handleCopy = async (file: BlueprintFile) => {
    try {
      await navigator.clipboard.writeText(file.content);
      setCopiedPath(file.path);
      window.setTimeout(() => setCopiedPath(null), 1800);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const triggerDownload = (filename: string, content: string, mime = 'text/plain;charset=utf-8') => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownloadBundle = () => {
    const script = buildProxmoxInstallerScript(PROXMOX_BLUEPRINT_FILES);
    triggerDownload('setup-jarvis-proxmox.sh', script, 'text/x-shellscript;charset=utf-8');
  };

  return (
    <div className="space-y-6">
      {/* Section 1: Evolution from Thomas2306/jarvis-tiktok */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111827] p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-sky-400" />
              <h2 className="text-lg font-semibold text-slate-100">
                Analisi Thomas2306/jarvis-tiktok → Ecosistema Proxmox Core
              </h2>
            </div>
            <p className="mt-1 text-sm text-slate-400">
              Separazione Client-Server, reverse proxy HTTPS per microfoni mobile, broker MQTT, MCP, Home Assistant, Alexa e auto-evoluzione plugin.
            </p>
          </div>
          <button
            type="button"
            onClick={handleDownloadBundle}
            className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 whitespace-nowrap shrink-0"
          >
            <Download className="h-4 w-4" />
            <span>Scarica bundle Proxmox (.sh)</span>
          </button>
        </div>

        <div className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-left text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-slate-800 text-xs font-medium text-slate-400">
                <th className="py-3 pr-4">Area Architetturale</th>
                <th className="py-3 pr-4">Repository Originale (jarvis-tiktok)</th>
                <th className="py-3">Nuova Architettura Proxmox Client-Server</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {ARCHITECTURE_COMPARISON.map((row) => (
                <tr key={row.area}>
                  <td className="py-3 pr-4 font-medium text-slate-100">{row.area}</td>
                  <td className="py-3 pr-4 text-slate-400">{row.legacyRepo}</td>
                  <td className="py-3 text-slate-200">{row.proxmoxCore}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Section 2: Component Topology & Audio/MQTT Flow Diagram */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111827] p-6">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-sky-400" />
          <h2 className="text-base font-semibold text-slate-100">
            Diagramma Componenti, Flussi Audio/Dati e Bus MQTT
          </h2>
        </div>
        <pre className="mt-4 overflow-x-auto rounded-lg border border-slate-800 bg-[#070A10] p-4 font-mono text-[11px] leading-relaxed text-sky-200 sm:text-xs">
          {ARCHITECTURE_ASCII_DIAGRAM}
        </pre>
      </section>

      {/* Section 3: Complete Production Repository Explorer (Zero TODOs) */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111827] p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <FileCode2 className="h-4 w-4 text-sky-400" />
              <h2 className="text-lg font-semibold text-slate-100">
                Codice Completo Produzione Proxmox ({PROXMOX_BLUEPRINT_FILES.length} file)
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Tutti i file di infrastruttura, backend FastAPI, MCP, MQTT, Alexa Skill e guida operativa pronti per il deploy senza placeholder.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#0B0F17] p-1 border border-slate-800">
            {(
              [
                ['all', 'Tutti'],
                ['infrastructure', 'Docker & Infra'],
                ['backend', 'FastAPI Core'],
                ['alexa_docs', 'Alexa & Guida'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setCategoryFilter(key);
                  const nextList =
                    key === 'all'
                      ? PROXMOX_BLUEPRINT_FILES
                      : PROXMOX_BLUEPRINT_FILES.filter((f) => f.category === key);
                  if (nextList[0]) setSelectedPath(nextList[0].path);
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  categoryFilter === key
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* File list */}
          <nav aria-label="File del progetto Proxmox" className="space-y-1 lg:col-span-4">
            {filteredFiles.map((file) => {
              const isSelected = file.path === activeFile.path;
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setSelectedPath(file.path)}
                  className={`flex w-full flex-col rounded-lg border px-3.5 py-2.5 text-left transition-colors ${
                    isSelected
                      ? 'border-sky-500/50 bg-sky-500/10 text-slate-100'
                      : 'border-transparent bg-[#0B0F17] text-slate-300 hover:border-slate-800 hover:text-slate-100'
                  }`}
                >
                  <span className="font-mono text-xs font-medium text-sky-300">{file.path}</span>
                  <span className="mt-0.5 line-clamp-1 text-[11px] text-slate-400">{file.summary}</span>
                </button>
              );
            })}
          </nav>

          {/* Active file viewer */}
          <div className="flex flex-col rounded-lg border border-slate-800 bg-[#070A10] lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate font-mono text-xs font-semibold text-slate-100">{activeFile.path}</p>
                <p className="mt-0.5 text-[11px] text-slate-400">{activeFile.summary}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopy(activeFile)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/60"
                >
                  {copiedPath === activeFile.path ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                      <span>Copiato</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copia</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(activeFile.path.split('/').pop() || 'file.txt', activeFile.content)
                  }
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/60"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Scarica</span>
                </button>
              </div>
            </div>

            <pre className="max-h-[540px] flex-1 overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-200">
              {activeFile.content}
            </pre>
          </div>
        </div>
      </section>
    </div>
  );
};
