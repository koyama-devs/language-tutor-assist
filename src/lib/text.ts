/** Normalize for near-duplicate detection. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isNearDuplicate(a: string, b: string): boolean {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.includes(nb) || nb.includes(na)) {
    const shorter = Math.min(na.length, nb.length);
    const longer = Math.max(na.length, nb.length);
    return shorter >= 12 && shorter / longer >= 0.72;
  }
  return false;
}

export function hasHangul(text: string): boolean {
  return /[\uac00-\ud7af]/.test(text);
}

export function hasKanaOrKanji(text: string): boolean {
  return /[\u3040-\u30ff\u4e00-\u9faf]/.test(text);
}

export function hasLatinLetters(text: string): boolean {
  return /[A-Za-zÀ-ỹ]/.test(text);
}

/**
 * Decide reply language primarily from what the teacher actually said.
 * Preference is only a tie-breaker when the transcript script is ambiguous.
 */
export function detectReplyLanguage(
  text: string,
  preference: "en" | "ja" | "auto" = "auto",
): "en" | "ja" | "vi" {
  const t = text.trim();
  const latin = (t.match(/[A-Za-zÀ-ỹ]/g) ?? []).length;
  const japanese = (t.match(/[\u3040-\u30ff\u4e00-\u9faf]/g) ?? []).length;
  const vietnameseMarks = (t.match(
    /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi,
  ) ?? []).length;

  // Strong teacher-script signals always win (do not force UI preference over JP/EN speech)
  if (japanese >= 3 && japanese >= Math.max(2, Math.floor(latin * 0.4))) return "ja";
  if (vietnameseMarks >= 6 && vietnameseMarks * 2 >= latin) return "vi";
  if (latin >= 6 && latin > japanese * 2) return "en";

  if (preference === "en" || preference === "ja") return preference;

  if (japanese > 0 && japanese >= latin) return "ja";
  if (latin >= 3) return "en";
  if (japanese > 0) return "ja";
  return "en";
}

/** True when reply text is clearly in the expected target language. */
export function matchesReplyLanguage(
  text: string,
  replyLang: "en" | "ja" | "vi",
): boolean {
  const t = text.trim();
  if (!t) return false;
  const latin = (t.match(/[A-Za-z]/g) ?? []).length;
  const japanese = (t.match(/[\u3040-\u30ff\u4e00-\u9faf]/g) ?? []).length;
  const vietnameseMarks = (t.match(
    /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi,
  ) ?? []).length;

  if (replyLang === "ja") {
    return japanese >= 8 && japanese >= latin;
  }
  if (replyLang === "en") {
    return latin >= 20 && latin >= japanese * 3;
  }
  if (replyLang === "vi") {
    return vietnameseMarks >= 4 || (latin >= 12 && japanese < 4);
  }
  return true;
}

/** Drop obvious wrong-language / garbage transcripts for the selected learning language. */
export function isPlausibleTranscript(
  text: string,
  learningLanguage: "en" | "ja" | "auto",
): boolean {
  const t = text.trim();
  if (t.length < 2) return false;

  // Common Whisper hallucinations on silence/noise
  const junk = [
    "thanks for watching",
    "thank you for watching",
    "subscribe",
    "mbc 뉴스",
    "시청해 주셔서",
  ];
  const lower = t.toLowerCase();
  if (junk.some((j) => lower.includes(j))) return false;

  if (learningLanguage === "auto") {
    if (hasHangul(t) && !hasKanaOrKanji(t) && !/[a-zA-ZÀ-ỹ]/.test(t)) return false;
    return true;
  }

  if (learningLanguage === "en") {
    if (hasHangul(t)) return false;
    const letters = t.replace(/[^a-zA-Z]/g, "");
    if (letters.length < 2) return false;
  }

  if (learningLanguage === "ja" && hasHangul(t) && !hasKanaOrKanji(t)) {
    return false;
  }

  return true;
}

export function sleep(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

export function parseRetryAfterMs(message: string): number | null {
  const match = message.match(/try again in (\d+(?:\.\d+)?)\s*s/i);
  if (!match) return null;
  return Math.ceil(Number(match[1]) * 1000) + 500;
}
