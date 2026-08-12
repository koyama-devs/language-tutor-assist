"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LearningLanguage } from "@/lib/types";

type SpeechRecognitionLike = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};

type SpeechRecognitionEventLike = {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
};

type SpeechWindow = Window & {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
};

function getSpeechCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as SpeechWindow;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

const LANG_MAP: Record<LearningLanguage, string> = {
  auto: "en-US",
  en: "en-US",
  ja: "ja-JP",
};

type Options = {
  enabled: boolean;
  learningLanguage: LearningLanguage;
  onPartial: (text: string) => void;
  onFinal: (text: string) => void;
  onError?: (message: string) => void;
};

/**
 * Browser-native speech recognition — near-instant captions for microphone mode.
 * Chrome/Edge only; does not capture system/tab audio.
 */
export function useLiveSpeech({
  enabled,
  learningLanguage,
  onPartial,
  onFinal,
  onError,
}: Options) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const recogRef = useRef<SpeechRecognitionLike | null>(null);
  const shouldRunRef = useRef(false);
  const onPartialRef = useRef(onPartial);
  const onFinalRef = useRef(onFinal);
  const onErrorRef = useRef(onError);
  onPartialRef.current = onPartial;
  onFinalRef.current = onFinal;
  onErrorRef.current = onError;

  useEffect(() => {
    setSupported(Boolean(getSpeechCtor()));
  }, []);

  const stop = useCallback(() => {
    shouldRunRef.current = false;
    const recog = recogRef.current;
    recogRef.current = null;
    if (recog) {
      recog.onresult = null;
      recog.onerror = null;
      recog.onend = null;
      try {
        recog.abort();
      } catch {
        /* ignore */
      }
    }
    setListening(false);
  }, []);

  const start = useCallback(() => {
    stop();
    const Ctor = getSpeechCtor();
    if (!Ctor) {
      onErrorRef.current?.(
        "Trình duyệt không hỗ trợ nhận diện giọng nói nhanh. Dùng Chrome/Edge, hoặc chọn Tab/System audio.",
      );
      return;
    }

    shouldRunRef.current = true;
    const recog = new Ctor();
    recog.continuous = true;
    recog.interimResults = true;
    recog.maxAlternatives = 1;
    recog.lang = LANG_MAP[learningLanguage];

    let committed = "";

    recog.onresult = (event) => {
      let interim = "";
      let finals = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        const piece = result[0]?.transcript ?? "";
        if (result.isFinal) finals += piece;
        else interim += piece;
      }

      if (finals.trim()) {
        committed = `${committed} ${finals}`.trim();
        onFinalRef.current(finals.trim());
        committed = "";
      }

      const live = `${committed} ${interim}`.trim();
      if (live) onPartialRef.current(live);
    };

    recog.onerror = (event) => {
      if (event.error === "no-speech" || event.error === "aborted") return;
      if (event.error === "not-allowed") {
        onErrorRef.current?.("Chưa được cấp quyền microphone cho nhận diện giọng nói.");
        shouldRunRef.current = false;
        setListening(false);
        return;
      }
      // network / etc — recognition will restart onend if shouldRun
    };

    recog.onend = () => {
      if (!shouldRunRef.current) {
        setListening(false);
        return;
      }
      // Chrome stops periodically; restart immediately for continuous listening
      try {
        recog.start();
        setListening(true);
      } catch {
        setTimeout(() => {
          if (!shouldRunRef.current) return;
          try {
            recog.start();
            setListening(true);
          } catch {
            setListening(false);
          }
        }, 200);
      }
    };

    recogRef.current = recog;
    try {
      recog.start();
      setListening(true);
    } catch (e) {
      setListening(false);
      onErrorRef.current?.(
        e instanceof Error ? e.message : "Không start được nhận diện giọng nói",
      );
    }
  }, [learningLanguage, stop]);

  useEffect(() => {
    if (enabled) start();
    else stop();
    return () => stop();
  }, [enabled, start, stop]);

  return { supported, listening, stop, start };
}
