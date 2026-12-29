import { useCallback, useEffect, useRef, useState } from "react";
import { benchmateApi } from "../api/client";
import {
  SUPPORTED_LANGUAGES,
  type ChatTurnRecord,
  type SessionLocale,
  type TutorTurnResponse,
} from "../api/types";

const MAX_RECORD_SECONDS = 25;

interface TutorPanelProps {
  sessionId: string;
  defaultLocale: SessionLocale;
  onPendingTestCreated: () => void;
}

function getStarterPrompts(locale: SessionLocale): Array<{ label: string; text: string; locale?: SessionLocale }> {
  const targetLang =
    locale === "en-IN"
      ? SUPPORTED_LANGUAGES.find((l) => l.code === "te-IN")!
      : SUPPORTED_LANGUAGES.find((l) => l.code === locale) ?? SUPPORTED_LANGUAGES[0];
  return [
    { label: "Why isn't my LED glowing?", text: "Why is my LED not glowing?" },
    { label: "What should I do next?", text: "What should I do next with my circuit?" },
    {
      label: `Explain in ${targetLang.englishName}`,
      text: targetLang.explainPrompt,
      locale: targetLang.code,
    },
  ];
}

export function TutorPanel({
  sessionId,
  defaultLocale,
  onPendingTestCreated,
}: TutorPanelProps) {
  const [locale, setLocale] = useState<SessionLocale>(defaultLocale);
  const [sttMode, setSttMode] = useState<"codemix" | "transcribe">("codemix");
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<ChatTurnRecord[]>([]);
  const [latestReply, setLatestReply] = useState<TutorTurnResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [speechBusy, setSpeechBusy] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);

  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [transcriptMeta, setTranscriptMeta] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef<number>(0);
  const timerRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setLocale(defaultLocale);
  }, [defaultLocale]);

  useEffect(() => {
    let active = true;
    // Reset per-session chat UI state cleanly whenever switching sessions.
    setTurns([]);
    setLatestReply(null);
    setError(null);
    setTranscriptMeta(null);
    setInput("");
    setAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    }
    setRecording(false);
    benchmateApi
      .listTurns(sessionId)
      .then((rows) => {
        if (active) setTurns(rows);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [sessionId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns.length, busy]);

  // Revoke previous object URL when audioUrl changes or unmounts (never stop active recording!).
  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  // Stop timer and release microphone stream only on component unmount.
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const stopRecording = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const rec = recorderRef.current;
    if (rec && rec.state !== "inactive") {
      rec.stop();
    }
    setRecording(false);
  }, []);

  const startRecording = useCallback(async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError("Voice recording is not supported in this browser. Type your question instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const preferredMime =
        typeof MediaRecorder.isTypeSupported === "function" &&
        MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : typeof MediaRecorder.isTypeSupported === "function" &&
              MediaRecorder.isTypeSupported("audio/webm")
            ? "audio/webm"
            : "";
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      recorderRef.current = recorder;
      startedAtRef.current = Date.now();
      setRecordSeconds(0);

      recorder.onerror = () => {
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        setRecording(false);
        setError("Voice recording encountered an error. Please try again or type your question.");
      };

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const elapsed = Math.max(0.1, (Date.now() - startedAtRef.current) / 1000);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        chunksRef.current = [];
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;

        if (blob.size === 0) {
          setError("No audio captured. Please try again or type your question.");
          return;
        }
        setTranscribing(true);
        void benchmateApi
          .transcribeVoice(sessionId, blob, {
            mode: sttMode,
            languageCode: locale,
            durationSeconds: elapsed,
          })
          .then((res) => {
            setInput(res.transcript);
            setTranscriptMeta(
              `Transcript ready (${res.model} · ${res.mode}${res.language_code ? ` · ${res.language_code}` : ""}) — review and press Ask AI.`
            );
            inputRef.current?.focus();
          })
          .catch((err) => {
            setError(err instanceof Error ? err.message : "Voice transcription failed.");
          })
          .finally(() => {
            setTranscribing(false);
          });
      };

      recorder.start();
      setRecording(true);
      timerRef.current = window.setInterval(() => {
        const sec = (Date.now() - startedAtRef.current) / 1000;
        setRecordSeconds(Math.min(MAX_RECORD_SECONDS, sec));
        if (sec >= MAX_RECORD_SECONDS) {
          stopRecording();
        }
      }, 200);
    } catch {
      setError("Microphone permission denied or unavailable. Type your question instead.");
    }
  }, [locale, sessionId, stopRecording, sttMode]);

  const sendMessage = useCallback(
    async (text: string, langOverride?: SessionLocale) => {
      const message = text.trim();
      if (!message) {
        setError("Type a question or record a short voice clip first.");
        return;
      }
      const targetLocale = langOverride ?? locale;
      if (langOverride) setLocale(langOverride);

      setBusy(true);
      setError(null);
      try {
        const reply = await benchmateApi.submitTurn(sessionId, {
          message,
          language_code: targetLocale,
        });
        setLatestReply(reply);
        setInput("");
        setTranscriptMeta(null);
        // Clear previous speech audio so stale audio never sits under a new reply.
        setAudioUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return null;
        });
        const updatedTurns = await benchmateApi.listTurns(sessionId);
        setTurns(updatedTurns);
        if (reply.pending_test) {
          onPendingTestCreated();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "AI Tutor request failed.");
      } finally {
        setBusy(false);
      }
    },
    [locale, onPendingTestCreated, sessionId]
  );

  const handleSubmitTurn = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      await sendMessage(input);
    },
    [input, sendMessage]
  );

  const handlePlaySpeech = useCallback(
    async (text: string) => {
      setSpeechBusy(true);
      setError(null);
      try {
        const res = await benchmateApi.synthesizeSpeech(sessionId, {
          text: text.slice(0, 2500),
          language_code: locale,
        });
        const binary = atob(res.audio_base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: res.mime_type });
        setAudioUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return URL.createObjectURL(blob);
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? `${err.message} (Text response remains available.)`
            : "Speech synthesis failed. Text response remains available."
        );
      } finally {
        setSpeechBusy(false);
      }
    },
    [locale, sessionId]
  );

  const visibleTurns = turns.filter((t) => t.text.trim().length > 0);
  const starterPrompts = getStarterPrompts(locale);

  return (
    <section
      id="ai-tutor-panel"
      className="panel ai-tutor-panel"
      aria-label="BenchMate AI Tutor Chat"
    >
      {/* Prominent AI header */}
      <div className="ai-header">
        <div className="ai-brand">
          <span className="ai-avatar" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none">
              <path
                d="M12 2.5L14.3 9.2L21 11.5L14.3 13.8L12 20.5L9.7 13.8L3 11.5L9.7 9.2L12 2.5Z"
                fill="currentColor"
              />
            </svg>
          </span>
          <div>
            <div className="ai-title-row">
              <h2>BenchMate AI Tutor</h2>
              <span className="ai-live-pill">AI ASSISTANT</span>
            </div>
            <p className="ai-subtitle">
              Reads your live circuit evidence · 11 Indian languages &amp; English
            </p>
          </div>
        </div>

        <div className="ai-controls">
          <label htmlFor="tutor-locale" className="sr-only">
            Tutor language
          </label>
          <select
            id="tutor-locale"
            name="tutor_locale"
            value={locale}
            onChange={(e) => setLocale(e.target.value as SessionLocale)}
          >
            {SUPPORTED_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.englishName} — {lang.nativeName} ({lang.code})
              </option>
            ))}
          </select>
          <label htmlFor="tutor-stt-mode" className="sr-only">
            Transcription mode
          </label>
          <select
            id="tutor-stt-mode"
            name="stt_mode"
            aria-label="Transcription mode"
            value={sttMode}
            onChange={(e) => setSttMode(e.target.value as "codemix" | "transcribe")}
          >
            <option value="codemix">Code-mix voice</option>
            <option value="transcribe">Transcribe only</option>
          </select>
        </div>
      </div>

      {/* Capability strip */}
      <div className="ai-model-strip">
        <span className="ai-chip">Sarvam 105B Reasoning</span>
        <span className="ai-chip">Saaras v4 Voice Input</span>
        <span className="ai-chip">Bulbul v4 Speech</span>
      </div>

      {error && (
        <div className="stale-warning" role="alert">
          {error}
        </div>
      )}

      {/* Spacious scrollable chat thread */}
      <div className="ai-chat-thread" role="log" aria-live="polite" aria-label="AI conversation">
        {visibleTurns.length === 0 ? (
          <div className="ai-empty-state">
            <div className="ai-empty-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="28" height="28" fill="none">
                <path
                  d="M12 3L14.1 9.1L20.2 11.2L14.1 13.3L12 19.4L9.9 13.3L3.8 11.2L9.9 9.1L12 3Z"
                  fill="currentColor"
                />
              </svg>
            </div>
            <h3>Ask me anything about your circuit</h3>
            <p className="muted small">
              I check your actual shunt current, calibration band, and diagnostic rule — never guesses.
              Pick a starter question below or speak in any of 11 supported languages.
            </p>
            <div className="ai-starter-grid">
              {starterPrompts.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  className="ai-starter-btn"
                  disabled={busy}
                  onClick={() => void sendMessage(chip.text, chip.locale)}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          visibleTurns.map((t) => (
            <div
              key={t.id}
              className={`ai-bubble-row ${t.role === "user" ? "is-user" : "is-assistant"}`}
            >
              <div className={`ai-bubble ${t.role === "user" ? "bubble-user" : "bubble-ai"}`}>
                <div className="ai-bubble-meta">
                  <strong>{t.role === "user" ? "You" : "BenchMate AI"}</strong>
                  <span className="muted">{t.language_code}</span>
                </div>
                <div className="ai-bubble-text">{t.text}</div>
              </div>
            </div>
          ))
        )}

        {busy && (
          <div className="ai-bubble-row is-assistant">
            <div className="ai-bubble bubble-ai bubble-thinking">
              <div className="ai-bubble-meta">
                <strong>BenchMate AI</strong>
              </div>
              <div className="muted small">Reading your live measurements and thinking…</div>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Latest AI metadata & voice playback bar */}
      {latestReply && (
        <div className="ai-reply-bar">
          <div className="ai-reply-bar-top">
            <span
              className={`diag-pill ${latestReply.fallback_used ? "diag-warning" : "diag-info"}`}
            >
              {latestReply.fallback_used ? "DETERMINISTIC FALLBACK" : latestReply.model}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={speechBusy || !latestReply.response_text.trim()}
              onClick={() => void handlePlaySpeech(latestReply.response_text)}
            >
              {speechBusy ? "Generating voice…" : "Listen (Bulbul Voice)"}
            </button>
          </div>
          {latestReply.fallback_used && latestReply.fallback_reason && (
            <p className="muted small">{latestReply.fallback_reason}</p>
          )}
          <div className="ai-takeaway-row small">
            <span>
              <strong>Next Check:</strong> {latestReply.next_step}
            </span>
            <span>
              <strong>Certainty:</strong> <code>{latestReply.certainty}</code>
            </span>
          </div>
          {audioUrl && <audio controls autoPlay src={audioUrl} className="tutor-audio" />}
        </div>
      )}

      {/* Quick chips even after chat started */}
      {visibleTurns.length > 0 && (
        <div className="ai-quick-row">
          {starterPrompts.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className="ai-quick-chip"
              disabled={busy}
              onClick={() => void sendMessage(chip.text, chip.locale)}
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}

      {/* Flagship chat composer */}
      <form className="ai-composer" onSubmit={(e) => void handleSubmitTurn(e)}>
        <label htmlFor="tutor-input" className="sr-only">
          Ask BenchMate AI Tutor
        </label>
        <textarea
          ref={inputRef}
          id="tutor-input"
          rows={3}
          placeholder="Ask BenchMate AI in any of 11 languages… (Enter to send, Shift+Enter for new line)"
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            if (!e.target.value.trim()) setTranscriptMeta(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void sendMessage(input);
            }
          }}
        />
        {transcriptMeta && (
          <p className="muted small" role="status">
            {transcriptMeta}
          </p>
        )}
        <div className="ai-composer-actions">
          {!recording ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={transcribing || busy}
              onClick={() => void startRecording()}
            >
              {transcribing ? "Transcribing…" : "Speak (≤25 s)"}
            </button>
          ) : (
            <button type="button" className="btn btn-secondary btn-recording" onClick={stopRecording}>
              Stop ({recordSeconds.toFixed(1)} s / {MAX_RECORD_SECONDS} s)
            </button>
          )}
          <button
            type="submit"
            className="btn btn-primary btn-ask-ai"
            disabled={busy || transcribing}
          >
            {busy ? "Thinking…" : "Ask AI Tutor"}
          </button>
        </div>
      </form>
    </section>
  );
}
