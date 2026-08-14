import type { AudioSource, LearningLanguage } from "@/lib/types";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

type Body = {
  learningLanguage?: LearningLanguage | "auto";
  source?: AudioSource;
};

function transcriptionFor(
  pref: LearningLanguage | "auto",
  model: "gpt-4o-mini-transcribe" | "gpt-4o-transcribe" | "gpt-live-transcribe",
) {
  const prompt =
    pref === "ja"
      ? "Japanese tutoring lesson. Transcribe the teacher's speech verbatim in Japanese. Do not translate."
      : pref === "en"
        ? "English tutoring lesson. Transcribe spoken English verbatim. Do not translate or switch language."
        : "Language lesson. Transcribe exactly in the language being spoken. Do not translate.";

  if (model === "gpt-live-transcribe") {
    return {
      model,
      languages: pref === "ja" ? ["ja", "en"] : pref === "en" ? ["en"] : ["en", "ja", "vi"],
      delay: "minimal" as const,
      prompt,
    };
  }

  return {
    model,
    prompt,
    ...(pref === "auto" ? {} : { language: pref }),
  };
}

export async function POST(request: Request) {
  try {
    if (process.env.ALLOW_INSECURE_TLS === "1") {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    }

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: "Missing OPENAI_API_KEY" }, { status: 500 });
    }

    const body = (await request.json().catch(() => ({}))) as Body;
    const pref = body.learningLanguage ?? "auto";
    const farField = body.source === "system";
    const noise = { type: farField ? "far_field" : "near_field" };

    const createSecret = async (opts: {
      model: "gpt-4o-mini-transcribe" | "gpt-4o-transcribe" | "gpt-live-transcribe";
      serverVad: boolean;
    }) => {
      const input: Record<string, unknown> = {
        format: { type: "audio/pcm", rate: 24000 },
        transcription: transcriptionFor(pref, opts.model),
        noise_reduction: noise,
        turn_detection: opts.serverVad
          ? {
              type: "server_vad",
              threshold: 0.35,
              prefix_padding_ms: 280,
              silence_duration_ms: 380,
            }
          : null,
      };

      const res = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expires_after: { anchor: "created_at", seconds: 3600 },
          session: {
            type: "transcription",
            audio: { input },
          },
        }),
      });
      const json = (await res.json()) as {
        value?: string;
        expires_at?: number;
        error?: { message?: string };
      };
      return { res, json, serverVad: opts.serverVad };
    };

    // Meet-like: stream + server VAD. Mini model first for speed.
    const attempts = [
      { model: "gpt-4o-mini-transcribe" as const, serverVad: true },
      { model: "gpt-4o-transcribe" as const, serverVad: true },
      { model: "gpt-live-transcribe" as const, serverVad: false },
    ];

    let lastError = "Failed to create realtime session";
    for (const attempt of attempts) {
      const { res, json, serverVad } = await createSecret(attempt);
      if (res.ok && json.value) {
        return NextResponse.json({
          clientSecret: json.value,
          expiresAt: json.expires_at ?? null,
          serverVad,
          model: attempt.model,
        });
      }
      lastError = json.error?.message ?? lastError;
    }

    return NextResponse.json({ error: lastError }, { status: 500 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Realtime session failed";
    const cause =
      error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
    return NextResponse.json(
      {
        error:
          cause.includes("certificate") || message === "fetch failed"
            ? "TLS/SSL lỗi khi gọi OpenAI (thường do antivirus). Restart npm run dev sau khi bật ALLOW_INSECURE_TLS."
            : message,
      },
      { status: 500 },
    );
  }
}
