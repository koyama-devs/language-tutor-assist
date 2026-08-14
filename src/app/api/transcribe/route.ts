import { getOpenAI, TRANSCRIBE_MODEL } from "@/lib/openai";
import { isPlausibleTranscript } from "@/lib/text";
import type { LearningLanguage } from "@/lib/types";
import { NextResponse } from "next/server";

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
        ? "日本語レッスン。先生の発話を一字一句正確に書き起こす。翻訳しない。漢字とかなを正しく。"
        : learningLanguage === "en"
          ? "English tutoring lesson. Transcribe the teacher's speech verbatim. Do not translate. Keep punctuation natural."
          : "Language lesson audio. Transcribe in the spoken language only (English, Japanese, or Vietnamese). Do not translate or mix languages.";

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
