"use client";

import { isNearDuplicate, isShortFiller, parseRetryAfterMs, sanitizeCaption, sleep, stitchTranscript } from "@/lib/text";
import type {
    LearningLanguage,
    ReplySuggestion,
    Utterance,
} from "@/lib/types";
import { useCallback, useEffect, useRef, useState } from "react";

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeLastToken(text: string): string {
  const parts = text.trim().split(/\s+/);
  return (parts.at(-1) ?? "").toLowerCase();
}

const MAX_RETRIES = 1;
const WHISPER_MIN_GAP_MS = 400;
const ASSIST_MIN_GAP_MS = 0;
/** After teacher goes quiet, freeze the latest (full-turn) suggestion for reading. */
const TEACHER_TURN_LOCK_MS = 1600;
const MERGE_WINDOW_MS = 4500;

async function streamAssist(params: {
  teacherText: string;
  learningLanguage: LearningLanguage;
  recentContext: string[];
  onSuggestion: (s: ReplySuggestion) => void;
}): Promise<void> {
  const assistRes = await fetch("/api/assist", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      teacherText: params.teacherText,
      learningLanguage: params.learningLanguage,
      recentContext: params.recentContext,
    }),
  });

  if (assistRes.status === 429) {
    const body = (await assistRes.json().catch(() => ({}))) as { error?: string };
    const err = new Error(body.error ?? "Rate limit");
    (err as Error & { status?: number }).status = 429;
    throw err;
  }

  if (!assistRes.ok) {
    const body = (await assistRes.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? "Assist failed");
  }

  const ctype = assistRes.headers.get("content-type") ?? "";
  if (ctype.includes("application/json")) {
    const body = (await assistRes.json()) as { suggestions?: ReplySuggestion[]; error?: string };
    if (body.error) throw new Error(body.error);
    for (const s of body.suggestions ?? []) params.onSuggestion(s);
    return;
  }

  const reader = assistRes.body?.getReader();
  if (!reader) throw new Error("No assist stream");

  const decoder = new TextDecoder();
  let buf = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });

    const parts = buf.split("\n\n");
    buf = parts.pop() ?? "";

    for (const part of parts) {
      const line = part
        .split("\n")
        .map((l) => l.trim())
        .find((l) => l.startsWith("data:"));
      if (!line) continue;
      const json = line.slice(5).trim();
      if (!json) continue;
      try {
        const evt = JSON.parse(json) as {
          type: string;
          suggestion?: ReplySuggestion;
          error?: string;
        };
        if (evt.type === "error") throw new Error(evt.error ?? "Assist failed");
        if (evt.type === "suggestion" && evt.suggestion) {
          params.onSuggestion(evt.suggestion);
        }
      } catch (e) {
        if (e instanceof SyntaxError) continue;
        throw e;
      }
    }
  }
}

