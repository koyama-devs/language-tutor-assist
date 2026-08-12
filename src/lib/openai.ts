import OpenAI from "openai";

// Local Windows fix: AV/proxy SSL interception breaks Node certificate trust.
if (process.env.ALLOW_INSECURE_TLS === "1") {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
}

export function getOpenAI() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("Missing OPENAI_API_KEY. Copy .env.example to .env.local and add your key.");
  }
  return new OpenAI({ apiKey });
}

// Faster than whisper-1 for short lesson chunks (backoff on 429 still applies)
export const TRANSCRIBE_MODEL =
  process.env.OPENAI_TRANSCRIBE_MODEL ?? "gpt-4o-mini-transcribe";

export const ASSIST_MODEL = process.env.OPENAI_ASSIST_MODEL ?? "gpt-4o-mini";
