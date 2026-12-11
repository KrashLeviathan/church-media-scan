import { useEffect, useState } from "react";
import { applyTheme, loadThemePref, saveThemePref, watchSystemTheme, type ThemePref } from "../lib/theme";
import { MonitorIcon, MoonIcon, SunIcon } from "./Icons";

const OPTIONS: { value: ThemePref; label: string; Icon: typeof SunIcon }[] = [
  { value: "light", label: "Light mode", Icon: SunIcon },
  { value: "dark", label: "Dark mode", Icon: MoonIcon },
  { value: "system", label: "Match my device", Icon: MonitorIcon },
];

export function ThemeSwitch() {
  const [pref, setPref] = useState<ThemePref>(loadThemePref);

  useEffect(() => {
    applyTheme(pref);
    saveThemePref(pref);
    return watchSystemTheme(pref);
  }, [pref]);

  return (
    <div className="theme-switch" role="group" aria-label="Color theme">
      {OPTIONS.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          title={label}
          aria-label={label}
          aria-pressed={pref === value}
          onClick={() => setPref(value)}
        >
          <Icon size={16} />
        </button>
      ))}
    </div>
  );
}
