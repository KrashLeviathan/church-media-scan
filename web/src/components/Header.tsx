import { useEffect, useId, useRef, useState, type ComponentType } from "react";
import type { AccountState } from "../lib/account";
import { newResults, useScans } from "../lib/scans";
import { AccountSection, Avatar } from "./AccountMenu";
import { BrandMark, CameraIcon, ChevronDownIcon, ClockIcon, CloseIcon, InfoIcon, MenuIcon, SettingsIcon } from "./Icons";
import { ThemeChoice } from "./ThemeChoice";

interface HeaderProps {
  /** On the scan page: opens and closes the AI settings panel in place. Elsewhere AI settings is a link to it. */
  onSettings?: () => void;
  settingsOpen?: boolean;
  /** Omitted on pages that must not load sign-in (e.g. a guide packed into a link's fragment). */
  account?: AccountState;
  /** The page to mark as current in the nav, when it isn't the address (a guide in the scan flow is at /r/<key>). */
  path?: string;
}

const PAGES: { href: string; label: string; Icon: ComponentType<{ size?: number }> }[] = [
  { href: "/", label: "Scan", Icon: CameraIcon },
  { href: "/history", label: "History", Icon: ClockIcon },
  { href: "/about", label: "About", Icon: InfoIcon },
];

const currentPath = () => window.location.pathname.replace(/\/+$/, "") || "/";

/**
 * The site header. Wide screens show the pages as text links, AI settings, and a menu for the account
 * and the color theme. Narrow screens fold all of it into the one menu.
 */
export function Header({ onSettings, settingsOpen = false, account, path = currentPath() }: HeaderProps) {
  // Finished background scans not opened yet: a count on History, and a dot on the menu that holds it on phones.
  const fresh = newResults(useScans(account)).length;
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="header">
        <a className="brand" href="/">
          <BrandMark />
          <span className="brand-text">
            <span className="brand-name">Media Scan</span>
            <span className="brand-tag">Quick content checks for Christian parents</span>
          </span>
        </a>
        <nav className="nav wide-only" aria-label="Main">
          <ul>
            {PAGES.map(({ href, label }) => (
              <li key={href}>
                <a href={href} aria-current={path === href ? "page" : undefined}>
                  {label}
                  {href === "/history" && <NewCount count={fresh} />}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="header-end">
          <span className="wide-only">
            <SettingsItem onSettings={onSettings} settingsOpen={settingsOpen} className="nav-action" />
          </span>
          <SiteMenu path={path} account={account} onSettings={onSettings} settingsOpen={settingsOpen} fresh={fresh} />
        </div>
      </header>
    </>
  );
}

/** How many finished guides are waiting in History, unopened. */
function NewCount({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span className="new-count" data-testid="new-count">
      {count}
      <span className="visually-hidden"> new</span>
    </span>
  );
}

/** AI settings: a toggle on the scan page, a link to it everywhere else. */
function SettingsItem({
  onSettings,
  settingsOpen,
  className,
  onChoose,
}: Pick<HeaderProps, "onSettings" | "settingsOpen"> & { className: string; onChoose?: () => void }) {
  const content = (
    <>
      <SettingsIcon size={className === "menu-item" ? 20 : 18} />
      <span>AI settings</span>
    </>
  );
  if (!onSettings) {
    return (
      <a className={className} href="/?settings">
        {content}
      </a>
    );
  }
  return (
    <button
      type="button"
      className={className}
      aria-expanded={settingsOpen}
      onClick={() => {
        onChoose?.();
        onSettings();
      }}
    >
      {content}
    </button>
  );
}

function SiteMenu({ path, account, onSettings, settingsOpen, fresh }: HeaderProps & { path: string; fresh: number }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  /** Closes the menu and puts focus back on its button, so it isn't lost with the hidden panel. */
  function close() {
    setOpen(false);
    buttonRef.current?.focus();
  }

  const signedIn = account?.status === "signedIn" ? account : null;
  // While a saved sign-in is restored, draw the avatar of whoever was signed in here last, so the
  // button keeps its size instead of showing "Menu" first and then shrinking to the avatar.
  const avatar = signedIn
    ? { name: signedIn.displayName || signedIn.email, photoURL: signedIn.photoURL }
    : account?.status === "loading"
      ? account.hint
      : null;
  return (
    <>
      <div
        className="menu"
        ref={wrapRef}
        onBlur={(e) => {
          // Tabbing out of the menu closes it. (Clicks elsewhere are handled above.)
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false);
        }}
      >
        <button
          ref={buttonRef}
          type="button"
          className={`menu-button${avatar ? " with-avatar" : ""}`}
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={
            signedIn ? `Menu, signed in as ${signedIn.email}${fresh ? `, ${fresh} new in History` : ""}` : undefined
          }
          onClick={() => setOpen((o) => !o)}
        >
          {avatar ? (
            <Avatar key={avatar.photoURL ?? avatar.name} name={avatar.name} photoURL={avatar.photoURL} size={28} />
          ) : open ? (
            <CloseIcon size={20} />
          ) : (
            <MenuIcon size={20} />
          )}
          <span className="menu-label">Menu</span>
          <ChevronDownIcon className="menu-chevron" size={16} />
          {fresh > 0 && <span className="menu-dot narrow-only" data-testid="menu-dot" aria-hidden="true" />}
        </button>
        <div className="menu-panel" id={panelId} hidden={!open}>
          <nav className="menu-nav narrow-only" aria-label="Main">
            <ul>
              {PAGES.map(({ href, label, Icon }) => (
                <li key={href}>
                  <a className="menu-item" href={href} aria-current={path === href ? "page" : undefined}>
                    <Icon size={20} />
                    <span>{label}</span>
                    {href === "/history" && <NewCount count={fresh} />}
                  </a>
                </li>
              ))}
              <li>
                <SettingsItem onSettings={onSettings} settingsOpen={settingsOpen} className="menu-item" onChoose={close} />
              </li>
            </ul>
          </nav>
          {account && <AccountSection account={account} path={path} />}
          <ThemeChoice />
        </div>
      </div>
      <div className="menu-scrim" hidden={!open} aria-hidden="true" />
    </>
  );
}
