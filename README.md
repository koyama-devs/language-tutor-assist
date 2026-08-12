# Language Tutor Assist

Realtime assistant for language lessons with a tutor.

## What it does

1. **Listens** to your teacher via microphone (default) or tab/system audio (Zoom/Meet)
2. **Transcribes** speech into the learning language (English first; Japanese experimental)
3. **Translates** into Vietnamese
4. **Suggests** 3 short spoken replies you can read and say aloud

## Setup

```bash
cd language-tutor-assist
npm install
copy .env.example .env.local
```

Add your OpenAI API key to `.env.local`:

```
OPENAI_API_KEY=sk-...
```

Then:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## How to use in a lesson

1. Choose **English** (or Japanese)
2. Choose audio source:
   - **Microphone** — in-person, or when the teacher’s voice comes through speakers into your mic
   - **Tab / System audio** — online class: share the Meet/Zoom tab and enable **Share tab audio**
3. Click **Bắt đầu nghe**
4. Watch the three columns: teacher text → Vietnamese → reply suggestions
5. Pick a suggestion and speak it to your teacher

## Notes

- Chunks are sent after short pauses (~0.9s silence) or every ~3.5s of speech
- Keep the browser tab focused; grant mic/share permissions when prompted
- Only use this if recording/transcribing the lesson is allowed
- Designed to expand to more languages later (`en` / `ja` already selectable)

## Stack

- Next.js 15 + TypeScript
- OpenAI transcription (`gpt-4o-mini-transcribe`) + chat (`gpt-4o-mini`) for translate/suggest
