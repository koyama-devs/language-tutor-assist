"use client";

import { VoiceChatPanel } from "@/components/VoiceChatPanel";
import { useAudioCapture } from "@/hooks/useAudioCapture";
import { useConversationAssist } from "@/hooks/useConversationAssist";
import { useRealtimeTranscription } from "@/hooks/useRealtimeTranscription";
import type { AudioSource, LearningLanguage, ReplySuggestion } from "@/lib/types";
import { useEffect, useMemo, useRef, useState } from "react";

type AppMode = "tutor" | "voice";

const TONE_LABEL: Record<string, string> = {
  natural: "Tự nhiên (đoạn dài)",
  developed: "IELTS đầy đủ",
  formal: "Trang trọng / Band cao hơn",
  polite: "Trang trọng",
  short: "Ngắn",
};

export default function HomePage() {
  const [appMode, setAppMode] = useState<AppMode>("tutor");
  const [learningLanguage, setLearningLanguage] = useState<LearningLanguage>("auto");
  const [audioSource, setAudioSource] = useState<AudioSource>("mic");
  const [running, setRunning] = useState(false);
  const [level, setLevel] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const [preferWhisperFallback, setPreferWhisperFallback] = useState(false);
  /** When set: freeze all suggestions and pause listening/generation. */
  const [frozenSuggestions, setFrozenSuggestions] = useState<ReplySuggestion[] | null>(null);
  const transcriptBodyRef = useRef<HTMLDivElement>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  const {
    utterances,
    suggestions,
    partialText,
    status,
    error,
    enqueueAudio,
    ingestTeacherText,
    setLivePartial,
    clearSession,
    setError,
  } = useConversationAssist(learningLanguage);

  const isFrozen = frozenSuggestions !== null;
  const tutorActive = appMode === "tutor" && running && !isFrozen;
  const voiceActive = appMode === "voice" && running;
  const useRealtime = tutorActive && !preferWhisperFallback;

  const { listening: realtimeListening, mode: realtimeMode } = useRealtimeTranscription({
    enabled: useRealtime,
    source: audioSource,
    learningLanguage,
    onPartial: setLivePartial,
    onFinal: ingestTeacherText,
    onLevel: setLevel,
    onError: (message) => {
      setLocalError(`Realtime lỗi — chuyển Whisper: ${message}`);
      setPreferWhisperFallback(true);
    },
  });

  const { listening: captureListening } = useAudioCapture({
    source: audioSource,
    enabled: tutorActive && (preferWhisperFallback || realtimeMode === "failed"),
    onChunk: enqueueAudio,
    onLevel: setLevel,
    onError: (message) => {
      setLocalError(message);
      setRunning(false);
    },
  });

  const listening = realtimeListening || captureListening;
  const usingRealtime = realtimeMode === "realtime" && !preferWhisperFallback;

  const visibleSuggestions = isFrozen ? frozenSuggestions : suggestions;
  const committedTranscript = useMemo(
    () =>
      utterances
        .map((u) => u.sourceText.trim())
        .filter(Boolean)
        .join(" "),
    [utterances],
  );
  const livePartial = partialText.trim();
  const hasTranscript = Boolean(committedTranscript || livePartial);
  const combinedError = localError || error;
  const levelPct = Math.min(100, Math.round(level * 600));

  useEffect(() => {
    const end = transcriptEndRef.current;
    const body = transcriptBodyRef.current;
    if (!end || !body) return;
    end.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [committedTranscript, livePartial]);

  const switchMode = (mode: AppMode) => {
    if (running) setRunning(false);
    setFrozenSuggestions(null);
    setLocalError(null);
    setError(null);
    setAppMode(mode);
  };

  const holdSuggestions = () => {
    if (suggestions.length === 0) return;
    setFrozenSuggestions(suggestions.map((s) => ({ ...s })));
  };

  const releaseSuggestions = () => {
    setFrozenSuggestions(null);
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>Language Tutor Assist</h1>
          <p>
            {appMode === "tutor"
              ? "Học với thầy: nghe → gợi ý → Giữ để đọc (tạm dừng nghe)"
              : "Voice chat: nói chuyện qua lại với AI như ChatGPT Voice"}
          </p>
        </div>

        <div className="controls">
          <div className="mode-switch" role="tablist" aria-label="Chế độ">
            <button
              type="button"
              className="mode-btn"
              data-active={appMode === "tutor" ? "true" : "false"}
              disabled={running}
              onClick={() => switchMode("tutor")}
            >
              Học với thầy
            </button>
            <button
              type="button"
              className="mode-btn"
              data-active={appMode === "voice" ? "true" : "false"}
              disabled={running}
              onClick={() => switchMode("voice")}
            >
              Voice chat AI
            </button>
          </div>

          <div className="field">
            <label htmlFor="lang">Ngôn ngữ</label>
            <select
              id="lang"
              value={learningLanguage}
              disabled={running}
              onChange={(e) => setLearningLanguage(e.target.value as LearningLanguage)}
            >
              <option value="auto">Tự động detect</option>
              <option value="en">English (ưu tiên)</option>
              <option value="ja">日本語 (ưu tiên)</option>
            </select>
          </div>

          {appMode === "tutor" ? (
            <div className="field">
              <label htmlFor="source">Nguồn âm thanh</label>
              <select
                id="source"
                value={audioSource}
                disabled={running || isFrozen}
                onChange={(e) => setAudioSource(e.target.value as AudioSource)}
              >
                <option value="mic">Microphone</option>
                <option value="system">Tab / System audio</option>
              </select>
            </div>
          ) : null}

          <button
            type="button"
            className="btn btn-primary"
            data-active={running ? "true" : "false"}
            onClick={() => {
              setLocalError(null);
              setError(null);
              if (!running) {
                setPreferWhisperFallback(false);
                setFrozenSuggestions(null);
              }
              setRunning((v) => !v);
            }}
          >
            {running
              ? appMode === "voice"
                ? "Dừng nói chuyện"
                : "Dừng nghe"
              : appMode === "voice"
                ? "Bắt đầu nói chuyện"
                : "Bắt đầu nghe"}
          </button>

          {appMode === "tutor" ? (
            <button
              type="button"
              className="btn"
              disabled={running && !isFrozen}
              onClick={() => {
                clearSession();
                setFrozenSuggestions(null);
                setLocalError(null);
                setPreferWhisperFallback(false);
              }}
            >
              Xóa phiên
            </button>
          ) : null}
        </div>
      </header>

      {combinedError && <div className="error-banner">{combinedError}</div>}

      {appMode === "voice" ? (
        <VoiceChatPanel
          learningLanguage={learningLanguage}
          running={voiceActive}
          onError={(message) => {
            setLocalError(message);
            setRunning(false);
          }}
        />
      ) : (
        <>
          <div className="status-row">
            <span className="pill">
              <span className="dot" data-off={!(tutorActive && listening)} />
              {isFrozen
                ? "Đang giữ gợi ý — tạm dừng nghe"
                : running && listening
                  ? usingRealtime
                    ? "Realtime…"
                    : "Whisper fallback…"
                  : "Chưa nghe"}
            </span>
            <span>
              Trạng thái:{" "}
              {isFrozen
                ? "đang đọc gợi ý (đã tạm dừng)"
                : status === "listening"
                  ? "đang nghe"
                  : status === "transcribing"
                    ? "đang nhận dạng…"
                    : status === "assisting"
                      ? "đang tạo gợi ý…"
                      : status === "waiting"
                        ? "chờ rate limit…"
                        : "sẵn sàng"}
            </span>
            {!isFrozen ? (
              <div className="level" aria-hidden title="Mức âm thanh">
                <span style={{ width: `${levelPct}%` }} />
              </div>
            ) : null}
          </div>

          <section className="grid">
            <article className="column">
              <div className="column-header">
                <h2>Thầy nói</h2>
                <p>
                  {isFrozen
                    ? "Tạm dừng cập nhật khi đang giữ gợi ý"
                    : usingRealtime
                      ? "Live (gpt-live-transcribe)"
                      : "Whisper chunks"}
                </p>
              </div>
              <div className="column-body transcript-feed" ref={transcriptBodyRef}>
                {!hasTranscript ? (
                  <p className="empty">
                    Bấm &quot;Bắt đầu nghe&quot;. Với Realtime, chữ hiện ngay khi có tiếng nói.
                  </p>
                ) : (
                  <>
                    <p className="transcript-continuous">
                      {committedTranscript ? (
                        <span className="transcript-committed">{committedTranscript}</span>
                      ) : null}
                      {livePartial ? (
                        <>
                          {committedTranscript ? " " : null}
                          <span className="transcript-live">{livePartial}</span>
                        </>
                      ) : null}
                    </p>
                    <div ref={transcriptEndRef} className="transcript-end" aria-hidden />
                  </>
                )}
              </div>
            </article>

            <article className="column">
              <div className="column-header">
                <div className="column-header-row">
                  <div>
                    <h2>Gợi ý trả lời</h2>
                    <p>
                      {isFrozen
                        ? "Đang giữ toàn bộ — đọc xong thì Bỏ giữ để nghe tiếp"
                        : "Bấm Giữ để khóa cả bộ gợi ý và tạm dừng nghe"}
                    </p>
                  </div>
                  {isFrozen ? (
                    <button type="button" className="btn-tiny btn-keep" onClick={releaseSuggestions}>
                      Bỏ giữ
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-tiny btn-keep"
                      disabled={suggestions.length === 0}
                      onClick={holdSuggestions}
                    >
                      Giữ
                    </button>
                  )}
                </div>
              </div>
              <div className={`column-body${isFrozen ? " is-frozen" : ""}`}>
                {!visibleSuggestions || visibleSuggestions.length === 0 ? (
                  <p className="empty">
                    {status === "assisting" || status === "transcribing"
                      ? "Đang xử lý…"
                      : "Sau mỗi câu của thầy, gợi ý sẽ hiện ở đây."}
                  </p>
                ) : (
                  visibleSuggestions.map((s) => (
                    <div
                      key={s.id}
                      className={`suggestion-card${isFrozen ? " is-pinned" : ""}`}
                    >
                      <div className="suggestion-card-top">
                        <span className="tone">
                          {isFrozen ? "Đang giữ · " : ""}
                          {TONE_LABEL[s.tone] ?? s.tone}
                        </span>
                      </div>
                      <div className="en">{s.english}</div>
                      {s.vietnamese ? <div className="vi">{s.vietnamese}</div> : null}
                    </div>
                  ))
                )}
                <p className="hint">
                  {isFrozen
                    ? "Đang tạm dừng nghe thầy và không tạo gợi ý mới."
                    : "Giữ = khóa cả 3 gợi ý + dừng nghe. Bỏ giữ = nghe tiếp và tạo gợi ý mới."}
                </p>
              </div>
            </article>
          </section>
        </>
      )}
    </main>
  );
}
