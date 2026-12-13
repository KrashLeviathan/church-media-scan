import { useState } from "react";
import { signIn, signOut, type AccountState } from "../lib/account";
import { ChartIcon, GoogleIcon, LogOutIcon } from "./Icons";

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

/** The account part of the site menu: sign in, or who's signed in, their access, and sign out. */
export function AccountSection({ account, path }: { account: AccountState; path: string }) {
  if (account.status === "loading") {
    return (
      <section className="menu-section menu-account" aria-label="Account">
        <p className="muted">Checking sign-in…</p>
      </section>
    );
  }
  if (account.status === "signedOut") {
    return (
      <section className="menu-section menu-account" aria-label="Account">
        <p className="menu-note">{account.error ?? "Sign in to use the included AI, if an admin has given you access."}</p>
        <SignInButton />
      </section>
    );
  }

  const name = account.displayName || account.email;
  const session = account.session;
  return (
    <section className="menu-section menu-account" aria-label="Account">
      <div className="account-who">
        <Avatar name={name} photoURL={account.photoURL} size={40} />
        <div>
          <strong>{name}</strong>
          {account.displayName && <span className="muted">{account.email}</span>}
        </div>
      </div>
      <p className="menu-note">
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
          <a className="button secondary" href="/admin" aria-current={path === "/admin" ? "page" : undefined}>
            <ChartIcon size={16} />
            Admin
          </a>
        )}
        <button type="button" className="secondary" onClick={() => void signOut()}>
          <LogOutIcon size={16} />
          Sign out
        </button>
      </div>
    </section>
  );
}
