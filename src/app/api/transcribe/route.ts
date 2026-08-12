import { NextResponse } from "next/server";
import { getOpenAI, TRANSCRIBE_MODEL } from "@/lib/openai";
import { isPlausibleTranscript } from "@/lib/text";
import type { LearningLanguage } from "@/lib/types";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const form = await request.formData();
    const file = form.get("audio");
    const language = String(form.get("language") ?? "auto") as LearningLanguage;
    const learningLanguage: LearningLanguage =
      language === "ja" || language === "en" || language === "auto" ? language : "auto";

    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Missing audio file" }, { status: 400 });
    }

    if (file.size < 1500) {
      return NextResponse.json({ text: "" });
    }

    const openai = getOpenAI();
    const prompt =
      learningLanguage === "ja"
        ? "教師の発話を書き起こす。"
        : learningLanguage === "en"
          ? "Transcribe the teacher's speech."
          : "Transcribe the spoken lesson. Auto-detect English, Japanese, or Vietnamese.";

    const useLegacyWhisper = TRANSCRIBE_MODEL === "whisper-1";

    const result = await openai.audio.transcriptions.create({
      file,
      model: TRANSCRIBE_MODEL,
      ...(learningLanguage === "auto" ? {} : { language: learningLanguage }),
      prompt,
      response_format: "json",
      ...(useLegacyWhisper ? { temperature: 0 } : {}),
    });

    const text = String((result as { text?: string }).text ?? "").trim();

    if (!text || !isPlausibleTranscript(text, learningLanguage)) {
      return NextResponse.json({ text: "" });
    }

    return NextResponse.json({ text });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Transcription failed";
    const status = /429|rate limit|quota/i.test(message) ? 429 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
