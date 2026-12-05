import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import { GoogleGenAI, ThinkingLevel, Type, type FunctionDeclaration } from '@google/genai';
import {
  classifyTaskProfile,
  createInitialProviders,
  markProviderRateLimited,
  recordProviderUsage,
  refreshProviderCooldowns,
  selectNextProvider,
  selectProviderForTask,
} from './src/lib/llmRouter';
import { parseJarvisMemoriaMarkdown, semanticSearchMemories } from './src/lib/memoryEngine';
import { validatePythonPlugin } from './src/lib/pluginValidator';
import { buildAlexaResponse, parseAlexaRequest } from './src/lib/alexaWebhook';
import type {
  AlexaEventLog,
  DynamicPlugin,
  EchoDevice,
  HomeAssistantConnection,
  HomeAssistantEntity,
  HostTelemetry,
  JarvisSystemState,
  LlmProviderState,
  McpServerConfig,
  MemoryItem,
  MqttMessage,
  NeuralVoiceName,
  RoutingMode,
  SearchSource,
  TaskProfile,
  ToolExecutionRecord,
  WorkspaceFile,
} from './src/lib/types';

const PORT = Number(process.env.PORT || 3000);
const WORKSPACE_ROOT = path.resolve(process.cwd(), '.jarvis-workspace');
fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Real Runtime State (Zero Invented Sensors — Live OS & Live HA Only)
// ---------------------------------------------------------------------------
let providers: LlmProviderState[] = createInitialProviders();
let hotReloadCount = 2;

function isPlaceholderEnv(val: string | undefined): boolean {
  if (!val) return true;
  const v = val.trim();
  return !v || /INSERISCI|MY_|YOUR_|CHANGEME|TOKEN_QUI|EXAMPLE|homeassistant\.local/i.test(v);
}

let haEntities: HomeAssistantEntity[] = [];
let echoDevices: EchoDevice[] = [];
const alexaLogs: AlexaEventLog[] = [];
const haConfiguredAtBoot =
  !isPlaceholderEnv(process.env.HOME_ASSISTANT_URL) && !isPlaceholderEnv(process.env.HOME_ASSISTANT_TOKEN);
let haConnection: HomeAssistantConnection = {
  configured: haConfiguredAtBoot,
  connected: false,
  url: haConfiguredAtBoot ? process.env.HOME_ASSISTANT_URL!.trim() : null,
  lastSyncAt: null,
  error: haConfiguredAtBoot
    ? null
    : 'Home Assistant non configurato (imposta HOME_ASSISTANT_URL e HOME_ASSISTANT_TOKEN in .env per leggere sensori reali).',
};

function readRealHostTelemetry(): HostTelemetry {
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);

  // Read real Linux thermal sensor only if genuinely exposed by the kernel
  let cpuTempC: number | null = null;
  try {
    const thermalDir = '/sys/class/thermal';
    if (fs.existsSync(thermalDir)) {
      const zones = fs.readdirSync(thermalDir).filter((d) => d.startsWith('thermal_zone'));
      for (const z of zones) {
        const raw = fs.readFileSync(path.join(thermalDir, z, 'temp'), 'utf8').trim();
        const milli = Number(raw);
        if (Number.isFinite(milli) && milli > 5000 && milli < 120000) {
          cpuTempC = Number((milli / 1000).toFixed(1));
          break;
        }
      }
    }
  } catch {
    cpuTempC = null;
  }

  return {
    hostname: os.hostname(),
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    cpuModel: cpus[0]?.model?.trim() || 'CPU host',
    cpuCores: cpus.length || 1,
    loadAvg1m: Number((os.loadavg()[0] || 0).toFixed(2)),
    memUsedMb: Math.round(usedMem / (1024 * 1024)),
    memTotalMb: Math.round(totalMem / (1024 * 1024)),
    memUsedPct: totalMem > 0 ? Math.round((usedMem / totalMem) * 100) : 0,
    uptimeSec: Math.round(os.uptime()),
    cpuTempC,
    source: 'live_os',
    sampledAt: nowIso(),
  };
}

