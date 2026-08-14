"use client";

import { AuthBar } from "@/components/AuthBar";
import { VoiceChatPanel } from "@/components/VoiceChatPanel";
import { VoiceEnrollPanel } from "@/components/VoiceEnrollPanel";
import { useAudioCapture } from "@/hooks/useAudioCapture";
import { useConversationAssist } from "@/hooks/useConversationAssist";
import { useFirebaseAuth } from "@/hooks/useFirebaseAuth";
import { useRealtimeTranscription } from "@/hooks/useRealtimeTranscription";
import type { AudioSource, LearningLanguage, Utterance } from "@/lib/types";
import {
    clearVoiceprint,
    isEnrolledStudentVoice,
    isVoiceprintReady,
    loadVoiceprint,
    saveVoiceprint,
    type VoiceprintProfile,
} from "@/lib/voiceprint";
import {
    deleteVoiceprintCloud,
    fetchVoiceprintCloud,
    saveVoiceprintCloud,
} from "@/lib/voiceprintCloud";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type AppMode = "tutor" | "voice";

type TranscriptTurn = {
  role: "teacher" | "you" | "hearing";
  text: string;
  live?: boolean;
};

const TONE_LABEL: Record<string, string> = {
  natural: "Gợi ý trả lời",
  developed: "Gợi ý trả lời",
  formal: "Gợi ý trả lời",
  polite: "Gợi ý trả lời",
  short: "Gợi ý trả lời",
};

function appendLive(
  turns: TranscriptTurn[],
  role: TranscriptTurn["role"],
  live: string,
): void {
  if (!live) return;
  const last = turns.at(-1);
  if (last && last.role === role) {
    last.text = last.text ? `${last.text} ${live}` : live;
    last.live = true;
    return;
  }
  turns.push({ role, text: live, live: true });
}

function buildTurns(
  utterances: Utterance[],
  teacherPartial: string,
  studentPartial: string,
  hearingPartial: string,
): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const u of utterances) {
    const text = u.sourceText.trim();
    if (!text) continue;
    const last = turns.at(-1);
    if (last && last.role === u.role && !last.live) {
      last.text = `${last.text} ${text}`;
    } else {
      turns.push({ role: u.role, text });
    }
  }

  appendLive(turns, "teacher", teacherPartial.trim());
  appendLive(turns, "you", studentPartial.trim());
  appendLive(turns, "hearing", hearingPartial.trim());
  return turns;
}

