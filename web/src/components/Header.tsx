export function Header({ onSettings, settingsOpen }: { onSettings?: () => void; settingsOpen?: boolean }) {
  return (
    <header className="header">
      <a className="brand" href="/">
        <img src="/favicon.svg" alt="" width={28} height={28} />
        <span>Media Scan for Parents</span>
      </a>
      {onSettings && (
        <button type="button" className="ghost" onClick={onSettings} aria-expanded={settingsOpen}>
          ⚙️ AI settings
        </button>
      )}
    </header>
  );
}
