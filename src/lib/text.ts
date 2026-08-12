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
 * Decide reply language from transcript text (+ optional UI preference).
 * Preference "en"/"ja" wins; "auto" uses script heuristics.
 */
export function detectReplyLanguage(
  text: string,
  preference: "en" | "ja" | "auto" = "auto",
): "en" | "ja" | "vi" {
  if (preference === "en" || preference === "ja") return preference;

  const t = text.trim();
  const latin = (t.match(/[A-Za-zÀ-ỹ]/g) ?? []).length;
  const japanese = (t.match(/[\u3040-\u30ff\u4e00-\u9faf]/g) ?? []).length;
  const vietnameseMarks = (t.match(
    /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/gi,
  ) ?? []).length;

  // Strong Japanese script → Japanese
  if (japanese >= 8 && japanese >= latin) return "ja";
  // Vietnamese diacritics dominate → Vietnamese
  if (vietnameseMarks >= 6 && vietnameseMarks * 2 >= latin) return "vi";
  // Default / Latin-heavy → English (most lessons)
  if (latin >= 3) return "en";
  if (japanese > 0 && latin === 0) return "ja";
  return "en";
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
