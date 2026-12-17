import { useId, useState } from "react";
import type { CatalogRecord } from "../lib/lookup";
import { MEDIA_TYPES, type Identification } from "../lib/schema";
import { ArrowLeftIcon, ArrowRightIcon } from "./Icons";
import { InlineAlert } from "./InlineAlert";
import type { StepError } from "./ScanStep";

const TYPE_LABEL: Record<Identification["mediaType"], string> = {
  book: "Book",
  movie: "Movie",
  tv: "TV show",
  game: "Video game",
  music: "Music",
  other: "Other",
};

interface Props {
  identification: Identification;
  catalog: CatalogRecord[] | null;
  previewUrl: string | null;
  onAnalyze: (id: Identification, catalog: CatalogRecord[]) => void;
  onStartOver: () => void;
  /** Why the review didn't happen; shown below the Review it button. */
  error: StepError | null;
}

export function ConfirmStep({ identification, catalog, previewUrl, onAnalyze, onStartOver, error }: Props) {
  const id = useId();
  const [draft, setDraft] = useState<Identification>(identification);
  const withCover = catalog?.find((r) => r.coverUrl);
  const withDescription = catalog?.find((r) => r.description);
  // An image that won't load (a photo's preview from before a reload or Back, which its blob: URL
  // doesn't survive, or a cover the catalog can't serve) gives way to the next, or to none.
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const image = [
    withCover?.coverUrl ? { src: withCover.coverUrl, alt: `Cover of ${withCover.title}` } : null,
    previewUrl ? { src: previewUrl, alt: "Your photo" } : null,
  ].find((c) => c && !broken.has(c.src));
  const set = <K extends keyof Identification>(k: K, v: Identification[K]) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <section className="card confirm">
      <p className="eyebrow">
        Step 2 · Confirm
        {identification.found && (
          <span className={`confidence ${identification.confidence}`}>{identification.confidence} confidence</span>
        )}
      </p>
      <h2>{identification.found ? "Is this right?" : "We couldn't tell what this is"}</h2>
      <p className="muted">{identification.notes} Fix anything that's wrong before we review it.</p>

      <div className={image ? "confirm-grid" : "confirm-grid no-cover"}>
        {image && (
          <div className="cover-wrap">
            <img
              key={image.src}
              className="cover"
              src={image.src}
              alt={image.alt}
              referrerPolicy="no-referrer"
              onError={() => setBroken((b) => new Set(b).add(image.src))}
            />
          </div>
        )}
        <div className="fields">
          <label htmlFor={`${id}-title`}>Title</label>
          <input
            id={`${id}-title`}
            value={draft.title}
            maxLength={300}
            onChange={(e) => set("title", e.target.value)}
          />
          <label htmlFor={`${id}-creator`}>Author / studio / creator</label>
          <input
            id={`${id}-creator`}
            value={draft.creator}
            maxLength={200}
            onChange={(e) => set("creator", e.target.value)}
          />
          <div className="row">
            <div>
              <label htmlFor={`${id}-type`}>Type</label>
              <select
                id={`${id}-type`}
                value={draft.mediaType}
                onChange={(e) => set("mediaType", e.target.value as Identification["mediaType"])}
              >
                {MEDIA_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABEL[t]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${id}-year`}>Year</label>
              <input
                id={`${id}-year`}
                value={draft.year}
                maxLength={10}
                onChange={(e) => set("year", e.target.value)}
              />
            </div>
          </div>
        </div>
      </div>

      {catalog === null && draft.mediaType === "book" && (
        <p className="hint loading-line">
          <span className="mini-spinner" aria-hidden="true" />
          Checking public book catalogs…
        </p>
      )}
      {withDescription?.description && (
        <p className="catalog-note">
          <strong>From {withDescription.source === "googlebooks" ? "Google Books" : "Open Library"}:</strong>{" "}
          {withDescription.description}
        </p>
      )}

      <div className="actions">
        <button
          type="button"
          disabled={!draft.title.trim()}
          onClick={() => onAnalyze({ ...draft, found: true }, catalog ?? [])}
        >
          Review it
          <ArrowRightIcon size={18} />
        </button>
        <button type="button" className="secondary" onClick={onStartOver}>
          <ArrowLeftIcon size={18} />
          Start over
        </button>
      </div>
      {error && (
        <InlineAlert key={error.id} testId="confirm-error">
          {error.message}
        </InlineAlert>
      )}
    </section>
  );
}