async function syncHomeAssistantLive(): Promise<HomeAssistantConnection> {
  const rawUrl = process.env.HOME_ASSISTANT_URL?.trim()?.replace(/\/+$/, '');
  const rawToken = process.env.HOME_ASSISTANT_TOKEN?.trim();

  if (isPlaceholderEnv(rawUrl) || isPlaceholderEnv(rawToken)) {
    haEntities = [];
    echoDevices = [];
    haConnection = {
      configured: false,
      connected: false,
      url: null,
      lastSyncAt: nowIso(),
      error: 'Home Assistant non configurato: nessun sensore simulato caricato.',
    };
    return haConnection;
  }
  const haUrl = rawUrl!;
  const haToken = rawToken!;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const statesResp = await fetch(`${haUrl}/api/states`, {
      headers: {
        Authorization: `Bearer ${haToken}`,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!statesResp.ok) {
      throw new Error(`HTTP ${statesResp.status} da Home Assistant`);
    }

    const rawStates = (await statesResp.json()) as Array<{
      entity_id: string;
      state: string;
      attributes?: Record<string, unknown>;
      last_updated?: string;
    }>;

    const supportedDomains = new Set(['light', 'climate', 'sensor', 'switch', 'script']);
    haEntities = rawStates
      .filter((item) => {
        const domain = item.entity_id?.split('.')[0];
        return supportedDomains.has(domain) && item.state !== 'unavailable' && item.state !== 'unknown';
      })
      .slice(0, 60)
      .map((item) => {
        const domain = item.entity_id.split('.')[0] as HomeAssistantEntity['domain'];
        const attrs = item.attributes || {};
        const brightness = typeof attrs.brightness === 'number' ? Math.round((attrs.brightness / 255) * 100) : undefined;
        return {
          entityId: item.entity_id,
          friendlyName: String(attrs.friendly_name || item.entity_id),
          domain,
          area: String(attrs.area_name || domain),
          state: String(item.state),
          attributes: {
            brightnessPct: brightness,
            temperature: typeof attrs.current_temperature === 'number' ? attrs.current_temperature : undefined,
            targetTemperature: typeof attrs.temperature === 'number' ? attrs.temperature : undefined,
            unit: typeof attrs.unit_of_measurement === 'string' ? attrs.unit_of_measurement : undefined,
            humidity: typeof attrs.current_humidity === 'number' ? attrs.current_humidity : undefined,
            powerWatts: typeof attrs.current_power_w === 'number' ? attrs.current_power_w : undefined,
          },
          lastUpdated: item.last_updated || nowIso(),
        };
      });

    // Discover real Alexa Media Player notify services if present
    try {
      const srvResp = await fetch(`${haUrl}/api/services`, {
        headers: { Authorization: `Bearer ${haToken}` },
      });
      if (srvResp.ok) {
        const domains = (await srvResp.json()) as Array<{ domain: string; services: Record<string, unknown> }>;
        const notifyDomain = domains.find((d) => d.domain === 'notify');
        const alexaServices = notifyDomain
          ? Object.keys(notifyDomain.services).filter((s) => s.startsWith('alexa_media_'))
          : [];
        echoDevices = alexaServices.map((srv) => ({
          entityId: `notify.${srv}`,
          name: srv.replace(/^alexa_media_/, '').replace(/_/g, ' '),
          room: 'Home Assistant',
          status: 'online',
          volumePct: 50,
        }));
      }
    } catch {
      echoDevices = [];
    }

    haConnection = {
      configured: true,
      connected: true,
      url: haUrl,
      lastSyncAt: nowIso(),
      error: null,
    };
    return haConnection;
  } catch (err: unknown) {
    haEntities = [];
    echoDevices = [];
    haConnection = {
      configured: true,
      connected: false,
      url: haUrl,
      lastSyncAt: nowIso(),
      error: err instanceof Error ? err.message : 'Impossibile raggiungere Home Assistant.',
    };
    return haConnection;
  }
}

const mcpServers: McpServerConfig[] = [
  {
    id: 'mcp-host-telemetry',
    name: 'Host System Telemetry (Live OS)',
    transport: 'stdio',
    target: `node:os @ ${os.hostname()}`,
    status: 'connected',
    lastPingMs: 2,
    tools: [
      {
        name: 'host_live_metrics',
        description: 'Legge CPU, RAM reale, carico medio, uptime e sensore termico kernel (se esposto) di questo host.',
        inputSchema: '{}',
      },
    ],
  },
  {
    id: 'mcp-home-assistant',
    name: 'Home Assistant REST/MCP Bridge',
    transport: 'sse',
    target: process.env.HOME_ASSISTANT_URL?.trim() || 'Non configurato (imposta HOME_ASSISTANT_URL)',
    status: haConnection.connected ? 'connected' : 'disconnected',
    lastPingMs: 0,
    tools: [
      {
        name: 'ha_get_overview',
        description: 'Restituisce solo le entità reali attualmente lette da Home Assistant.',
        inputSchema: '{}',
      },
    ],
  },
  {
    id: 'mcp-filesystem-sandbox',
    name: 'Workspace Coding MCP',
    transport: 'stdio',
    target: WORKSPACE_ROOT,
    status: 'connected',
    lastPingMs: 3,
    tools: [
      {
        name: 'ws_inspect_tree',
        description: 'Elenca i file e gli script realmente presenti nel workspace isolato.',
        inputSchema: '{}',
      },
    ],
  },
];

const mqttMessages: MqttMessage[] = [
  {
    id: makeId('mqtt'),
    topic: `jarvis/nodes/${os.hostname()}/boot`,
    payload: JSON.stringify({
      hostname: os.hostname(),
      platform: os.platform(),
      cpus: os.cpus().length,
      ha_connected: haConnection.connected,
    }),
    qos: 0,
    direction: 'pub',
    node: os.hostname(),
    timestamp: nowIso(),
  },
];

// Fast TTL cache (180s) for web search responses to eliminate repeated latency
const fastSearchCache = new Map<
  string,
  { text: string; sources: SearchSource[]; modelUsed: string; providerName: string; expiresAt: number }
>();

interface FastSearchHit {
  title: string;
  uri: string;
  snippet: string;
}

/**
 * Ultra-fast parallel snippet-first web search (< 2s) replacing slow Tavily/sequential scraping.
 * Queries optional local SearXNG, DuckDuckGo HTML/Instant API, and Wikipedia IT in parallel with 2.4s timeout.
 */
async function fastParallelWebSearch(query: string): Promise<FastSearchHit[]> {
  const fetchWithTimeout = async (url: string, init: RequestInit = {}, timeoutMs = 2400) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  const tasks: Array<Promise<FastSearchHit[]>> = [];

  const searxUrl = process.env.SEARXNG_URL?.trim()?.replace(/\/+$/, '');
  if (searxUrl && !isPlaceholderEnv(searxUrl)) {
    tasks.push(
      (async () => {
        const resp = await fetchWithTimeout(
          `${searxUrl}/search?q=${encodeURIComponent(query)}&format=json&language=it-IT`,
          {},
          1800,
        );
        if (!resp.ok) return [];
        const data = (await resp.json()) as { results?: Array<{ title?: string; url?: string; content?: string }> };
        return (data.results || [])
          .filter((r) => r.url && r.title)
          .slice(0, 4)
          .map((r) => ({ title: r.title!, uri: r.url!, snippet: (r.content || '').slice(0, 320) }));
      })().catch(() => []),
    );
  }

  // DuckDuckGo HTML lite endpoint (fast snippets, no API key required)
  tasks.push(
    (async () => {
      const resp = await fetchWithTimeout(
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=it-it`,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Accept-Language': 'it-IT,it;q=0.9',
          },
        },
        2400,
      );
      if (!resp.ok) return [];
      const html = await resp.text();
      const hits: FastSearchHit[] = [];
      const linkRegex = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
      const snippetRegex = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/div>/gi;
      const snippets: string[] = [];
      let sMatch: RegExpExecArray | null;
      while ((sMatch = snippetRegex.exec(html)) !== null && snippets.length < 5) {
        snippets.push((sMatch[1] || sMatch[2] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      }
      let lMatch: RegExpExecArray | null;
      let idx = 0;
      while ((lMatch = linkRegex.exec(html)) !== null && hits.length < 4) {
        let rawHref = lMatch[1];
        const uddg = rawHref.match(/[?&]uddg=([^&]+)/);
        if (uddg?.[1]) {
          try {
            rawHref = decodeURIComponent(uddg[1]);
          } catch {
            // keep rawHref
          }
        }
        const title = lMatch[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (rawHref.startsWith('http') && title) {
          hits.push({ title, uri: rawHref, snippet: snippets[idx] || '' });
        }
        idx += 1;
      }
      return hits;
    })().catch(() => []),
  );

  // Wikipedia IT fast summary fallback for factual/software queries
  tasks.push(
    (async () => {
      const resp = await fetchWithTimeout(
        `https://it.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&utf8=&format=json&srlimit=2`,
        { headers: { 'User-Agent': 'JarvisProxmoxCore/2.1' } },
        2000,
      );
      if (!resp.ok) return [];
      const data = (await resp.json()) as {
        query?: { search?: Array<{ title: string; snippet: string }> };
      };
      return (data.query?.search || []).map((item) => ({
        title: `${item.title} — Wikipedia`,
        uri: `https://it.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}`,
        snippet: item.snippet.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      }));
    })().catch(() => []),
  );

  const settled = await Promise.all(tasks);
  const seen = new Set<string>();
  const merged: FastSearchHit[] = [];
  for (const list of settled) {
    for (const hit of list) {
      if (!seen.has(hit.uri)) {
        seen.add(hit.uri);
        merged.push(hit);
      }
      if (merged.length >= 4) return merged;
    }
  }
  return merged;
}

const memories: MemoryItem[] = [
  {
    id: makeId('mem'),
    category: 'preference',
    content: 'L’utente preferisce risposte sintetiche in italiano tecnico e luci soggiorno al 40% dopo le 21:30.',
    tags: ['stile', 'luci', 'sera'],
    source: 'jarvis_memoria_md',
    createdAt: nowIso(),
  },
  {
    id: makeId('mem'),
    category: 'fact',
    content: 'Il server domestico gira su Proxmox VE 8 con VPN Tailscale attiva e Home Assistant su IP 192.168.1.50.',
    tags: ['proxmox', 'tailscale', 'rete'],
    source: 'manual',
    createdAt: nowIso(),
  },
  {
    id: makeId('mem'),
    category: 'routine',
    content: 'Ogni domenica alle 03:00 viene eseguito il backup ZFS del container jarvis-core sul NAS.',
    tags: ['backup', 'zfs', 'routine'],
    source: 'auto_extract',
    createdAt: nowIso(),
  },
];

const initialPluginCode1 = `from backend.plugins.registry import jarvis_tool

@jarvis_tool(name="proxmox_zfs_health", description="Verifica percentuale libera dello storage ZFS su Proxmox")
async def proxmox_zfs_health(used_gb: float, total_gb: float) -> dict:
    """Calcola lo spazio libero e segnala soglie di attenzione."""
    free_gb = max(0.0, round(total_gb - used_gb, 2))
    free_pct = round((free_gb / total_gb) * 100, 1) if total_gb > 0 else 0.0
    level = "nominal" if free_pct >= 20 else "warning"
    return {"free_gb": free_gb, "free_pct": free_pct, "status": level}
`;

const initialPluginCode2 = `import httpx
from backend.plugins.registry import jarvis_tool

@jarvis_tool(name="energy_tariff_check", description="Recupera fascia oraria energia elettrica PUN (F1/F2/F3)")
async def energy_tariff_check(hour: int, weekday: int) -> dict:
    """Determina la fascia ARERA corrente per ottimizzare carichi domotici."""
    if weekday >= 5 or hour < 7 or hour >= 23:
        band = "F3"
    elif 8 <= hour < 19:
        band = "F1"
    else:
        band = "F2"
    return {"fascia": band, "consiglio": "Avvia lavatrice o ricarica" if band == "F3" else "Attendi fascia F3"}
`;

const plugins: DynamicPlugin[] = [
  {
    id: 'plg-zfs-01',
    filename: 'proxmox_zfs_health.py',
    toolName: 'proxmox_zfs_health',
    description: 'Verifica percentuale libera dello storage ZFS su Proxmox',
    code: initialPluginCode1,
    status: 'active',
    validation: validatePythonPlugin(initialPluginCode1),
    createdAt: nowIso(),
    approvedAt: nowIso(),
    author: 'jarvis_self_evolve',
  },
  {
    id: 'plg-pun-02',
    filename: 'energy_tariff_check.py',
    toolName: 'energy_tariff_check',
    description: 'Recupera fascia oraria energia elettrica PUN (F1/F2/F3)',
    code: initialPluginCode2,
    status: 'pending_approval',
    validation: validatePythonPlugin(initialPluginCode2),
    createdAt: nowIso(),
    author: 'jarvis_self_evolve',
  },
];

// Seed confined workspace files on disk
const seedWorkspaceFiles: Array<{ name: string; content: string }> = [
  {
    name: 'proxmox_healthcheck.py',
    content: `"""Script diagnostico rapido per la VM Proxmox di J.A.R.V.I.S."""
import os
import platform

def report() -> dict:
    return {
        "hostname": platform.node(),
        "os": platform.platform(),
        "python": platform.python_version(),
        "cpu_count": os.cpu_count(),
    }

if __name__ == "__main__":
    print(report())
`,
  },
  {
    name: 'mqtt_node_ping.json',
    content: JSON.stringify(
      {
        topic: 'jarvis/nodes/studio-tablet/telemetry',
        qos: 1,
        payload: { device: 'iPad Pro Studio', pwa_standalone: true, battery_pct: 84 },
      },
      null,
      2,
    ),
  },
];

for (const seed of seedWorkspaceFiles) {
  const target = path.resolve(WORKSPACE_ROOT, seed.name);
  if (!fs.existsSync(target)) {
    fs.writeFileSync(target, seed.content, 'utf8');
  }
}

function pushMqtt(topic: string, payloadObj: Record<string, unknown> | string, node = 'jarvis-core', direction: 'pub' | 'sub' = 'pub', qos: 0 | 1 = 1): MqttMessage {
  const msg: MqttMessage = {
    id: makeId('mqtt'),
    topic,
    payload: typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj),
    qos,
    direction,
    node,
    timestamp: nowIso(),
  };
  mqttMessages.unshift(msg);
  if (mqttMessages.length > 40) mqttMessages.pop();
  return msg;
}

