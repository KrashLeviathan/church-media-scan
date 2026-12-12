import { useEffect, useId, useRef, useState } from "react";
import { signIn, signOut, type AccountState } from "../lib/account";
import { ChartIcon, GoogleIcon, LogOutIcon, UserIcon } from "./Icons";

export function Avatar({ name, photoURL, size = 28 }: { name: string; photoURL: string | null; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (photoURL && !broken) {
    return <img className="avatar" src={photoURL} alt="" width={size} height={size} onError={() => setBroken(true)} />;
  }
  return (
    <span className="avatar initial" style={{ width: size, height: size }} aria-hidden="true">
      {(name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}

export function SignInButton({ className = "secondary", label = "Sign in with Google" }: { className?: string; label?: string }) {
  return (
    <button type="button" className={`${className} google`} onClick={() => void signIn()}>
      <GoogleIcon size={16} />
      <span className="label">{label}</span>
    </button>
  );
}

/** The header's sign-in button, or the signed-in person's menu. */
export function AccountMenu({ account }: { account: AccountState }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  if (account.status === "loading") return null;
  if (account.status === "signedOut") {
    return (
      <button type="button" className="ghost" onClick={() => void signIn()}>
        <UserIcon size={16} />
        <span className="label">Sign in</span>
      </button>
    );
  }

  const name = account.displayName || account.email;
  const session = account.session;
  return (
    <div className="account" ref={ref}>
      <button
        type="button"
        className="ghost account-button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`Account: ${account.email}`}
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar name={name} photoURL={account.photoURL} size={22} />
      </button>
      {open && (
        <div className="account-panel card" id={id}>
          <div className="account-who">
            <Avatar name={name} photoURL={account.photoURL} size={36} />
            <div>
              <strong>{name}</strong>
              {account.displayName && <span className="muted">{account.email}</span>}
            </div>
          </div>
          <p className="account-access">
            {account.error
              ? account.error
              : !session
                ? "Checking your access…"
                : session.isAdmin
                  ? "Admin. You can use the included AI."
                  : session.allowed
                    ? "You can use the included AI."
                    : "No access to the included AI yet. Ask an admin."}
          </p>
          <div className="account-actions">
            {session?.isAdmin && (
              <a className="button secondary" href="/admin">
                <ChartIcon size={16} />
                Admin
              </a>
            )}
            <button type="button" className="secondary" onClick={() => void signOut().then(() => setOpen(false))}>
              <LogOutIcon size={16} />
              Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
