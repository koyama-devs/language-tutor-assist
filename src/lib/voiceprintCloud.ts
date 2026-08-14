"use client";

import { getFirebaseDb } from "@/lib/firebase";
import type { VoiceprintProfile } from "@/lib/voiceprint";
import { deleteDoc, doc, getDoc, setDoc } from "firebase/firestore";

function voiceprintRef(uid: string) {
  return doc(getFirebaseDb(), "users", uid, "profile", "voiceprint");
}

export async function fetchVoiceprintCloud(uid: string): Promise<VoiceprintProfile | null> {
  const snap = await getDoc(voiceprintRef(uid));
  if (!snap.exists()) return null;
  const data = snap.data() as VoiceprintProfile;
  if (!Array.isArray(data.embedding) || data.embedding.length < 64) return null;
  return {
    embedding: data.embedding,
    createdAt: Number(data.createdAt) || Date.now(),
    sampleSeconds: Number(data.sampleSeconds) || 0,
    verifiedAt: data.verifiedAt ? Number(data.verifiedAt) : undefined,
  };
}

export async function saveVoiceprintCloud(uid: string, profile: VoiceprintProfile): Promise<void> {
  await setDoc(
    voiceprintRef(uid),
    {
      embedding: profile.embedding,
      createdAt: profile.createdAt,
      sampleSeconds: profile.sampleSeconds,
      verifiedAt: profile.verifiedAt ?? null,
      updatedAt: Date.now(),
    },
    { merge: true },
  );
}

export async function deleteVoiceprintCloud(uid: string): Promise<void> {
  await deleteDoc(voiceprintRef(uid));
}
