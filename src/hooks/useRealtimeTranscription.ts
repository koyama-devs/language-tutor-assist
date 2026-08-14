"use client";

import type { AudioSource, LearningLanguage } from "@/lib/types";
import { isRepeatHallucination, sanitizeCaption } from "@/lib/text";
import { downsampleToRate, EMBED_SAMPLE_RATE } from "@/lib/voiceprint";
import { useCallback, useEffect, useRef, useState } from "react";

const TARGET_RATE = 24000;
const HANGOVER_MS = 320;
const MAX_UTTERANCE_MS = 12000;
/** OpenAI Realtime hard-caps a socket at 60 minutes — rotate before that. */
const SESSION_ROTATE_MS = 50 * 60 * 1000;

type Options = {
  enabled: boolean;
  source: AudioSource;
  learningLanguage: LearningLanguage;
  onPartial: (text: string) => void;
  onFinal: (text: string, audio16k?: Float32Array) => void;
  onLevel?: (level: number) => void;
  onError?: (message: string) => void;
  silenceMs?: number;
  captureUtteranceAudio?: boolean;
};

function isSessionExpiredError(message: string): boolean {
  return /maximum duration|60 minutes|session expired|session.*expired/i.test(message);
}

function downsample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  const last = input.length - 1;
  for (let i = 0; i < outLen; i++) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(i0 + 1, last);
    const t = src - i0;
    out[i] = input[i0]! * (1 - t) + input[i1]! * t;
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

function concatFloat32(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

async function createClientSecret(
  learningLanguage: LearningLanguage,
  source: AudioSource,
): Promise<{ clientSecret: string; serverVad: boolean }> {
  const sessionRes = await fetch("/api/realtime/session", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ learningLanguage, source }),
  });
  const sessionJson = (await sessionRes.json()) as {
    clientSecret?: string;
    serverVad?: boolean;
    error?: string;
  };
  if (!sessionRes.ok || !sessionJson.clientSecret) {
    throw new Error(sessionJson.error ?? "Không tạo được realtime session");
  }
  return {
    clientSecret: sessionJson.clientSecret,
    serverVad: sessionJson.serverVad !== false,
  };
}

function openTranscriptionSocket(clientSecret: string): Promise<WebSocket> {
  const ws = new WebSocket("wss://api.openai.com/v1/realtime?intent=transcription", [
    "realtime",
    `openai-insecure-api-key.${clientSecret}`,
  ]);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("Realtime WS timeout")), 12000);
    ws.onopen = () => {
      clearTimeout(t);
      resolve(ws);
    };
    ws.onerror = () => {
      clearTimeout(t);
      reject(new Error("Realtime WS error"));
    };
  });
}

