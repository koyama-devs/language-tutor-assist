"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AudioSource, LearningLanguage } from "@/lib/types";

const TARGET_RATE = 24000;

type Options = {
  enabled: boolean;
  source: AudioSource;
  learningLanguage: LearningLanguage;
  onPartial: (text: string) => void;
  onFinal: (text: string) => void;
  onLevel?: (level: number) => void;
  onError?: (message: string) => void;
  /** Client VAD silence before commit (ms) */
  silenceMs?: number;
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

function rms(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    sum += v * v;
  }
  return Math.sqrt(sum / samples.length);
}

/**
 * OpenAI Realtime transcription (gpt-live-transcribe) over WebSocket.
 * Streams PCM16 @ 24kHz; client VAD commits turns (model has no server VAD).
 */
export function useRealtimeTranscription({
  enabled,
  source,
  learningLanguage,
  onPartial,
  onFinal,
  onLevel,
  onError,
  silenceMs = 450,
}: Options) {
  const [listening, setListening] = useState(false);
  const [mode, setMode] = useState<"idle" | "realtime" | "failed">("idle");

  const cleanupRef = useRef<(() => void) | null>(null);
  const onPartialRef = useRef(onPartial);
  const onFinalRef = useRef(onFinal);
  const onLevelRef = useRef(onLevel);
  const onErrorRef = useRef(onError);
  onPartialRef.current = onPartial;
  onFinalRef.current = onFinal;
  onLevelRef.current = onLevel;
  onErrorRef.current = onError;

  const stop = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    setListening(false);
    setMode("idle");
  }, []);

  const start = useCallback(async () => {
    stop();

    try {
      const sessionRes = await fetch("/api/realtime/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ learningLanguage }),
      });
      const sessionJson = (await sessionRes.json()) as {
        clientSecret?: string;
        error?: string;
      };
      if (!sessionRes.ok || !sessionJson.clientSecret) {
        throw new Error(sessionJson.error ?? "Không tạo được realtime session");
      }

      const ek = sessionJson.clientSecret;

      let mediaStream: MediaStream;
      let extraTracks: MediaStreamTrack[] = [];

      if (source === "system") {
        const display = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        const audioTracks = display.getAudioTracks();
        if (!audioTracks.length) {
          display.getTracks().forEach((t) => t.stop());
          throw new Error('Bật "Share tab audio" khi chia sẻ tab.');
        }
        mediaStream = new MediaStream(audioTracks);
        extraTracks = display.getTracks();
        display.getVideoTracks().forEach((t) => {
          t.enabled = false;
        });
      } else {
        mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
          video: false,
        });
      }

      const ws = new WebSocket(
        "wss://api.openai.com/v1/realtime?intent=transcription",
        ["realtime", `openai-insecure-api-key.${ek}`],
      );

      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("Realtime WS timeout")), 12000);
        ws.onopen = () => {
          clearTimeout(t);
          resolve();
        };
        ws.onerror = () => {
          clearTimeout(t);
          reject(new Error("Realtime WS error"));
        };
      });

      let partial = "";
      let speaking = false;
      let lastVoiceAt = performance.now();
      let hasUncommitted = false;
      let speechStartedAt = 0;

      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as {
            type: string;
            delta?: string;
            transcript?: string;
            error?: { message?: string };
          };

          if (msg.type === "conversation.item.input_audio_transcription.delta") {
            partial += msg.delta ?? "";
            if (partial.trim()) onPartialRef.current(partial.trim());
          }

          if (msg.type === "conversation.item.input_audio_transcription.completed") {
            const text = (msg.transcript ?? partial).trim();
            partial = "";
            if (text) onFinalRef.current(text);
            else onPartialRef.current("");
          }

          if (msg.type === "error") {
            onErrorRef.current?.(msg.error?.message ?? "Realtime error");
          }
        } catch {
          /* ignore parse */
        }
      };

      const audioContext = new AudioContext();
      const sourceNode = audioContext.createMediaStreamSource(mediaStream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      const mute = audioContext.createGain();
      mute.gain.value = 0;
      sourceNode.connect(processor);
      processor.connect(mute);
      mute.connect(audioContext.destination);

      const inputRate = audioContext.sampleRate;

      const commit = () => {
        if (!hasUncommitted || ws.readyState !== WebSocket.OPEN) return;
        ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
        hasUncommitted = false;
        speaking = false;
      };

      processor.onaudioprocess = (event) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const input = event.inputBuffer.getChannelData(0);
        const level = rms(input);
        onLevelRef.current?.(level);

        const down = downsample(input, inputRate, TARGET_RATE);
        const pcm = floatTo16BitPCM(down);
        const b64 = bufferToBase64(pcm);
        ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio: b64 }));
        hasUncommitted = true;

        const now = performance.now();
        const isVoice = level > 0.028;

        if (isVoice) {
          if (!speaking) {
            speaking = true;
            speechStartedAt = now;
            partial = "";
          }
          lastVoiceAt = now;
        } else if (speaking && now - lastVoiceAt >= silenceMs) {
          commit();
        }

        // Force commit long turns so buffer doesn't grow forever
        if (speaking && now - speechStartedAt >= 8000) {
          commit();
        }
      };

      cleanupRef.current = () => {
        processor.onaudioprocess = null;
        try {
          processor.disconnect();
          sourceNode.disconnect();
          mute.disconnect();
        } catch {
          /* ignore */
        }
        void audioContext.close();
        mediaStream.getTracks().forEach((t) => t.stop());
        extraTracks.forEach((t) => t.stop());
        try {
          if (ws.readyState === WebSocket.OPEN) {
            if (hasUncommitted) {
              ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
            }
            ws.close();
          }
        } catch {
          /* ignore */
        }
      };

      setListening(true);
      setMode("realtime");
    } catch (error) {
      setListening(false);
      setMode("failed");
      onErrorRef.current?.(
        error instanceof Error ? error.message : "Realtime transcription failed",
      );
    }
  }, [learningLanguage, silenceMs, source, stop]);

  useEffect(() => {
    if (enabled) void start();
    else stop();
    return () => stop();
  }, [enabled, start, stop]);

  return { listening, mode, start, stop };
}
