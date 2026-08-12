import { NextResponse } from "next/server";
import { ASSIST_MODEL, getOpenAI } from "@/lib/openai";
import { detectReplyLanguage } from "@/lib/text";
import type { AssistResult, LearningLanguage, ReplySuggestion } from "@/lib/types";

export const runtime = "nodejs";

type AssistBody = {
  teacherText: string;
  learningLanguage?: LearningLanguage;
  recentContext?: string[];
};

const TONES: Array<ReplySuggestion["tone"]> = ["natural", "developed", "formal"];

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

function normalizeTone(raw: unknown, index: number): ReplySuggestion["tone"] {
  const t = String(raw ?? "").toLowerCase();
  if (t === "natural" || t === "developed" || t === "formal") return t;
  if (t === "polite") return "formal";
  if (t === "short") return "natural";
  return TONES[index] ?? "natural";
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
      temperature: 0.55,
      max_tokens: 1200,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content: [
            "You help a Vietnamese learner reply to a tutor in a spoken lesson.",
            `HARD RULE: Write ALL suggestion replies in ${replyLangName} only.`,
            `Do NOT use Japanese if reply language is English. Do NOT use English if reply language is Japanese.`,
            "Return ONLY JSON:",
            '{"suggestions":[{"tone":"natural|developed|formal","english":"...","vietnamese":"..."}]}',
            "Exactly 3 suggestions.",
            "",
            `Field "english" = full spoken reply paragraph IN ${replyLangName} (keep key name "english").`,
            "- 4 to 7 sentences (about 80–150 words), spoken style",
            "- Structure: opening → main idea → example/detail → short closing",
            "- Directly answer/respond to what the teacher just said",
            "",
            "Tone meanings:",
            "- natural: friendly conversational extended answer",
            "- developed: richer answer with a concrete personal example",
            "- formal: more precise vocabulary, still speakable aloud",
            "",
            "vietnamese = short Vietnamese summary (1–2 sentences), NOT a full translation.",
            "Do not output one-liners.",
          ].join("\n"),
        },
        {
          role: "user",
          content: JSON.stringify({
            teacherJustSaid: teacherText,
            recentTurns: recentContext.slice(-3),
            mustReplyIn: replyLang,
            mustReplyInName: replyLangName,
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

    const suggestions: ReplySuggestion[] = (parsed.suggestions ?? [])
      .slice(0, 3)
      .map((s, i) => ({
        id: `s-${Date.now()}-${i}`,
        english: pickReply(s),
        vietnamese: String(s.vietnamese ?? s.vi ?? "").trim(),
        tone: normalizeTone(s.tone, i),
      }))
      .filter((s) => s.english.length > 40)
      // Drop clearly wrong-language suggestions when English is required
      .filter((s) => {
        if (replyLang !== "en") return true;
        const jp = (s.english.match(/[\u3040-\u30ff\u4e00-\u9faf]/g) ?? []).length;
        const lat = (s.english.match(/[A-Za-z]/g) ?? []).length;
        return lat >= jp * 2;
      });

    if (suggestions.length === 0) {
      const fallbackEn = [
        "Well, that's an interesting question. From my experience, I would say it really depends on the situation, but generally I try to stay positive and keep learning. For example, when I face a difficult topic, I break it into smaller parts and practice step by step. In addition, I usually ask for feedback so I can improve faster. That's why I believe consistent practice matters more than talent.",
        "To be honest, I have thought about this before. In my opinion, the most important point is to communicate clearly and give enough detail. For instance, instead of giving a very short answer, I prefer explaining my idea, adding a reason, and then sharing a short personal example. This helps the listener understand me better. Overall, I find that structured answers make conversations much smoother.",
        "I would approach it in a more careful way. Firstly, I would clarify what the question is asking. Then I would present my main view with supporting reasons. For example, I might talk about a real situation from study or daily life to make the answer more convincing. Finally, I would conclude with a brief summary of my opinion. This style feels closer to a strong IELTS Speaking response.",
      ];
      const fallbackVi = [
        "Trả lời mở rộng: nêu quan điểm, ví dụ, và kết lại bằng lý do.",
        "Trả lời kiểu IELTS: ý chính + lý do + ví dụ cá nhân.",
        "Trả lời trang trọng hơn: làm rõ câu hỏi, lập luận, rồi kết luận.",
      ];
      fallbackEn.forEach((line, i) => {
        suggestions.push({
          id: `s-fallback-${Date.now()}-${i}`,
          english: line,
          vietnamese: fallbackVi[i]!,
          tone: TONES[i]!,
        });
      });
    }

    const result: AssistResult = { suggestions: suggestions.slice(0, 3) };
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Assist failed";
    const status = /429|rate limit|quota/i.test(message) ? 429 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
