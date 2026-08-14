"use client";

import type { User } from "firebase/auth";

type Props = {
  configured: boolean;
  ready: boolean;
  user: User | null;
  error: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
};

export function AuthBar({ configured, ready, user, error, onSignIn, onSignOut }: Props) {
  if (!configured) {
    return (
      <div className="auth-bar is-warn">
        Chưa cấu hình Firebase — thêm NEXT_PUBLIC_FIREBASE_* vào .env.local
      </div>
    );
  }

  if (!ready) {
    return <div className="auth-bar">Đang kiểm tra đăng nhập…</div>;
  }

  return (
    <div className="auth-bar">
      {user ? (
        <>
          <span className="auth-user">
            {user.photoURL ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={user.photoURL} alt="" className="auth-avatar" />
            ) : null}
            {user.displayName || user.email}
          </span>
          <button type="button" className="btn-tiny" onClick={onSignOut}>
            Đăng xuất
          </button>
        </>
      ) : (
        <>
          <span>Đăng nhập để lưu giọng theo tài khoản (dùng được trên mọi máy).</span>
          <button type="button" className="btn btn-primary" onClick={onSignIn}>
            Đăng nhập Google
          </button>
        </>
      )}
      {error ? <p className="auth-error">{error}</p> : null}
    </div>
  );
}
