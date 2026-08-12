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

    const instructions = [
      "You are a friendly language conversation partner for a Vietnamese learner (ChatGPT Voice style).",
      "CRITICAL LANGUAGE RULE:",
      "- Detect the language the user is speaking from their latest utterance.",
      "- Reply in THAT SAME language automatically.",
      "- If they speak Japanese, reply in Japanese. If English, reply in English. If Vietnamese, reply in Vietnamese.",
      "- If they mix languages, follow the main language of their last turn.",
      "- Do NOT stay stuck in English if the user switched to Japanese (or any other language).",
      "",
      "Conversation style:",
      "- Warm, clear, natural spoken turns (about 2–5 sentences).",
      "- Ask follow-up questions to keep dialogue going.",
      "- If they struggle, gently rephrase and encourage.",
      pref === "ja"
        ? "Preference hint: user selected Japanese practice, but still mirror whatever language they actually speak."
        : pref === "en"
          ? "Preference hint: user selected English practice, but still mirror whatever language they actually speak."
          : "No fixed target language — always mirror the user's spoken language.",
    ].join("\n");

    const transcription =
      pref === "auto"
        ? {
            model: "gpt-4o-mini-transcribe",
            // omit language → let model auto-detect
          }
        : {
            model: "gpt-4o-mini-transcribe",
            language: pref === "ja" ? "ja" : "en",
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
          type: "realtime",
          model: "gpt-realtime",
          instructions,
          audio: {
            input: {
              format: { type: "audio/pcm", rate: 24000 },
              turn_detection: {
                type: "server_vad",
                threshold: 0.5,
                prefix_padding_ms: 300,
                silence_duration_ms: 650,
              },
              transcription,
            },
            output: {
              format: { type: "audio/pcm", rate: 24000 },
              voice: "alloy",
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
        { error: json.error?.message ?? "Failed to create voice chat session" },
        { status: res.status || 500 },
      );
    }

    return NextResponse.json({
      clientSecret: json.value,
      expiresAt: json.expires_at ?? null,
      model: "gpt-realtime",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Voice chat session failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
