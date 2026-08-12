import { ASSIST_MODEL, getOpenAI } from "@/lib/openai";
import { detectReplyLanguage, matchesReplyLanguage } from "@/lib/text";
import type { AssistResult, LearningLanguage, ReplySuggestion } from "@/lib/types";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

type AssistBody = {
  teacherText: string;
  learningLanguage?: LearningLanguage;
  recentContext?: string[];
};

const LANG_NAME = {
  en: "English",
  ja: "Japanese",
  vi: "Vietnamese",
} as const;

function pickReply(item: Record<string, unknown>): string {
  for (const key of ["english", "reply", "text", "answer", "suggestion"]) {
    const value = item[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function minReplyChars(replyLang: "en" | "ja" | "vi"): number {
  if (replyLang === "ja") return 40;
  if (replyLang === "vi") return 50;
  return 80;
}

function languageFallback(replyLang: "en" | "ja" | "vi"): ReplySuggestion {
  if (replyLang === "ja") {
    return {
      id: `s-fallback-${Date.now()}`,
      english:
        "そうですね。おっしゃる通りだと思います。私の場合は、まずポイントを整理してから、自分の経験を交えてお答えするようにしています。例えば、似た状況では段階的に練習して、少しずつ確認しながら進めるとうまくいきやすいです。ですので、焦らず丁寧に取り組むのが大切だと感じています。",
      vietnamese:
        "Đồng ý với thầy, nêu cách mình xử lý kèm ví dụ thực tế, rồi kết bằng thái độ học tập.",
      tone: "natural",
    };
  }
  if (replyLang === "vi") {
    return {
      id: `s-fallback-${Date.now()}`,
      english:
        "Dạ đúng ạ. Theo em thì nên trả lời rõ ý chính trước, rồi thêm lý do và một ví dụ ngắn từ trải nghiệm của mình. Như vậy thầy sẽ dễ hiểu hơn và cuộc trò chuyện cũng tự nhiên hơn.",
      vietnamese: "Trả lời rõ ý chính + lý do + ví dụ ngắn.",
      tone: "natural",
    };
  }
  return {
    id: `s-fallback-${Date.now()}`,
    english:
      "That's a good point. From my experience, I would start with a clear main idea, then explain my reason, and add a short personal example so the answer feels natural. For instance, when I practice speaking, I try to structure my reply this way because it helps the listener follow me easily. Overall, I think a clear and complete answer works better than a very short one.",
    vietnamese:
      "Nêu ý chính, giải thích lý do, thêm ví dụ ngắn, rồi kết lại tự nhiên.",
    tone: "natural",
  };
}

export async function POST(request: Request) {
  try {
    if (process.env.ALLOW_INSECURE_TLS === "1") {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    }

    const body = (await request.json()) as AssistBody;
    const teacherText = body.teacherText?.trim();
    const learningLanguage: LearningLanguage = body.learningLanguage ?? "auto";
    const recentContext = body.recentContext ?? [];

    if (!teacherText) {
      return NextResponse.json({ error: "Missing teacherText" }, { status: 400 });
    }

    const replyLang = detectReplyLanguage(teacherText, learningLanguage);
    const replyLangName = LANG_NAME[replyLang];

    const openai = getOpenAI();

    const completion = await openai.chat.completions.create({
      model: ASSIST_MODEL,
      temperature: 0.4,
      max_tokens: 700,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: [
            "You help a Vietnamese learner reply aloud to a tutor during a live lesson.",
            "Return ONLY one high-quality suggestion as JSON:",
            '{"suggestions":[{"tone":"natural","english":"...","vietnamese":"..."}]}',
            "",
            `LANGUAGE LOCK (critical):`,
            `- Detected teacher language / required reply language: ${replyLangName} (${replyLang}).`,
            `- Field "english" MUST be entirely in ${replyLangName}.`,
            `- If teacher spoke Japanese, write Japanese only (natural spoken です/ます unless teacher used casual).`,
            `- If teacher spoke English, write English only.`,
            `- NEVER mix English and Japanese in the reply body.`,
            `- NEVER answer Japanese teacher speech in English, or English teacher speech in Japanese.`,
            "",
            "Quality bar for the single reply:",
            "- Directly and completely address what the teacher just said (question, prompt, or comment).",
            "- Sound like a strong student speaking aloud: clear, coherent, natural.",
            replyLang === "ja"
              ? "- Japanese: 3–6 sentences, natural spoken Japanese, accurate grammar/particles/keigo level."
              : "- English: 3–6 sentences (~60–120 words), natural spoken English with idea → reason → brief example.",
            "- Prefer precision and correctness over length or fancy vocabulary.",
            "",
            "vietnamese = short Vietnamese gloss (1–2 sentences) of the reply meaning. Not a word-for-word translation dump.",
            "Output exactly 1 suggestion object in the array.",
          ].join("\n"),
        },
        {
          role: "user",
          content: JSON.stringify({
            teacherJustSaid: teacherText,
            recentTurns: recentContext.slice(-3),
            mustReplyIn: replyLang,
            mustReplyInName: replyLangName,
            instruction:
              `Reply in ${replyLangName} only. One excellent spoken answer.`,
          }),
        },
      ],
    });

    const raw = completion.choices[0]?.message?.content ?? "{}";
    let parsed: { suggestions?: Array<Record<string, unknown>> };
    try {
      parsed = JSON.parse(raw) as typeof parsed;
    } catch {
      return NextResponse.json({ error: "Assist returned invalid JSON", raw }, { status: 502 });
    }

    const minChars = minReplyChars(replyLang);
    let suggestions: ReplySuggestion[] = (parsed.suggestions ?? [])
      .slice(0, 1)
      .map((s, i) => ({
        id: `s-${Date.now()}-${i}`,
        english: pickReply(s),
        vietnamese: String(s.vietnamese ?? s.vi ?? "").trim(),
        tone: "natural" as const,
      }))
      .filter((s) => s.english.length >= minChars)
      .filter((s) => matchesReplyLanguage(s.english, replyLang));

    if (suggestions.length === 0) {
      suggestions = [languageFallback(replyLang)];
    }

    const result: AssistResult = { suggestions: suggestions.slice(0, 1) };
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Assist failed";
    const status = /429|rate limit|quota/i.test(message) ? 429 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
