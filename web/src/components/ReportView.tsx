import { LEVEL_INFO, type Level as ScanLevel } from "../lib/routing";
import { categoryLabel, isQuick, type AnyReport, type Report } from "../lib/schema";
import { AlertIcon, ChatIcon, HeartIcon, MEDIA_ICON, ShieldIcon } from "./Icons";
import { FollowUpCard, type FollowUpSetup } from "./FollowUpCard";
import { QuickReportView } from "./QuickReportView";
import { CrossIcon, LevelBadge, MoreReviews, GuideMeta, TYPE_LABEL } from "./ReportParts";
import { ratingLabel } from "../lib/rating";

/**
 * Renders a report: a full guide, or a quick check from fast mode. Reports may come from a shared
 * link (untrusted input), so everything is rendered as plain text through React; no HTML is ever injected.
 */
type Props = {
  generatedAt?: string;
  model?: string;
  /** The slider stop it was made at; older guides have none. */
  level?: ScanLevel;
  /** When a saved guide expires; absent while it isn't saved. */
  expiresAt?: string;
  /** Follow-up questions, when they're on for this person and there's an AI to answer them. */
  followUps?: FollowUpSetup;
};

export function ReportView({ report, ...meta }: Props & { report: AnyReport }) {
  return isQuick(report) ? (
    <QuickReportView report={report} {...meta} />
  ) : (
    <GuideView report={report} {...meta} />
  );
}

function GuideView({ report, generatedAt, model, level, expiresAt, followUps }: Props & { report: Report }) {
  const { media, audience, worldview } = report;
  const TypeIcon = MEDIA_ICON[media.mediaType] ?? MEDIA_ICON.other;
  const rating = ratingLabel(audience.officialRating, media.mediaType);

  return (
    <article className="report" data-testid="report">
      <section className="card report-hero">
        <p className="eyebrow">
          <span className="type-chip">
            <TypeIcon size={14} />
            {TYPE_LABEL[media.mediaType]}
          </span>
          {media.year && <span>{media.year}</span>}
          {rating && <span>· {rating}</span>}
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
        <GuideMeta level={level} expiresAt={expiresAt} />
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
                <span>{categoryLabel(c.category)}</span>
                <LevelBadge level={c.level} />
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
            <PointList points={worldview.concerns} empty="Nothing here stood out as a concern." />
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

      {followUps && <FollowUpCard key={`${generatedAt}|${media.title}`} report={report} generatedAt={generatedAt} level={level} {...followUps} />}

      <MoreReviews title={media.title} mediaType={media.mediaType} sources={report.sources} sourcesHeading="Pages the AI read for this guide">
        AI-generated guide ({level && `thoroughness: ${LEVEL_INFO[level].name}, `}confidence: {report.confidence}
        {model && `, ${model}`}
        {generatedAt && `, ${new Date(generatedAt).toLocaleDateString()}`}). AI can make mistakes, so please preview the
        media yourself or read a trusted review before deciding.
        {report.caveats && ` Notes: ${report.caveats}`}
      </MoreReviews>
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
