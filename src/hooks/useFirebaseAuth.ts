"use client";

import { getFirebaseAuth, isFirebaseConfigured } from "@/lib/firebase";
import {
    GoogleAuthProvider,
    onAuthStateChanged,
    signInWithPopup,
    signOut,
    type User,
} from "firebase/auth";
import { useEffect, useState } from "react";

export function useFirebaseAuth() {
  const configured = isFirebaseConfigured();
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(!configured);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!configured) {
      setReady(true);
      return;
    }
    const auth = getFirebaseAuth();
    const unsub = onAuthStateChanged(auth, (next) => {
      setUser(next);
      setReady(true);
    });
    return () => unsub();
  }, [configured]);

  const signInGoogle = async () => {
    setError(null);
    try {
      const auth = getFirebaseAuth();
      await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Đăng nhập Google thất bại");
    }
  };

  const signOutUser = async () => {
    setError(null);
    try {
      await signOut(getFirebaseAuth());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Đăng xuất thất bại");
    }
  };

  return { configured, ready, user, error, setError, signInGoogle, signOutUser };
}
