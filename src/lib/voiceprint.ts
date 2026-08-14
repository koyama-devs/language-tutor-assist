"use client";

const STORAGE_KEY = "lta-voiceprint-v1";
const MODEL_ID = "Xenova/wavlm-base-plus-sv";
/** Cosine similarity at/above this → treat as enrolled student voice. */
export const VOICE_MATCH_THRESHOLD = 0.78;
export const EMBED_SAMPLE_RATE = 16000;

export type VoiceprintProfile = {
  embedding: number[];
  createdAt: number;
  sampleSeconds: number;
  /** Set once recognition is confirmed; training UI stays hidden afterward. */
  verifiedAt?: number;
};

type Embedder = {
  ready: Promise<void>;
  embed: (audio16k: Float32Array) => Promise<Float32Array>;
};

let embedderPromise: Promise<Embedder> | null = null;

function cosineSim(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na <= 0 || nb <= 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function meanEmbedding(vectors: Float32Array[]): Float32Array {
  if (vectors.length === 0) return new Float32Array(0);
  const dim = vectors[0]!.length;
  const out = new Float32Array(dim);
  for (const v of vectors) {
    for (let i = 0; i < dim; i++) out[i]! += v[i]!;
  }
  for (let i = 0; i < dim; i++) out[i]! /= vectors.length;
  return out;
}

export function downsampleToRate(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    out[i] = input[Math.floor(i * ratio)] ?? 0;
  }
  return out;
}

export function loadVoiceprint(): VoiceprintProfile | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as VoiceprintProfile;
    if (!Array.isArray(parsed.embedding) || parsed.embedding.length < 64) return null;
    // Legacy profiles (saved before verifiedAt) count as already confirmed once.
    if (!parsed.verifiedAt) {
      const migrated = { ...parsed, verifiedAt: parsed.createdAt || Date.now() };
      saveVoiceprint(migrated);
      return migrated;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveVoiceprint(profile: VoiceprintProfile): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
}

export function clearVoiceprint(): void {
  localStorage.removeItem(STORAGE_KEY);
}

export function isVoiceprintReady(profile: VoiceprintProfile | null): boolean {
  return Boolean(profile?.embedding && profile.embedding.length >= 64 && profile.verifiedAt);
}

export function markVoiceprintVerified(profile: VoiceprintProfile): VoiceprintProfile {
  const next = { ...profile, verifiedAt: Date.now() };
  saveVoiceprint(next);
  return next;
}

async function createEmbedder(): Promise<Embedder> {
  const transformers = await import("@huggingface/transformers");
  const AutoProcessor = transformers.AutoProcessor;
  const AutoModel = transformers.AutoModel;
  if (!AutoProcessor || !AutoModel) {
    throw new Error("Transformers.js thiếu AutoProcessor/AutoModel");
  }

  const processor = await AutoProcessor.from_pretrained(MODEL_ID);
  const model = await AutoModel.from_pretrained(MODEL_ID);

  return {
    ready: Promise.resolve(),
    embed: async (audio16k: Float32Array) => {
      const inputs = await processor(audio16k);
      const output = (await model(inputs)) as {
        embeddings?: { data?: ArrayLike<number> };
        data?: ArrayLike<number>;
      };
      const raw = output.embeddings?.data ?? output.data;
      if (!raw) throw new Error("Model không trả embedding");
      return raw instanceof Float32Array ? raw : new Float32Array(raw as ArrayLike<number>);
    },
  };
}

export function getVoiceEmbedder(): Promise<Embedder> {
  if (!embedderPromise) {
    embedderPromise = createEmbedder().catch((err) => {
      embedderPromise = null;
      throw err;
    });
  }
  return embedderPromise;
}

export async function computeEmbedding(audio16k: Float32Array): Promise<Float32Array> {
  if (audio16k.length < EMBED_SAMPLE_RATE * 0.4) {
    throw new Error("Đoạn âm thanh quá ngắn để nhận diện giọng");
  }
  const embedder = await getVoiceEmbedder();
  return embedder.embed(audio16k);
}

export async function enrollFromClips(
  clips16k: Float32Array[],
  sampleSeconds: number,
): Promise<VoiceprintProfile> {
  const vectors: Float32Array[] = [];
  for (const clip of clips16k) {
    vectors.push(await computeEmbedding(clip));
  }
  const merged = meanEmbedding(vectors);
  // Draft only — persist after markVoiceprintVerified().
  return {
    embedding: Array.from(merged),
    createdAt: Date.now(),
    sampleSeconds,
  };
}

export async function scoreAgainstVoiceprint(
  audio16k: Float32Array,
  profile: VoiceprintProfile,
): Promise<number> {
  const emb = await computeEmbedding(audio16k);
  return cosineSim(emb, profile.embedding);
}

export async function isEnrolledStudentVoice(
  audio16k: Float32Array,
  profile: VoiceprintProfile | null,
  threshold = VOICE_MATCH_THRESHOLD,
): Promise<{ matched: boolean; score: number }> {
  if (!profile) return { matched: false, score: 0 };
  try {
    const score = await scoreAgainstVoiceprint(audio16k, profile);
    return { matched: score >= threshold, score };
  } catch {
    return { matched: false, score: 0 };
  }
}