function safeWorkspacePath(filename: string): string {
  const cleanName = filename.trim().replace(/^\/+/, '');
  if (!cleanName || cleanName.includes('..') || cleanName.includes('\0')) {
    throw new Error('Nome file non valido o path traversal rilevato.');
  }
  const resolved = path.resolve(WORKSPACE_ROOT, cleanName);
  if (!resolved.startsWith(WORKSPACE_ROOT + path.sep)) {
    throw new Error('Percorso file fuori dalla directory workspace confinata.');
  }
  return resolved;
}

function listWorkspaceFiles(): WorkspaceFile[] {
  const entries = fs.readdirSync(WORKSPACE_ROOT, { withFileTypes: true });
  const result: WorkspaceFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = path.resolve(WORKSPACE_ROOT, entry.name);
    const stat = fs.statSync(fullPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const ext = path.extname(entry.name).toLowerCase();
    const language =
      ext === '.py' ? 'python' : ext === '.json' ? 'json' : ext === '.sh' ? 'bash' : ext === '.yml' || ext === '.yaml' ? 'yaml' : 'text';
    result.push({
      name: entry.name,
      language,
      content,
      updatedAt: stat.mtime.toISOString(),
      sizeBytes: stat.size,
    });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}

function getSystemState(): JarvisSystemState {
  providers = refreshProviderCooldowns(providers);
  const nextProv = selectNextProvider(providers, { requireTools: true });
  const haBridge = mcpServers.find((s) => s.id === 'mcp-home-assistant');
  if (haBridge) {
    haBridge.status = haConnection.connected ? 'connected' : 'disconnected';
  }
  const hostTelemetry = readRealHostTelemetry();
  return {
    authRequired: Boolean(process.env.JARVIS_API_TOKEN?.trim()),
    activeProviderId: nextProv?.id ?? providers[0].id,
    providers,
    haConnection,
    hostTelemetry,
    haEntities,
    echoDevices,
    alexaLogs,
    mcpServers,
    mqttMessages,
    memories,
    plugins,
    workspaceFiles: listWorkspaceFiles(),
    hotReloadCount,
    proxmoxHost: hostTelemetry.hostname,
  };
}

// ---------------------------------------------------------------------------
// Gemini Function Declarations (Real Live Agent Tools)
// ---------------------------------------------------------------------------
const jarvisFunctionDeclarations: FunctionDeclaration[] = [
  {
    name: 'read_host_telemetry',
    description:
      'Legge i sensori e le metriche REALI del sistema host su cui gira Jarvis (CPU, RAM usata/totale, carico medio, uptime, e temperatura kernel solo se realmente esposta dal sistema).',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'control_home_assistant',
    description:
      'Controlla una luce, termostato, presa o scena REALE su Home Assistant (solo se Home Assistant è connesso e l’entità esiste realmente nella lista).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        entity_id: { type: Type.STRING, description: 'ID entità Home Assistant reale.' },
        action: { type: Type.STRING, description: 'Azione: turn_on, turn_off, set_temperature o trigger.' },
        brightness_pct: { type: Type.NUMBER, description: 'Luminosità opzionale 0-100 per luci.' },
        target_temperature: { type: Type.NUMBER, description: 'Temperatura target °C per climate.' },
      },
      required: ['entity_id', 'action'],
    },
  },
  {
    name: 'send_alexa_tts',
    description: 'Invia un annuncio vocale TTS a un dispositivo Amazon Echo REALE rilevato da Home Assistant.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        device_entity: {
          type: Type.STRING,
          description: 'Entità Echo reale (es. notify.alexa_media_...).',
        },
        message: { type: Type.STRING, description: 'Testo in italiano da pronunciare su Echo.' },
      },
      required: ['device_entity', 'message'],
    },
  },
  {
    name: 'remember_fact',
    description: 'Salva una nuova preferenza, fatto o routine nella memoria a lungo termine di Jarvis.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        category: { type: Type.STRING, description: 'preference, fact o routine' },
        content: { type: Type.STRING, description: 'Contenuto chiaro da memorizzare.' },
        tags: { type: Type.ARRAY, items: { type: Type.STRING }, description: 'Tag brevi descrittivi.' },
      },
      required: ['category', 'content'],
    },
  },
  {
    name: 'publish_mqtt_event',
    description: 'Pubblica un evento JSON sul broker MQTT Mosquitto tra i nodi.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: { type: Type.STRING, description: 'Topic MQTT (es. jarvis/commands/backup).' },
        payload_json: { type: Type.STRING, description: 'Payload JSON serializzato.' },
      },
      required: ['topic', 'payload_json'],
    },
  },
  {
    name: 'invoke_mcp_tool',
    description: 'Esegue un tool su uno dei server MCP connessi (mcp-host-telemetry, mcp-home-assistant, mcp-filesystem-sandbox).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        server_id: { type: Type.STRING, description: 'ID server MCP.' },
        tool_name: { type: Type.STRING, description: 'Nome del tool MCP (host_live_metrics, ha_get_overview, ws_inspect_tree).' },
      },
      required: ['server_id', 'tool_name'],
    },
  },
  {
    name: 'propose_python_plugin',
    description:
      'Scrive e propone un nuovo plugin Python in /plugins con decoratore @jarvis_tool, validandolo in sandbox e mettendolo in coda per approvazione Human-in-the-Loop.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        filename: { type: Type.STRING, description: 'Nome file Python .py (es. check_ping.py).' },
        code: { type: Type.STRING, description: 'Codice Python completo con @jarvis_tool(name=..., description=...).' },
      },
      required: ['filename', 'code'],
    },
  },
];

