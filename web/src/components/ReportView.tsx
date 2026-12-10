import { reviewLinks } from "../lib/links";
import type { Report } from "../lib/schema";

const LEVEL_LABEL = { none: "None", mild: "Mild", moderate: "Moderate", significant: "Significant" } as const;
const TYPE_LABEL = { book: "Book", movie: "Movie", tv: "TV show", game: "Video game", music: "Music", other: "Media" } as const;

/**
 * Renders a report. Reports may come from a shared link (untrusted input), so
 * everything is rendered as plain text through React; no HTML is ever injected.
 */
export function ReportView({ report, generatedAt, model }: { report: Report; generatedAt?: string; model?: string }) {
  const { media, audience, worldview } = report;
  const links = reviewLinks(media.title, media.mediaType);

  return (
    <article className="report" data-testid="report">
      <section className="card">
        <p className="eyebrow">
          {TYPE_LABEL[media.mediaType]}
          {media.year && ` · ${media.year}`}
          {audience.officialRating && ` · ${audience.officialRating}`}
        </p>
        <h1>{media.title}</h1>
        {media.creator && <p className="byline">by {media.creator}</p>}
        <p>{media.summary}</p>
        <div className="bottom-line">
          <h2>Bottom line</h2>
          <p>{report.bottomLine}</p>
          <p className="age">
            Suggested age: <strong>{audience.suggestedMinimumAge}+</strong> — {audience.ageNote}
          </p>
        </div>
      </section>

      <section className="card">
        <h2>What's in it</h2>
        <ul className="content-areas">
          {report.contentAreas.map((c) => (
            <li key={c.category}>
              <div className="content-head">
                <span>{c.category}</span>
                <span className={`level level-${c.level}`}>{LEVEL_LABEL[c.level]}</span>
              </div>
              <p>{c.details}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>Through a Christian lens</h2>
        <p>{worldview.overview}</p>
        <div className="lens">
          <div>
            <h3 className="good">Worth celebrating</h3>
            <PointList points={worldview.positives} empty="Nothing specific noted." />
          </div>
          <div>
            <h3 className="caution">Worth discussing</h3>
            <PointList points={worldview.concerns} empty="No significant concerns noted." />
          </div>
        </div>
      </section>

      {report.discussionQuestions.length > 0 && (
        <section className="card">
          <h2>Talk about it</h2>
          <ol className="questions">
            {report.discussionQuestions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ol>
        </section>
      )}

      <section className="card meta">
        <h2>Check other reviews</h2>
        <ul className="links">
          {links.map((l) => (
            <li key={l.href}>
              <a href={l.href} target="_blank" rel="noopener noreferrer">
                {l.label} ↗
              </a>
            </li>
          ))}
        </ul>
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
