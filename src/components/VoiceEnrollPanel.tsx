"use client";

import {
    computeEmbedding,
    downsampleToRate,
    EMBED_SAMPLE_RATE,
    enrollFromClips,
    getVoiceEmbedder,
    isVoiceprintReady,
    markVoiceprintVerified,
    scoreAgainstVoiceprint,
    VOICE_MATCH_THRESHOLD,
    type VoiceprintProfile,
} from "@/lib/voiceprint";
import { useCallback, useEffect, useRef, useState } from "react";

type Props = {
  profile: VoiceprintProfile | null;
  onEnrolled: (profile: VoiceprintProfile) => void;
  onCleared: () => void;
};

const CLIP_MS = 4500;
const VERIFY_MS = 4000;
const NEED_CLIPS = 2;

type Phase = "enroll" | "verify" | "done";

export function VoiceEnrollPanel({ profile, onEnrolled, onCleared }: Props) {
  const ready = isVoiceprintReady(profile);
  const [phase, setPhase] = useState<Phase>(() =>
    ready ? "done" : profile?.embedding?.length ? "verify" : "enroll",
  );
  const [draftProfile, setDraftProfile] = useState<VoiceprintProfile | null>(
    () => (ready ? profile : profile?.embedding?.length ? profile : null),
  );
  const [modelReady, setModelReady] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [clipCount, setClipCount] = useState(0);
  const [status, setStatus] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const clipsRef = useRef<Float32Array[]>([]);
  const stopTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (ready) {
      setPhase("done");
      return;
    }
    let cancelled = false;
    setStatus("Đang tải model nhận diện giọng (chỉ lần đầu)…");
    void getVoiceEmbedder()
      .then(() => {
        if (cancelled) return;
        setModelReady(true);
        setStatus(
          phase === "verify"
            ? "Nói thêm 1 câu để xác nhận app nhận ra đúng giọng bạn."
            : "Model sẵn sàng. Thu 2 đoạn giọng — chỉ làm một lần.",
        );
      })
      .catch((e) => {
        if (cancelled) return;
        setModelError(e instanceof Error ? e.message : "Không tải được model");
        setStatus("");
      });
    return () => {
      cancelled = true;
    };
    // Only bootstrap model when training is still needed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const captureSeconds = useCallback(async (ms: number): Promise<Float32Array> => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
      video: false,
    });

    const audioContext = new AudioContext();
    const inputRate = audioContext.sampleRate;
    const source = audioContext.createMediaStreamSource(stream);
    const processor = audioContext.createScriptProcessor(4096, 1, 1);
    const mute = audioContext.createGain();
    mute.gain.value = 0;
    source.connect(processor);
    processor.connect(mute);
    mute.connect(audioContext.destination);

    const chunks: Float32Array[] = [];

    try {
      await new Promise<void>((resolve, reject) => {
        const started = performance.now();
        processor.onaudioprocess = (ev) => {
          chunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
          if (performance.now() - started >= ms) {
            processor.onaudioprocess = null;
            resolve();
          }
        };
        stopTimerRef.current = window.setTimeout(() => {
          processor.onaudioprocess = null;
          resolve();
        }, ms + 400);
        stream.getAudioTracks()[0]?.addEventListener("ended", () =>
          reject(new Error("Mic bị ngắt")),
        );
      });
    } finally {
      if (stopTimerRef.current) {
        window.clearTimeout(stopTimerRef.current);
        stopTimerRef.current = null;
      }
      processor.onaudioprocess = null;
      try {
        processor.disconnect();
        source.disconnect();
        mute.disconnect();
      } catch {
        /* ignore */
      }
      stream.getTracks().forEach((t) => t.stop());
      void audioContext.close();
    }

    const total = chunks.reduce((n, c) => n + c.length, 0);
    const merged = new Float32Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    return downsampleToRate(merged, inputRate, EMBED_SAMPLE_RATE);
  }, []);

  const recordEnrollClip = useCallback(async () => {
    if (!modelReady || recording || busy || phase !== "enroll") return;
    setModelError(null);
    setRecording(true);
    setStatus(`Đang thu đoạn ${clipCount + 1}/${NEED_CLIPS} — nói tự nhiên khoảng 4–5 giây…`);

    try {
      const audio16k = await captureSeconds(CLIP_MS);
      setBusy(true);
      setStatus("Đang học đặc trưng giọng…");
      await computeEmbedding(audio16k);
      clipsRef.current = [...clipsRef.current, audio16k];
      const nextCount = clipsRef.current.length;
      setClipCount(nextCount);

      if (nextCount >= NEED_CLIPS) {
        setStatus("Đang lưu voiceprint…");
        const enrolled = await enrollFromClips(
          clipsRef.current,
          (CLIP_MS / 1000) * NEED_CLIPS,
        );
        clipsRef.current = [];
        setClipCount(0);
        setDraftProfile(enrolled);
        setPhase("verify");
        setStatus("Sắp xong: nói thêm 1 câu để xác nhận nhận diện. Sau đó không cần train lại.");
      } else {
        setStatus(`Đã thu ${nextCount}/${NEED_CLIPS}. Thu thêm một đoạn nữa (nói câu khác).`);
      }
    } catch (e) {
      setModelError(e instanceof Error ? e.message : "Thu âm thất bại");
      setStatus("");
    } finally {
      setRecording(false);
      setBusy(false);
    }
  }, [busy, captureSeconds, clipCount, modelReady, phase, recording]);

  const recordVerifyClip = useCallback(async () => {
    if (!modelReady || recording || busy || phase !== "verify" || !draftProfile) return;
    setModelError(null);
    setRecording(true);
    setStatus("Đang nghe để xác nhận giọng… hãy nói tự nhiên ~4 giây.");

    try {
      const audio16k = await captureSeconds(VERIFY_MS);
      setBusy(true);
      setStatus("Đang đối chiếu với voiceprint…");
      const score = await scoreAgainstVoiceprint(audio16k, draftProfile);
      if (score < VOICE_MATCH_THRESHOLD) {
        setModelError(
          `Chưa khớp đủ mạnh (${(score * 100).toFixed(0)}%). Thử nói rõ hơn / gần mic hơn.`,
        );
        setStatus("Xác nhận chưa đạt — thu lại bước xác nhận (không phải train từ đầu).");
        return;
      }

      const verified = markVoiceprintVerified(draftProfile);
      setPhase("done");
      setStatus("");
      onEnrolled(verified);
    } catch (e) {
      setModelError(e instanceof Error ? e.message : "Xác nhận thất bại");
      setStatus("");
    } finally {
      setRecording(false);
      setBusy(false);
    }
  }, [busy, captureSeconds, draftProfile, modelReady, onEnrolled, phase, recording]);

  // Already confirmed once → never show training UI again.
  if (phase === "done" || ready) {
    return null;
  }

  return (
    <div className="voiceprint-panel">
      <div className="voiceprint-head">
        <h2>{phase === "verify" ? "Xác nhận nhận diện giọng" : "Train giọng (một lần)"}</h2>
        <p>
          {phase === "verify"
            ? "Nói một câu bất kỳ. Nếu khớp, app sẽ nhớ giọng bạn vĩnh viễn trên máy này."
            : "Chỉ làm một lần. Giọng bạn = Bạn, giọng khác = Thầy. Voiceprint được lưu trên trình duyệt."}
        </p>
      </div>

      <div className="voiceprint-actions">
        {phase === "enroll" ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!modelReady || recording || busy}
            onClick={() => void recordEnrollClip()}
          >
            {recording
              ? "Đang thu…"
              : clipCount > 0
                ? `Thu đoạn ${clipCount + 1}/${NEED_CLIPS}`
                : "Bắt đầu thu giọng"}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary"
            disabled={!modelReady || recording || busy}
            onClick={() => void recordVerifyClip()}
          >
            {recording ? "Đang xác nhận…" : "Xác nhận giọng của tôi"}
          </button>
        )}
        <button
          type="button"
          className="btn-tiny"
          disabled={recording || busy}
          onClick={() => {
            clipsRef.current = [];
            setClipCount(0);
            setDraftProfile(null);
            setPhase("enroll");
            onCleared();
            setStatus("Đã reset. Thu lại từ đầu.");
          }}
        >
          Hủy / làm lại
        </button>
      </div>

      {status ? <p className="voiceprint-status">{status}</p> : null}
      {modelError ? <p className="voiceprint-error">{modelError}</p> : null}
    </div>
  );
}
