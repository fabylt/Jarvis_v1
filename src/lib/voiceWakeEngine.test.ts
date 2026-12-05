import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectWakeWord,
  isLikelyAssistantEcho,
  shouldTriggerBargeIn,
} from './voiceWakeEngine';

test('detectWakeWord extracts command spoken after "Ehi Jarvis" or phonetic Italian variants', () => {
  const res1 = detectWakeWord('Ehi Jarvis, cerca le ultime novità su Proxmox VE', 'Jarvis');
  assert.equal(res1.matched, true);
  assert.equal(res1.command, 'cerca le ultime novita su proxmox ve');

  const res2 = detectWakeWord('Giarvis quanti core ha questo server', 'Jarvis');
  assert.equal(res2.matched, true);
  assert.equal(res2.command, 'quanti core ha questo server');

  const res3 = detectWakeWord('Jarvis', 'Jarvis');
  assert.equal(res3.matched, true);
  assert.equal(res3.command, '');

  const res4 = detectWakeWord('Buongiorno come va oggi', 'Jarvis');
  assert.equal(res4.matched, false);
});

test('isLikelyAssistantEcho filters speaker bleed matching Jarvis output', () => {
  const assistantText = 'Certamente, sto verificando la memoria libera del server Linux.';
  assert.equal(isLikelyAssistantEcho('sto verificando la memoria libera', assistantText), true);
  assert.equal(isLikelyAssistantEcho('fermati un attimo cambia argomento', assistantText), false);
});

test('shouldTriggerBargeIn respects grace period and triggers on user speech or sustained VAD energy', () => {
  // Within initial 350ms grace period -> do not interrupt
  const early = shouldTriggerBargeIn({
    isSpeaking: true,
    bargeInEnabled: true,
    nowMs: 1200,
    playbackStartedAtMs: 1000,
    rmsLevel: 0.4,
    consecutiveLoudFrames: 4,
  });
  assert.equal(early.interrupt, false);

  // User speaks distinct words while Jarvis is speaking -> immediate interrupt
  const bySpeech = shouldTriggerBargeIn({
    isSpeaking: true,
    bargeInEnabled: true,
    nowMs: 2500,
    playbackStartedAtMs: 1000,
    rmsLevel: 0.1,
    consecutiveLoudFrames: 0,
    interimTranscript: 'fermati dimmi solo il meteo',
    assistantSpokenText: 'Ecco il riassunto completo della documentazione Proxmox.',
  });
  assert.equal(bySpeech.interrupt, true);
  assert.equal(bySpeech.reason, 'speech_transcript');

  // Sustained loud voice energy above threshold -> interrupt via VAD
  const byVad = shouldTriggerBargeIn({
    isSpeaking: true,
    bargeInEnabled: true,
    nowMs: 2500,
    playbackStartedAtMs: 1000,
    rmsLevel: 0.32,
    consecutiveLoudFrames: 3,
  });
  assert.equal(byVad.interrupt, true);
  assert.equal(byVad.reason, 'vad_energy');

  // Echo of Jarvis own sentence -> ignore
  const echo = shouldTriggerBargeIn({
    isSpeaking: true,
    bargeInEnabled: true,
    nowMs: 2500,
    playbackStartedAtMs: 1000,
    rmsLevel: 0.08,
    consecutiveLoudFrames: 0,
    interimTranscript: 'riassunto completo della documentazione',
    assistantSpokenText: 'Ecco il riassunto completo della documentazione Proxmox.',
  });
  assert.equal(echo.interrupt, false);
});
