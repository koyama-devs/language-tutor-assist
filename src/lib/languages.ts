import type { LearningLanguage, NativeLanguage } from "./types";

export const LANGUAGE_LABELS: Record<LearningLanguage | NativeLanguage, string> = {
  auto: "Auto",
  en: "English",
  ja: "日本語",
  vi: "Tiếng Việt",
};

export function learningLanguageName(code: LearningLanguage): string {
  return LANGUAGE_LABELS[code];
}
