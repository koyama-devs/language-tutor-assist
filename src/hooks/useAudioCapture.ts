"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AudioSource } from "@/lib/types";

type UseAudioCaptureOptions = {
  source: AudioSource;
  enabled: boolean;
  /** Max speech length before forced flush */
  chunkSeconds?: number;
  /** Silence that ends a chunk */
  silenceMs?: number;
  onChunk: (blob: Blob, mimeType: string) => void;
  onError?: (message: string) => void;
  onLevel?: (level: number) => void;
};

function pickMimeType(): string {
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
  ];
  for (const type of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return "";
}

/**
 * Capture mic or system audio; flush on pause using MediaRecorder (faster upload than WAV).
 */
export function useAudioCapture({
  source,
  enabled,
  chunkSeconds = 3.5,
  silenceMs = 500,
  onChunk,
  onError,
  onLevel,
}: UseAudioCaptureOptions) {
  const [listening, setListening] = useState(false);

  const onChunkRef = useRef(onChunk);
  const onErrorRef = useRef(onError);
  const onLevelRef = useRef(onLevel);
  onChunkRef.current = onChunk;
  onErrorRef.current = onError;
  onLevelRef.current = onLevel;

  const cleanupRef = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    setListening(false);
  }, []);

  const start = useCallback(async () => {
    stop();

    try {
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
        if (audioTracks.length === 0) {
          display.getTracks().forEach((t) => t.stop());
          throw new Error(
            'Không có âm thanh hệ thống. Khi chia sẻ, hãy bật "Share tab audio".',
          );
        }
        mediaStream = new MediaStream(audioTracks);
        extraTracks = display.getTracks();
        display.getVideoTracks().forEach((t) => {
          t.enabled = false;
        });
        audioTracks[0]?.addEventListener("ended", () => stop());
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

      const mimeType = pickMimeType();
      if (!mimeType) {
        throw new Error("Trình duyệt không hỗ trợ MediaRecorder audio.");
      }

      const audioContext = new AudioContext();
      const sourceNode = audioContext.createMediaStreamSource(mediaStream);
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 2048;
      sourceNode.connect(analyser);

      const data = new Uint8Array(analyser.fftSize);
      let recorder: MediaRecorder | null = null;
      let chunks: BlobPart[] = [];
      let speaking = false;
      let lastVoiceAt = performance.now();
      let speechStartedAt = 0;
      let raf = 0;

      const flush = () => {
        if (!recorder || recorder.state === "inactive") return;
        try {
          recorder.stop();
        } catch {
          /* ignore */
        }
      };

      const beginRecording = () => {
        if (recorder && recorder.state !== "inactive") return;
        chunks = [];
        recorder = new MediaRecorder(mediaStream, {
          mimeType,
          audioBitsPerSecond: 64_000,
        });
        recorder.ondataavailable = (e) => {
          if (e.data.size > 0) chunks.push(e.data);
        };
        recorder.onstop = () => {
          const blob = new Blob(chunks, { type: mimeType });
          chunks = [];
          recorder = null;
          speaking = false;
          if (blob.size > 2500) {
            onChunkRef.current(blob, mimeType);
          }
        };
        recorder.start(250);
        speechStartedAt = performance.now();
      };

      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i]! - 128) / 128;
          sum += v * v;
        }
        const level = Math.sqrt(sum / data.length);
        onLevelRef.current?.(level);

        const now = performance.now();
        const isVoice = level > 0.035;

        if (isVoice) {
          lastVoiceAt = now;
          if (!speaking) {
            speaking = true;
            beginRecording();
          }
        } else if (speaking && now - lastVoiceAt >= silenceMs) {
          flush();
        }

        if (speaking && now - speechStartedAt >= chunkSeconds * 1000) {
          flush();
        }

        raf = requestAnimationFrame(tick);
      };

      raf = requestAnimationFrame(tick);

      cleanupRef.current = () => {
        cancelAnimationFrame(raf);
        try {
          if (recorder && recorder.state !== "inactive") recorder.stop();
        } catch {
          /* ignore */
        }
        sourceNode.disconnect();
        void audioContext.close();
        mediaStream.getTracks().forEach((t) => t.stop());
        extraTracks.forEach((t) => t.stop());
      };

      setListening(true);
    } catch (error) {
      setListening(false);
      onErrorRef.current?.(
        error instanceof Error ? error.message : "Không thể truy cập âm thanh",
      );
    }
  }, [chunkSeconds, silenceMs, source, stop]);

  useEffect(() => {
    if (enabled) void start();
    else stop();
    return () => stop();
  }, [enabled, source, start, stop]);

  return { listening, start, stop };
}
