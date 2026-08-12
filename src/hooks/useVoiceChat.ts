"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LearningLanguage } from "@/lib/types";

const TARGET_RATE = 24000;

export type VoiceChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  partial?: boolean;
};

type Options = {
  enabled: boolean;
  learningLanguage: LearningLanguage;
  onError?: (message: string) => void;
};

function downsample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    out[i] = input[Math.floor(i * ratio)] ?? 0;
  }
  return out;
}

function floatTo16BitPCM(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToInt16(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Int16Array(bytes.buffer);
}

function rms(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    sum += v * v;
  }
  return Math.sqrt(sum / samples.length);
}

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * ChatGPT-like voice conversation via OpenAI Realtime (mic ↔ AI speech).
 */
export function useVoiceChat({ enabled, learningLanguage, onError }: Options) {
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [level, setLevel] = useState(0);
  const [messages, setMessages] = useState<VoiceChatMessage[]>([]);
  const [status, setStatus] = useState<"idle" | "connecting" | "live" | "error">("idle");

  const cleanupRef = useRef<(() => void) | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const stop = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    setListening(false);
    setSpeaking(false);
    setLevel(0);
    setStatus("idle");
  }, []);

  const clearMessages = useCallback(() => setMessages([]), []);

  const start = useCallback(async () => {
    stop();
    setStatus("connecting");

    try {
      const sessionRes = await fetch("/api/realtime/voice-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ learningLanguage }),
      });
      const sessionJson = (await sessionRes.json()) as {
        clientSecret?: string;
        model?: string;
        error?: string;
      };
      if (!sessionRes.ok || !sessionJson.clientSecret) {
        throw new Error(sessionJson.error ?? "Không tạo được voice chat session");
      }

      const ek = sessionJson.clientSecret;
      const model = sessionJson.model ?? "gpt-realtime";

      const mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });

      const ws = new WebSocket(`wss://api.openai.com/v1/realtime?model=${model}`, [
        "realtime",
        `openai-insecure-api-key.${ek}`,
      ]);

      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("Voice chat WS timeout")), 15000);
        ws.onopen = () => {
          clearTimeout(t);
          resolve();
        };
        ws.onerror = () => {
          clearTimeout(t);
          reject(new Error("Voice chat WS error"));
        };
      });

      const playCtx = new AudioContext({ sampleRate: TARGET_RATE });
      let nextPlayTime = 0;
      const activeSources: AudioBufferSourceNode[] = [];

      const clearPlayback = () => {
        for (const src of activeSources.splice(0)) {
          try {
            src.stop();
          } catch {
            /* ignore */
          }
        }
        nextPlayTime = playCtx.currentTime;
        setSpeaking(false);
      };

      const playPcmBase64 = (b64: string) => {
        const int16 = base64ToInt16(b64);
        if (!int16.length) return;
        const floats = new Float32Array(int16.length);
        for (let i = 0; i < int16.length; i++) {
          floats[i] = (int16[i] ?? 0) / 0x8000;
        }
        const buffer = playCtx.createBuffer(1, floats.length, TARGET_RATE);
        buffer.copyToChannel(floats, 0);
        const src = playCtx.createBufferSource();
        src.buffer = buffer;
        src.connect(playCtx.destination);
        const startAt = Math.max(nextPlayTime, playCtx.currentTime + 0.02);
        src.start(startAt);
        nextPlayTime = startAt + buffer.duration;
        activeSources.push(src);
        src.onended = () => {
          const idx = activeSources.indexOf(src);
          if (idx >= 0) activeSources.splice(idx, 1);
          if (activeSources.length === 0) setSpeaking(false);
        };
        setSpeaking(true);
      };

      let userPartialId: string | null = null;
      let assistantPartialId: string | null = null;
      const userPartialRef = { get current() { return userPartialId; }, set current(v: string | null) { userPartialId = v; } };
      const assistantPartialRef = { get current() { return assistantPartialId; }, set current(v: string | null) { assistantPartialId = v; } };

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type: string;
            delta?: string;
            transcript?: string;
            error?: { message?: string };
          };

          if (msg.type === "input_audio_buffer.speech_started") {
            clearPlayback();
            try {
              ws.send(JSON.stringify({ type: "response.cancel" }));
            } catch {
              /* ignore */
            }
          }

          if (msg.type === "conversation.item.input_audio_transcription.delta") {
            const delta = msg.delta ?? "";
            if (!userPartialRef.current) userPartialRef.current = uid();
            const id = userPartialRef.current;
            setMessages((prev) => {
              const exists = prev.some((m) => m.id === id);
              if (!exists) {
                return [...prev, { id, role: "user" as const, text: delta, partial: true }].slice(-40);
              }
              return prev.map((m) =>
                m.id === id ? { ...m, text: m.text + delta, partial: true } : m,
              );
            });
          }

          if (msg.type === "conversation.item.input_audio_transcription.completed") {
            const text = (msg.transcript ?? "").trim();
            const id = userPartialRef.current;
            userPartialRef.current = null;
            if (id) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === id ? { ...m, text: text || m.text, partial: false } : m,
                ),
              );
            } else if (text) {
              setMessages((prev) =>
                [...prev, { id: uid(), role: "user" as const, text, partial: false }].slice(-40),
              );
            }
          }

          if (
            msg.type === "response.output_audio_transcript.delta" ||
            msg.type === "response.audio_transcript.delta"
          ) {
            const delta = msg.delta ?? "";
            if (!assistantPartialRef.current) assistantPartialRef.current = uid();
            const id = assistantPartialRef.current;
            setMessages((prev) => {
              const exists = prev.some((m) => m.id === id);
              if (!exists) {
                return [
                  ...prev,
                  { id, role: "assistant" as const, text: delta, partial: true },
                ].slice(-40);
              }
              return prev.map((m) =>
                m.id === id ? { ...m, text: m.text + delta, partial: true } : m,
              );
            });
          }

          if (
            msg.type === "response.output_audio_transcript.done" ||
            msg.type === "response.audio_transcript.done" ||
            msg.type === "response.done"
          ) {
            const id = assistantPartialRef.current;
            if (id) {
              assistantPartialRef.current = null;
              setMessages((prev) =>
                prev.map((m) => (m.id === id ? { ...m, partial: false } : m)),
              );
            }
          }

          if (
            msg.type === "response.output_audio.delta" ||
            msg.type === "response.audio.delta"
          ) {
            if (msg.delta) playPcmBase64(msg.delta);
          }

          if (msg.type === "error") {
            onErrorRef.current?.(msg.error?.message ?? "Voice chat error");
          }
        } catch {
          /* ignore */
        }
      };

      const captureCtx = new AudioContext();
      const sourceNode = captureCtx.createMediaStreamSource(mediaStream);
      const processor = captureCtx.createScriptProcessor(4096, 1, 1);
      const mute = captureCtx.createGain();
      mute.gain.value = 0;
      sourceNode.connect(processor);
      processor.connect(mute);
      mute.connect(captureCtx.destination);
      const inputRate = captureCtx.sampleRate;

      processor.onaudioprocess = (event) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const input = event.inputBuffer.getChannelData(0);
        setLevel(rms(input));
        const down = downsample(input, inputRate, TARGET_RATE);
        const pcm = floatTo16BitPCM(down);
        ws.send(
          JSON.stringify({
            type: "input_audio_buffer.append",
            audio: bufferToBase64(pcm),
          }),
        );
      };

      ws.send(
        JSON.stringify({
          type: "response.create",
          response: {
            instructions:
              "Greet the learner briefly in a friendly way and ask what language they want to practice today. Mirror whatever language they use next.",
          },
        }),
      );

      cleanupRef.current = () => {
        processor.onaudioprocess = null;
        try {
          processor.disconnect();
          sourceNode.disconnect();
          mute.disconnect();
        } catch {
          /* ignore */
        }
        void captureCtx.close();
        clearPlayback();
        void playCtx.close();
        mediaStream.getTracks().forEach((t) => t.stop());
        try {
          if (ws.readyState === WebSocket.OPEN) ws.close();
        } catch {
          /* ignore */
        }
      };

      setListening(true);
      setStatus("live");
    } catch (error) {
      setListening(false);
      setStatus("error");
      onErrorRef.current?.(
        error instanceof Error ? error.message : "Không start được voice chat",
      );
    }
  }, [learningLanguage, stop]);

  useEffect(() => {
    if (enabled) void start();
    else stop();
    return () => stop();
  }, [enabled, start, stop]);

  return {
    listening,
    speaking,
    level,
    messages,
    status,
    start,
    stop,
    clearMessages,
  };
}