export default function HomePage() {
  const [appMode, setAppMode] = useState<AppMode>("tutor");
  const [learningLanguage, setLearningLanguage] = useState<LearningLanguage>("auto");
  const [audioSource, setAudioSource] = useState<AudioSource>("mic");
  const [running, setRunning] = useState(false);
  const [level, setLevel] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const [preferWhisperFallback, setPreferWhisperFallback] = useState(false);
  const [voiceprint, setVoiceprint] = useState<VoiceprintProfile | null>(null);
  const [hearingPartial, setHearingPartial] = useState("");
  const [lastVoiceScore, setLastVoiceScore] = useState<number | null>(null);
  const [voiceSyncing, setVoiceSyncing] = useState(false);
  const transcriptBodyRef = useRef<HTMLDivElement>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  const {
    configured: firebaseConfigured,
    ready: authReady,
    user,
    error: authError,
    signInGoogle,
    signOutUser,
  } = useFirebaseAuth();

  useEffect(() => {
    let cancelled = false;

    async function hydrateVoiceprint() {
      // Local cache first for snappy UI.
      const local = loadVoiceprint();
      if (!cancelled && local) setVoiceprint(local);

      if (!user) return;

      setVoiceSyncing(true);
      try {
        const cloud = await fetchVoiceprintCloud(user.uid);
        if (cancelled) return;
        if (cloud && isVoiceprintReady(cloud)) {
          saveVoiceprint(cloud);
          setVoiceprint(cloud);
        } else if (local && isVoiceprintReady(local)) {
          // Upload existing local train to this account once.
          await saveVoiceprintCloud(user.uid, local);
        }
      } catch (e) {
        if (!cancelled) {
          setLocalError(
            e instanceof Error ? e.message : "Không tải được voiceprint từ Firebase",
          );
        }
      } finally {
        if (!cancelled) setVoiceSyncing(false);
      }
    }

    void hydrateVoiceprint();
    return () => {
      cancelled = true;
    };
  }, [user]);

  const persistVoiceprint = useCallback(
    async (profile: VoiceprintProfile) => {
      saveVoiceprint(profile);
      setVoiceprint(profile);
      if (user) {
        try {
          await saveVoiceprintCloud(user.uid, profile);
        } catch (e) {
          setLocalError(
            e instanceof Error
              ? `Đã lưu máy, nhưng chưa lên Firebase: ${e.message}`
              : "Đã lưu máy, nhưng chưa lên Firebase",
          );
        }
      }
    },
    [user],
  );

  const removeVoiceprint = useCallback(async () => {
    clearVoiceprint();
    setVoiceprint(null);
    setRunning(false);
    if (user) {
      try {
        await deleteVoiceprintCloud(user.uid);
      } catch (e) {
        setLocalError(
          e instanceof Error ? e.message : "Không xóa được voiceprint trên Firebase",
        );
      }
    }
  }, [user]);

  const {
    utterances,
    suggestions,
    teacherPartial,
    studentPartial,
    suggestionLocked,
    status,
    error,
    enqueueAudio,
    ingestTeacherText,
    ingestStudentText,
    unlockSuggestions,
    setLivePartial,
    noteTeacherLevel,
    clearSession,
    setError,
  } = useConversationAssist(learningLanguage);

  const hasVoiceprint = isVoiceprintReady(voiceprint);
  const tutorActive = appMode === "tutor" && running && hasVoiceprint;
  const voiceActive = appMode === "voice" && running;
  const useRealtime = tutorActive && !preferWhisperFallback;
  const sharedMic = audioSource === "mic";
  const systemTeacher = audioSource === "system";

  const classifyMicUtterance = useCallback(
    async (text: string, audio16k: Float32Array | undefined, mode: "shared" | "student-only") => {
      setHearingPartial("");
      if (!audio16k || !voiceprint) {
        if (mode === "shared") ingestTeacherText(text);
        return;
      }

      const { matched, score } = await isEnrolledStudentVoice(audio16k, voiceprint);
      setLastVoiceScore(score);

      if (matched) {
        ingestStudentText(text);
        return;
      }

      if (mode === "student-only") {
        // Unmatched mic while tab is teacher → treat as echo, drop.
        setLivePartial("", "you");
        return;
      }

      ingestTeacherText(text);
    },
    [ingestStudentText, ingestTeacherText, setLivePartial, voiceprint],
  );

  // Shared mic OR system tab as teacher stream.
  const { listening: primaryListening, mode: realtimeMode } = useRealtimeTranscription({
    enabled: useRealtime,
    source: audioSource,
    learningLanguage,
    captureUtteranceAudio: sharedMic,
    onPartial: (text) => {
      if (sharedMic) {
        setHearingPartial(text);
        setLivePartial("", "teacher");
        setLivePartial("", "you");
        return;
      }
      setLivePartial(text, "teacher");
    },
    onFinal: (text, audio) => {
      if (sharedMic) {
        void classifyMicUtterance(text, audio, "shared");
        return;
      }
      // System/tab audio is always the teacher.
      ingestTeacherText(text);
    },
    onLevel: (value) => {
      if (systemTeacher) noteTeacherLevel(value);
      setLevel(value);
    },
    onError: (message) => {
      if (/maximum duration|60 minutes|session expired/i.test(message)) return;
      setLocalError(`Realtime lỗi — chuyển Whisper: ${message}`);
      setPreferWhisperFallback(true);
    },
  });

  // Extra mic for student voice-ID when teacher comes from tab/system.
  const { listening: studentMicListening } = useRealtimeTranscription({
    enabled: useRealtime && systemTeacher,
    source: "mic",
    learningLanguage,
    captureUtteranceAudio: true,
    onPartial: (text) => setLivePartial(text, "you"),
    onFinal: (text, audio) => {
      void classifyMicUtterance(text, audio, "student-only");
    },
    onLevel: setLevel,
    onError: (message) => {
      setLocalError(`Mic (nhận diện giọng bạn) lỗi: ${message}`);
    },
  });

  const { listening: captureListening } = useAudioCapture({
    source: audioSource,
    enabled: tutorActive && (preferWhisperFallback || realtimeMode === "failed"),
    onChunk: enqueueAudio,
    onLevel: (value) => {
      if (systemTeacher) noteTeacherLevel(value);
      setLevel(value);
    },
    onError: (message) => {
      setLocalError(message);
      setRunning(false);
    },
  });

  const listening = primaryListening || captureListening || studentMicListening;
  const usingRealtime = realtimeMode === "realtime" && !preferWhisperFallback;

  const visibleSuggestions = suggestions;
  const turns = useMemo(
    () => buildTurns(utterances, teacherPartial, studentPartial, hearingPartial),
    [utterances, teacherPartial, studentPartial, hearingPartial],
  );
  const hasTranscript = turns.length > 0;
  const combinedError = localError || error;
  const levelPct = Math.min(100, Math.round(level * 600));

  useEffect(() => {
    const end = transcriptEndRef.current;
    if (!end) return;
    end.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [turns]);

  const switchMode = (mode: AppMode) => {
    if (running) setRunning(false);
    setLocalError(null);
    setError(null);
    setAppMode(mode);
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <h1>Language Tutor Assist</h1>
          <p>
            {appMode === "tutor"
              ? "Nhận diện giọng: giọng đã train = Bạn · giọng khác = Thầy"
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
              <option value="en">English (khóa EN)</option>
              <option value="ja">日本語 (khóa JA)</option>
            </select>
            <p className="field-hint">
              Chọn đúng ngôn ngữ buổi học (EN/JA) để transcript chuẩn hơn — tránh để Auto.
            </p>
          </div>

          {appMode === "tutor" ? (
            <div className="field">
              <label htmlFor="source">Nguồn nghe</label>
              <select
                id="source"
                value={audioSource}
                disabled={running}
                onChange={(e) => setAudioSource(e.target.value as AudioSource)}
              >
                <option value="mic">Mic chung (nhận diện giọng)</option>
                <option value="system">Tab/System thầy + mic bạn</option>
              </select>
            </div>
          ) : null}

          <button
            type="button"
            className="btn btn-primary"
            data-active={running ? "true" : "false"}
            disabled={appMode === "tutor" && !hasVoiceprint && !running}
            onClick={() => {
              setLocalError(null);
              setError(null);
              if (!running) {
                if (appMode === "tutor" && !hasVoiceprint) {
                  setLocalError("Hãy train giọng của bạn trước khi bắt đầu nghe.");
                  return;
                }
                setPreferWhisperFallback(false);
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
              disabled={running}
              onClick={() => {
                clearSession();
                setHearingPartial("");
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

      {appMode === "tutor" ? (
        <AuthBar
          configured={firebaseConfigured}
          ready={authReady}
          user={user}
          error={authError}
          onSignIn={() => void signInGoogle()}
          onSignOut={() => void signOutUser()}
        />
      ) : null}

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
          {appMode === "tutor" && firebaseConfigured && authReady && !user ? (
            <p className="empty auth-hint">
              Hãy đăng nhập Google trước để train giọng — lần sau máy khác cũng dùng được.
            </p>
          ) : null}

          {!running && !hasVoiceprint && (!firebaseConfigured || Boolean(user)) ? (
            <VoiceEnrollPanel
              profile={voiceprint}
              onEnrolled={(p) => {
                void persistVoiceprint(p);
                setLocalError(null);
              }}
              onCleared={() => {
                void removeVoiceprint();
              }}
            />
          ) : null}

          {!running && hasVoiceprint ? (
            <div className="voiceprint-saved">
              <span>
                {user
                  ? "Đã nhớ giọng theo tài khoản Firebase — đăng nhập máy khác cũng dùng được."
                  : "Đã nhớ giọng trên máy này. Đăng nhập Google để đồng bộ lên cloud."}
                {voiceSyncing ? " (đang đồng bộ…)" : ""}
              </span>
              <button type="button" className="btn-tiny" onClick={() => void removeVoiceprint()}>
                Xóa giọng đã lưu
              </button>
            </div>
          ) : null}

          <div className="status-row">
            <span className="pill">
              <span className="dot" data-off={!listening} />
              {!hasVoiceprint
                ? "Chưa train giọng"
                : running && listening
                  ? usingRealtime
                    ? "Đang nghe + nhận diện giọng…"
                    : "Whisper fallback…"
                  : "Chưa nghe"}
            </span>
            <span>
              Trạng thái:{" "}
              {suggestionLocked
                ? "đang giữ gợi ý — chờ bạn trả lời"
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
            {lastVoiceScore != null ? (
              <span className="voice-score">
                Giọng khớp: {(lastVoiceScore * 100).toFixed(0)}%
              </span>
            ) : null}
            <div className="level" aria-hidden title="Mức âm thanh">
              <span style={{ width: `${levelPct}%` }} />
            </div>
          </div>

          <section className="grid">
            <article className="column">
              <div className="column-header">
                <h2>Hội thoại</h2>
                <p>
                  {audioSource === "mic"
                    ? "Mic chung: giọng bạn → Bạn · giọng khác → Thầy"
                    : "Tab = Thầy · Mic khớp voiceprint = Bạn"}
                </p>
              </div>
              <div className="column-body transcript-feed" ref={transcriptBodyRef}>
                {!hasTranscript ? (
                  <p className="empty">
                    Train giọng xong rồi bấm &quot;Bắt đầu nghe&quot;. App sẽ tự gắn nhãn Thầy/Bạn
                    theo giọng nói.
                  </p>
                ) : (
                  <>
                    <div className="transcript-turns">
                      {turns.map((turn, index) => (
                        <div
                          key={`${turn.role}-${index}`}
                          className={`transcript-turn is-${turn.role}${turn.live ? " is-live" : ""}`}
                        >
                          <div className="transcript-speaker">
                            {turn.role === "teacher"
                              ? "Thầy"
                              : turn.role === "you"
                                ? "Bạn"
                                : "Đang nói…"}
                          </div>
                          <p className="transcript-continuous">
                            <span
                              className={
                                turn.live ? "transcript-live" : "transcript-committed"
                              }
                            >
                              {turn.text}
                            </span>
                          </p>
                        </div>
                      ))}
                    </div>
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
                      {suggestionLocked
                        ? "Đang giữ — đọc và trả lời xong mới đổi gợi ý"
                        : "Caption kiểu Meet; gợi ý ngắn, cập nhật theo cả lượt thầy"}
                    </p>
                  </div>
                  {suggestionLocked ? (
                    <button
                      type="button"
                      className="btn-tiny btn-keep"
                      onClick={unlockSuggestions}
                      title="Nếu app không nhận ra bạn đã nói"
                    >
                      Đã trả lời
                    </button>
                  ) : null}
                </div>
              </div>
              <div className={`column-body${suggestionLocked ? " is-frozen" : ""}`}>
                {!visibleSuggestions || visibleSuggestions.length === 0 ? (
                  <p className="empty">
                    {status === "assisting" || status === "transcribing"
                      ? "Đang xử lý…"
                      : "Gợi ý sẽ hiện ngay và cập nhật theo cả đoạn thầy đang nói."}
                  </p>
                ) : (
                  visibleSuggestions.map((s) => (
                    <div
                      key={s.id}
                      className={`suggestion-card${suggestionLocked ? " is-pinned" : ""}`}
                    >
                      <div className="suggestion-card-top">
                        <span className="tone">
                          {suggestionLocked ? "Đang giữ · " : ""}
                          {TONE_LABEL[s.tone] ?? s.tone}
                        </span>
                      </div>
                      <div className="en">{s.english}</div>
                      {s.vietnamese ? <div className="vi">{s.vietnamese}</div> : null}
                    </div>
                  ))
                )}
                <p className="hint">
                  {suggestionLocked
                    ? "Thầy nói thêm vẫn ghi transcript, nhưng gợi ý giữ nguyên đến khi bạn trả lời (hoặc bấm Đã trả lời)."
                    : "Mỗi câu thầy nói thêm → gợi ý refresh theo toàn bộ lượt. Khóa khi thầy ngừng; mở lại khi bạn trả lời."}
                </p>
              </div>
            </article>
          </section>
        </>
      )}
    </main>
  );
}
