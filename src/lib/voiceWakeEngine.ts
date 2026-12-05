export interface WakeWordMatch {
  matched: boolean;
  command: string;
  matchedPhrase: string | null;
}

export interface BargeInCheckInput {
  isSpeaking: boolean;
  bargeInEnabled: boolean;
  nowMs: number;
  playbackStartedAtMs: number;
  gracePeriodMs?: number;
  rmsLevel: number;
  rmsThreshold?: number;
  consecutiveLoudFrames: number;
  minFrames?: number;
  interimTranscript?: string;
  assistantSpokenText?: string;
}

export interface BargeInDecision {
  interrupt: boolean;
  reason: 'vad_energy' | 'speech_transcript' | 'none';
}

export function normalizeVoiceText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Detects a configurable wake phrase (with natural Italian STT phonetic variants
 * for "Jarvis") and extracts any command spoken in the same utterance.
 */
export function detectWakeWord(transcript: string, wakePhrase = 'jarvis'): WakeWordMatch {
  const cleanTranscript = transcript.trim();
  if (!cleanTranscript) {
    return { matched: false, command: '', matchedPhrase: null };
  }

  const normalizedWake = normalizeVoiceText(wakePhrase) || 'jarvis';
  const candidates = new Set<string>([normalizedWake]);

  if (normalizedWake.includes('jarvis')) {
    candidates.add('ehi jarvis');
    candidates.add('hey jarvis');
    candidates.add('ok jarvis');
    candidates.add('ciao jarvis');
    candidates.add('jarvis');
    candidates.add('giarvis');
    candidates.add('gervis');
  }

  const sortedCandidates = Array.from(candidates).sort((a, b) => b.length - a.length);
  const normalizedInput = normalizeVoiceText(cleanTranscript);

  for (const phrase of sortedCandidates) {
    const pattern = new RegExp(`(?:^|\\s)(${escapeRegExp(phrase)})(?:\\s|$)(.*)$`, 'i');
    const match = normalizedInput.match(pattern);
    if (match) {
      const remainder = (match[2] || '').trim();
      return {
        matched: true,
        command: remainder,
        matchedPhrase: phrase,
      };
    }
  }

  return { matched: false, command: '', matchedPhrase: null };
}

/**
 * Guards against speaker bleed triggering false barge-in when the microphone
 * picks up the assistant's own voice.
 */
export function isLikelyAssistantEcho(userTranscript: string, assistantSpokenText: string): boolean {
  const uNorm = normalizeVoiceText(userTranscript);
  const aNorm = normalizeVoiceText(assistantSpokenText);
  if (!uNorm || !aNorm) return false;
  if (aNorm.includes(uNorm) && uNorm.length >= 4) return true;

  const uTokens = uNorm.split(' ').filter((w) => w.length >= 3);
  if (uTokens.length === 0) return false;
  const aTokenSet = new Set(aNorm.split(' ').filter((w) => w.length >= 3));
  const overlap = uTokens.filter((w) => aTokenSet.has(w)).length;
  return overlap / uTokens.length >= 0.65;
}

/**
 * Decides whether Jarvis should immediately stop speaking (barge-in) because
 * the user started talking while audio playback is active.
 */
export function shouldTriggerBargeIn(input: BargeInCheckInput): BargeInDecision {
  if (!input.isSpeaking || !input.bargeInEnabled) {
    return { interrupt: false, reason: 'none' };
  }

  const gracePeriodMs = input.gracePeriodMs ?? 350;
  if (input.nowMs - input.playbackStartedAtMs < gracePeriodMs) {
    return { interrupt: false, reason: 'none' };
  }

  const transcript = (input.interimTranscript || '').trim();
  if (transcript.length >= 2) {
    if (!isLikelyAssistantEcho(transcript, input.assistantSpokenText || '')) {
      return { interrupt: true, reason: 'speech_transcript' };
    }
  }

  const rmsThreshold = input.rmsThreshold ?? 0.24;
  const minFrames = input.minFrames ?? 3;
  if (input.rmsLevel >= rmsThreshold && input.consecutiveLoudFrames >= minFrames) {
    return { interrupt: true, reason: 'vad_energy' };
  }

  return { interrupt: false, reason: 'none' };
}
