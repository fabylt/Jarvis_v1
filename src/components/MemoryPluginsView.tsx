import React, { useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Database,
  FilePlus2,
  FolderCode,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { JarvisSystemState, MemoryItem } from '../lib/types';
import { semanticSearchMemories } from '../lib/memoryEngine';

interface MemoryPluginsViewProps {
  systemState: JarvisSystemState;
  onAddMemory: (category: MemoryItem['category'], content: string, tags: string[]) => Promise<void>;
  onDeleteMemory: (id: string) => Promise<void>;
  onImportMarkdown: (markdown: string) => Promise<number>;
  onGeneratePlugin: (prompt: string) => Promise<void>;
  onApprovePlugin: (id: string) => Promise<void>;
  onRejectPlugin: (id: string) => Promise<void>;
  onSaveWorkspaceFile: (name: string, content: string) => Promise<void>;
  onDeleteWorkspaceFile: (name: string) => Promise<void>;
}

const SAMPLE_LEGACY_MD = `# Preferenze
- Usa sempre unità metriche e ora in formato 24h.
- Quando avvio la modalità studio imposta la barra LED scrivania al 90%.

# Routine
- Ogni lunedì alle 08:30 invia un riepilogo dello spazio ZFS su Echo Studio.`;

export const MemoryPluginsView: React.FC<MemoryPluginsViewProps> = ({
  systemState,
  onAddMemory,
  onDeleteMemory,
  onImportMarkdown,
  onGeneratePlugin,
  onApprovePlugin,
  onRejectPlugin,
  onSaveWorkspaceFile,
  onDeleteWorkspaceFile,
}) => {
  // Memory state
  const [searchQuery, setSearchQuery] = useState('');
  const [memCategory, setMemCategory] = useState<MemoryItem['category']>('preference');
  const [memContent, setMemContent] = useState('');
  const [memTags, setMemTags] = useState('');
  const [showMdImporter, setShowMdImporter] = useState(false);
  const [mdText, setMdText] = useState(SAMPLE_LEGACY_MD);
  const [memNotice, setMemNotice] = useState<string | null>(null);

  // Plugin state
  const [pluginPrompt, setPluginPrompt] = useState('');
  const [generatingPlugin, setGeneratingPlugin] = useState(false);
  const [pluginError, setPluginError] = useState<string | null>(null);

  // Coding workspace state
  const [selectedFile, setSelectedFile] = useState<string>(
    systemState.workspaceFiles[0]?.name || 'proxmox_healthcheck.py',
  );
  const [newFileName, setNewFileName] = useState('');
  const [editorContent, setEditorContent] = useState<string>(
    systemState.workspaceFiles[0]?.content || '',
  );
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const visibleMemories = useMemo(
    () => (searchQuery.trim() ? semanticSearchMemories(systemState.memories, searchQuery, 12) : systemState.memories),
    [systemState.memories, searchQuery],
  );

  const handleSelectWorkspaceFile = (name: string) => {
    setSelectedFile(name);
    const found = systemState.workspaceFiles.find((f) => f.name === name);
    setEditorContent(found?.content ?? '');
    setSaveMessage(null);
  };

  const handleAddMemorySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memContent.trim()) return;
    const tags = memTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    await onAddMemory(memCategory, memContent.trim(), tags.length ? tags : [memCategory]);
    setMemContent('');
    setMemTags('');
    setMemNotice('Memoria vettoriale salvata.');
  };

  const handleImportMdSubmit = async () => {
    const count = await onImportMarkdown(mdText);
    setMemNotice(`Importati ${count} ricordi da data/JARVIS-MEMORIA.md.`);
    setShowMdImporter(false);
  };

  const handleGeneratePluginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPluginError(null);
    if (!pluginPrompt.trim()) {
      setPluginError('Descrivi il comportamento del nuovo plugin Python.');
      return;
    }
    setGeneratingPlugin(true);
    try {
      await onGeneratePlugin(pluginPrompt.trim());
      setPluginPrompt('');
    } catch (err: unknown) {
      setPluginError(err instanceof Error ? err.message : 'Errore generazione plugin.');
    } finally {
      setGeneratingPlugin(false);
    }
  };

  const handleSaveFile = async () => {
    const targetName = newFileName.trim() || selectedFile;
    if (!targetName) return;
    await onSaveWorkspaceFile(targetName, editorContent);
    setSelectedFile(targetName);
    setNewFileName('');
    setSaveMessage(`File ${targetName} salvato nella sandbox.`);
  };

  return (
    <div className="space-y-6">
      {/* Self-Evolving Dynamic Plugin Engine */}
      <section className="rounded-xl border border-slate-800/90 bg-[#111827] p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Code2 className="h-4 w-4 text-sky-400" />
              <h2 className="text-lg font-semibold text-slate-100">
                Motore Plugin Dinamici & Auto-Programmazione (/plugins)
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Jarvis scrive nuovi tool Python, valida l’AST in sandbox, richiede conferma Human-in-the-Loop e ricarica a caldo via{' '}
              <span className="font-mono text-slate-300">importlib</span>.
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-slate-400">
            Hot-reload eseguiti: {systemState.hotReloadCount}
          </span>
        </div>

        <form onSubmit={handleGeneratePluginSubmit} className="mt-5 flex flex-col gap-2.5 sm:flex-row">
          <label htmlFor="plugin-gen-input" className="sr-only">
            Descrivi il nuovo plugin Python da far scrivere a Jarvis
          </label>
          <input
            id="plugin-gen-input"
            type="text"
            value={pluginPrompt}
            onChange={(e) => setPluginPrompt(e.target.value)}
            placeholder="Es. Scrivi un plugin Python che calcola il tempo residuo di batteria UPS dato carico in Watt e capacità Wh"
            className="min-h-[44px] flex-1 rounded-lg border border-slate-700 bg-[#0B0F17] px-4 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={generatingPlugin}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-sky-500 px-5 py-2 text-sm font-medium text-slate-950 transition-colors hover:bg-sky-400 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {generatingPlugin ? 'Generazione codice...' : 'Genera plugin Python'}
          </button>
        </form>
        {pluginError && <p className="mt-2 text-xs text-rose-400">{pluginError}</p>}

        <div className="mt-6 space-y-4">
          {systemState.plugins.map((plg) => (
            <article key={plg.id} className="rounded-lg border border-slate-800 bg-[#0B0F17] p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-baseline gap-2">
                    <h3 className="font-mono text-sm font-semibold text-slate-100">{plg.filename}</h3>
                    <span className="text-xs text-slate-400">· {plg.toolName}</span>
                    <span
                      className={`text-xs font-medium ${
                        plg.status === 'active'
                          ? 'text-emerald-400'
                          : plg.status === 'pending_approval'
                            ? 'text-amber-400'
                            : 'text-rose-400'
                      }`}
                    >
                      ·{' '}
                      {plg.status === 'active'
                        ? 'Attivo (caricato a caldo)'
                        : plg.status === 'pending_approval'
                          ? 'In attesa di conferma umana'
                          : 'Bloccato / Rifiutato'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">{plg.description}</p>
                </div>

                {plg.status === 'pending_approval' && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void onApprovePlugin(plg.id)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-emerald-400 whitespace-nowrap"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Approva e ricarica</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void onRejectPlugin(plg.id)}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-rose-500/60 hover:text-rose-300 whitespace-nowrap"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>Rifiuta</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Validation summary */}
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                <span>
                  AST Sandbox:{' '}
                  <strong className={plg.validation.valid ? 'text-emerald-400' : 'text-rose-400'}>
                    {plg.validation.valid ? 'Superata' : 'Respinta'}
                  </strong>
                </span>
                <span>
                  Rischio:{' '}
                  <strong className="text-slate-200">
                    {plg.validation.riskLevel === 'low'
                      ? 'Basso'
                      : plg.validation.riskLevel === 'medium'
                        ? 'Medio (HTTP)'
                        : 'Alto'}
                  </strong>
                </span>
                {plg.validation.warnings.map((w) => (
                  <span key={w} className="inline-flex items-center gap-1 text-amber-300">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                    <span>{w}</span>
                  </span>
                ))}
                {plg.validation.errors.map((er) => (
                  <span key={er} className="text-rose-400">
                    {er}
                  </span>
                ))}
              </div>

              <pre className="mt-3 max-h-[220px] overflow-auto rounded-lg border border-slate-800/80 bg-[#070A10] p-3 font-mono text-xs leading-relaxed text-slate-300">
                {plg.code}
              </pre>
            </article>
          ))}
        </div>
      </section>

      {/* Long-Term Semantic Memory & Confined Coding Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Semantic Memory */}
        <section className="rounded-xl border border-slate-800/90 bg-[#111827] p-6 lg:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Database className="h-4 w-4 text-sky-400" />
              <h2 className="text-base font-semibold text-slate-100">
                Memoria Semantica (SQLite + sqlite-vec)
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setShowMdImporter((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-400 hover:text-sky-300"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Importa JARVIS-MEMORIA.md</span>
            </button>
          </div>

          {showMdImporter && (
            <div className="mt-4 rounded-lg border border-slate-800 bg-[#0B0F17] p-4">
              <label htmlFor="legacy-md-input" className="block text-xs font-medium text-slate-300">
                Incolla contenuto da <span className="font-mono">data/JARVIS-MEMORIA.md</span> (jarvis-tiktok)
              </label>
              <textarea
                id="legacy-md-input"
                rows={4}
                value={mdText}
                onChange={(e) => setMdText(e.target.value)}
                className="mt-2 w-full rounded-lg border border-slate-700 bg-[#070A10] p-2.5 font-mono text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
              />
              <div className="mt-2.5 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowMdImporter(false)}
                  className="rounded-md px-3 py-1.5 text-xs text-slate-400 hover:text-slate-200"
                >
                  Annulla
                </button>
                <button
                  type="button"
                  onClick={() => void handleImportMdSubmit()}
                  className="rounded-md bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                >
                  Migra in sqlite-vec
                </button>
              </div>
            </div>
          )}

          {/* Semantic search */}
          <div className="relative mt-4">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <label htmlFor="memory-search-input" className="sr-only">
              Ricerca semantica nella memoria
            </label>
            <input
              id="memory-search-input"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cerca per somiglianza semantica (es. backup, luci sera, Proxmox)..."
              className="min-h-[40px] w-full rounded-lg border border-slate-700 bg-[#0B0F17] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>

          <form onSubmit={handleAddMemorySubmit} className="mt-3 space-y-2.5">
            <div className="flex gap-2">
              <label htmlFor="mem-cat-select" className="sr-only">Categoria memoria</label>
              <select
                id="mem-cat-select"
                value={memCategory}
                onChange={(e) => setMemCategory(e.target.value as MemoryItem['category'])}
                className="min-h-[40px] rounded-lg border border-slate-700 bg-[#0B0F17] px-2.5 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
              >
                <option value="preference">Preferenza</option>
                <option value="fact">Fatto</option>
                <option value="routine">Routine</option>
              </select>
              <label htmlFor="mem-content-input" className="sr-only">Nuovo ricordo</label>
              <input
                id="mem-content-input"
                type="text"
                value={memContent}
                onChange={(e) => setMemContent(e.target.value)}
                placeholder="Aggiungi un nuovo fatto o preferenza utente..."
                className="min-h-[40px] flex-1 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
            <div className="flex gap-2">
              <label htmlFor="mem-tags-input" className="sr-only">Tag separati da virgola</label>
              <input
                id="mem-tags-input"
                type="text"
                value={memTags}
                onChange={(e) => setMemTags(e.target.value)}
                placeholder="Tag opzionali separati da virgola (es. clima, ufficio)"
                className="min-h-[38px] flex-1 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-lg bg-slate-100 px-4 py-1.5 text-xs font-semibold text-slate-950 hover:bg-white whitespace-nowrap"
              >
                Salva ricordo
              </button>
            </div>
          </form>

          {memNotice && <p className="mt-2 text-xs text-emerald-400">{memNotice}</p>}

          <ul className="mt-4 max-h-[280px] divide-y divide-slate-800/80 overflow-y-auto pr-1">
            {visibleMemories.map((mem) => (
              <li key={mem.id} className="flex items-start justify-between gap-3 py-3 first:pt-0">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                    <span className="font-medium text-sky-400">{mem.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{mem.tags.join(', ')}</span>
                    {typeof mem.similarityScore === 'number' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-emerald-400 tabular-nums">
                          score {mem.similarityScore}
                        </span>
                      </>
                    )}
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-slate-200">{mem.content}</p>
                </div>
                <button
                  type="button"
                  aria-label={`Elimina memoria ${mem.id}`}
                  onClick={() => void onDeleteMemory(mem.id)}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </section>

        {/* Confined Coding Assistant Workspace */}
        <section className="rounded-xl border border-slate-800/90 bg-[#111827] p-6 lg:col-span-6">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FolderCode className="h-4 w-4 text-sky-400" />
              <h2 className="text-base font-semibold text-slate-100">
                Coding Assistant · Workspace Confinato
              </h2>
            </div>
            <span className="font-mono text-xs text-slate-400">/app/workspace</span>
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {systemState.workspaceFiles.map((file) => (
              <button
                key={file.name}
                type="button"
                onClick={() => handleSelectWorkspaceFile(file.name)}
                className={`rounded-md px-3 py-1.5 font-mono text-xs transition-colors ${
                  selectedFile === file.name
                    ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                    : 'border border-slate-800 bg-[#0B0F17] text-slate-300 hover:border-slate-700'
                }`}
              >
                {file.name}
              </button>
            ))}
          </div>

          <div className="mt-4 flex items-center gap-2">
            <label htmlFor="ws-new-file" className="sr-only">Nome nuovo file workspace</label>
            <input
              id="ws-new-file"
              type="text"
              value={newFileName}
              onChange={(e) => setNewFileName(e.target.value)}
              placeholder={`Salva come (${selectedFile || 'nuovo_script.py'})`}
              className="min-h-[38px] flex-1 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 font-mono text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => void handleSaveFile()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 whitespace-nowrap"
            >
              <FilePlus2 className="h-3.5 w-3.5" />
              <span>Salva file</span>
            </button>
            {selectedFile && (
              <button
                type="button"
                aria-label={`Elimina ${selectedFile}`}
                onClick={() => void onDeleteWorkspaceFile(selectedFile)}
                className="flex h-[38px] w-[38px] items-center justify-center rounded-lg border border-slate-700 text-slate-400 hover:border-rose-500/50 hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <label htmlFor="ws-code-editor" className="sr-only">Editor codice workspace</label>
          <textarea
            id="ws-code-editor"
            rows={12}
            value={editorContent}
            onChange={(e) => setEditorContent(e.target.value)}
            className="mt-3 w-full rounded-lg border border-slate-800 bg-[#070A10] p-3 font-mono text-xs leading-relaxed text-slate-200 focus:border-sky-500 focus:outline-none"
          />
          {saveMessage && <p className="mt-2 text-xs text-emerald-400">{saveMessage}</p>}
        </section>
      </div>
    </div>
  );
};
