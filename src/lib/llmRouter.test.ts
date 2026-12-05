import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyTaskProfile,
  computeRemainingQuotaPct,
  createInitialProviders,
  markProviderRateLimited,
  recordProviderUsage,
  refreshProviderCooldowns,
  selectNextProvider,
  selectProviderForTask,
} from './llmRouter';

test('classifyTaskProfile routes dialogue/domotica to fast_dialogue, search/MCP to search_tools, and plugins/code to deep_coding', () => {
  assert.equal(classifyTaskProfile('Ciao Jarvis, accendi le luci del soggiorno al 60%'), 'fast_dialogue');
  assert.equal(classifyTaskProfile('Controlla lo stato del cluster Proxmox tramite MCP'), 'search_tools');
  assert.equal(classifyTaskProfile('Quali sono le ultime notizie di oggi su Home Assistant?'), 'search_tools');
  assert.equal(classifyTaskProfile('Crea un plugin Python per calcolare il consumo mensile in kWh'), 'deep_coding');
});

test('selectProviderForTask picks fast Gemini Flash Lite for dialogue and Gemini 4 Hydrogen for coding/search', () => {
  const providers = createInitialProviders();

  const fast = selectProviderForTask(providers, 'fast_dialogue', { requireTools: true });
  assert.ok(fast);
  assert.equal(fast.id, 'gemini-lite-free');
  assert.equal(fast.model, 'gemini-3.1-flash-lite');

  const coding = selectProviderForTask(providers, 'deep_coding', { requireTools: true });
  assert.ok(coding);
  assert.equal(coding.id, 'gemini-free');
  assert.equal(coding.model, 'gemini-4-hydrogen');
});

test('automatic failover switches fast dialogue from Gemini Flash Lite to Groq Instant on HTTP 429', () => {
  const now = 1_700_000_000_000;
  let providers = createInitialProviders();
  providers = markProviderRateLimited(providers, 'gemini-lite-free', 60_000, now);

  const next = selectProviderForTask(providers, 'fast_dialogue', { requireTools: true, nowMs: now + 5_000 });
  assert.ok(next);
  assert.equal(next.id, 'groq-fast');

  providers = markProviderRateLimited(providers, 'groq-fast', 60_000, now);
  const third = selectProviderForTask(providers, 'fast_dialogue', { requireTools: true, nowMs: now + 5_000 });
  assert.ok(third);
  assert.equal(third.id, 'openrouter-free');
});

test('cooldown expiry restores Gemini Flash Lite to ready status', () => {
  const now = 1_700_000_000_000;
  let providers = createInitialProviders();
  providers = markProviderRateLimited(providers, 'gemini-lite-free', 30_000, now);

  const refreshed = refreshProviderCooldowns(providers, now + 31_000);
  const restored = selectNextProvider(refreshed, { nowMs: now + 31_000 });
  assert.ok(restored);
  assert.equal(restored.id, 'gemini-lite-free');
  assert.equal(restored.rpmUsed, 0);
});

test('recordProviderUsage updates counters and marks rate_limited at rpm ceiling', () => {
  const now = 1_700_000_000_000;
  let providers = createInitialProviders();
  providers[0].rpmUsed = providers[0].rpmLimit - 1;

  providers = recordProviderUsage(providers, 'gemini-lite-free', 320, now);
  assert.equal(providers[0].status, 'rate_limited');
  assert.equal(computeRemainingQuotaPct(providers[0]), Math.round(((1500 - 29) / 1500) * 100));
});
