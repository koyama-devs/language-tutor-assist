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
    return shorter >= 12 && shorter / longer >= 0.85;
  }
  return false;
}

/** Join consecutive captions the way Meet does (extend / overlap-stitch). */
export function stitchTranscript(prev: string, next: string): string {
  const a = prev.trim();
  const b = next.trim();
  if (!a) return b;
  if (!b) return a;

  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (na === nb) return a;
  if (isRepeatHallucination(b) && !isRepeatHallucination(a)) return a;
  if (nb.includes(na) && b.length >= a.length && !isRepeatHallucination(b)) return b;
  if (na.includes(nb)) return a;

  // Don't glue the same short filler (はい はい はい…).
  const aTail = a.split(/\s+/).at(-1) ?? "";
  if (normalizeText(aTail) === nb && nb.length <= 8) return a;

  const aWords = a.split(/\s+/);
  const bWords = b.split(/\s+/);
  const max = Math.min(aWords.length, bWords.length, 12);
  for (let i = max; i >= 2; i--) {
    if (
      normalizeText(aWords.slice(-i).join(" ")) ===
      normalizeText(bWords.slice(0, i).join(" "))
    ) {
      return [...aWords, ...bWords.slice(i)].join(" ");
    }
  }
  return `${a} ${b}`;
}

/** Collapse "はい はい はい" / "はいはいはい" into one token. */
export function collapseRepeatLoops(text: string): string {
  let t = text.trim().replace(/\s+/g, " ");
  t = t.replace(/([\p{L}\p{N}]{1,12})(?:\s+\1){2,}/gu, "$1");
  t = t.replace(/(.{1,8})\1{2,}/gu, "$1");
  return t.trim();
}

/** Silence/noise STT loops (はいはい…, yeah yeah yeah). */
export function isRepeatHallucination(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  const packed = t.replace(/\s+/g, "");
  if (packed.length >= 6 && /^(.{1,8})\1{2,}$/u.test(packed)) return true;

  const parts = t.split(/[\s、。,.!?]+/).filter(Boolean);
  if (parts.length >= 4) {
    const first = normalizeText(parts[0]!);
    if (first && parts.every((p) => normalizeText(p) === first)) return true;
    const counts = new Map<string, number>();
    for (const p of parts) {
      const k = normalizeText(p);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const top = Math.max(...counts.values());
    if (top >= 4 && top / parts.length >= 0.7) return true;
  }

  const collapsed = collapseRepeatLoops(t);
  return collapsed.length >= 2 && t.length >= Math.max(12, collapsed.length * 4);
}

export function sanitizeCaption(text: string): string {
  const t = text.trim();
  if (t.length < 2) return "";
  if (isRepeatHallucination(t)) return "";
  return collapseRepeatLoops(t);
}

const FILLER_RE =
  /^(はい+|うん+|ええ+|ああ+|あー+|hai+|yeah+|yes+|yep+|uh+|um+|hmm+|ok+|okay+)$/i;

export function isShortFiller(text: string): boolean {
  const t = normalizeText(collapseRepeatLoops(text)).replace(/\s+/g, "");
  return t.length > 0 && t.length <= 8 && FILLER_RE.test(t);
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
  if (isRepeatHallucination(t)) return false;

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
