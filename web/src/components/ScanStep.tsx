import { useId, useState, type ClipboardEvent, type FormEvent } from "react";
import { prepareImage } from "../lib/image";
import type { AiImage } from "../lib/providers";
import { alertId, InlineAlert } from "./InlineAlert";
import { AlertIcon, BoltIcon, BookIcon, CameraIcon, FilmIcon, GameIcon, MusicIcon, SearchIcon, TvIcon } from "./Icons";

const CHIPS = [
  { label: "Books", Icon: BookIcon },
  { label: "Movies", Icon: FilmIcon },
  { label: "Shows", Icon: TvIcon },
  { label: "Games", Icon: GameIcon },
  { label: "Music", Icon: MusicIcon },
];

export interface ScanInput {
  image?: AiImage;
  previewUrl?: string;
  typedQuery?: string;
}

/** An error from the last scan (no API key, the AI failed, ...); `id` changes with every new one. */
export interface StepError {
  message: string;
  id: number;
}

interface Props {
  onSubmit: (input: ScanInput) => void;
  /** Shown below whichever control started the scan: the photo button or the title search. */
  error: StepError | null;
  /** Fast mode: a quick check in one step instead of a confirm step and a full guide. */
  fast: boolean;
  onFastChange: (fast: boolean) => void;
}

export function ScanStep({ onSubmit, error, fast, onFastChange }: Props) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [imageError, setImageError] = useState<StepError | null>(null);
  // Which control the last scan came from, so its error shows up right below it.
  const [source, setSource] = useState<"photo" | "title">(() => lastSource);
  const pick = (s: typeof source) => setSource((lastSource = s));

  async function onFile(file: File | undefined) {
    if (!file) return;
    setImageError(null);
    pick("photo");
    try {
      const { image, previewUrl } = await prepareImage(file);
      onSubmit({ image, previewUrl });
    } catch (e) {
      setImageError({ message: e instanceof Error ? e.message : "Couldn't read that image.", id: alertId() });
    }
  }

  const photoError = imageError ?? (source === "photo" ? error : null);
  const titleError = source === "title" ? error : null;

  // Pasting an image (e.g. a cover copied from a library website) works like choosing a photo.
  function onPaste(e: ClipboardEvent) {
    const file = [...e.clipboardData.items].find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
    if (!file) return;
    e.preventDefault();
    void onFile(file);
  }

  function onType(e: FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setImageError(null);
    pick("title");
    onSubmit({ typedQuery: query.trim() });
  }

  return (
    <section className="card scan" onPaste={onPaste}>
      <p className="eyebrow">For parents · Christian worldview</p>
      <h1>
        What are your kids <em>reading, watching</em> or playing?
      </h1>
      <p className="lede">
        {fast
          ? "Snap or paste the cover of a book, movie, game or album. Fast mode gives you quick answers to the big questions in one step."
          : "Snap or paste the cover of a book, movie, game or album. In a minute or two you'll have a faith-informed guide you can share."}
      </p>
      <p className="disclaimer">
        <AlertIcon size={18} />
        <span>
          Guides are written by AI, so take them with a grain of salt. They're meant to help you sort a big stack quickly
          and flag what needs a closer look. You, not the AI, decide what's right for your kids.{" "}
          <a href="/about">How it works</a>
        </span>
      </p>
      <ul className="media-chips" aria-label="Works with">
        {CHIPS.map(({ label, Icon }) => (
          <li key={label}>
            <Icon size={15} />
            {label}
          </li>
        ))}
      </ul>

      <label className={`fast-toggle${fast ? " on" : ""}`} data-testid="fast-mode">
        <span className="fast-icon" aria-hidden="true">
          <BoltIcon size={18} />
        </span>
        <span className="fast-text">
          <strong>Fast mode</strong>
          <span id={`${id}-fast-sub`}>
            {fast
              ? "On: one step, quick yes/no answers and a dashboard. Less accurate than a full guide."
              : "Skip the full review: quick yes/no answers in one step, but less accurate."}
          </span>
        </span>
        <span className="switch">
          <input
            type="checkbox"
            role="switch"
            aria-label="Fast mode"
            checked={fast}
            aria-describedby={`${id}-fast-sub`}
            onChange={(e) => onFastChange(e.target.checked)}
          />
        </span>
      </label>

      <label className="camera-button" htmlFor={`${id}-photo`}>
        <span className="viewfinder" aria-hidden="true" />
        <span className="camera-icon">
          <CameraIcon size={30} />
        </span>
        Take or choose a photo
        <span className="camera-sub">Front cover, box art or title screen works best</span>
      </label>
      <input
        id={`${id}-photo`}
        className="visually-hidden"
        type="file"
        accept="image/*"
        capture="environment"
        data-testid="photo-input"
        onChange={(e) => {
          void onFile(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      {photoError && (
        <InlineAlert key={photoError.id} testId="scan-error">
          {photoError.message}
        </InlineAlert>
      )}

      <div className="divider" aria-hidden="true">
        or type a title
      </div>

      <form className="type-form" onSubmit={onType}>
        <label className="visually-hidden" htmlFor={`${id}-q`}>
          …or type a title
        </label>
        <div className="row">
          <div className="search-field">
            <SearchIcon size={18} />
            <input
              id={`${id}-q`}
              value={query}
              maxLength={300}
              placeholder="e.g. The Hobbit, or paste a cover image"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button type="submit" disabled={!query.trim()}>
            {fast ? "Check" : "Look up"}
          </button>
        </div>
      </form>
      {titleError && (
        <InlineAlert key={titleError.id} testId="scan-error">
          {titleError.message}
        </InlineAlert>
      )}

    </section>
  );
}

/** The control the last scan came from; module-level so it outlives the busy screen that unmounts ScanStep. */
let lastSource: "photo" | "title" = "title";
