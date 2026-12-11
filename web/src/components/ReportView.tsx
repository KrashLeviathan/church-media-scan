import { reviewLinks } from "../lib/links";
import type { Report } from "../lib/schema";
import { AlertIcon, ChatIcon, HeartIcon, LinkIcon, MEDIA_ICON, ShieldIcon } from "./Icons";

const LEVEL_LABEL = { none: "None", mild: "Mild", moderate: "Moderate", significant: "Significant", unknown: "Not verified" } as const;
const TYPE_LABEL = {
  book: "Book",
  movie: "Movie",
  tv: "TV show",
  game: "Video game",
  music: "Music",
  other: "Media",
} as const;

/**
 * Renders a report. Reports may come from a shared link (untrusted input), so
 * everything is rendered as plain text through React; no HTML is ever injected.
 */
export function ReportView({ report, generatedAt, model }: { report: Report; generatedAt?: string; model?: string }) {
  const { media, audience, worldview } = report;
  const links = reviewLinks(media.title, media.mediaType);
  const TypeIcon = MEDIA_ICON[media.mediaType] ?? MEDIA_ICON.other;

  return (
    <article className="report" data-testid="report">
      <section className="card report-hero">
        <p className="eyebrow">
          <span className="type-chip">
            <TypeIcon size={14} />
            {TYPE_LABEL[media.mediaType]}
          </span>
          {media.year && <span>{media.year}</span>}
          {audience.officialRating && <span>· {audience.officialRating}</span>}
        </p>
        <h1>{media.title}</h1>
        {media.creator && <p className="byline">by {media.creator}</p>}
        <p className="summary">{media.summary}</p>
        <div className="bottom-line">
          <div>
            <h2>Bottom line</h2>
            <p className="verdict">{report.bottomLine}</p>
            <p className="age">{audience.ageNote}</p>
          </div>
          <div className="age-badge" aria-label={`Suggested age: ${audience.suggestedMinimumAge} and up`}>
            <div>
              <strong>{audience.suggestedMinimumAge}+</strong>
              <span>Ages</span>
            </div>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <span className="card-icon">
            <ShieldIcon />
          </span>
          <h2>What's in it</h2>
        </div>
        <ul className="content-areas">
          {report.contentAreas.map((c) => (
            <li key={c.category}>
              <div className="content-head">
                <span>{c.category}</span>
                <span className="level-wrap">
                  <span className={`meter level-${c.level}`} aria-hidden="true">
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                  <span className={`level level-${c.level}`}>{LEVEL_LABEL[c.level]}</span>
                </span>
              </div>
              <p>{c.details}</p>
              {c.evidence && <p className="evidence">Source: {c.evidence}</p>}
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <div className="card-head">
          <span className="card-icon gold">
            <CrossIcon />
          </span>
          <h2>Through a Christian lens</h2>
        </div>
        <p className="overview">{worldview.overview}</p>
        <div className="lens">
          <div className="lens-col good-col">
            <h3 className="good">
              <HeartIcon size={18} />
              Worth celebrating
            </h3>
            <PointList points={worldview.positives} empty="Nothing specific noted." />
          </div>
          <div className="lens-col caution-col">
            <h3 className="caution">
              <AlertIcon size={18} />
              Worth discussing
            </h3>
            <PointList points={worldview.concerns} empty="No significant concerns noted." />
          </div>
        </div>
      </section>

      {report.discussionQuestions.length > 0 && (
        <section className="card">
          <div className="card-head">
            <span className="card-icon good">
              <ChatIcon />
            </span>
            <h2>Talk about it</h2>
          </div>
          <ol className="questions">
            {report.discussionQuestions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ol>
        </section>
      )}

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
        {report.sources.length > 0 && (
          <>
            <h3 className="sources-head">Pages the AI read for this guide</h3>
            <ol className="sources">
              {report.sources.map((s) => (
                <li key={s.url}>
                  <a href={s.url} target="_blank" rel="noopener noreferrer">
                    {s.title} ↗
                  </a>
                </li>
              ))}
            </ol>
          </>
        )}
        <p className="disclaimer">
          AI-generated guide (confidence: {report.confidence}
          {model && `, ${model}`}
          {generatedAt && `, ${new Date(generatedAt).toLocaleDateString()}`}). AI can make mistakes, so please preview
          the media yourself or read a trusted review before deciding.
          {report.caveats && ` Notes: ${report.caveats}`}
        </p>
      </section>
    </article>
  );
}

function CrossIcon() {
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

function PointList({ points, empty }: { points: Report["worldview"]["positives"]; empty: string }) {
  if (points.length === 0) return <p className="muted">{empty}</p>;
  return (
    <ul className="points">
      {points.map((p, i) => (
        <li key={i}>
          <strong>{p.theme}</strong>
          <span> {p.explanation}</span>
          {p.scripture && <span className="scripture"> ({p.scripture})</span>}
        </li>
      ))}
    </ul>
  );
}
