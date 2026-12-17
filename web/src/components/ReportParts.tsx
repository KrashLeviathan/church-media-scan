import type { ReactNode } from "react";
import { reviewLinks } from "../lib/links";
import { LEVEL_INFO, LEVELS, type Level as ScanLevel } from "../lib/routing";
import { formatDate } from "../lib/saved";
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

/**
 * Below the bottom line: how thorough the guide is (the slider stop it was made at, as a small meter
 * and its name) and, across from it, when a saved guide expires. Older guides have no stop.
 */
export function GuideMeta({ level, expiresAt }: { level?: ScanLevel; expiresAt?: string }) {
  const info = level && LEVELS.includes(level) ? LEVEL_INFO[level] : null;
  if (!info && !expiresAt) return null;
  return (
    <div className="guide-meta">
      {info && level && (
        <p className="thoroughness" data-testid="thoroughness" title={info.summary}>
          <span className="thoroughness-meter" aria-hidden="true">
            {LEVELS.map((l) => (
              <i key={l} className={l <= level ? "on" : undefined} />
            ))}
          </span>
          <span>
            <span className="visually-hidden">Thoroughness: </span>
            <strong>{info.name}</strong>
          </span>
        </p>
      )}
      {expiresAt && (
        <p className="expires" data-testid="guide-expires">
          <span aria-hidden="true">Expires {formatDate(expiresAt)}</span>
          <span className="visually-hidden">This content expires on {formatDate(expiresAt)}</span>
        </p>
      )}
    </div>
  );
}

/** Links to independent reviews, the pages the AI read, and the AI disclaimer. */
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
