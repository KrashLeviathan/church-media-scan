import { useEffect, useId, useState, type ClipboardEvent, type CSSProperties, type FormEvent } from "react";
import { prepareImage } from "../lib/image";
import type { AiImage } from "../lib/providers";
import { isQuickLevel, LEVEL_INFO, LEVELS, type Level } from "../lib/routing";
import { alertId, InlineAlert } from "./InlineAlert";
import { AlertIcon, CameraIcon, KeyIcon, SearchIcon } from "./Icons";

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
  /** The speed/quality slider: 1 and 2 are quick checks, 3 and 4 full guides. */
  level: Level;
  onLevelChange: (level: Level) => void;
  /** The title in the search box at first (Back to a scan page that searched for one). */
  initialQuery?: string;
  /**
   * Set when there's no way to run the AI yet (no key, and not signed in with access): the photo and
   * search buttons open AI settings instead, and the search's button says how to get started.
   */
  onGetStarted?: () => void;
}

export function ScanStep({ onSubmit, error, level, onLevelChange, initialQuery = "", onGetStarted }: Props) {
  const id = useId();
  const [query, setQuery] = useState(initialQuery);
  const [imageError, setImageError] = useState<StepError | null>(null);
  const quick = isQuickLevel(level);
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
    if (onGetStarted) return;
    const file = [...e.clipboardData.items].find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
    if (!file) return;
    e.preventDefault();
    void onFile(file);
  }

  function onType(e: FormEvent) {
    e.preventDefault();
    if (onGetStarted) return onGetStarted();
    if (!query.trim()) return;
    setImageError(null);
    pick("title");
    onSubmit({ typedQuery: query.trim() });
  }

  return (
    <section className="card scan" onPaste={onPaste}>
      <p className="eyebrow">Through a Christian lens</p>
      <h1>
        <span className="visually-hidden">As a parent, what should I know about this book, movie, show, game, or music?</span>
        <span aria-hidden="true">
          As a parent, what should I know about this <RotatingWord />?
        </span>
      </h1>
      <p className="lede">
        Snap a photo of a cover or search a title to check content themes before your kids dive in.
      </p>
      <p className="disclaimer">
        <AlertIcon size={18} />
        <span>
          AI-generated guides can miss details or get things wrong. Use your own judgment.{" "}
          <a href="/about">How&nbsp;it&nbsp;works</a>
        </span>
      </p>

      <LevelPicker level={level} onChange={onLevelChange} />

      <label
        className="camera-button"
        htmlFor={`${id}-photo`}
        onClick={(e) => {
          if (!onGetStarted) return;
          e.preventDefault();
          onGetStarted();
        }}
      >
        <span className="viewfinder" aria-hidden="true" />
        <span className="camera-icon">
          <CameraIcon size={30} />
        </span>
        Take or choose a photo
        <span className="camera-sub">Front cover, box art, or title screen works best</span>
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
        or search by title
      </div>

      <form className="type-form" onSubmit={onType}>
        <label className="visually-hidden" htmlFor={`${id}-q`}>
          …or search by title
        </label>
        <div className="row">
          <div className="search-field">
            <SearchIcon size={18} />
            <input
              id={`${id}-q`}
              value={query}
              maxLength={300}
              placeholder="e.g. The Hobbit"
              aria-describedby={onGetStarted ? undefined : `${id}-paste`}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {!onGetStarted && (
            <button type="submit" disabled={!query.trim()}>
              {quick ? "Check" : "Look up"}
            </button>
          )}
        </div>
        {!onGetStarted && (
          <p className="paste-hint" id={`${id}-paste`}>
            You can also paste an image directly into the search field
          </p>
        )}
        {onGetStarted && (
          <button type="submit" className="get-started" data-testid="get-started">
            <KeyIcon size={18} />
            Sign in or add your own AI key to get started
          </button>
        )}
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

/** The words the heading cycles through, round and round. */
const WORDS = ["book", "movie", "show", "game", "music"];
const WORD_MS = 2000;

/**
 * "book", then every 2 seconds the word drops away and the next fades in, back to "book" after "music".
 * Only the incoming word takes up room; the outgoing one drops away on top of it.
 */
function RotatingWord() {
  // Counts up for ever, so each change gets new keys and its animations run again.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = window.setTimeout(() => setTick((i) => i + 1), WORD_MS);
    return () => window.clearTimeout(t);
  }, [tick]);
  const word = (n: number) => WORDS[n % WORDS.length];
  return (
    <span className="rotating-word" data-testid="rotating-word">
      {tick > 0 && (
        <em key={`out-${tick}`} className="word-out">
          {word(tick - 1)}
        </em>
      )}
      <em key={`in-${tick}`} className={tick > 0 ? "word-in" : undefined}>
        {word(tick)}
      </em>
    </span>
  );
}

/** The speed/quality slider: four stops, from the quickest check to the best guide. */
function LevelPicker({ level, onChange }: { level: Level; onChange: (level: Level) => void }) {
  const id = useId();
  const info = LEVEL_INFO[level];
  const fill = `${((level - 1) / (LEVELS.length - 1)) * 100}%`;
  return (
    <div className={`level-picker${isQuickLevel(level) ? " quick" : ""}`} data-testid="level-picker">
      <div className="level-head">
        <label htmlFor={`${id}-range`}>How thorough?</label>
        <span className="level-kind">{info.kind}</span>
      </div>
      <input
        id={`${id}-range`}
        className="level-range"
        type="range"
        min={1}
        max={LEVELS.length}
        step={1}
        value={level}
        style={{ "--fill": fill } as CSSProperties}
        aria-valuetext={`${info.name}: ${info.kind.toLowerCase()}`}
        aria-describedby={`${id}-sub`}
        onChange={(e) => onChange(Number(e.target.value) as Level)}
      />
      <div className="level-stops" aria-hidden="true">
        {LEVELS.map((l) => (
          <button key={l} type="button" tabIndex={-1} className={l === level ? "on" : undefined} onClick={() => onChange(l)}>
            {/* "Quick + Web" wraps before the plus on a phone, not after it. */}
            {LEVEL_INFO[l].name.replace("+ ", "+\u00a0")}
          </button>
        ))}
      </div>
      <p className="level-summary" id={`${id}-sub`}>
        {info.summary}
      </p>
    </div>
  );
}
