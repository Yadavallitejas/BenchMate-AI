import { useCallback, useEffect, useRef, useState } from "react";
import { benchmateApi } from "../api/client";
import type { ChatTurnRecord, SessionLocale, TutorTurnResponse } from "../api/types";

const MAX_RECORD_SECONDS = 25;

interface TutorPanelProps {
  sessionId: string;
  defaultLocale: SessionLocale;
  onPendingTestCreated: () => void;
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

  useEffect(() => {
    setLocale(defaultLocale);
  }, [defaultLocale]);

  useEffect(() => {
    let active = true;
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
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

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
      setError("Voice recording is not supported in this browser. Use text input instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      startedAtRef.current = Date.now();
      setRecordSeconds(0);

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
          setError("No audio captured. Please try again or use text input.");
          return;
        }
        setTranscribing(true);
        void benchmateApi
          .transcribeVoice(sessionId, blob, {
            mode: sttMode,
            languageCode: locale === "te-IN" ? "te-IN" : "en-IN",
            durationSeconds: elapsed,
          })
          .then((res) => {
            setInput(res.transcript);
            setTranscriptMeta(
              `Transcript ready (${res.model} · ${res.mode}${res.language_code ? ` · ${res.language_code}` : ""}) — review before sending.`
            );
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
      setError("Microphone permission denied or unavailable. Use text input instead.");
    }
  }, [locale, sessionId, stopRecording, sttMode]);

  const handleSubmitTurn = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      const message = input.trim();
      if (!message) {
        setError("Type a question or record a short voice clip first.");
        return;
      }
      setBusy(true);
      setError(null);
      try {
        const reply = await benchmateApi.submitTurn(sessionId, {
          message,
          language_code: locale,
        });
        setLatestReply(reply);
        setInput("");
        setTranscriptMeta(null);
        const updatedTurns = await benchmateApi.listTurns(sessionId);
        setTurns(updatedTurns);
        if (reply.pending_test) {
          onPendingTestCreated();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Tutor request failed.");
      } finally {
        setBusy(false);
      }
    },
    [input, locale, onPendingTestCreated, sessionId]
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
        if (audioUrl) URL.revokeObjectURL(audioUrl);
        const nextUrl = URL.createObjectURL(blob);
        setAudioUrl(nextUrl);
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
    [audioUrl, locale, sessionId]
  );

  return (
    <section className="panel">
      <div className="panel-header">
        <h2>BenchMate Tutor (Sarvam)</h2>
        <div className="button-row">
          <label htmlFor="tutor-locale" className="sr-only">
            Tutor language
          </label>
          <select
            id="tutor-locale"
            value={locale}
            onChange={(e) => setLocale(e.target.value as SessionLocale)}
          >
            <option value="en-IN">en-IN</option>
            <option value="te-IN">te-IN</option>
          </select>
          <select
            aria-label="Transcription mode"
            value={sttMode}
            onChange={(e) => setSttMode(e.target.value as "codemix" | "transcribe")}
          >
            <option value="codemix">codemix</option>
            <option value="transcribe">transcribe</option>
          </select>
        </div>
      </div>

      {error && (
        <div className="stale-warning" role="alert">
          {error}
        </div>
      )}

      <form className="stack-sm" onSubmit={(e) => void handleSubmitTurn(e)}>
        <label htmlFor="tutor-input" className="muted small">
          Ask in Telugu or English (text works without STT credits; voice clips stop at 25 s and
          are not saved):
        </label>
        <textarea
          id="tutor-input"
          rows={3}
          placeholder="Why is my LED not glowing?"
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            if (!e.target.value.trim()) setTranscriptMeta(null);
          }}
        />
        {transcriptMeta && (
          <p className="muted small" role="status">
            {transcriptMeta}
          </p>
        )}
        <div className="button-row">
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || transcribing}>
            {busy ? "Thinking…" : "Ask Tutor"}
          </button>
          {!recording ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={transcribing || busy}
              onClick={() => void startRecording()}
            >
              {transcribing ? "Transcribing…" : "Record Voice (≤25 s)"}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={stopRecording}
            >
              Stop ({recordSeconds.toFixed(1)} s / {MAX_RECORD_SECONDS} s)
            </button>
          )}
        </div>
      </form>

      {latestReply && (
        <div className="tutor-reply mt-sm">
          <div className="panel-header">
            <span className={`diag-pill ${latestReply.fallback_used ? "diag-warning" : "diag-info"}`}>
              {latestReply.fallback_used ? "DETERMINISTIC FALLBACK" : latestReply.model}
            </span>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={speechBusy || !latestReply.response_text.trim()}
              onClick={() => void handlePlaySpeech(latestReply.response_text)}
            >
              {speechBusy ? "Generating audio…" : "Speak Response (Bulbul)"}
            </button>
          </div>
          {latestReply.fallback_used && latestReply.fallback_reason && (
            <p className="muted small">{latestReply.fallback_reason}</p>
          )}
          <p>{latestReply.response_text}</p>
          <p className="muted small">
            <strong>Next Check:</strong> {latestReply.next_step} · <strong>Certainty:</strong>{" "}
            <code>{latestReply.certainty}</code>
          </p>
          <p className="muted small">
            <strong>Learning Point:</strong> {latestReply.learning_point}
          </p>
          {audioUrl && <audio controls autoPlay src={audioUrl} className="tutor-audio" />}
        </div>
      )}

      {turns.length > 0 && (
        <div className="mt-sm">
          <span className="meta-label">Session Transcript ({turns.length})</span>
          <ul className="ack-list mt-sm">
            {turns
              .slice(-6)
              .filter((t) => t.text.trim().length > 0)
              .map((t) => (
                <li key={t.id}>
                  <strong>{t.role === "user" ? "You" : "BenchMate"}:</strong> {t.text}
                </li>
              ))}
          </ul>
        </div>
      )}
    </section>
  );
}
