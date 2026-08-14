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

function pickKeywords(item: Record<string, unknown>): string[] {
  const raw = item.keywords ?? item.keys;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((k) => String(k ?? "").trim())
    .filter(Boolean)
    .slice(0, 6);
}

function minReplyChars(replyLang: "en" | "ja" | "vi"): number {
  if (replyLang === "ja") return 8;
  if (replyLang === "vi") return 10;
  return 12;
}

function languageFallback(replyLang: "en" | "ja" | "vi"): ReplySuggestion {
  if (replyLang === "ja") {
    return {
      id: `s-fallback-${Date.now()}`,
      english: "そうですね。私もそう思います。",
      followup: "先生はどうお考えですか。",
      keywords: ["経験", "理由", "例"],
      vietnamese: "Đồng ý ngắn, rồi hỏi lại ý thầy.",
      tone: "natural",
    };
  }
  if (replyLang === "vi") {
    return {
      id: `s-fallback-${Date.now()}`,
      english: "Dạ đúng ạ, em cũng nghĩ vậy.",
      followup: "Thầy nghĩ bước tiếp theo nên làm gì ạ?",
      keywords: ["lý do", "ví dụ", "kinh nghiệm"],
      vietnamese: "Đồng ý ngắn rồi hỏi tiếp.",
      tone: "natural",
    };
  }
  return {
    id: `s-fallback-${Date.now()}`,
    english: "Yes, I think so too.",
    followup: "What would you recommend I try next?",
    keywords: ["reason", "example", "experience"],
    vietnamese: "Đồng ý ngắn, rồi hỏi gợi ý tiếp theo.",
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
      temperature: 0.2,
      max_tokens: 220,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: [
            "Fast live-lesson copilot for a Vietnamese student. Be brief.",
            "Return ONLY JSON:",
            '{"suggestions":[{"tone":"natural","english":"...","followup":"...","keywords":["..."],"vietnamese":"..."}]}',
            "",
            `Field "english" and "followup" MUST be entirely in ${replyLangName}.`,
            "",
            "english = answer the teacher's main question/comment. 1 short spoken sentence (2 max). No essay.",
            "followup = exactly ONE follow-up question to continue the conversation.",
            "keywords = 3–5 useful words/phrases to expand the topic (same language as the reply).",
            "vietnamese = 1 short Vietnamese gloss of english + followup.",
            "Use the FULL teacher turn, not only the last sentence.",
            "Exactly 1 suggestion.",
          ].join("\n"),
        },
        {
          role: "user",
          content: JSON.stringify({
            teacherJustSaid: teacherText,
            recentTurns: recentContext.slice(-4),
            mustReplyIn: replyLangName,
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
        followup: String(s.followup ?? s.question ?? "").trim(),
        keywords: pickKeywords(s),
        vietnamese: String(s.vietnamese ?? s.vi ?? "").trim(),
        tone: "natural" as const,
      }))
      .filter((s) => s.english.length >= minChars);

    const langOk = suggestions.filter((s) => matchesReplyLanguage(s.english, replyLang));
    if (langOk.length > 0) suggestions = langOk;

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