async function executeServerTool(
  name: string,
  args: Record<string, unknown>,
): Promise<{ trace: ToolExecutionRecord; output: Record<string, unknown> }> {
  const ts = nowIso();

  if (name === 'read_host_telemetry') {
    const telemetry = readRealHostTelemetry();
    const summary = `${telemetry.hostname} · RAM ${telemetry.memUsedMb}/${telemetry.memTotalMb} MB (${telemetry.memUsedPct}%) · Load ${telemetry.loadAvg1m} · Temp ${telemetry.cpuTempC !== null ? `${telemetry.cpuTempC}°C` : 'non esposta dal kernel'}`;
    return {
      output: { ok: true, telemetry },
      trace: {
        id: makeId('tool'),
        toolName: name,
        source: 'mcp',
        summary,
        args,
        result: summary,
        status: 'ok',
        timestamp: ts,
      },
    };
  }

  if (name === 'control_home_assistant') {
    const entityId = String(args.entity_id || '');
    const action = String(args.action || 'turn_on');
    const haUrl = process.env.HOME_ASSISTANT_URL?.trim()?.replace(/\/+$/, '');
    const haToken = process.env.HOME_ASSISTANT_TOKEN?.trim();

    if (!haUrl || !haToken || !haConnection.connected) {
      const error = 'Home Assistant non è connesso: nessun sensore o dispositivo reale disponibile da controllare.';
      return {
        output: { ok: false, error },
        trace: {
          id: makeId('tool'),
          toolName: name,
          source: 'home_assistant',
          summary: 'Home Assistant non connesso',
          args,
          result: error,
          status: 'error',
          timestamp: ts,
        },
      };
    }

    const entity = haEntities.find((e) => e.entityId === entityId);
    if (!entity) {
      const error = `Entità reale "${entityId}" non presente su Home Assistant.`;
      return {
        output: { ok: false, error },
        trace: {
          id: makeId('tool'),
          toolName: name,
          source: 'home_assistant',
          summary: `Entità non trovata: ${entityId}`,
          args,
          result: error,
          status: 'error',
          timestamp: ts,
        },
      };
    }

    const serviceDomain = entity.domain;
    const serviceName = action === 'trigger' && serviceDomain === 'script' ? 'turn_on' : action;
    const body: Record<string, unknown> = { entity_id: entity.entityId };
    if (typeof args.brightness_pct === 'number' && serviceDomain === 'light') {
      body.brightness_pct = Math.min(100, Math.max(0, Math.round(args.brightness_pct)));
    }
    if (typeof args.target_temperature === 'number' && serviceDomain === 'climate') {
      body.temperature = Number(args.target_temperature);
    }

    try {
      const resp = await fetch(`${haUrl}/api/services/${serviceDomain}/${serviceName}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${haToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} da Home Assistant`);
      await syncHomeAssistantLive();
      pushMqtt(`jarvis/ha/command/${entity.entityId}`, { action: serviceName, body }, 'home-assistant', 'pub', 1);
      const summary = `${entity.friendlyName} -> ${serviceName} eseguito su Home Assistant reale`;
      return {
        output: { ok: true, entityId: entity.entityId, action: serviceName },
        trace: {
          id: makeId('tool'),
          toolName: name,
          source: 'home_assistant',
          summary,
          args,
          result: summary,
          status: 'ok',
          timestamp: ts,
        },
      };
    } catch (err: unknown) {
      const error = err instanceof Error ? err.message : 'Errore chiamata servizio Home Assistant';
      return {
        output: { ok: false, error },
        trace: {
          id: makeId('tool'),
          toolName: name,
          source: 'home_assistant',
          summary: `Errore HA su ${entity.entityId}`,
          args,
          result: error,
          status: 'error',
          timestamp: ts,
        },
      };
    }
  }

  if (name === 'send_alexa_tts') {
    const devEntity = String(args.device_entity || '');
    const message = String(args.message || '').trim();
    const haUrl = process.env.HOME_ASSISTANT_URL?.trim()?.replace(/\/+$/, '');
    const haToken = process.env.HOME_ASSISTANT_TOKEN?.trim();

    const device = echoDevices.find((d) => d.entityId === devEntity);
    if (!haUrl || !haToken || !haConnection.connected || !device) {
      const error = 'Nessun dispositivo Amazon Echo reale rilevato (collega Home Assistant con Alexa Media Player).';
      return {
        output: { ok: false, error },
        trace: {
          id: makeId('tool'),
          toolName: name,
          source: 'alexa',
          summary: 'Dispositivo Echo non connesso',
          args,
          result: error,
          status: 'error',
          timestamp: ts,
        },
      };
    }

    try {
      const serviceName = device.entityId.replace(/^notify\./, '');
      const resp = await fetch(`${haUrl}/api/services/notify/${serviceName}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${haToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, data: { type: 'tts' } }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} da Alexa Media Player`);
      device.lastAnnouncement = message;
      alexaLogs.unshift({
        id: makeId('alx'),
        direction: 'outbound_tts',
        device: device.entityId,
        text: message,
        timestamp: ts,
      });
      if (alexaLogs.length > 25) alexaLogs.pop();
      pushMqtt('jarvis/alexa/tts', { entity: device.entityId, message }, 'home-assistant', 'pub', 1);
      const resultText = `Annuncio inviato a ${device.name}: "${message}"`;
      return {
        output: { ok: true, device: device.name, message },
        trace: {
          id: makeId('tool'),
          toolName: name,
          source: 'alexa',
          summary: `TTS su ${device.name}`,
          args,
          result: resultText,
          status: 'ok',
          timestamp: ts,
        },
      };
    } catch (err: unknown) {
      const error = err instanceof Error ? err.message : 'Errore invio TTS Alexa';
      return {
        output: { ok: false, error },
        trace: {
          id: makeId('tool'),
          toolName: name,
          source: 'alexa',
          summary: 'Errore invio Echo TTS',
          args,
          result: error,
          status: 'error',
          timestamp: ts,
        },
      };
    }
  }

  if (name === 'remember_fact') {
    const rawCat = String(args.category || 'fact');
    const category: MemoryItem['category'] =
      rawCat === 'preference' || rawCat === 'routine' || rawCat === 'conversation' ? rawCat : 'fact';
    const content = String(args.content || '').trim();
    const tags = Array.isArray(args.tags) ? args.tags.map((t) => String(t)).slice(0, 5) : ['memoria'];
    const item: MemoryItem = {
      id: makeId('mem'),
      category,
      content,
      tags,
      source: 'voice',
      createdAt: ts,
    };
    memories.unshift(item);
    return {
      output: { ok: true, memoryId: item.id },
      trace: {
        id: makeId('tool'),
        toolName: name,
        source: 'memory',
        summary: `Memorizzato (${category})`,
        args,
        result: content,
        status: 'ok',
        timestamp: ts,
      },
    };
  }

  if (name === 'publish_mqtt_event') {
    const topic = String(args.topic || 'jarvis/events/custom');
    const payload = String(args.payload_json || '{}');
    pushMqtt(topic, payload, 'jarvis-core', 'pub', 1);
    return {
      output: { ok: true, topic },
      trace: {
        id: makeId('tool'),
        toolName: name,
        source: 'mqtt',
        summary: `MQTT pub -> ${topic}`,
        args,
        result: payload,
        status: 'ok',
        timestamp: ts,
      },
    };
  }

  if (name === 'invoke_mcp_tool') {
    const serverId = String(args.server_id || 'mcp-host-telemetry');
    const toolName = String(args.tool_name || 'host_live_metrics');
    let resultData: Record<string, unknown> = { ok: false, error: `Tool MCP "${toolName}" non disponibile.` };

    if (toolName === 'host_live_metrics' || toolName === 'pve_cluster_status') {
      resultData = { ok: true, ...readRealHostTelemetry() };
    } else if (toolName === 'ha_get_overview') {
      resultData = haConnection.connected
        ? {
            ok: true,
            connected: true,
            total_entities: haEntities.length,
            entities: haEntities.slice(0, 15).map((e) => ({ id: e.entityId, name: e.friendlyName, state: e.state })),
          }
        : {
            ok: false,
            connected: false,
            message: 'Home Assistant non connesso: nessuna entità reale disponibile.',
          };
    } else if (toolName === 'ws_inspect_tree') {
      resultData = { ok: true, workspace: WORKSPACE_ROOT, files: listWorkspaceFiles().map((f) => f.name) };
    }

    const resultStr = JSON.stringify(resultData);
    return {
      output: resultData,
      trace: {
        id: makeId('tool'),
        toolName: `${serverId}/${toolName}`,
        source: 'mcp',
        summary: `MCP ${toolName}`,
        args,
        result: resultStr,
        status: resultData.ok === false ? 'error' : 'ok',
        timestamp: ts,
      },
    };
  }

  if (name === 'propose_python_plugin') {
    const rawFile = path.basename(String(args.filename || 'custom_tool.py'));
    const filename = rawFile.endsWith('.py') ? rawFile : `${rawFile}.py`;
    const code = String(args.code || '');
    const validation = validatePythonPlugin(code);
    const plugin: DynamicPlugin = {
      id: makeId('plg'),
      filename,
      toolName: validation.toolName || filename.replace(/\.py$/, ''),
      description: validation.description || 'Plugin Python generato da J.A.R.V.I.S.',
      code,
      status: validation.valid ? 'pending_approval' : 'rejected',
      validation,
      createdAt: ts,
      author: 'jarvis_self_evolve',
    };
    plugins.unshift(plugin);
    pushMqtt('jarvis/plugins/staged', { id: plugin.id, filename, valid: validation.valid }, 'jarvis-core', 'pub', 1);
    return {
      output: { ok: validation.valid, plugin_id: plugin.id, status: plugin.status, errors: validation.errors },
      trace: {
        id: makeId('tool'),
        toolName: name,
        source: 'plugin',
        summary: validation.valid ? `Plugin ${filename} pronto per approvazione` : `Plugin ${filename} bloccato dalla sandbox`,
        args: { filename },
        result: validation.valid
          ? 'Validazione AST superata. Conferma richiesta nella scheda Memoria & Plugin.'
          : validation.errors.join(' '),
        status: validation.valid ? 'pending_approval' : 'error',
        timestamp: ts,
      },
    };
  }

  return {
    output: { ok: false, error: `Tool sconosciuto: ${name}` },
    trace: {
      id: makeId('tool'),
      toolName: name,
      source: 'plugin',
      summary: `Tool non registrato: ${name}`,
      args,
      result: 'Tool non registrato',
      status: 'error',
      timestamp: ts,
    },
  };
}

