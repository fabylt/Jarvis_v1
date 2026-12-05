import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAlexaResponse, parseAlexaRequest, sanitizeForSsml } from './alexaWebhook';

test('parseAlexaRequest extracts JarvisQueryIntent slot cleanly', () => {
  const parsed = parseAlexaRequest({
    version: '1.0',
    request: {
      type: 'IntentRequest',
      locale: 'it-IT',
      intent: {
        name: 'JarvisQueryIntent',
        slots: {
          query: { name: 'query', value: 'accendi le luci del soggiorno' },
        },
      },
    },
  });

  assert.equal(parsed.requestType, 'IntentRequest');
  assert.equal(parsed.intentName, 'JarvisQueryIntent');
  assert.equal(parsed.queryText, 'accendi le luci del soggiorno');
  assert.equal(parsed.locale, 'it-IT');
});

test('sanitizeForSsml escapes XML special characters and strips markdown', () => {
  const out = sanitizeForSsml('Temperatura **22°C** & umidità < 50%');
  assert.equal(out, 'Temperatura 22°C &amp; umidità &lt; 50%');
});

test('buildAlexaResponse creates compliant v1.0 SSML envelope with reprompt', () => {
  const env = buildAlexaResponse('Luci accese in soggiorno.', {
    shouldEndSession: false,
    repromptText: 'Posso aiutarti con altro?',
  });

  assert.equal(env.version, '1.0');
  assert.equal(env.response.outputSpeech.type, 'SSML');
  assert.equal(env.response.outputSpeech.ssml, '<speak>Luci accese in soggiorno.</speak>');
  assert.equal(env.response.reprompt?.outputSpeech.ssml, '<speak>Posso aiutarti con altro?</speak>');
  assert.equal(env.response.shouldEndSession, false);
});
