import type { BlueprintFile } from '../lib/types';
import { PROXMOX_INFRA_FILES } from './proxmoxInfraFiles';
import { PROXMOX_BACKEND_FILES } from './proxmoxBackendFiles';

export const PROXMOX_BLUEPRINT_FILES: BlueprintFile[] = [
  ...PROXMOX_INFRA_FILES,
  ...PROXMOX_BACKEND_FILES,
];

export interface ArchitectureComparisonRow {
  area: string;
  legacyRepo: string;
  proxmoxCore: string;
}

export const ARCHITECTURE_COMPARISON: ArchitectureComparisonRow[] = [
  {
    area: 'Topologia di esecuzione',
    legacyRepo: 'Monolite locale sul PC utente (localhost:4173), vincolato alla sessione desktop.',
    proxmoxCore: 'Client-Server su VM Proxmox (Docker Compose + FastAPI + WebSocket) accessibile da PC, tablet e smartphone.',
  },
  {
    area: 'Audio Mobile & HTTPS',
    legacyRepo: 'HTTP locale senza reverse proxy TLS (microfono bloccato su browser mobile LAN).',
    proxmoxCore: 'Caddy HTTPS automatico (Tailscale TLS / Internal CA) + PWA installabile con Web Audio API + Whisper STT locale.',
  },
  {
    area: 'Routing LLM Free Tier',
    legacyRepo: 'Switch base via FreeLLMAPI senza telemetria rate-limit esposta in UI.',
    proxmoxCore: 'Router intelligente Gemini Free Tier -> Groq -> OpenRouter (:free) -> Cerebras con contatori RPM/RPD e cooldown 429.',
  },
  {
    area: 'Comunicazione Multi-Nodo',
    legacyRepo: 'Nessun bus eventi distribuito tra dispositivi o sensori.',
    proxmoxCore: 'Broker Eclipse Mosquitto MQTT (jarvis/#) per coordinare nodi Proxmox, Home Assistant, satelliti e client.',
  },
  {
    area: 'Memoria & Auto-Evoluzione',
    legacyRepo: 'File Markdown piatto (data/JARVIS-MEMORIA.md) senza plugin dinamici.',
    proxmoxCore: 'SQLite + sqlite-vec con importer legacy + motore Plugin Python AST-validati, Human-in-the-Loop e hot-reload importlib.',
  },
  {
    area: 'Domotica, MCP & Alexa',
    legacyRepo: 'Limitato a calendario e comandi locali di base.',
    proxmoxCore: 'Client MCP (stdio/SSE), Home Assistant REST/WS, TTS su Amazon Echo (alexa_media_player) e Custom Skill Webhook.',
  },
];

export const ARCHITECTURE_ASCII_DIAGRAM = `┌──────────────────────────────────────────────────────────────────────────────┐
│  CLIENT MULTI-DISPOSITIVO (PC · Smartphone · Tablet · Amazon Echo)           │
│  ┌──────────────────────────────┐        ┌────────────────────────────────┐  │
│  │  J.A.R.V.I.S. PWA (HTTPS)    │        │  Amazon Echo (Alexa Cloud)     │  │
│  │  Web Audio API + STT + TTS   │        │  "Alexa, chiedi a Jarvis..."   │  │
│  └──────────────┬───────────────┘        └──────────────┬─────────────────┘  │
└─────────────────┼───────────────────────────────────────┼────────────────────┘
                  │ WSS / HTTPS (Tailscale / WireGuard)   │ HTTPS Webhook
                  ▼                                       ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  VM PROXMOX VE (Docker Compose Stack)                                        │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │  Caddy Reverse Proxy (TLS 1.3 · PWA Static · /api/* · /ws/* · /alexa)  │  │
│  └────────────────────────────────────┬───────────────────────────────────┘  │
│                                       ▼                                      │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │  J.A.R.V.I.S. CORE (FastAPI + Auth Bearer + Orchestratore Tool)        │  │
│  │  ├─ LLM Router: Gemini Free ─▶ Groq ─▶ OpenRouter (:free) ─▶ Cerebras │  │
│  │  ├─ Memoria Semantica: SQLite + sqlite-vec (+ import JARVIS-MEMORIA)   │  │
│  │  ├─ Plugin Engine: AST Validator ─▶ Human Approval ─▶ importlib reload │  │
│  │  └─ Coding Workspace: File sandbox confinato (/app/workspace)          │  │
│  └──────┬───────────────────┬─────────────────────┬───────────────────────┘  │
│         │                   │                     │                          │
│         ▼                   ▼                     ▼                          │
│  ┌─────────────┐     ┌──────────────┐     ┌───────────────────────────────┐  │
│  │ Mosquitto   │◀───▶│ Home         │     │ MCP Client (stdio & SSE)      │  │
│  │ MQTT Broker │     │ Assistant    │     │ + SearXNG Web Search          │  │
│  │ (1883/9001) │     │ + Echo TTS   │     │ + Faster-Whisper STT Locale   │  │
│  └─────────────┘     └──────────────┘     └───────────────────────────────┘  │
└──────────────────────────────────────────────────────────────────────────────┘`;

/**
 * Generates a ready-to-run bash installer script that materializes the entire
 * Proxmox directory tree and all production files on a Linux VM.
 */
export function buildProxmoxInstallerScript(files: BlueprintFile[] = PROXMOX_BLUEPRINT_FILES): string {
  const lines: string[] = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    'TARGET_DIR="${1:-jarvis-proxmox-core}"',
    'echo "Creazione ecosistema J.A.R.V.I.S. Proxmox Core in ./$TARGET_DIR ..."',
    'mkdir -p "$TARGET_DIR"',
    'cd "$TARGET_DIR"',
    '',
  ];

  for (const file of files) {
    const dir = file.path.includes('/') ? file.path.split('/').slice(0, -1).join('/') : '';
    if (dir) {
      lines.push(`mkdir -p "${dir}"`);
    }
    const delimiter = 'JARVIS_EOF_MARKER';
    lines.push(`cat <<'${delimiter}' > "${file.path}"`);
    lines.push(file.content.trimEnd());
    lines.push(delimiter);
    lines.push('');
  }

  lines.push('mkdir -p data plugins workspace pwa-dist searxng');
  lines.push('cp -n .env.example .env || true');
  lines.push('echo "Completato! Modifica .env, genera la password MQTT e avvia: docker compose up -d --build"');
  return lines.join('\n');
}