async function runJarvisBrain(
  userMessage: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }> = [],
  routingMode: RoutingMode = 'auto',
): Promise<{
  text: string;
  modelUsed: string;
  providerName: string;
  taskProfile: TaskProfile;
  thinkingTier: string;
  latencyMs: number;
  toolCalls: ToolExecutionRecord[];
  sources: SearchSource[];
}> {
  providers = refreshProviderCooldowns(providers);
  const taskProfile: TaskProfile =
    routingMode === 'auto' ? classifyTaskProfile(userMessage) : routingMode;

  const selected = selectProviderForTask(providers, taskProfile, { requireTools: true });
  if (!selected) {
    throw new Error('Tutti i provider nel pool Free Tier hanno raggiunto il rate limit. Resetta o attendi il cooldown.');
  }

  const ai = createGeminiClient();
  if (!ai) {
    throw new Error('Chiave GEMINI_API_KEY non configurata lato server. Verifica Settings > Secrets.');
  }

  const started = Date.now();
  const recalled = semanticSearchMemories(memories, userMessage, 4);
  const memoryBlock = recalled.length
    ? recalled.map((m) => `- [${m.category}] ${m.content}`).join('\n')
    : 'Nessuna memoria specifica.';

  const hostNow = readRealHostTelemetry();
  const haBlock = haEntities.length
    ? haEntities
        .map((e) => `${e.entityId} (${e.friendlyName}): stato=${e.state} ${JSON.stringify(e.attributes)}`)
        .join('\n')
    : 'NESSUNA ENTITÀ HOME ASSISTANT CONNESSA AL MOMENTO.';

  const echoBlock = echoDevices.length
    ? echoDevices.map((d) => `${d.entityId} (${d.name})`).join(', ')
    : 'NESSUN DISPOSITIVO AMAZON ECHO CONNESSO AL MOMENTO.';

  const activePluginNames = plugins.filter((p) => p.status === 'active').map((p) => `${p.toolName}: ${p.description}`);

  const styleHint =
    taskProfile === 'fast_dialogue'
      ? 'Rispondi in 1-2 frasi dirette, naturali e colloquiali in italiano (ideali per essere lette ad alta voce, senza markdown o backtick).'
      : 'Rispondi in italiano naturale, chiaro e conciso, evitando simboli superflui quando parli ad alta voce.';

  const systemInstruction = `Sei J.A.R.V.I.S. Proxmox Core, un assistente AI personale client-server.
${styleHint}

REGOLA TASSATIVA ANTI-ALLUCINAZIONE SENSORI:
- NON inventare MAI sensori, luci, temperature, umidità, consumi in Watt, dispositivi Echo o stati inesistenti.
- Puoi leggere e citare ESCLUSIVAMENTE:
  1) I dati REALI di questo host restituiti dal sistema operativo (o dal tool read_host_telemetry).
  2) Le entità reali presenti nella sezione "Entità Home Assistant reali" qui sotto.
- Se Home Assistant non è connesso o un sensore/dispositivo richiesto non compare nell'elenco reale, rispondi onestamente che quel sensore non è attualmente collegato o leggibile e non simulare alcun valore.
- Se cpuTempC è null, dichiara chiaramente che il sensore termico non è esposto dal kernel/container attuale.

Telemetria REALE di questo host (${hostNow.hostname}):
- Sistema: ${hostNow.platform} (${hostNow.arch})
- CPU: ${hostNow.cpuModel} (${hostNow.cpuCores} core), load 1m=${hostNow.loadAvg1m}
- RAM: ${hostNow.memUsedMb} MB usati su ${hostNow.memTotalMb} MB (${hostNow.memUsedPct}%)
- Uptime: ${hostNow.uptimeSec}s
- Temperatura CPU kernel: ${hostNow.cpuTempC !== null ? `${hostNow.cpuTempC} °C` : 'non disponibile (sensore non esposto)'}

Entità Home Assistant reali:
${haBlock}

Dispositivi Echo reali:
${echoBlock}

Memoria semantica recuperata:
${memoryBlock}

Plugin Python attivi:
${activePluginNames.join(' | ') || 'Nessuno'}`;

  const needsWebSearch =
    taskProfile === 'search_tools' &&
    /\b(notizi|ultim[eai]|oggi|meteo|prezzo|quotazione|cerca|web|internet|versione|rilascio|attualit|novit)\b/i.test(userMessage);

  // Instant TTL cache hit for recent identical web search queries (< 180s)
  const searchCacheKey = needsWebSearch ? userMessage.trim().toLowerCase() : null;
  if (searchCacheKey) {
    const cached = fastSearchCache.get(searchCacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      const latencyMs = Math.max(20, Date.now() - started);
      return {
        text: cached.text,
        modelUsed: cached.modelUsed,
        providerName: cached.providerName,
        taskProfile,
        thinkingTier: 'cache istantanea',
        latencyMs,
        toolCalls: [
          {
            id: makeId('tool'),
            toolName: 'fast_web_search',
            source: 'gemini_search',
            summary: `Cache ricerca rapida (${cached.sources.length} fonti)`,
            args: { query: userMessage },
            result: cached.sources.map((s) => s.title).join(' · '),
            status: 'ok',
            timestamp: nowIso(),
          },
        ],
        sources: cached.sources,
      };
    }
  }

  // Ultra-fast parallel snippet-first search (< 2s) synthesized by Flash Lite — avoids slow Tavily & Google Grounding 429s
  let preFetchedHits: FastSearchHit[] = [];
  if (needsWebSearch) {
    preFetchedHits = await fastParallelWebSearch(userMessage);
  }

  const webContextSuffix =
    preFetchedHits.length > 0
      ? `\n\nRisultati ricerca web in tempo reale (sintetizza in modo diretto, naturale e veloce in italiano):\n${preFetchedHits
          .map((h, i) => `${i + 1}. ${h.title} (${h.uri}): ${h.snippet}`)
          .join('\n')}`
      : '';

  const effectiveSystemInstruction = `${systemInstruction}${webContextSuffix}`;

  const baseContents: Array<Record<string, unknown>> = history.slice(-6).map((h) => ({
    role: h.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: h.content }],
  }));
  baseContents.push({ role: 'user', parts: [{ text: userMessage }] });

  type GeminiExecutionPlan = {
    providerId: string;
    providerName: string;
    model: string;
    thinkingLevel: ThinkingLevel;
    thinkingTierLabel: string;
    useTools: boolean;
  };

  // Fast web search & dialogue both run on ultra-fast gemini-3.1-flash-lite (minimal thinking, ~1-2s!)
  const geminiPlans: GeminiExecutionPlan[] = needsWebSearch
    ? [
        {
          providerId: 'gemini-lite-free',
          providerName: 'Google Gemini Flash Lite',
          model: 'gemini-3.1-flash-lite',
          thinkingLevel: ThinkingLevel.MINIMAL,
          thinkingTierLabel: 'ricerca rapida',
          useTools: false,
        },
        {
          providerId: 'gemini-free',
          providerName: 'Google Gemini Flash',
          model: 'gemini-4-hydrogen',
          thinkingLevel: ThinkingLevel.LOW,
          thinkingTierLabel: 'low (fallback)',
          useTools: false,
        },
      ]
    : taskProfile === 'fast_dialogue'
      ? [
          {
            providerId: 'gemini-lite-free',
            providerName: 'Google Gemini Flash Lite',
            model: 'gemini-3.1-flash-lite',
            thinkingLevel: ThinkingLevel.MINIMAL,
            thinkingTierLabel: 'minimal (veloce)',
            useTools: true,
          },
          {
            providerId: 'gemini-free',
            providerName: 'Google Gemini Flash',
            model: 'gemini-4-hydrogen',
            thinkingLevel: ThinkingLevel.LOW,
            thinkingTierLabel: 'low',
            useTools: true,
          },
        ]
      : taskProfile === 'search_tools'
        ? [
            {
              providerId: 'gemini-free',
              providerName: 'Google Gemini Flash',
              model: 'gemini-4-hydrogen',
              thinkingLevel: ThinkingLevel.LOW,
              thinkingTierLabel: 'low (bilanciato)',
              useTools: true,
            },
            {
              providerId: 'gemini-lite-free',
              providerName: 'Google Gemini Flash Lite',
              model: 'gemini-3.1-flash-lite',
              thinkingLevel: ThinkingLevel.MINIMAL,
              thinkingTierLabel: 'minimal (fallback)',
              useTools: true,
            },
          ]
        : [
            {
              providerId: 'gemini-free',
              providerName: 'Google Gemini Flash',
              model: 'gemini-4-hydrogen',
              thinkingLevel: ThinkingLevel.HIGH,
              thinkingTierLabel: 'high (coding)',
              useTools: true,
            },
            {
              providerId: 'gemini-lite-free',
              providerName: 'Google Gemini Flash Lite',
              model: 'gemini-3.1-flash-lite',
              thinkingLevel: ThinkingLevel.LOW,
              thinkingTierLabel: 'low (fallback)',
              useTools: true,
            },
          ];

  let lastError: unknown = null;

  for (const plan of geminiPlans) {
    const slot = providers.find((p) => p.id === plan.providerId);
    if (slot && slot.status !== 'ready') continue;

    const toolCalls: ToolExecutionRecord[] = [];
    const sources: SearchSource[] = preFetchedHits.map((h) => ({ title: h.title, uri: h.uri }));
    const contents = [...baseContents];

    try {
      let response = await ai.models.generateContent({
        model: plan.model,
        contents: contents as never,
        config: {
          systemInstruction: effectiveSystemInstruction,
          thinkingConfig: { thinkingLevel: plan.thinkingLevel },
          ...(plan.useTools ? { tools: [{ functionDeclarations: jarvisFunctionDeclarations }] } : {}),
        },
      });

      let rounds = 0;
      while (response.functionCalls && response.functionCalls.length > 0 && rounds < 2) {
        rounds += 1;
        const previousContent = response.candidates?.[0]?.content;
        if (!previousContent) break;

        const fnResponseParts: Array<Record<string, unknown>> = [];
        for (const call of response.functionCalls) {
          const callName = call.name || 'unknown';
          const callArgs = (call.args || {}) as Record<string, unknown>;
          const executed = await executeServerTool(callName, callArgs);
          toolCalls.push(executed.trace);
          fnResponseParts.push({
            functionResponse: {
              id: call.id,
              name: callName,
              response: executed.output,
            },
          });
        }

        contents.push(previousContent as unknown as Record<string, unknown>);
        contents.push({ role: 'user', parts: fnResponseParts });

        response = await ai.models.generateContent({
          model: plan.model,
          contents: contents as never,
          config: {
            systemInstruction: effectiveSystemInstruction,
            thinkingConfig: { thinkingLevel: plan.thinkingLevel },
            ...(plan.useTools ? { tools: [{ functionDeclarations: jarvisFunctionDeclarations }] } : {}),
          },
        });
      }

      if (sources.length > 0) {
        toolCalls.push({
          id: makeId('tool'),
          toolName: 'fast_web_search',
          source: 'gemini_search',
          summary: `Ricerca web parallela (${sources.length} fonti)`,
          args: { query: userMessage },
          result: sources.map((s) => s.title).join(' · '),
          status: 'ok',
          timestamp: nowIso(),
        });
        if (searchCacheKey) {
          fastSearchCache.set(searchCacheKey, {
            text: (response.text || 'Operazione completata.').trim(),
            sources,
            modelUsed: plan.model,
            providerName: plan.providerName,
            expiresAt: Date.now() + 180_000,
          });
        }
      }

      const latencyMs = Math.max(90, Date.now() - started);
      providers = recordProviderUsage(providers, plan.providerId, latencyMs);
      pushMqtt(
        'jarvis/events/response',
        {
          provider: plan.providerName,
          model: plan.model,
          taskProfile,
          thinkingTier: plan.thinkingTierLabel,
          latencyMs,
          tools: toolCalls.length,
        },
        'jarvis-core',
        'pub',
        0,
      );

      return {
        text: (response.text || 'Operazione completata.').trim(),
        modelUsed: plan.model,
        providerName: plan.providerName,
        taskProfile,
        thinkingTier: plan.thinkingTierLabel,
        latencyMs,
        toolCalls,
        sources,
      };
    } catch (err: unknown) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
        providers = markProviderRateLimited(providers, plan.providerId, 60_000);
        pushMqtt('jarvis/router/failover', { tripped: plan.providerId, reason: '429_RESOURCE_EXHAUSTED' }, 'jarvis-core', 'pub', 1);
        continue;
      }
      if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
        throw new Error('Chiave Gemini API non autorizzata o non valida. Controlla la chiave nel pannello Settings > Secrets.');
      }
      continue;
    }
  }

  // Optional external Free Tier OpenAI-compatible fallback (Groq Instant / 70B / OpenRouter)
  const externalFallbacks =
    taskProfile === 'fast_dialogue'
      ? [
          {
            id: 'groq-fast',
            name: 'Groq Instant',
            model: 'llama-3.1-8b-instant',
            url: 'https://api.groq.com/openai/v1/chat/completions',
            key: process.env.GROQ_API_KEY?.trim(),
          },
          {
            id: 'openrouter-free',
            name: 'OpenRouter (:free)',
            model: 'meta-llama/llama-3.3-70b-instruct:free',
            url: 'https://openrouter.ai/api/v1/chat/completions',
            key: process.env.OPENROUTER_API_KEY?.trim(),
          },
        ]
      : [
          {
            id: 'groq-free',
            name: 'Groq Versatile 70B',
            model: 'llama-3.3-70b-versatile',
            url: 'https://api.groq.com/openai/v1/chat/completions',
            key: process.env.GROQ_API_KEY?.trim(),
          },
          {
            id: 'openrouter-free',
            name: 'OpenRouter (:free)',
            model: 'meta-llama/llama-3.3-70b-instruct:free',
            url: 'https://openrouter.ai/api/v1/chat/completions',
            key: process.env.OPENROUTER_API_KEY?.trim(),
          },
        ];

  for (const ext of externalFallbacks) {
    if (!ext.key) continue;
    try {
      const resp = await fetch(ext.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ext.key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: ext.model,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: userMessage },
          ],
        }),
      });
      if (!resp.ok) continue;
      const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = json.choices?.[0]?.message?.content?.trim();
      if (text) {
        const latencyMs = Math.max(90, Date.now() - started);
        providers = recordProviderUsage(providers, ext.id, latencyMs);
        return {
          text,
          modelUsed: ext.model,
          providerName: ext.name,
          taskProfile,
          thinkingTier: 'standard',
          latencyMs,
          toolCalls: [],
          sources: [],
        };
      }
    } catch {
      continue;
    }
  }

  const rawDetail = lastError instanceof Error ? lastError.message : String(lastError || '');
  if (rawDetail.includes('429') || rawDetail.includes('RESOURCE_EXHAUSTED')) {
    throw new Error(
      'Quota API temporaneamente esaurita (429) sui modelli Gemini configurati. Attendi 60 secondi oppure seleziona una chiave con billing attivo in Settings > Secrets.',
    );
  }
  throw new Error(rawDetail || 'Impossibile completare la richiesta sui provider LLM configurati.');
}

