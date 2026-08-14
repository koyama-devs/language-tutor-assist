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
  if (replyLang === "ja") return 12;
  if (replyLang === "vi") return 18;
  return 24;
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
      temperature: 0.25,
      max_tokens: 280,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: [
            "Live lesson copilot for a Vietnamese student. Be fast and precise.",
            "Return ONLY JSON: {\"suggestions\":[{\"tone\":\"natural\",\"english\":\"...\",\"vietnamese\":\"...\"}]}",
            "",
            `Reply language MUST be ${replyLangName} in field "english". Never mix languages.`,
            "",
            "Accuracy rules:",
            "- Answer the teacher's actual question / prompt. Do not invent a generic essay.",
            "- If they asked a yes/no or choice, answer that first, then 1 short reason.",
            "- If they made a comment, react briefly then add one relevant point.",
            "- Use the FULL teacher turn, not only the last sentence.",
            "- Spoken student English/Japanese: 1–3 short sentences. No filler, no lecture.",
            "",
            "vietnamese = 1 short Vietnamese gloss of the reply (meaning only).",
            "Exactly 1 suggestion.",
          ].join("\n"),
        },
        {
          role: "user",
          content: JSON.stringify({
            teacherJustSaid: teacherText,
            recentTurns: recentContext.slice(-4),
            mustReplyIn: replyLangName,
            instruction: `One accurate spoken reply in ${replyLangName} to the full teacher turn.`,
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
