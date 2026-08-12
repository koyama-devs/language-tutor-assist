"use client";

import { useEffect, useRef } from "react";
import { useVoiceChat } from "@/hooks/useVoiceChat";
import type { LearningLanguage } from "@/lib/types";

type Props = {
  learningLanguage: LearningLanguage;
  running: boolean;
  onError: (message: string) => void;
};

export function VoiceChatPanel({ learningLanguage, running, onError }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const { listening, speaking, level, messages, status, clearMessages } = useVoiceChat({
    enabled: running,
    learningLanguage,
    onError,
  });

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const levelPct = Math.min(100, Math.round(level * 600));

  return (
    <section className="voice-chat">
      <div className="voice-chat-status">
        <span className="pill">
          <span className="dot" data-off={!(running && listening)} />
          {status === "connecting"
            ? "Đang kết nối…"
            : running && listening
              ? speaking
                ? "AI đang nói…"
                : "Đang nghe bạn…"
              : "Chưa bắt đầu"}
        </span>
        <div className="level" aria-hidden>
          <span style={{ width: `${levelPct}%` }} />
        </div>
        <button
          type="button"
          className="btn-tiny"
          disabled={running}
          onClick={() => clearMessages()}
        >
          Xóa hội thoại
        </button>
      </div>

      <div className="voice-chat-thread" ref={listRef}>
        {messages.length === 0 ? (
          <p className="empty">
            Bấm &quot;Bắt đầu nói chuyện&quot;. AI sẽ chào bạn bằng giọng nói — bạn nói lại bằng
            mic, trò chuyện qua lại như ChatGPT Voice.
          </p>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`voice-bubble ${m.role === "user" ? "is-user" : "is-ai"}${m.partial ? " is-partial" : ""}`}
            >
              <div className="voice-bubble-role">
                {m.role === "user" ? "Bạn" : "AI"}
                {m.partial ? "…" : ""}
              </div>
              <div className="voice-bubble-text">{m.text}</div>
            </div>
          ))
        )}
      </div>

      <p className="hint">
        Nói tự nhiên, nghỉ ~0.6s để AI trả lời. Có thể cắt ngang AI bằng cách nói tiếp (barge-in).
      </p>
    </section>
  );
}
