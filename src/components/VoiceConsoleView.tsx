import React, { useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  ExternalLink,
  Mic,
  MicOff,
  Play,
  Radio,
  Send,
  Square,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import type {
  ChatMessage,
  JarvisSystemState,
  NeuralVoiceName,
  RoutingMode,
} from '../lib/types';
import { computeRemainingQuotaPct, taskProfileLabel } from '../lib/llmRouter';
import { detectWakeWord, shouldTriggerBargeIn } from '../lib/voiceWakeEngine';
import { VoiceVisualizer } from './VoiceVisualizer';

interface VoiceConsoleViewProps {
  systemState: JarvisSystemState;
  messages: ChatMessage[];
  isSending: boolean;
  routingMode: RoutingMode;
  onRoutingModeChange: (mode: RoutingMode) => void;
  onSendMessage: (text: string) => Promise<string | null>;
}

const QUICK_PROMPTS = [
  'Leggi i sensori reali e le risorse di questo host adesso',
  'Cerca sul web le ultime novità su Proxmox VE',
  'Verifica quali sensori Home Assistant sono connessi',
  'Crea un plugin Python per monitorare la memoria RAM libera',
];

const VOICE_OPTIONS: Array<{ value: NeuralVoiceName; label: string }> = [
  { value: 'Charon', label: 'Charon · Baritono caldo' },
  { value: 'Kore', label: 'Kore · Chiara naturale' },
  { value: 'Fenrir', label: 'Fenrir · Autorevole' },
  { value: 'Puck', label: 'Puck · Colloquiale' },
  { value: 'Zephyr', label: 'Zephyr · Morbida' },
];

const ROUTING_OPTIONS: Array<{ value: RoutingMode; label: string }> = [
  { value: 'auto', label: 'Auto (sceglie per compito)' },
  { value: 'fast_dialogue', label: 'Veloce · Flash Lite' },
  { value: 'search_tools', label: 'Ricerca rapida & MCP' },
  { value: 'deep_coding', label: 'Coding & Plugin · High' },
];

interface SpeechRecognitionResultLike {
  isFinal?: boolean;
  0: { transcript: string };
}

type SpeechRecognitionCtor = new () => {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { resultIndex?: number; results: ArrayLike<SpeechRecognitionResultLike> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

export const VoiceConsoleView: React.FC<VoiceConsoleViewProps> = ({
  systemState,
  messages,
  isSending,
  routingMode,
  onRoutingModeChange,
  onSendMessage,
}) => {
  const [input, setInput] = useState('');
  const [isListening, setIsListening] = useState(false);
  const [handsFreeActive, setHandsFreeActive] = useState(false);
  const [wakeWordPhrase, setWakeWordPhrase] = useState('Jarvis');
  const [wakeArmed, setWakeArmed] = useState(false);
  const [bargeInEnabled, setBargeInEnabled] = useState(true);
  const [bargeInNotice, setBargeInNotice] = useState<string | null>(null);

  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(true);
  const [selectedVoice, setSelectedVoice] = useState<NeuralVoiceName>('Charon');
  const [audioNotice, setAudioNotice] = useState<string | null>(null);

  const audioLevelRef = useRef(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);
  const levelIntervalRef = useRef<number | null>(null);
  const playbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const playbackUrlRef = useRef<string | null>(null);
  const playbackCtxRef = useRef<AudioContext | null>(null);
  const playbackIntervalRef = useRef<number | null>(null);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Refs synced with latest state for real-time full-duplex audio callbacks
  const handsFreeRef = useRef(false);
  const wakePhraseRef = useRef('Jarvis');
  const wakeArmedRef = useRef(false);
  const bargeInEnabledRef = useRef(true);
  const isSpeakingRef = useRef(false);
  const isSendingRef = useRef(false);
  const playbackStartedAtRef = useRef(0);
  const assistantSpokenTextRef = useRef('');
  const consecutiveLoudFramesRef = useRef(0);
  const lastDispatchedRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const bargeInNoticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    handsFreeRef.current = handsFreeActive;
  }, [handsFreeActive]);

  useEffect(() => {
    wakePhraseRef.current = wakeWordPhrase;
  }, [wakeWordPhrase]);

  useEffect(() => {
    wakeArmedRef.current = wakeArmed;
  }, [wakeArmed]);

  useEffect(() => {
    bargeInEnabledRef.current = bargeInEnabled;
  }, [bargeInEnabled]);

  useEffect(() => {
    isSpeakingRef.current = isSpeaking;
  }, [isSpeaking]);

  useEffect(() => {
    isSendingRef.current = isSending;
  }, [isSending]);

  const activeProvider =
    systemState.providers.find((p) => p.id === systemState.activeProviderId) ??
    systemState.providers[0];

  const remainingPct = computeRemainingQuotaPct(activeProvider);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isSending]);

  const flashBargeInNotice = (msg: string) => {
    setBargeInNotice(msg);
    if (bargeInNoticeTimerRef.current) {
      window.clearTimeout(bargeInNoticeTimerRef.current);
    }
    bargeInNoticeTimerRef.current = window.setTimeout(() => {
      setBargeInNotice(null);
    }, 3200);
  };

  const stopPlayback = () => {
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    if (playbackIntervalRef.current) {
      window.clearInterval(playbackIntervalRef.current);
      playbackIntervalRef.current = null;
    }
    if (playbackAudioRef.current) {
      playbackAudioRef.current.pause();
      playbackAudioRef.current.src = '';
      playbackAudioRef.current = null;
    }
    if (playbackUrlRef.current) {
      URL.revokeObjectURL(playbackUrlRef.current);
      playbackUrlRef.current = null;
    }
    if (playbackCtxRef.current) {
      playbackCtxRef.current.close().catch(() => undefined);
      playbackCtxRef.current = null;
    }
    if (!handsFreeRef.current) {
      audioLevelRef.current = 0;
    }
    assistantSpokenTextRef.current = '';
    consecutiveLoudFramesRef.current = 0;
    isSpeakingRef.current = false;
    setIsSpeaking(false);
    setIsSynthesizing(false);
  };

  const stopMicrophone = () => {
    handsFreeRef.current = false;
    wakeArmedRef.current = false;
    setHandsFreeActive(false);
    setWakeArmed(false);
    setIsListening(false);
    audioLevelRef.current = 0;
    consecutiveLoudFramesRef.current = 0;

    if (levelIntervalRef.current) {
      window.clearInterval(levelIntervalRef.current);
      levelIntervalRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore already stopped
      }
      recognitionRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (bargeInNoticeTimerRef.current) {
        window.clearTimeout(bargeInNoticeTimerRef.current);
      }
      stopMicrophone();
      stopPlayback();
    };
  }, []);

  /**
   * Plays natural human-like neural Italian audio generated server-side via
   * gemini-3.8-flash-lite-tts (24kHz WAV) with AbortController for instant barge-in.
   */
  const speakNeuralItalian = async (text: string, forceSpeak = false) => {
    if (!forceSpeak && !ttsEnabled) return;
    setAudioNotice(null);
    stopPlayback();
    setIsSynthesizing(true);
    assistantSpokenTextRef.current = text;

    const controller = new AbortController();
    ttsAbortRef.current = controller;

    try {
      const resp = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice: selectedVoice }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const errBody = await resp.json().catch(() => ({}));
        setAudioNotice(errBody.error || 'Sintesi vocale neurale temporaneamente non disponibile.');
        setIsSynthesizing(false);
        return;
      }

      const wavBlob = await resp.blob();
      if (controller.signal.aborted) return;

      const objectUrl = URL.createObjectURL(wavBlob);
      playbackUrlRef.current = objectUrl;

      const audio = new Audio(objectUrl);
      playbackAudioRef.current = audio;

      try {
        const ctx = new AudioContext();
        playbackCtxRef.current = ctx;
        const source = ctx.createMediaElementSource(audio);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        analyser.connect(ctx.destination);
        const data = new Uint8Array(analyser.frequencyBinCount);
        playbackIntervalRef.current = window.setInterval(() => {
          if (!isSpeakingRef.current) return;
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i += 1) {
            const norm = (data[i] - 128) / 128;
            sum += norm * norm;
          }
          audioLevelRef.current = Math.min(1, Math.sqrt(sum / data.length) * 5.2);
        }, 50);
      } catch {
        // Fallback direct playback
      }

      audio.onplay = () => {
        playbackStartedAtRef.current = Date.now();
        consecutiveLoudFramesRef.current = 0;
        isSpeakingRef.current = true;
        setIsSynthesizing(false);
        setIsSpeaking(true);
      };
      audio.onended = () => stopPlayback();
      audio.onerror = () => {
        stopPlayback();
        setAudioNotice('Impossibile riprodurre il file audio WAV dal browser.');
      };

      await audio.play();
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      stopPlayback();
      setAudioNotice('Riproduzione bloccata dal browser: clicca "Riascolta" sul messaggio per attivare l’audio.');
    }
  };

  const handleSubmitText = async (textToSubmit: string) => {
    const cleaned = textToSubmit.trim();
    if (!cleaned || isSendingRef.current) return;
    const now = Date.now();
    if (lastDispatchedRef.current.text === cleaned && now - lastDispatchedRef.current.at < 2200) {
      return;
    }
    lastDispatchedRef.current = { text: cleaned, at: now };

    stopPlayback();
    setInput('');
    const reply = await onSendMessage(cleaned);
    if (reply && ttsEnabled) {
      void speakNeuralItalian(reply);
    }
  };

  const openFullDuplexMicStream = async (): Promise<boolean> => {
    if (mediaStreamRef.current) return true;
    try {
      if (!navigator.mediaDevices?.getUserMedia) return false;
      // WebRTC Hardware Acoustic Echo Cancellation (AEC) enables full-duplex listening while Jarvis speaks
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      mediaStreamRef.current = stream;
      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      levelIntervalRef.current = window.setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i += 1) {
          const norm = (data[i] - 128) / 128;
          sum += norm * norm;
        }
        const rms = Math.sqrt(sum / data.length);
        const scaled = Math.min(1, rms * 4.8);

        // Show mic waveform whenever listening or armed
        if (!isSpeakingRef.current || wakeArmedRef.current) {
          audioLevelRef.current = scaled;
        }

        // Full-duplex Voice Activity Detection (VAD) for instant barge-in while Jarvis is speaking
        if (isSpeakingRef.current && bargeInEnabledRef.current) {
          if (rms >= 0.14) {
            consecutiveLoudFramesRef.current += 1;
          } else {
            consecutiveLoudFramesRef.current = 0;
          }

          const decision = shouldTriggerBargeIn({
            isSpeaking: true,
            bargeInEnabled: bargeInEnabledRef.current,
            nowMs: Date.now(),
            playbackStartedAtMs: playbackStartedAtRef.current,
            rmsLevel: rms,
            rmsThreshold: 0.14,
            consecutiveLoudFrames: consecutiveLoudFramesRef.current,
            minFrames: 3,
          });

          if (decision.interrupt) {
            stopPlayback();
            wakeArmedRef.current = true;
            setWakeArmed(true);
            flashBargeInNotice('Risposta interrotta · ti ascolto...');
          }
        }
      }, 60);

      return true;
    } catch {
      setAudioNotice('Accesso microfono negato o non disponibile: verifica i permessi del browser.');
      stopMicrophone();
      return false;
    }
  };

  /**
   * Starts continuous Hands-Free Wake Word + Full-Duplex Barge-In mode.
   */
  const toggleHandsFreeWakeWord = async () => {
    setAudioNotice(null);
    if (handsFreeActive) {
      stopMicrophone();
      return;
    }

    const okStream = await openFullDuplexMicStream();
    if (!okStream) return;

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      setHandsFreeActive(true);
      handsFreeRef.current = true;
      setIsListening(true);
      setAudioNotice(
        'Microfono AEC/VAD attivo per interruzione (barge-in). Per la wake word nativa su questo browser usa Chrome/Edge oppure openWakeWord su Proxmox.',
      );
      return;
    }

    const startContinuousRecognition = () => {
      if (!handsFreeRef.current) return;
      const recognition = new SpeechRec();
      recognition.lang = 'it-IT';
      recognition.interimResults = true;
      recognition.continuous = true;

      recognition.onresult = (event) => {
        const startIdx = event.resultIndex ?? 0;
        let interimText = '';
        let finalText = '';

        for (let i = startIdx; i < event.results.length; i += 1) {
          const piece = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) {
            finalText += ` ${piece}`;
          } else {
            interimText += ` ${piece}`;
          }
        }

        const candidate = (finalText || interimText).trim();
        if (!candidate) return;

        // 1) Full-Duplex Barge-In check while Jarvis is speaking
        if (isSpeakingRef.current && bargeInEnabledRef.current) {
          const decision = shouldTriggerBargeIn({
            isSpeaking: true,
            bargeInEnabled: true,
            nowMs: Date.now(),
            playbackStartedAtMs: playbackStartedAtRef.current,
            rmsLevel: 0,
            consecutiveLoudFrames: 0,
            interimTranscript: candidate,
            assistantSpokenText: assistantSpokenTextRef.current,
          });

          if (decision.interrupt) {
            stopPlayback();
            wakeArmedRef.current = true;
            setWakeArmed(true);
            flashBargeInNotice('Risposta interrotta · ti ascolto...');
          } else {
            return; // Ignore assistant's own echo
          }
        }

        // 2) Show live transcript when armed or wake word spotted
        const wakeCheck = detectWakeWord(candidate, wakePhraseRef.current);
        if (wakeCheck.matched) {
          setInput(wakeCheck.command);
          if (finalText.trim()) {
            if (wakeCheck.command) {
              wakeArmedRef.current = false;
              setWakeArmed(false);
              void handleSubmitText(wakeCheck.command);
            } else {
              wakeArmedRef.current = true;
              setWakeArmed(true);
              flashBargeInNotice(`Wake word "${wakePhraseRef.current}" rilevata · dimmi pure`);
            }
          }
          return;
        }

        // 3) Already armed (after wake word or after barge-in interruption)
        if (wakeArmedRef.current) {
          setInput(candidate);
          if (finalText.trim()) {
            wakeArmedRef.current = false;
            setWakeArmed(false);
            void handleSubmitText(finalText.trim());
          }
        }
      };

      recognition.onerror = (event) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setAudioNotice('Permesso microfono negato dal browser.');
          stopMicrophone();
        }
      };

      recognition.onend = () => {
        if (handsFreeRef.current) {
          window.setTimeout(() => {
            if (handsFreeRef.current) {
              try {
                startContinuousRecognition();
              } catch {
                // Retry on next toggle
              }
            }
          }, 250);
        }
      };

      recognitionRef.current = recognition;
      recognition.start();
    };

    handsFreeRef.current = true;
    setHandsFreeActive(true);
    setIsListening(true);
    startContinuousRecognition();
  };

  /**
   * Single push-to-talk capture (also interrupts Jarvis immediately if speaking).
   */
  const togglePushToTalk = async () => {
    setAudioNotice(null);
    if (handsFreeActive) {
      // If hands-free is active and user clicks Microfono, interrupt playback and arm immediately
      stopPlayback();
      wakeArmedRef.current = true;
      setWakeArmed(true);
      flashBargeInNotice('Ti ascolto direttamente...');
      return;
    }

    if (isListening) {
      stopMicrophone();
      return;
    }
    stopPlayback();

    const okStream = await openFullDuplexMicStream();
    if (!okStream) return;

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      setAudioNotice('Web Speech STT non supportato da questo browser: usa Chrome/Edge su Windows o Faster-Whisper su Proxmox.');
      setIsListening(true);
      return;
    }

    const recognition = new SpeechRec();
    recognition.lang = 'it-IT';
    recognition.interimResults = true;
    recognition.continuous = false;
    let finalTranscript = '';

    recognition.onresult = (event) => {
      let combined = '';
      for (let i = 0; i < event.results.length; i += 1) {
        combined += event.results[i][0].transcript;
      }
      finalTranscript = combined.trim();
      setInput(finalTranscript);
    };

    recognition.onerror = (event) => {
      setAudioNotice(`Errore riconoscimento vocale (${event.error}). Puoi continuare via tastiera.`);
      stopMicrophone();
    };

    recognition.onend = () => {
      stopMicrophone();
      if (finalTranscript) {
        const wakeCheck = detectWakeWord(finalTranscript, wakePhraseRef.current);
        void handleSubmitText(wakeCheck.matched && wakeCheck.command ? wakeCheck.command : finalTranscript);
      }
    };

    recognitionRef.current = recognition;
    setIsListening(true);
    recognition.start();
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void handleSubmitText(input);
  };

  const visualizerMode =
    isListening && (!isSpeaking || wakeArmed)
      ? 'listening'
      : isSending || isSynthesizing
        ? 'thinking'
        : isSpeaking
          ? 'speaking'
          : 'idle';

  const modeLabel = bargeInNotice
    ? bargeInNotice
    : wakeArmed
      ? 'Ti ascolto · pronuncia il comando'
      : isSpeaking && handsFreeActive && bargeInEnabled
        ? `Parla per interrompere · ${selectedVoice} attiva`
        : isSynthesizing
          ? 'Generazione voce neurale 24 kHz...'
          : visualizerMode === 'thinking'
            ? 'Elaborazione su modello ottimale'
            : visualizerMode === 'speaking'
              ? `Voce neurale ${selectedVoice} in riproduzione`
              : handsFreeActive
                ? `In ascolto wake word "${wakeWordPhrase}"`
                : isListening
                  ? 'Ascolto attivo dal microfono'
                  : 'In attesa di comando';

  return (
    <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
      {/* Left Column: Neural Acoustic Core, Wake Word & Full-Duplex Barge-In */}
      <section className="flex flex-col justify-between rounded-xl border border-slate-800/90 bg-[#111827] p-6 lg:col-span-4">
        <div>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-100">Voce Neurale</h2>
            <button
              type="button"
              onClick={() => {
                if (ttsEnabled) stopPlayback();
                setTtsEnabled((v) => !v);
              }}
              aria-label={ttsEnabled ? 'Disattiva risposta vocale neurale' : 'Attiva risposta vocale neurale'}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-700/80 px-3 py-1.5 text-xs font-medium text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100 whitespace-nowrap shrink-0"
            >
              {ttsEnabled ? <Volume2 className="h-3.5 w-3.5 text-sky-400" /> : <VolumeX className="h-3.5 w-3.5 text-slate-500" />}
              <span>{ttsEnabled ? 'Voce attiva' : 'Voce muta'}</span>
            </button>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Audio neurale 24 kHz · Wake Word & Barge-In full-duplex
          </p>

          <div className="my-5 flex flex-col items-center">
            <VoiceVisualizer mode={visualizerMode} audioLevelRef={audioLevelRef} />
            <p className="mt-2.5 text-center text-xs font-medium text-slate-300">{modeLabel}</p>

            {/* Primary Voice Action Row */}
            <div className="mt-4 flex w-full max-w-[280px] items-center gap-2">
              <button
                type="button"
                onClick={() => void toggleHandsFreeWakeWord()}
                className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-lg px-3.5 py-2.5 text-xs font-semibold transition-colors whitespace-nowrap focus-visible:outline-2 focus-visible:outline-sky-400 ${
                  handsFreeActive
                    ? 'bg-emerald-500 text-slate-950 hover:bg-emerald-400'
                    : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
                }`}
              >
                <Radio className="h-4 w-4 shrink-0" />
                <span>{handsFreeActive ? 'Wake Word ON' : 'Attiva Wake Word'}</span>
              </button>

              {isSpeaking ? (
                <button
                  type="button"
                  onClick={stopPlayback}
                  aria-label="Interrompi riproduzione vocale"
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/15 px-3 text-xs font-medium text-rose-300 hover:bg-rose-500/25 whitespace-nowrap shrink-0"
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void togglePushToTalk()}
                  aria-label={isListening && !handsFreeActive ? 'Ferma microfono' : 'Parla subito'}
                  className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    isListening && !handsFreeActive
                      ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
                      : 'border-slate-700 bg-[#0B0F17] text-slate-200 hover:border-sky-500/60'
                  }`}
                >
                  {isListening && !handsFreeActive ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5 text-sky-400" />}
                  <span>{isListening && !handsFreeActive ? 'Ferma' : 'Parla'}</span>
                </button>
              )}
            </div>

            {audioNotice && (
              <p className="mt-3 text-center text-xs text-amber-300">{audioNotice}</p>
            )}
          </div>

          {/* Wake Word, Barge-In, Voice & Task Routing Controls */}
          <div className="space-y-3 border-t border-slate-800 pt-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-slate-300">
                <AudioLines className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                <span>Interrompi mentre parla</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={bargeInEnabled}
                onClick={() => setBargeInEnabled((v) => !v)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                  bargeInEnabled ? 'bg-sky-500' : 'bg-slate-700'
                }`}
              >
                <span className="sr-only">Attiva interruzione vocale barge-in</span>
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    bargeInEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="grid grid-cols-12 gap-2">
              <div className="col-span-7">
                <label htmlFor="wake-word-input" className="block text-xs font-medium text-slate-400">
                  Wake word
                </label>
                <input
                  id="wake-word-input"
                  type="text"
                  value={wakeWordPhrase}
                  onChange={(e) => setWakeWordPhrase(e.target.value)}
                  placeholder="Jarvis"
                  className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div className="col-span-5 flex items-end">
                <button
                  type="button"
                  disabled={isSynthesizing}
                  onClick={() =>
                    void speakNeuralItalian(
                      'Ciao, sono Jarvis. La voce neurale è pronta e puoi interrompermi in qualsiasi momento parlando sopra la risposta.',
                      true,
                    )
                  }
                  className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 text-xs font-medium text-slate-200 transition-colors hover:border-sky-500/60 disabled:opacity-50 whitespace-nowrap"
                >
                  <Play className="h-3.5 w-3.5 text-sky-400" />
                  <span>Prova voce</span>
                </button>
              </div>
            </div>

            <div>
              <label htmlFor="neural-voice-select" className="block text-xs font-medium text-slate-400">
                Timbro voce neurale
              </label>
              <select
                id="neural-voice-select"
                value={selectedVoice}
                onChange={(e) => setSelectedVoice(e.target.value as NeuralVoiceName)}
                className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              >
                {VOICE_OPTIONS.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="routing-mode-select" className="block text-xs font-medium text-slate-400">
                Selezione modello LLM
              </label>
              <select
                id="routing-mode-select"
                value={routingMode}
                onChange={(e) => onRoutingModeChange(e.target.value as RoutingMode)}
                className="mt-1 min-h-[38px] w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
              >
                {ROUTING_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Active LLM Model & Free Tier Rate-Limit Meter */}
        <div className="mt-5 border-t border-slate-800 pt-4">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-slate-400">Modello dialogo rapido</span>
            <span className="font-mono text-xs tabular-nums text-emerald-400">
              {remainingPct}% quota
            </span>
          </div>
          <p className="mt-1 text-sm font-semibold text-slate-100">{activeProvider.name}</p>
          <p className="font-mono text-xs text-sky-400">{activeProvider.model}</p>

          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full rounded-full bg-sky-400 transition-all duration-300"
              style={{ width: `${Math.max(4, remainingPct)}%` }}
            />
          </div>

          <div className="mt-2 flex items-center justify-between font-mono text-xs tabular-nums text-slate-400">
            <span>
              RPM {activeProvider.rpmUsed}/{activeProvider.rpmLimit}
            </span>
            <span>
              RPD {activeProvider.rpdUsed}/{activeProvider.rpdLimit}
            </span>
            <span>{activeProvider.avgLatencyMs} ms</span>
          </div>
        </div>
      </section>

      {/* Right Column: Live Conversation Stream & Tool Execution Trace */}
      <section className="flex min-h-[600px] flex-col rounded-xl border border-slate-800/90 bg-[#111827] lg:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Sessione Operativa J.A.R.V.I.S.</h2>
            <p className="text-xs text-slate-400">
              Solo sensori reali · Ricerca web istantanea · Wake Word &quot;{wakeWordPhrase}&quot;
            </p>
          </div>
          <div className="text-xs text-slate-400 tabular-nums">
            <span>{systemState.haEntities.length} sensori HA reali</span>
            <span aria-hidden="true" className="mx-1.5">·</span>
            <span>{systemState.memories.length} memorie</span>
            <span aria-hidden="true" className="mx-1.5">·</span>
            <span>{systemState.plugins.filter((p) => p.status === 'active').length} plugin</span>
          </div>
        </div>

        {/* Messages */}
        <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5" style={{ maxHeight: '500px' }}>
          {messages.map((msg) => (
            <article
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[92%] rounded-xl px-4 py-3 text-sm leading-relaxed sm:max-w-[85%] ${
                  msg.role === 'user'
                    ? 'bg-sky-500/15 text-slate-100 border border-sky-500/30'
                    : msg.error
                      ? 'bg-rose-950/50 text-rose-200 border border-rose-800/70'
                      : 'bg-[#0B0F17] text-slate-200 border border-slate-800'
                }`}
              >
                <div className="whitespace-pre-wrap">{msg.content}</div>

                {/* Tool execution trace */}
                {msg.toolCalls && msg.toolCalls.length > 0 && (
                  <div className="mt-3 space-y-2 border-t border-slate-800/90 pt-3">
                    <p className="flex items-center gap-1.5 text-xs font-medium text-slate-400">
                      <Wrench className="h-3.5 w-3.5 text-sky-400" />
                      <span>Azioni eseguite ({msg.toolCalls.length})</span>
                    </p>
                    <ul className="space-y-1.5">
                      {msg.toolCalls.map((tc) => (
                        <li
                          key={tc.id}
                          className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-slate-300"
                        >
                          <span>
                            <span className="font-mono text-sky-300">{tc.toolName}</span>
                            <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                            <span>{tc.summary}</span>
                          </span>
                          <span
                            className={`font-mono text-[11px] ${
                              tc.status === 'ok'
                                ? 'text-emerald-400'
                                : tc.status === 'pending_approval'
                                  ? 'text-amber-400'
                                  : 'text-rose-400'
                            }`}
                          >
                            {tc.status === 'ok'
                              ? 'eseguito'
                              : tc.status === 'pending_approval'
                                ? 'attesa conferma'
                                : 'non connesso'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Grounding Web Sources */}
                {msg.sources && msg.sources.length > 0 && (
                  <div className="mt-3 border-t border-slate-800/90 pt-2.5">
                    <p className="text-xs font-medium text-slate-400">Fonti web verificate</p>
                    <ul className="mt-1.5 space-y-1">
                      {msg.sources.slice(0, 4).map((src) => (
                        <li key={src.uri}>
                          <a
                            href={src.uri}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 text-xs text-sky-400 hover:text-sky-300 hover:underline"
                          >
                            <ExternalLink className="h-3 w-3 shrink-0" />
                            <span className="truncate max-w-[360px]">{src.title}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500 tabular-nums">
                <span>{msg.role === 'user' ? 'Tu' : msg.providerName || 'J.A.R.V.I.S.'}</span>
                {msg.modelUsed && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-slate-400">{msg.modelUsed}</span>
                  </>
                )}
                {msg.taskProfile && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-sky-400">{taskProfileLabel(msg.taskProfile)}</span>
                  </>
                )}
                {msg.thinkingTier && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{msg.thinkingTier}</span>
                  </>
                )}
                {msg.latencyMs && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{msg.latencyMs} ms</span>
                  </>
                )}
                {msg.role === 'assistant' && !msg.error && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => void speakNeuralItalian(msg.content, true)}
                      className="inline-flex items-center gap-1 font-medium text-slate-400 transition-colors hover:text-sky-300"
                    >
                      <Volume2 className="h-3 w-3" />
                      <span>Riascolta</span>
                    </button>
                  </>
                )}
              </div>
            </article>
          ))}

          {isSending && (
            <div className="flex items-center gap-3 text-xs text-slate-400">
              <div className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-700 border-t-sky-400" />
              <span>Instradamento rapido in corso ({routingMode === 'auto' ? 'selezione automatica per compito' : routingMode})...</span>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Quick prompts & Composer */}
        <div className="border-t border-slate-800 px-6 py-4">
          <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={isSending}
                onClick={() => void handleSubmitText(q)}
                className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-2 text-left text-xs text-slate-300 transition-colors hover:border-sky-500/50 hover:text-slate-100 disabled:opacity-50"
              >
                {q}
              </button>
            ))}
          </div>

          <form onSubmit={handleFormSubmit} className="flex items-center gap-2.5">
            <label htmlFor="jarvis-prompt-input" className="sr-only">
              Comando per J.A.R.V.I.S.
            </label>
            <input
              id="jarvis-prompt-input"
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={`Di' "${wakeWordPhrase} ..." oppure scrivi un comando qui...`}
              className="min-h-[44px] flex-1 rounded-lg border border-slate-700 bg-[#0B0F17] px-4 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={isSending || !input.trim()}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-sky-500 px-5 py-2.5 text-sm font-medium text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Send className="h-4 w-4" />
              <span>Invia</span>
            </button>
          </form>
        </div>
      </section>
    </div>
  );
};
