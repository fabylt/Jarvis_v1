export interface AlexaSkillRequestPayload {
  version?: string;
  session?: {
    sessionId?: string;
    application?: { applicationId?: string };
    user?: { userId?: string };
  };
  request?: {
    type?: 'LaunchRequest' | 'IntentRequest' | 'SessionEndedRequest' | string;
    requestId?: string;
    locale?: string;
    intent?: {
      name?: string;
      slots?: Record<string, { name?: string; value?: string }>;
    };
  };
}

export interface ParsedAlexaInput {
  requestType: 'LaunchRequest' | 'IntentRequest' | 'SessionEndedRequest' | 'Unknown';
  intentName: string | null;
  queryText: string | null;
  locale: string;
}

export interface AlexaSkillResponseEnvelope {
  version: '1.0';
  response: {
    outputSpeech: {
      type: 'SSML';
      ssml: string;
    };
    card: {
      type: 'Simple';
      title: string;
      content: string;
    };
    reprompt?: {
      outputSpeech: {
        type: 'SSML';
        ssml: string;
      };
    };
    shouldEndSession: boolean;
  };
}

export function sanitizeForSsml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
    .replace(/[*_`#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseAlexaRequest(payload: AlexaSkillRequestPayload): ParsedAlexaInput {
  const req = payload?.request;
  const locale = req?.locale || 'it-IT';
  const rawType = req?.type;

  if (rawType === 'LaunchRequest') {
    return {
      requestType: 'LaunchRequest',
      intentName: null,
      queryText: null,
      locale,
    };
  }

  if (rawType === 'SessionEndedRequest') {
    return {
      requestType: 'SessionEndedRequest',
      intentName: null,
      queryText: null,
      locale,
    };
  }

  if (rawType === 'IntentRequest') {
    const intentName = req?.intent?.name ?? null;
    const slots = req?.intent?.slots ?? {};
    const queryText =
      slots.query?.value ??
      slots.command?.value ??
      slots.catchAll?.value ??
      null;

    return {
      requestType: 'IntentRequest',
      intentName,
      queryText: queryText ? queryText.trim() : null,
      locale,
    };
  }

  return {
    requestType: 'Unknown',
    intentName: null,
    queryText: null,
    locale,
  };
}

export function buildAlexaResponse(
  speechText: string,
  options: { shouldEndSession?: boolean; repromptText?: string; cardTitle?: string } = {},
): AlexaSkillResponseEnvelope {
  const cleanSpeech = sanitizeForSsml(speechText);
  const shouldEndSession = options.shouldEndSession ?? false;

  const envelope: AlexaSkillResponseEnvelope = {
    version: '1.0',
    response: {
      outputSpeech: {
        type: 'SSML',
        ssml: `<speak>${cleanSpeech}</speak>`,
      },
      card: {
        type: 'Simple',
        title: options.cardTitle ?? 'J.A.R.V.I.S. Proxmox Core',
        content: speechText.trim(),
      },
      shouldEndSession,
    },
  };

  if (!shouldEndSession && options.repromptText) {
    envelope.response.reprompt = {
      outputSpeech: {
        type: 'SSML',
        ssml: `<speak>${sanitizeForSsml(options.repromptText)}</speak>`,
      },
    };
  }

  return envelope;
}
