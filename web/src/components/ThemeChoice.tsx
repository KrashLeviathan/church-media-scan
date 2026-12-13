import { useEffect, useId, useState } from "react";
import { applyTheme, loadThemePref, saveThemePref, watchSystemTheme, type ThemePref } from "../lib/theme";
import { MonitorIcon, MoonIcon, SunIcon } from "./Icons";

const OPTIONS: { value: ThemePref; label: string; Icon: typeof SunIcon }[] = [
  { value: "light", label: "Light", Icon: SunIcon },
  { value: "dark", label: "Dark", Icon: MoonIcon },
  { value: "system", label: "Auto", Icon: MonitorIcon },
];

/** Light, dark, or the device's setting: a radio group, so arrow keys move between the choices. */
export function ThemeChoice() {
  const [pref, setPref] = useState<ThemePref>(loadThemePref);
  const name = useId();

  useEffect(() => {
    applyTheme(pref);
    saveThemePref(pref);
    return watchSystemTheme(pref);
  }, [pref]);

  return (
    <fieldset className="menu-section theme-choice">
      <legend>Appearance</legend>
      <div className="segmented">
        {OPTIONS.map(({ value, label, Icon }) => (
          <label key={value}>
            <input
              type="radio"
              name={name}
              value={value}
              checked={pref === value}
              onChange={() => setPref(value)}
              aria-describedby={value === "system" ? `${name}-auto` : undefined}
            />
            <Icon size={16} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <p className="menu-note" id={`${name}-auto`}>
        Auto matches your device's setting.
      </p>
    </fieldset>
  );
}
