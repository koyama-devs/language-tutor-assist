"use client";

import { isNearDuplicate, parseRetryAfterMs, sleep } from "@/lib/text";
import type {
    LearningLanguage,
    ReplySuggestion,
    Utterance,
} from "@/lib/types";
import { useCallback, useRef, useState } from "react";

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const MAX_RETRIES = 2;
const WHISPER_MIN_GAP_MS = 600;
const ASSIST_MIN_GAP_MS = 100;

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

  // Non-stream JSON fallback (shouldn't happen)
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
  const [partialText, setPartialText] = useState("");
  const [status, setStatus] = useState<
    "idle" | "listening" | "transcribing" | "assisting" | "waiting"
  >("idle");
  const [error, setError] = useState<string | null>(null);

  const busyRef = useRef(false);
  const pendingBlobRef = useRef<{ blob: Blob; mimeType: string } | null>(null);
  const pendingTextQueueRef = useRef<string[]>([]);
  const lastWhisperAtRef = useRef(0);
  const lastAssistAtRef = useRef(0);
  const lastHeardAtRef = useRef(0);
  const utterancesRef = useRef<Utterance[]>([]);
  utterancesRef.current = utterances;

  /** Commit teacher speech to the transcript feed immediately (Meet-style). */
  const appendTeacherUtterance = useCallback((text: string): boolean => {
    const clean = text.trim();
    if (clean.length < 2) return false;

    const last = utterancesRef.current.at(-1);
    if (last && isNearDuplicate(last.sourceText, clean)) {
      return false;
    }

    const next: Utterance = {
      id: uid(),
      role: "teacher",
      sourceText: clean,
      translatedText: "",
      createdAt: Date.now(),
      partial: false,
    };
    const updated = [...utterancesRef.current, next].slice(-40);
    utterancesRef.current = updated;
    setUtterances(updated);
    setPartialText("");
    return true;
  }, []);

  const runAssist = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (clean.length < 2) return;

      setSuggestions([]);
      setStatus("assisting");

      const recent = utterancesRef.current
        .slice(-4)
        .map((u) => `${u.role}: ${u.sourceText}`);

      let gotAny = false;

      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        const wait = ASSIST_MIN_GAP_MS - (Date.now() - lastAssistAtRef.current);
        if (wait > 0) await sleep(wait);
        lastAssistAtRef.current = Date.now();

        try {
          await streamAssist({
            teacherText: clean,
            learningLanguage,
            recentContext: recent,
            onSuggestion: (s) => {
              gotAny = true;
              setSuggestions((prev) => {
                if (prev.some((p) => p.english === s.english)) return prev;
                return [...prev, s].slice(0, 1);
              });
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

      if (!gotAny) {
        throw new Error("Không tạo được gợi ý. Thử nói lại câu đó.");
      }

      setError(null);
      setStatus("idle");
    },
    [learningLanguage],
  );

  const processQueue = useCallback(async () => {
    if (busyRef.current) return;

    const nextText = pendingTextQueueRef.current.shift();
    if (nextText) {
      busyRef.current = true;
      try {
        await runAssist(nextText);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Processing failed");
        setStatus("idle");
      } finally {
        busyRef.current = false;
        if (pendingTextQueueRef.current.length > 0 || pendingBlobRef.current) {
          void processQueue();
        }
      }
      return;
    }

    const next = pendingBlobRef.current;
    if (!next) return;
    pendingBlobRef.current = null;

    busyRef.current = true;
    setError(null);

    try {
      const wait = WHISPER_MIN_GAP_MS - (Date.now() - lastWhisperAtRef.current);
      if (wait > 0) {
        setStatus("waiting");
        await sleep(wait);
      }

      if (Date.now() - lastHeardAtRef.current < 1200 && utterancesRef.current.length > 0) {
        setStatus("idle");
        return;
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

      if (text) {
        if (appendTeacherUtterance(text)) {
          await runAssist(text);
        } else {
          setStatus("idle");
        }
      } else {
        setStatus("idle");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Processing failed");
      setStatus("idle");
    } finally {
      busyRef.current = false;
      if (pendingTextQueueRef.current.length > 0 || pendingBlobRef.current) {
        void processQueue();
      }
    }
  }, [appendTeacherUtterance, learningLanguage, runAssist]);

  const ingestTeacherText = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (clean.length < 2) return;
      lastHeardAtRef.current = Date.now();
      setPartialText("");
      // Keep every final line in the feed; assist runs from a real queue (no overwrite).
      if (!appendTeacherUtterance(clean)) return;
      pendingTextQueueRef.current.push(clean);
      void processQueue();
    },
    [appendTeacherUtterance, processQueue],
  );

  const setLivePartial = useCallback((text: string) => {
    setPartialText(text);
    if (text) {
      lastHeardAtRef.current = Date.now();
      setStatus((s) =>
        s === "assisting" || s === "waiting" || s === "transcribing" ? s : "listening",
      );
    }
  }, []);

  const enqueueAudio = useCallback(
    (blob: Blob, mimeType: string) => {
      pendingBlobRef.current = { blob, mimeType };
      void processQueue();
    },
    [processQueue],
  );

  const clearSession = useCallback(() => {
    pendingBlobRef.current = null;
    pendingTextQueueRef.current = [];
    setUtterances([]);
    utterancesRef.current = [];
    setSuggestions([]);
    setPartialText("");
    setError(null);
    setStatus("idle");
  }, []);

  const latestTeacher = utterances.filter((u) => u.role === "teacher").at(-1) ?? null;

  return {
    utterances,
    suggestions,
    latestTeacher,
    partialText,
    status,
    error,
    enqueueAudio,
    ingestTeacherText,
    setLivePartial,
    clearSession,
    setError,
  };
}
