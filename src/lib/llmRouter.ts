import type { LlmProviderState, TaskProfile } from './types';

export function createInitialProviders(): LlmProviderState[] {
  return [
    {
      id: 'gemini-lite-free',
      name: 'Google Gemini Flash Lite',
      model: 'gemini-3.1-flash-lite',
      tier: 'Free Tier · Dialogo & Domotica Veloce',
      priority: 1,
      rpmLimit: 30,
      rpmUsed: 1,
      rpdLimit: 1500,
      rpdUsed: 28,
      avgLatencyMs: 390,
      status: 'ready',
      cooldownUntil: null,
      supportsTools: true,
      supportsSearch: false,
      bestFor: ['fast_dialogue'],
      endpointLabel: 'generativelanguage.googleapis.com',
    },
    {
      id: 'gemini-free',
      name: 'Google Gemini Flash',
      model: 'gemini-4-hydrogen',
      tier: 'Free Tier · Ricerca, MCP & Coding',
      priority: 2,
      rpmLimit: 15,
      rpmUsed: 0,
      rpdLimit: 1500,
      rpdUsed: 14,
      avgLatencyMs: 920,
      status: 'ready',
      cooldownUntil: null,
      supportsTools: true,
      supportsSearch: true,
      bestFor: ['search_tools', 'deep_coding'],
      endpointLabel: 'generativelanguage.googleapis.com',
    },
    {
      id: 'groq-fast',
      name: 'Groq Instant',
      model: 'llama-3.1-8b-instant',
      tier: 'Free Tier · Fallback Ultra-Veloce',
      priority: 3,
      rpmLimit: 30,
      rpmUsed: 0,
      rpdLimit: 14400,
      rpdUsed: 18,
      avgLatencyMs: 260,
      status: 'ready',
      cooldownUntil: null,
      supportsTools: true,
      supportsSearch: false,
      bestFor: ['fast_dialogue'],
      endpointLabel: 'api.groq.com/openai/v1',
    },
    {
      id: 'groq-free',
      name: 'Groq Versatile 70B',
      model: 'llama-3.3-70b-versatile',
      tier: 'Free Tier · Fallback Ragionamento',
      priority: 4,
      rpmLimit: 30,
      rpmUsed: 0,
      rpdLimit: 1000,
      rpdUsed: 9,
      avgLatencyMs: 480,
      status: 'ready',
      cooldownUntil: null,
      supportsTools: true,
      supportsSearch: false,
      bestFor: ['search_tools', 'deep_coding'],
      endpointLabel: 'api.groq.com/openai/v1',
    },
    {
      id: 'openrouter-free',
      name: 'OpenRouter (:free)',
      model: 'meta-llama/llama-3.3-70b-instruct:free',
      tier: 'FreeLLMAPI Pool · Fallback Finale',
      priority: 5,
      rpmLimit: 20,
      rpmUsed: 0,
      rpdLimit: 200,
      rpdUsed: 4,
      avgLatencyMs: 1120,
      status: 'ready',
      cooldownUntil: null,
      supportsTools: true,
      supportsSearch: false,
      bestFor: ['fast_dialogue', 'search_tools', 'deep_coding'],
      endpointLabel: 'openrouter.ai/api/v1',
    },
  ];
}

export function classifyTaskProfile(prompt: string): TaskProfile {
  const text = prompt.toLowerCase();

  // Deep coding, plugin generation, scripts, architecture, debugging
  if (
    /\b(plugin|codice|python|script|dockerfile|docker-compose|architettur|debug|refactor|algoritm|sql|fastapi|crea un tool|scrivi una funzione|ottimizza|progetta)\b/i.test(
      text,
    ) ||
    text.length > 340
  ) {
    return 'deep_coding';
  }

  // Real-time web search, external news/prices/versions, Proxmox MCP diagnostics
  if (
    /\b(cerca|notizi|ultim[eai]|meteo|prezzo|quotazione|versione|rilascio|internet|web|aggiornament|mcp|cluster|proxmox|zfs|analisi|confronta|spiega in dettaglio)\b/i.test(
      text,
    )
  ) {
    return 'search_tools';
  }

  // Default: conversational dialogue, quick Q&A, Home Assistant lights/climate, Echo TTS, reminders
  return 'fast_dialogue';
}