/**
 * Meet-like live captions. Recycles the OpenAI Realtime socket before the
 * 60-minute session cap so a lesson can run longer without dropping to Whisper.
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
  captureUtteranceAudio = false,
}: Options) {
  const [listening, setListening] = useState(false);
  const [mode, setMode] = useState<"idle" | "realtime" | "failed">("idle");

  const cleanupRef = useRef<(() => void) | null>(null);
  const rotateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rotatingRef = useRef(false);
  const enabledRef = useRef(false);
  const onPartialRef = useRef(onPartial);
  const onFinalRef = useRef(onFinal);
  const onLevelRef = useRef(onLevel);
  const onErrorRef = useRef(onError);
  onPartialRef.current = onPartial;
  onFinalRef.current = onFinal;
  onLevelRef.current = onLevel;
  onErrorRef.current = onError;

  const stop = useCallback(() => {
    enabledRef.current = false;
    rotatingRef.current = false;
    if (rotateTimerRef.current) {
      clearTimeout(rotateTimerRef.current);
      rotateTimerRef.current = null;
    }
    cleanupRef.current?.();
    cleanupRef.current = null;
    setListening(false);
    setMode("idle");
  }, []);

  const start = useCallback(async () => {
    stop();
    enabledRef.current = true;

    try {
      const { clientSecret, serverVad } = await createClientSecret(learningLanguage, source);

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

      if (!enabledRef.current) {
        mediaStream.getTracks().forEach((t) => t.stop());
        extraTracks.forEach((t) => t.stop());
        return;
      }

      let ws = await openTranscriptionSocket(clientSecret);
      let serverVadActive = serverVad;
      let partial = "";
      let speaking = false;
      let lastVoiceAt = 0;
      let hasUncommitted = false;
      let speechStartedAt = 0;
      let utteranceChunks: Float32Array[] = [];
      let pendingAudio16k: Float32Array | undefined;

      const audioContext = new AudioContext();
      const sourceNode = audioContext.createMediaStreamSource(mediaStream);
      const processor = audioContext.createScriptProcessor(2048, 1, 1);
      const mute = audioContext.createGain();
      mute.gain.value = 0;
      sourceNode.connect(processor);
      processor.connect(mute);
      mute.connect(audioContext.destination);
      const inputRate = audioContext.sampleRate;

      const freezeUtteranceAudio = () => {
        if (captureUtteranceAudio && utteranceChunks.length > 0) {
          const merged = concatFloat32(utteranceChunks);
          pendingAudio16k = downsampleToRate(merged, inputRate, EMBED_SAMPLE_RATE);
        } else {
          pendingAudio16k = undefined;
        }
        utteranceChunks = [];
      };

      const bindSocket = (socket: WebSocket) => {
        socket.onmessage = (ev) => {
          try {
            const msg = JSON.parse(String(ev.data)) as {
              type: string;
              delta?: string;
              transcript?: string;
              error?: { message?: string };
            };

            if (msg.type === "input_audio_buffer.speech_started") {
              speaking = true;
              speechStartedAt = performance.now();
              partial = "";
              utteranceChunks = [];
            }

            if (msg.type === "input_audio_buffer.speech_stopped") {
              freezeUtteranceAudio();
              speaking = false;
              hasUncommitted = false;
            }

            if (msg.type === "conversation.item.input_audio_transcription.delta") {
              partial += msg.delta ?? "";
              const live = sanitizeCaption(partial);
              if (live) onPartialRef.current(live);
              else if (isRepeatHallucination(partial)) onPartialRef.current("");
            }

            if (msg.type === "conversation.item.input_audio_transcription.completed") {
              const raw = (msg.transcript ?? partial).trim();
              partial = "";
              const audio = pendingAudio16k;
              pendingAudio16k = undefined;
              if (isRepeatHallucination(raw)) {
                onPartialRef.current("");
              } else {
                const text = sanitizeCaption(raw);
                if (text) onFinalRef.current(text, audio);
                else onPartialRef.current("");
              }
            }

            if (msg.type === "error") {
              const message = msg.error?.message ?? "Realtime error";
              if (isSessionExpiredError(message)) {
                void rotateSession();
                return;
              }
              onErrorRef.current?.(message);
            }
          } catch {
            /* ignore parse */
          }
        };

        socket.onclose = () => {
          if (!enabledRef.current) return;
          if (rotatingRef.current) return;
          void rotateSession();
        };
      };

      const rotateSession = async () => {
        if (!enabledRef.current || rotatingRef.current) return;
        rotatingRef.current = true;
        try {
          const next = await createClientSecret(learningLanguage, source);
          const nextWs = await openTranscriptionSocket(next.clientSecret);
          if (!enabledRef.current) {
            nextWs.close();
            return;
          }
          const old = ws;
          ws = nextWs;
          serverVadActive = next.serverVad;
          partial = "";
          hasUncommitted = false;
          bindSocket(nextWs);
          try {
            old.onclose = null;
            old.close();
          } catch {
            /* ignore */
          }
          scheduleRotate();
        } catch (e) {
          if (enabledRef.current) {
            onErrorRef.current?.(
              e instanceof Error ? e.message : "Không gia hạn được phiên nghe",
            );
          }
        } finally {
          rotatingRef.current = false;
        }
      };

      const scheduleRotate = () => {
        if (rotateTimerRef.current) clearTimeout(rotateTimerRef.current);
        rotateTimerRef.current = setTimeout(() => {
          rotateTimerRef.current = null;
          void rotateSession();
        }, SESSION_ROTATE_MS);
      };

      bindSocket(ws);
      scheduleRotate();

      const clientCommit = () => {
        if (serverVadActive) return;
        if (!hasUncommitted || ws.readyState !== WebSocket.OPEN) return;
        freezeUtteranceAudio();
        ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
        hasUncommitted = false;
        speaking = false;
        speechStartedAt = 0;
      };

      processor.onaudioprocess = (event) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const input = event.inputBuffer.getChannelData(0);
        const level = rms(input);
        onLevelRef.current?.(level);

        const now = performance.now();
        const isVoice = level > 0.026;

        if (isVoice) lastVoiceAt = now;

        if (captureUtteranceAudio && (speaking || isVoice)) {
          utteranceChunks.push(new Float32Array(input));
          if (utteranceChunks.length > 400) utteranceChunks.shift();
        }

        const shouldStream =
          isVoice || speaking || (lastVoiceAt > 0 && now - lastVoiceAt < HANGOVER_MS);

        if (shouldStream) {
          const down = downsample(input, inputRate, TARGET_RATE);
          const pcm = floatTo16BitPCM(down);
          ws.send(
            JSON.stringify({
              type: "input_audio_buffer.append",
              audio: bufferToBase64(pcm),
            }),
          );
          hasUncommitted = true;
        }

        if (serverVadActive) return;

        if (isVoice && !speaking) {
          speaking = true;
          speechStartedAt = now;
          partial = "";
          utteranceChunks = [];
        }

        if (speaking && !isVoice && now - lastVoiceAt >= silenceMs) {
          clientCommit();
          return;
        }

        if (speaking && speechStartedAt > 0 && now - speechStartedAt >= MAX_UTTERANCE_MS) {
          clientCommit();
        }
      };

      cleanupRef.current = () => {
        if (rotateTimerRef.current) {
          clearTimeout(rotateTimerRef.current);
          rotateTimerRef.current = null;
        }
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
          ws.onclose = null;
          if (ws.readyState === WebSocket.OPEN) ws.close();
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
  }, [captureUtteranceAudio, learningLanguage, silenceMs, source, stop]);

  useEffect(() => {
    if (enabled) void start();
    else stop();
    return () => stop();
  }, [enabled, start, stop]);

  return { listening, mode, start, stop };
}
