import { LEVEL_INFO, type Level as ScanLevel } from "../lib/routing";
import { QUICK_LEVELS, QUICK_QUESTIONS, type QuickLevelId, type QuickQuestionId, type QuickReport } from "../lib/schema";
import { BoltIcon, MEDIA_ICON, ShieldIcon } from "./Icons";
import { FollowUpCard, type FollowUpSetup } from "./FollowUpCard";
import { CrossIcon, LevelBadge, MoreReviews, GuideMeta, TYPE_LABEL } from "./ReportParts";
import { ratingLabel } from "../lib/rating";

const ANSWER_LABEL = { yes: "Yes", no: "No", unsure: "Not sure" } as const;

/**
 * A quick check, as a dashboard: yes/no answers and how-much meters at a glance, each
 * with a one-line note and its source. Rendered as plain text, like a full guide (it may come
 * from a shared link).
 */
export function QuickReportView({
  report,
  generatedAt,
  model,
  level,
  expiresAt,
  followUps,
}: {
  report: QuickReport;
  generatedAt?: string;
  model?: string;
  level?: ScanLevel;
  expiresAt?: string;
  followUps?: FollowUpSetup;
}) {
  const { media } = report;
  const TypeIcon = MEDIA_ICON[media.mediaType] ?? MEDIA_ICON.other;
  const rating = ratingLabel(report.officialRating, media.mediaType);

  return (
    <article className="report quick-report" data-testid="report">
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
        <p className="quick-warning" data-testid="quick-warning">
          <BoltIcon size={18} />
          <span>
            <strong>Quick check.</strong>{" "}
            {report.method === "decisions"
              ? "Gemini Decision 1 answered from what it already knows about this title, without searching the web or explaining its answers. These are likelihoods, less accurate than a full guide, so check anything that matters to you."
              : "A quick check answers in one step and searches less than a full guide, so it's less accurate and can miss things. Check anything that matters to you."}
          </span>
        </p>
        <div className="bottom-line">
          <div>
            <h2>Bottom line</h2>
            <p className="verdict">{report.bottomLine}</p>
          </div>
          <div className="age-badge" aria-label={`Suggested age: ${report.suggestedMinimumAge} and up`}>
            <div>
              <strong>{report.suggestedMinimumAge}+</strong>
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
          <h2>At a glance</h2>
        </div>
        <h3 className="tiles-head">Is there…</h3>
        <ul className="tiles" data-testid="quick-answers">
          {(Object.keys(QUICK_QUESTIONS) as QuickQuestionId[]).map((id) => {
            const q = report.questions[id];
            return (
              <li key={id} className={`tile answer-${q.answer}`}>
                <div className="tile-head">
                  <span>{QUICK_QUESTIONS[id]}</span>
                  <span className="answer">{ANSWER_LABEL[q.answer]}</span>
                </div>
                {q.note && <p>{q.note}</p>}
                {q.source && <p className="evidence">Source: {q.source}</p>}
              </li>
            );
          })}
        </ul>
        <h3 className="tiles-head">How much…</h3>
        <ul className="tiles" data-testid="quick-levels">
          {(Object.keys(QUICK_LEVELS) as QuickLevelId[]).map((id) => {
            const l = report.levels[id];
            return (
              <li key={id} className={`tile level-${l.level}`}>
                <div className="tile-head">
                  <span>{QUICK_LEVELS[id]}</span>
                  <LevelBadge level={l.level} />
                </div>
                {l.note && <p>{l.note}</p>}
                {l.source && <p className="evidence">Source: {l.source}</p>}
              </li>
            );
          })}
        </ul>
      </section>

      {report.faith && (
        <section className="card">
          <div className="card-head">
            <span className="card-icon gold">
              <CrossIcon />
            </span>
            <h2>Through a Christian lens</h2>
          </div>
          <p className="overview">{report.faith}</p>
        </section>
      )}

      {followUps && <FollowUpCard key={`${generatedAt}|${media.title}`} report={report} generatedAt={generatedAt} level={level} {...followUps} />}

      <MoreReviews title={media.title} mediaType={media.mediaType} sources={report.sources} sourcesHeading="Pages the AI read for this check">
        AI-generated quick check ({level && `thoroughness: ${LEVEL_INFO[level].name}, `}confidence: {report.confidence}
        {model && `, ${model}`}
        {generatedAt && `, ${new Date(generatedAt).toLocaleDateString()}`}). A quick check is less thorough than a full guide,
        so please preview the media yourself or read a trusted review before deciding.
        {report.caveats && ` Notes: ${report.caveats}`}
      </MoreReviews>
    </article>
  );
}