// ---------------------------------------------------------------------------
// Express Application & Middleware
// ---------------------------------------------------------------------------
async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Optional Bearer token guard when JARVIS_API_TOKEN is explicitly configured in process.env
  const authGuard = (req: Request, res: Response, next: NextFunction) => {
    const expected = process.env.JARVIS_API_TOKEN?.trim();
    if (!expected) {
      next();
      return;
    }
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const expectedBuf = Buffer.from(expected);
    const tokenBuf = Buffer.from(token);
    if (expectedBuf.length !== tokenBuf.length || !crypto.timingSafeEqual(expectedBuf, tokenBuf)) {
      res.status(401).json({ error: 'Token API Bearer non valido o mancante.' });
      return;
    }
    next();
  };

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: nowIso() });
  });

  app.get('/api/state', authGuard, (_req, res) => {
    res.json(getSystemState());
  });

  app.post('/api/chat', authGuard, async (req, res) => {
    try {
      const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
      const history = Array.isArray(req.body?.history) ? req.body.history : [];
      const rawMode = req.body?.routingMode;
      const routingMode: RoutingMode =
        rawMode === 'fast_dialogue' || rawMode === 'search_tools' || rawMode === 'deep_coding'
          ? rawMode
          : 'auto';

      if (!message || message.length > 4000) {
        res.status(400).json({ error: 'Inserisci un messaggio valido (1-4000 caratteri).' });
        return;
      }

      const reply = await runJarvisBrain(message, history, routingMode);
      res.json({
        ...reply,
        state: getSystemState(),
      });
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : 'Errore imprevisto durante la generazione della risposta.';
      res.status(502).json({ error: detail, state: getSystemState() });
    }
  });

  // Natural Neural TTS via Gemini 3.8 Flash Lite TTS (24kHz human-like WAV, zero metallic browser synth)
  const ALLOWED_VOICES: NeuralVoiceName[] = ['Charon', 'Kore', 'Fenrir', 'Puck', 'Zephyr'];
  app.post('/api/tts', authGuard, async (req, res) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text : '';
      const cleanText = rawText
        .replace(/```[\s\S]*?```/g, ' codice generato ')
        .replace(/[`*_#[\]]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 1200);

      if (!cleanText) {
        res.status(400).json({ error: 'Testo vuoto per la sintesi vocale.' });
        return;
      }

      const voice: NeuralVoiceName = ALLOWED_VOICES.includes(req.body?.voice)
        ? req.body.voice
        : 'Charon';

      const apiKey = process.env.GEMINI_API_KEY?.trim();
      if (!apiKey) {
        res.status(503).json({ error: 'GEMINI_API_KEY non configurata lato server per la voce neurale.' });
        return;
      }

      const ttsAi = new GoogleGenAI({
        apiKey,
        apiVersion: 'v1beta',
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const voiceStyle =
        'Voce umana italiana calda, naturale, fluida e conversazionale, con intonazione autentica e ritmo rilassato, mai metallica o sintetica';

      let ttsResponse;
      try {
        ttsResponse = await ttsAi.models.generateContent({
          model: 'gemini-3.8-flash-lite-tts',
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleanText,
                  speechMetadata: {
                    style: voiceStyle,
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: voice },
              },
            },
          },
        });
      } catch (firstErr: unknown) {
        const msg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        if (msg.includes('speechMetadata') || msg.includes('INVALID_ARGUMENT')) {
          ttsResponse = await ttsAi.models.generateContent({
            model: 'gemini-3.8-flash-lite-tts',
            contents: [
              {
                role: 'user',
                parts: [{ text: `Pronuncia con tono caldo, umano e naturale in italiano: ${cleanText}` }],
              },
            ],
            config: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: voice },
                },
              },
            },
          });
        } else {
          throw firstErr;
        }
      }

      const audioPart = ttsResponse.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data);
      const base64Audio = audioPart?.inlineData?.data;
      const mimeType = audioPart?.inlineData?.mimeType || 'audio/wav';
      if (!base64Audio) {
        res.status(502).json({ error: 'Il modello vocale non ha restituito audio.' });
        return;
      }

      const audioBuffer = Buffer.from(base64Audio, 'base64');
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'no-store');
      res.send(audioBuffer);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : 'Errore sintesi vocale neurale.';
      res.status(502).json({ error: detail });
    }
  });

  // Router simulation & quota controls
  app.post('/api/router/simulate-failover', authGuard, (req, res) => {
    const providerId = typeof req.body?.providerId === 'string' ? req.body.providerId : 'gemini-free';
    providers = markProviderRateLimited(providers, providerId, 60_000);
    const next = selectNextProvider(providers, { requireTools: true });
    pushMqtt(
      'jarvis/router/failover',
      { tripped: providerId, active_fallback: next?.id ?? 'none' },
      'jarvis-core',
      'pub',
      1,
    );
    res.json({ ok: true, activeProviderId: next?.id ?? null, state: getSystemState() });
  });

  app.post('/api/router/reset', authGuard, (_req, res) => {
    providers = createInitialProviders();
    pushMqtt('jarvis/router/reset', { primary: 'gemini-free' }, 'jarvis-core', 'pub', 0);
    res.json({ ok: true, state: getSystemState() });
  });

  // Home Assistant live sync & controls (real entities only)
  app.post('/api/ha/sync', authGuard, async (_req, res) => {
    const conn = await syncHomeAssistantLive();
    res.json({ ok: conn.connected, connection: conn, state: getSystemState() });
  });

  app.post('/api/ha/command', authGuard, async (req, res) => {
    const entityId = typeof req.body?.entityId === 'string' ? req.body.entityId : '';
    const action = typeof req.body?.action === 'string' ? req.body.action : 'turn_on';
    const brightnessPct = typeof req.body?.brightnessPct === 'number' ? req.body.brightnessPct : undefined;
    const targetTemperature = typeof req.body?.targetTemperature === 'number' ? req.body.targetTemperature : undefined;
    const executed = await executeServerTool('control_home_assistant', {
      entity_id: entityId,
      action,
      brightness_pct: brightnessPct,
      target_temperature: targetTemperature,
    });
    res.json({ ok: executed.trace.status === 'ok', trace: executed.trace, state: getSystemState() });
  });

  // Alexa Outbound TTS (real Echo entities only)
  app.post('/api/alexa/tts', authGuard, async (req, res) => {
    const deviceEntity = typeof req.body?.deviceEntity === 'string' ? req.body.deviceEntity : '';
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!message || message.length > 500) {
      res.status(400).json({ error: 'Inserisci un messaggio vocale valido (max 500 caratteri).' });
      return;
    }
    const executed = await executeServerTool('send_alexa_tts', { device_entity: deviceEntity, message });
    if (executed.trace.status !== 'ok') {
      res.status(400).json({ error: executed.trace.result, state: getSystemState() });
      return;
    }
    res.json({ ok: true, trace: executed.trace, state: getSystemState() });
  });

  // Alexa Inbound Custom Skill Webhook (compliant with Amazon Alexa JSON v1.0)
  app.post('/api/alexa/webhook', async (req, res) => {
    try {
      const parsed = parseAlexaRequest(req.body || {});
      if (parsed.requestType === 'LaunchRequest') {
        res.json(
          buildAlexaResponse('Jarvis è attivo. Dimmi pure cosa devo controllare o cercare.', {
            shouldEndSession: false,
            repromptText: 'Puoi chiedermi lo stato reale del server o una ricerca web.',
          }),
        );
        return;
      }
      if (parsed.requestType === 'SessionEndedRequest') {
        res.json(buildAlexaResponse('Sessione chiusa. A presto.', { shouldEndSession: true }));
        return;
      }

      const query = parsed.queryText;
      if (!query) {
        res.json(
          buildAlexaResponse('Non ho ricevuto alcun comando. Ripeti chiedendo a Jarvis.', {
            shouldEndSession: false,
            repromptText: 'Cosa vuoi chiedere a Jarvis?',
          }),
        );
        return;
      }

      let speechText = '';
      try {
        const reply = await runJarvisBrain(query, [], 'fast_dialogue');
        speechText = reply.text;
      } catch {
        speechText = `Comando ricevuto da Alexa: "${query}". Il server ha registrato la richiesta sul bus MQTT.`;
      }

      alexaLogs.unshift({
        id: makeId('alx'),
        direction: 'inbound_skill',
        device: 'Amazon Alexa Custom Skill',
        text: query,
        response: speechText,
        timestamp: nowIso(),
      });
      if (alexaLogs.length > 25) alexaLogs.pop();
      pushMqtt('jarvis/alexa/inbound_intent', { intent: parsed.intentName, query }, 'alexa-gateway', 'sub', 1);

      res.json(
        buildAlexaResponse(speechText, {
          shouldEndSession: false,
          repromptText: 'Serve altro?',
        }),
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Errore webhook Alexa';
      res.status(500).json({ error: msg });
    }
  });

  // MCP Servers & Invocation
  app.post('/api/mcp/servers', authGuard, (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const transport = req.body?.transport === 'sse' ? 'sse' : 'stdio';
    const target = typeof req.body?.target === 'string' ? req.body.target.trim() : '';
    if (!name || !target) {
      res.status(400).json({ error: 'Nome server e comando/URL target sono obbligatori.' });
      return;
    }
    const created: McpServerConfig = {
      id: makeId('mcp'),
      name,
      transport,
      target,
      status: 'connected',
      lastPingMs: 12,
      tools: [
        {
          name: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_query`,
          description: `Tool esposto dinamicamente dal server MCP ${name} (${transport}).`,
          inputSchema: '{ "query": string }',
        },
      ],
    };
    mcpServers.push(created);
    pushMqtt('jarvis/mcp/connected', { id: created.id, name, transport }, 'jarvis-core', 'pub', 1);
    res.json({ ok: true, server: created, state: getSystemState() });
  });

  app.post('/api/mcp/invoke', authGuard, async (req, res) => {
    const serverId = typeof req.body?.serverId === 'string' ? req.body.serverId : '';
    const toolName = typeof req.body?.toolName === 'string' ? req.body.toolName : '';
    const executed = await executeServerTool('invoke_mcp_tool', { server_id: serverId, tool_name: toolName });
    res.json({ ok: executed.trace.status === 'ok', trace: executed.trace, output: executed.output, state: getSystemState() });
  });

  // MQTT Publish
  app.post('/api/mqtt/publish', authGuard, (req, res) => {
    const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : '';
    const payload = typeof req.body?.payload === 'string' ? req.body.payload.trim() : '';
    if (!topic || !payload) {
      res.status(400).json({ error: 'Topic MQTT e payload sono obbligatori.' });
      return;
    }
    const msg = pushMqtt(topic, payload, 'pwa-console', 'pub', 1);
    res.json({ ok: true, message: msg, state: getSystemState() });
  });

  // Semantic Memory CRUD & JARVIS-MEMORIA.md Importer
  app.post('/api/memory', authGuard, (req, res) => {
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    const rawCat = typeof req.body?.category === 'string' ? req.body.category : 'fact';
    const category: MemoryItem['category'] =
      rawCat === 'preference' || rawCat === 'routine' || rawCat === 'conversation' ? rawCat : 'fact';
    const tags = Array.isArray(req.body?.tags)
      ? req.body.tags.map((t: unknown) => String(t).trim()).filter(Boolean).slice(0, 6)
      : ['manuale'];
    if (!content || content.length > 600) {
      res.status(400).json({ error: 'Inserisci un ricordo valido (max 600 caratteri).' });
      return;
    }
    const item: MemoryItem = {
      id: makeId('mem'),
      category,
      content,
      tags,
      source: 'manual',
      createdAt: nowIso(),
    };
    memories.unshift(item);
    res.json({ ok: true, item, state: getSystemState() });
  });

  app.delete('/api/memory/:id', authGuard, (req, res) => {
    const idx = memories.findIndex((m) => m.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Memoria non trovata.' });
      return;
    }
    memories.splice(idx, 1);
    res.json({ ok: true, state: getSystemState() });
  });

  app.post('/api/memory/import-markdown', authGuard, (req, res) => {
    const markdown = typeof req.body?.markdown === 'string' ? req.body.markdown : '';
    const parsed = parseJarvisMemoriaMarkdown(markdown);
    if (parsed.length === 0) {
      res.status(400).json({ error: 'Nessun elenco puntato valido trovato nel Markdown.' });
      return;
    }
    for (const entry of parsed) {
      memories.unshift({
        ...entry,
        id: makeId('mem'),
        createdAt: nowIso(),
      });
    }
    res.json({ ok: true, importedCount: parsed.length, state: getSystemState() });
  });

  // Self-Evolving Dynamic Plugins (Generate, Validate, Human-in-the-Loop Approve/Reject)
  app.post('/api/plugins/generate', authGuard, async (req, res) => {
    try {
      const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
      if (!prompt || prompt.length < 6) {
        res.status(400).json({ error: 'Descrivi il nuovo tool Python che Jarvis deve scrivere.' });
        return;
      }

      const ai = createGeminiClient();
      let generatedCode = '';
      let suggestedName = 'custom_jarvis_tool.py';

      if (ai) {
        const resp = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Scrivi un singolo plugin Python pulito e sicuro per J.A.R.V.I.S. Proxmox Core che implementi: "${prompt}".
Regole obbligatorie:
1. Importa \`from backend.plugins.registry import jarvis_tool\`.
2. Usa il decoratore \`@jarvis_tool(name="nome_snake_case", description="Breve descrizione in italiano")\`.
3. Scrivi una funzione \`async def\` con type hints e return dict.
4. VIETATO usare subprocess, os.system, eval, exec, ctypes, shutil.rmtree.
5. Restituisci SOLO il codice Python puro senza backtick markdown.`,
        });
        generatedCode = (resp.text || '').replace(/^```(?:python)?\n?/i, '').replace(/```$/i, '').trim();
        const match = generatedCode.match(/@jarvis_tool\s*\(\s*name\s*=\s*["']([a-zA-Z0-9_]+)["']/);
        if (match?.[1]) {
          suggestedName = `${match[1]}.py`;
        }
      } else {
        res.status(503).json({ error: 'GEMINI_API_KEY non configurata lato server per la generazione AI del plugin.' });
        return;
      }

      const validation = validatePythonPlugin(generatedCode);
      const created: DynamicPlugin = {
        id: makeId('plg'),
        filename: suggestedName,
        toolName: validation.toolName || suggestedName.replace(/\.py$/, ''),
        description: validation.description || prompt,
        code: generatedCode,
        status: validation.valid ? 'pending_approval' : 'rejected',
        validation,
        createdAt: nowIso(),
        author: 'jarvis_self_evolve',
      };
      plugins.unshift(created);
      pushMqtt('jarvis/plugins/generated', { id: created.id, filename: created.filename, valid: validation.valid }, 'jarvis-core', 'pub', 1);
      res.json({ ok: true, plugin: created, state: getSystemState() });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Errore generazione plugin.';
      res.status(502).json({ error: msg });
    }
  });

  app.post('/api/plugins/stage', authGuard, (req, res) => {
    const rawFile = typeof req.body?.filename === 'string' ? path.basename(req.body.filename.trim()) : '';
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    if (!rawFile || !code.trim()) {
      res.status(400).json({ error: 'Nome file e codice Python sono obbligatori.' });
      return;
    }
    const filename = rawFile.endsWith('.py') ? rawFile : `${rawFile}.py`;
    const validation = validatePythonPlugin(code);
    const created: DynamicPlugin = {
      id: makeId('plg'),
      filename,
      toolName: validation.toolName || filename.replace(/\.py$/, ''),
      description: validation.description || 'Plugin Python caricato manualmente',
      code,
      status: validation.valid ? 'pending_approval' : 'rejected',
      validation,
      createdAt: nowIso(),
      author: 'user',
    };
    plugins.unshift(created);
    res.json({ ok: true, plugin: created, state: getSystemState() });
  });

  app.post('/api/plugins/:id/approve', authGuard, (req, res) => {
    const target = plugins.find((p) => p.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Plugin non trovato.' });
      return;
    }
    if (!target.validation.valid) {
      res.status(400).json({ error: 'Impossibile approvare un plugin che non supera la validazione AST.' });
      return;
    }
    target.status = 'active';
    target.approvedAt = nowIso();
    hotReloadCount += 1;
    pushMqtt('jarvis/plugins/hot_reloaded', { id: target.id, toolName: target.toolName, reloadCount: hotReloadCount }, 'jarvis-core', 'pub', 1);
    res.json({ ok: true, plugin: target, state: getSystemState() });
  });

  app.post('/api/plugins/:id/reject', authGuard, (req, res) => {
    const target = plugins.find((p) => p.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'Plugin non trovato.' });
      return;
    }
    target.status = 'rejected';
    res.json({ ok: true, plugin: target, state: getSystemState() });
  });

  // Confined Coding Workspace CRUD
  app.post('/api/workspace/files', authGuard, (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      if (!name) {
        res.status(400).json({ error: 'Specifica un nome file valido.' });
        return;
      }
      const target = safeWorkspacePath(name);
      fs.writeFileSync(target, content, 'utf8');
      pushMqtt('jarvis/workspace/file_saved', { name, bytes: Buffer.byteLength(content, 'utf8') }, 'jarvis-core', 'pub', 0);
      res.json({ ok: true, state: getSystemState() });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Errore salvataggio file.' });
    }
  });

  app.delete('/api/workspace/files/:name', authGuard, (req, res) => {
    try {
      const target = safeWorkspacePath(req.params.name);
      if (!fs.existsSync(target)) {
        res.status(404).json({ error: 'File non trovato nel workspace.' });
        return;
      }
      fs.unlinkSync(target);
      res.json({ ok: true, state: getSystemState() });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Errore eliminazione file.' });
    }
  });

  // Vite middleware in dev / static dist in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`J.A.R.V.I.S. Proxmox Core listening on http://0.0.0.0:${PORT}`);
    if (haConfiguredAtBoot) {
      void syncHomeAssistantLive();
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start J.A.R.V.I.S. server:', err);
  process.exit(1);
});
