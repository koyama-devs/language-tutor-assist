export type LearningLanguage = "en" | "ja" | "auto";
export type NativeLanguage = "vi";
export type AudioSource = "mic" | "system";

export type Utterance = {
  id: string;
  role: "teacher" | "you";
  sourceText: string;
  translatedText: string;
  createdAt: number;
  partial?: boolean;
};

export type ReplySuggestion = {
  id: string;
  english: string;
  followup?: string;
  keywords?: string[];
  vietnamese: string;
  tone: "natural" | "developed" | "formal" | "polite" | "short";
};

export type AssistResult = {
  suggestions: ReplySuggestion[];
};

export type SessionSettings = {
  learningLanguage: LearningLanguage;
  nativeLanguage: NativeLanguage;
  audioSource: AudioSource;
};
