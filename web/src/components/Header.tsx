import type { AccountState } from "../lib/account";
import { AccountMenu } from "./AccountMenu";
import { BrandMark, ClockIcon, InfoIcon, SettingsIcon } from "./Icons";
import { ThemeSwitch } from "./ThemeSwitch";

export function Header({ onSettings, settingsOpen, account }: { onSettings?: () => void; settingsOpen?: boolean; account?: AccountState }) {
  return (
    <header className="header">
      <a className="brand" href="/">
        <BrandMark />
        <span className="brand-text">
          <span className="brand-name">Media Scan</span>
          <span className="brand-tag">A faith-informed content sanity check for parents</span>
        </span>
      </a>
      <div className="header-actions">
        <ThemeSwitch />
        <a className="button ghost" href="/about" aria-label="About this site">
          <InfoIcon size={16} />
          <span className="label">About</span>
        </a>
        <a className="button ghost" href="/history">
          <ClockIcon size={16} />
          <span className="label">History</span>
        </a>
        {onSettings && (
          <button type="button" className="ghost" onClick={onSettings} aria-expanded={settingsOpen}>
            <SettingsIcon size={16} />
            <span className="label">AI settings</span>
          </button>
        )}
        {account && <AccountMenu account={account} />}
      </div>
    </header>
  );
}
