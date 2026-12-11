import { useId, useState, type ClipboardEvent, type FormEvent } from "react";
import { prepareImage } from "../lib/image";
import type { AiImage } from "../lib/providers";
import { AlertIcon, BookIcon, CameraIcon, FilmIcon, GameIcon, MusicIcon, SearchIcon, TvIcon } from "./Icons";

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

interface Props {
  onSubmit: (input: ScanInput) => void;
}

export function ScanStep({ onSubmit }: Props) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [imageError, setImageError] = useState<string | null>(null);

  async function onFile(file: File | undefined) {
    if (!file) return;
    setImageError(null);
    try {
      const { image, previewUrl } = await prepareImage(file);
      onSubmit({ image, previewUrl });
    } catch (e) {
      setImageError(e instanceof Error ? e.message : "Couldn't read that image.");
    }
  }

  // Pasting an image (e.g. a cover copied from a library website) works like choosing a photo.
  function onPaste(e: ClipboardEvent) {
    const file = [...e.clipboardData.items].find((item) => item.kind === "file" && item.type.startsWith("image/"))?.getAsFile();
    if (!file) return;
    e.preventDefault();
    void onFile(file);
  }

  function onType(e: FormEvent) {
    e.preventDefault();
    if (query.trim()) onSubmit({ typedQuery: query.trim() });
  }

  return (
    <section className="card scan" onPaste={onPaste}>
      <p className="eyebrow">For parents · Christian worldview</p>
      <h1>
        What are your kids <em>reading, watching</em> or playing?
      </h1>
      <p className="lede">
        Snap or paste the cover of a book, movie, game or album. In a minute or two you'll have a faith-informed guide
        you can share.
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
      {imageError && <p className="field-error">{imageError}</p>}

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
            Look up
          </button>
        </div>
      </form>

    </section>
  );
}
