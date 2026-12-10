import { useId, useState } from "react";
import type { CatalogRecord } from "../lib/lookup";
import { MEDIA_TYPES, type Identification } from "../lib/schema";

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
}

export function ConfirmStep({ identification, catalog, previewUrl, onAnalyze, onStartOver }: Props) {
  const id = useId();
  const [draft, setDraft] = useState<Identification>(identification);
  const withCover = catalog?.find((r) => r.coverUrl);
  const withDescription = catalog?.find((r) => r.description);
  const set = <K extends keyof Identification>(k: K, v: Identification[K]) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <section className="card confirm">
      <h2>{identification.found ? "Is this right?" : "We couldn't tell what this is"}</h2>
      <p className="muted">
        {identification.notes} {identification.found && `Confidence: ${identification.confidence}.`} Fix anything that's
        wrong before we review it.
      </p>

      <div className="confirm-grid">
        {(withCover?.coverUrl || previewUrl) && (
          <img
            className="cover"
            src={withCover?.coverUrl ?? previewUrl ?? undefined}
            alt={withCover?.coverUrl ? `Cover of ${withCover.title}` : "Your photo"}
            referrerPolicy="no-referrer"
          />
        )}
        <div className="fields">
          <label htmlFor={`${id}-title`}>Title</label>
          <input id={`${id}-title`} value={draft.title} maxLength={300} onChange={(e) => set("title", e.target.value)} />
          <label htmlFor={`${id}-creator`}>Author / studio / creator</label>
          <input id={`${id}-creator`} value={draft.creator} maxLength={200} onChange={(e) => set("creator", e.target.value)} />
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
              <input id={`${id}-year`} value={draft.year} maxLength={10} onChange={(e) => set("year", e.target.value)} />
            </div>
          </div>
        </div>
      </div>

      {catalog === null && draft.mediaType === "book" && <p className="hint">Checking public book catalogs…</p>}
      {withDescription?.description && (
        <p className="catalog-note">
          <strong>From {withDescription.source === "googlebooks" ? "Google Books" : "Open Library"}:</strong>{" "}
          {withDescription.description}
        </p>
      )}

      <div className="actions">
        <button type="button" disabled={!draft.title.trim()} onClick={() => onAnalyze({ ...draft, found: true }, catalog ?? [])}>
          Review it
        </button>
        <button type="button" className="secondary" onClick={onStartOver}>
          Start over
        </button>
      </div>
    </section>
  );
}
