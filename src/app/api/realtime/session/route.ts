import { NextResponse } from "next/server";
import type { LearningLanguage } from "@/lib/types";

export const runtime = "nodejs";

type Body = {
  learningLanguage?: LearningLanguage | "auto";
};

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
          audio: {
            input: {
              format: { type: "audio/pcm", rate: 24000 },
              transcription: {
                model: "gpt-live-transcribe",
                // Prefer English first to reduce JP mis-transcription on English speech
                languages: pref === "ja" ? ["ja", "en"] : pref === "en" ? ["en"] : ["en", "ja", "vi"],
                delay: "minimal",
                prompt:
                  pref === "ja"
                    ? "Japanese lesson. Transcribe Japanese speech."
                    : pref === "en"
                      ? "English conversation lesson. Transcribe English only. Do not output Japanese."
                      : "Transcribe the spoken lesson. Prefer English when Latin speech is heard; use Japanese only for Japanese speech.",
              },
              turn_detection: null,
            },
          },
        },
      }),
    });

    const json = (await res.json()) as {
      value?: string;
      expires_at?: number;
      error?: { message?: string };
    };

    if (!res.ok || !json.value) {
      return NextResponse.json(
        { error: json.error?.message ?? "Failed to create realtime session" },
        { status: res.status || 500 },
      );
    }

    return NextResponse.json({
      clientSecret: json.value,
      expiresAt: json.expires_at ?? null,
    });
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
