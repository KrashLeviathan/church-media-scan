import type { ReactNode } from "react";
import { reviewLinks } from "../lib/links";
import { LEVEL_INFO, LEVELS, type Level as ScanLevel } from "../lib/routing";
import type { MediaType, Source } from "../lib/schema";
import { LinkIcon } from "./Icons";

/** Pieces shared by the full guide and fast mode's quick check. */

export const LEVEL_LABEL = { none: "None", mild: "Mild", moderate: "Moderate", significant: "Significant", unknown: "Not verified" } as const;
export type Level = keyof typeof LEVEL_LABEL;

export const TYPE_LABEL = {
  book: "Book",
  movie: "Movie",
  tv: "TV show",
  game: "Video game",
  music: "Music",
  other: "Media",
} as const;

/** A four-step meter and a label, coloured by level. */
export function LevelBadge({ level }: { level: Level }) {
  return (
    <span className="level-wrap">
      <span className={`meter level-${level}`} aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
      </span>
      <span className={`level level-${level}`}>{LEVEL_LABEL[level]}</span>
    </span>
  );
}

/** Links to independent reviews, the pages the AI read, and the AI disclaimer. */
/** How thorough a guide is: the scan page's slider stop it was made at, as a small meter and its name. */
export function ThoroughnessTag({ level }: { level?: ScanLevel }) {
  if (!level || !LEVELS.includes(level)) return null;
  const info = LEVEL_INFO[level];
  return (
    <p className={`thoroughness${level <= 2 ? " quick" : ""}`} data-testid="thoroughness" title={info.summary}>
      <span className="thoroughness-meter" aria-hidden="true">
        {LEVELS.map((l) => (
          <i key={l} className={l <= level ? "on" : undefined} />
        ))}
      </span>
      <span>
        Thoroughness: <strong>{info.name}</strong>
        <span className="muted"> · {level} of {LEVELS.length}</span>
      </span>
    </p>
  );
}

export function MoreReviews({
  title,
  mediaType,
  sources,
  sourcesHeading,
  children,
}: {
  title: string;
  mediaType: MediaType;
  sources: Source[];
  sourcesHeading: string;
  children: ReactNode;
}) {
  const links = reviewLinks(title, mediaType);
  return (
    <section className="card meta">
      <div className="card-head">
        <span className="card-icon">
          <LinkIcon />
        </span>
        <h2>Check other reviews</h2>
      </div>
      <ul className="links">
        {links.map((l) => (
          <li key={l.href}>
            <a href={l.href} target="_blank" rel="noopener noreferrer">
              {l.label} ↗
            </a>
          </li>
        ))}
      </ul>
      {sources.length > 0 && (
        <>
          <h3 className="sources-head">{sourcesHeading}</h3>
          <ol className="sources">
            {sources.map((s) => (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noopener noreferrer">
                  {s.title} ↗
                </a>
              </li>
            ))}
          </ol>
        </>
      )}
      <p className="disclaimer">{children}</p>
    </section>
  );
}

export function CrossIcon() {
  return (
    <svg
      width={20}
      height={20}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 3v18M6.5 8.5h11" />
    </svg>
  );
}