export function useConversationAssist(learningLanguage: LearningLanguage) {
  const [utterances, setUtterances] = useState<Utterance[]>([]);
  const [suggestions, setSuggestions] = useState<ReplySuggestion[]>([]);
  const [teacherPartial, setTeacherPartial] = useState("");
  const [studentPartial, setStudentPartial] = useState("");
  /** After teacher pause, keep the latest full-turn suggestion until the student replies. */
  const [suggestionLocked, setSuggestionLocked] = useState(false);
  const [status, setStatus] = useState<
    "idle" | "listening" | "transcribing" | "assisting" | "waiting"
  >("idle");
  const [error, setError] = useState<string | null>(null);

  const whisperBusyRef = useRef(false);
  const assistBusyRef = useRef(false);
  const pendingBlobRef = useRef<{ blob: Blob; mimeType: string } | null>(null);
  /** Latest full-turn text waiting for assist (coalesce while a request is in flight). */
  const pendingAssistTextRef = useRef<string | null>(null);
  const assistGenRef = useRef(0);
  const lastWhisperAtRef = useRef(0);
  const lastAssistAtRef = useRef(0);
  const lastHeardAtRef = useRef(0);
  const lastTeacherVoiceAtRef = useRef(0);
  const suggestionLockedRef = useRef(false);
  /** Sentences in the current teacher turn — assist always uses the joined whole. */
  const teacherTurnPartsRef = useRef<string[]>([]);
  const lockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const utterancesRef = useRef<Utterance[]>([]);
  utterancesRef.current = utterances;

  const setLocked = useCallback((locked: boolean) => {
    suggestionLockedRef.current = locked;
    setSuggestionLocked(locked);
  }, []);

  const clearLockTimer = useCallback(() => {
    if (lockTimerRef.current) {
      clearTimeout(lockTimerRef.current);
      lockTimerRef.current = null;
    }
  }, []);

  const resetTeacherTurn = useCallback(() => {
    clearLockTimer();
    teacherTurnPartsRef.current = [];
    pendingAssistTextRef.current = null;
    assistGenRef.current += 1;
  }, [clearLockTimer]);

  useEffect(() => {
    return () => {
      if (lockTimerRef.current) clearTimeout(lockTimerRef.current);
    };
  }, []);

  const appendUtterance = useCallback((text: string, role: "teacher" | "you"): boolean => {
    const clean = sanitizeCaption(text);
    if (clean.length < 2) return false;

    const lastSameRole = [...utterancesRef.current].reverse().find((u) => u.role === role);
    if (lastSameRole && isShortFiller(clean)) {
      const lastIsFiller = isShortFiller(lastSameRole.sourceText);
      const lastEndsSame = normalizeLastToken(lastSameRole.sourceText) === normalizeLastToken(clean);
      if ((lastIsFiller || lastEndsSame) && Date.now() - lastSameRole.createdAt < 20000) {
        return false;
      }
    }

    const last = utterancesRef.current.at(-1);
    if (last && last.role === role && Date.now() - last.createdAt < MERGE_WINDOW_MS) {
      if (isShortFiller(clean)) return false;
      const merged = stitchTranscript(last.sourceText, clean);
      if (merged !== last.sourceText) {
        const updated = utterancesRef.current.map((u) =>
          u.id === last.id ? { ...u, sourceText: merged, createdAt: Date.now() } : u,
        );
        utterancesRef.current = updated;
        setUtterances(updated);
        if (role === "teacher") setTeacherPartial("");
        else setStudentPartial("");
        return true;
      }
      if (isNearDuplicate(last.sourceText, clean)) return false;
    }

    const next: Utterance = {
      id: uid(),
      role,
      sourceText: clean,
      translatedText: "",
      createdAt: Date.now(),
      partial: false,
    };
    const updated = [...utterancesRef.current, next].slice(-120);
    utterancesRef.current = updated;
    setUtterances(updated);
    if (role === "teacher") setTeacherPartial("");
    else setStudentPartial("");
    return true;
  }, []);

  const appendTeacherUtterance = useCallback(
    (text: string): boolean => appendUtterance(text, "teacher"),
    [appendUtterance],
  );

  const noteTeacherLevel = useCallback((level: number) => {
    if (level > 0.025) lastTeacherVoiceAtRef.current = Date.now();
  }, []);

  const currentTeacherTurnText = useCallback(() => {
    return teacherTurnPartsRef.current.join(" ").replace(/\s+/g, " ").trim();
  }, []);

  const scheduleLockAfterIdle = useCallback(() => {
    if (suggestionLockedRef.current) return;
    clearLockTimer();
    lockTimerRef.current = setTimeout(() => {
      lockTimerRef.current = null;
      if (suggestionLockedRef.current) return;
      if (teacherTurnPartsRef.current.length === 0) return;
      // Freeze whatever suggestion we have after the full turn settles.
      if (assistBusyRef.current || pendingAssistTextRef.current) {
        // Still updating — retry lock soon after the latest full-turn assist lands.
        lockTimerRef.current = setTimeout(() => {
          lockTimerRef.current = null;
          scheduleLockAfterIdle();
        }, 400);
        return;
      }
      setLocked(true);
      setStatus("idle");
    }, TEACHER_TURN_LOCK_MS);
  }, [clearLockTimer, setLocked]);

  const runAssistLoop = useCallback(async () => {
    if (assistBusyRef.current) return;
    if (suggestionLockedRef.current) {
      pendingAssistTextRef.current = null;
      return;
    }

    assistBusyRef.current = true;

    try {
      while (!suggestionLockedRef.current) {
        const text = (pendingAssistTextRef.current ?? "").trim();
        pendingAssistTextRef.current = null;
        if (text.length < 2) break;

        const gen = ++assistGenRef.current;
        setStatus("assisting");

        const recent = utterancesRef.current
          .slice(-6)
          .map((u) => `${u.role}: ${u.sourceText}`);

        let gotAny = false;
        let nextSuggestion: ReplySuggestion | null = null;

        try {
          for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            if (gen !== assistGenRef.current || suggestionLockedRef.current) break;

            const wait = ASSIST_MIN_GAP_MS - (Date.now() - lastAssistAtRef.current);
            if (wait > 0) await sleep(wait);
            lastAssistAtRef.current = Date.now();

            try {
              await streamAssist({
                teacherText: text,
                learningLanguage,
                recentContext: recent,
                onSuggestion: (s) => {
                  gotAny = true;
                  nextSuggestion = s;
                },
              });
              break;
            } catch (e) {
              const statusCode = (e as Error & { status?: number }).status;
              const msg = e instanceof Error ? e.message : "Assist failed";
              if (statusCode === 429 || /429|rate limit/i.test(msg)) {
                const retryMs = parseRetryAfterMs(msg) ?? 2500;
                setError(`Rate limit — chờ ${Math.ceil(retryMs / 1000)}s`);
                setStatus("waiting");
                await sleep(retryMs);
                continue;
              }
              throw e;
            }
          }

          // Only apply if this is still the latest requested generation.
          if (
            gen === assistGenRef.current &&
            !suggestionLockedRef.current &&
            gotAny &&
            nextSuggestion
          ) {
            setSuggestions([nextSuggestion]);
            setError(null);
          } else if (
            gen === assistGenRef.current &&
            !suggestionLockedRef.current &&
            !gotAny
          ) {
            setError("Không tạo được gợi ý. Thử nói lại câu đó.");
          }
        } catch (e) {
          if (gen === assistGenRef.current && !suggestionLockedRef.current) {
            setError(e instanceof Error ? e.message : "Processing failed");
          }
        }

        // If newer teacher text arrived while we were assisting, loop again.
        if (!pendingAssistTextRef.current || suggestionLockedRef.current) {
          setStatus((s) => (s === "waiting" ? s : "idle"));
          break;
        }
      }
    } finally {
      assistBusyRef.current = false;
      if (pendingAssistTextRef.current && !suggestionLockedRef.current) {
        void runAssistLoop();
      } else if (!suggestionLockedRef.current) {
        scheduleLockAfterIdle();
      }
    }
  }, [learningLanguage, scheduleLockAfterIdle]);

  const requestAssistForCurrentTurn = useCallback(() => {
    if (suggestionLockedRef.current) return;
    const fullTurn = currentTeacherTurnText();
    if (fullTurn.length < 2) return;

    // Always assist on the full accumulated turn; coalesce while in flight.
    pendingAssistTextRef.current = fullTurn;
    // Invalidate in-flight result so an older partial turn cannot overwrite a newer one.
    assistGenRef.current += 1;
    clearLockTimer();
    void runAssistLoop();
  }, [clearLockTimer, currentTeacherTurnText, runAssistLoop]);

  const addToTeacherTurn = useCallback(
    (text: string) => {
      const clean = sanitizeCaption(text);
      if (clean.length < 2) return;
      if (isShortFiller(clean)) return;
      const last = teacherTurnPartsRef.current.at(-1);
      if (last) {
        const merged = stitchTranscript(last, clean);
        if (merged === last && isNearDuplicate(last, clean)) return;
        teacherTurnPartsRef.current = [...teacherTurnPartsRef.current.slice(0, -1), merged];
      } else {
        teacherTurnPartsRef.current = [clean];
      }
      requestAssistForCurrentTurn();
    },
    [requestAssistForCurrentTurn],
  );

  const processQueue = useCallback(async () => {
    if (whisperBusyRef.current) return;

    const next = pendingBlobRef.current;
    if (!next) return;
    pendingBlobRef.current = null;

    whisperBusyRef.current = true;
    setError(null);

    try {
      const wait = WHISPER_MIN_GAP_MS - (Date.now() - lastWhisperAtRef.current);
      if (wait > 0) {
        setStatus("waiting");
        await sleep(wait);
      }

      let text = "";
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        setStatus("transcribing");
        lastWhisperAtRef.current = Date.now();

        const ext = next.mimeType.includes("mp4") ? "mp4" : "webm";
        const form = new FormData();
        form.append("audio", next.blob, `chunk.${ext}`);
        form.append("language", learningLanguage);

        const tr = await fetch("/api/transcribe", { method: "POST", body: form });
        const trJson = (await tr.json()) as { text?: string; error?: string };

        if (tr.status === 429) {
          const retryMs = parseRetryAfterMs(trJson.error ?? "") ?? 4000;
          setError(`Whisper rate limit — ${Math.ceil(retryMs / 1000)}s`);
          setStatus("waiting");
          await sleep(retryMs);
          continue;
        }

        if (!tr.ok) throw new Error(trJson.error ?? "Transcription failed");
        text = (trJson.text ?? "").trim();
        break;
      }

      if (text && appendTeacherUtterance(text)) {
        if (!suggestionLockedRef.current) addToTeacherTurn(text);
        setStatus("idle");
      } else {
        setStatus("idle");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Processing failed");
      setStatus("idle");
    } finally {
      whisperBusyRef.current = false;
      if (pendingBlobRef.current) void processQueue();
    }
  }, [addToTeacherTurn, appendTeacherUtterance, learningLanguage]);

  const ingestTeacherText = useCallback(
    (text: string) => {
      const clean = sanitizeCaption(text);
      if (clean.length < 2) return;
      lastHeardAtRef.current = Date.now();
      lastTeacherVoiceAtRef.current = Date.now();
      setTeacherPartial("");
      if (!appendTeacherUtterance(clean)) return;
      if (suggestionLockedRef.current) return;
      addToTeacherTurn(clean);
    },
    [addToTeacherTurn, appendTeacherUtterance],
  );

  const ingestStudentText = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (clean.length < 2) return;

      if (Date.now() - lastTeacherVoiceAtRef.current < 700) {
        setStudentPartial("");
        return;
      }

      const recentTeacher = utterancesRef.current
        .filter((u) => u.role === "teacher")
        .slice(-3);
      if (recentTeacher.some((u) => isNearDuplicate(u.sourceText, clean))) {
        setStudentPartial("");
        return;
      }

      lastHeardAtRef.current = Date.now();
      setStudentPartial("");
      if (!appendUtterance(clean, "you")) return;
      resetTeacherTurn();
      setLocked(false);
      setStatus("idle");
    },
    [appendUtterance, resetTeacherTurn, setLocked],
  );

  const unlockSuggestions = useCallback(() => {
    resetTeacherTurn();
    setLocked(false);
  }, [resetTeacherTurn, setLocked]);

  const setLivePartial = useCallback(
    (text: string, role: "teacher" | "you" = "teacher") => {
      if (role === "you") {
        if (Date.now() - lastTeacherVoiceAtRef.current < 500) {
          setStudentPartial("");
          return;
        }
        setStudentPartial(text);
      } else {
        setTeacherPartial(text);
        if (text) {
          lastTeacherVoiceAtRef.current = Date.now();
          // Teacher still talking → push lock further out (assist already continuous).
          if (!suggestionLockedRef.current) scheduleLockAfterIdle();
        }
      }
      if (text) {
        lastHeardAtRef.current = Date.now();
        setStatus((s) =>
          s === "assisting" || s === "waiting" || s === "transcribing" ? s : "listening",
        );
      }
    },
    [scheduleLockAfterIdle],
  );

  const enqueueAudio = useCallback(
    (blob: Blob, mimeType: string) => {
      pendingBlobRef.current = { blob, mimeType };
      void processQueue();
    },
    [processQueue],
  );

  const clearSession = useCallback(() => {
    pendingBlobRef.current = null;
    resetTeacherTurn();
    setUtterances([]);
    utterancesRef.current = [];
    setSuggestions([]);
    setTeacherPartial("");
    setStudentPartial("");
    setLocked(false);
    setError(null);
    setStatus("idle");
  }, [resetTeacherTurn, setLocked]);

  const latestTeacher = utterances.filter((u) => u.role === "teacher").at(-1) ?? null;

  return {
    utterances,
    suggestions,
    latestTeacher,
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
  };
}