export function taskProfileLabel(profile: TaskProfile): string {
  if (profile === 'fast_dialogue') return 'Dialogo rapido';
  if (profile === 'search_tools') return 'Ricerca & Tool';
  return 'Coding & Ragionamento';
}

export function refreshProviderCooldowns(
  providers: LlmProviderState[],
  nowMs: number = Date.now(),
): LlmProviderState[] {
  return providers.map((p) => {
    if (p.status === 'rate_limited' && p.cooldownUntil !== null && nowMs >= p.cooldownUntil) {
      return {
        ...p,
        status: 'ready',
        cooldownUntil: null,
        rpmUsed: 0,
      };
    }
    return p;
  });
}

export function selectProviderForTask(
  providers: LlmProviderState[],
  taskProfile: TaskProfile,
  options: { requireTools?: boolean; nowMs?: number } = {},
): LlmProviderState | null {
  const nowMs = options.nowMs ?? Date.now();
  const refreshed = refreshProviderCooldowns(providers, nowMs);
  const available = refreshed
    .filter((p) => p.status === 'ready' && p.rpmUsed < p.rpmLimit && p.rpdUsed < p.rpdLimit)
    .sort((a, b) => a.priority - b.priority);

  // 1. Prefer providers tailored to this task profile
  for (const p of available) {
    if (!p.bestFor.includes(taskProfile)) continue;
    if (options.requireTools && !p.supportsTools) continue;
    return p;
  }

  // 2. Fallback to any available tool-capable provider
  for (const p of available) {
    if (options.requireTools && !p.supportsTools) continue;
    return p;
  }

  // 3. Final fallback ignoring tool constraint
  return available[0] ?? null;
}

export function selectNextProvider(
  providers: LlmProviderState[],
  options: { requireTools?: boolean; nowMs?: number } = {},
): LlmProviderState | null {
  return selectProviderForTask(providers, 'fast_dialogue', options);
}

export function recordProviderUsage(
  providers: LlmProviderState[],
  providerId: string,
  latencyMs: number,
  nowMs: number = Date.now(),
): LlmProviderState[] {
  return providers.map((p) => {
    if (p.id !== providerId) return p;
    const nextRpm = p.rpmUsed + 1;
    const nextRpd = p.rpdUsed + 1;
    const hitLimit = nextRpm >= p.rpmLimit || nextRpd >= p.rpdLimit;
    return {
      ...p,
      rpmUsed: nextRpm,
      rpdUsed: nextRpd,
      avgLatencyMs: Math.round(p.avgLatencyMs * 0.7 + latencyMs * 0.3),
      status: hitLimit ? 'rate_limited' : 'ready',
      cooldownUntil: hitLimit ? nowMs + 60_000 : null,
    };
  });
}

export function markProviderRateLimited(
  providers: LlmProviderState[],
  providerId: string,
  cooldownMs: number = 60_000,
  nowMs: number = Date.now(),
): LlmProviderState[] {
  return providers.map((p) => {
    if (p.id !== providerId) return p;
    return {
      ...p,
      rpmUsed: p.rpmLimit,
      status: 'rate_limited',
      cooldownUntil: nowMs + cooldownMs,
    };
  });
}

export function computeRemainingQuotaPct(provider: LlmProviderState): number {
  if (provider.rpdLimit <= 0) return 0;
  const remaining = Math.max(0, provider.rpdLimit - provider.rpdUsed);
  return Math.round((remaining / provider.rpdLimit) * 100);
}
