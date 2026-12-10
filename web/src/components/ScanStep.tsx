import { useId, useState, type FormEvent } from "react";
import { prepareImage } from "../lib/image";
import type { FamilyContext } from "../lib/prompts";
import type { AiImage } from "../lib/providers";

export interface ScanInput {
  image?: AiImage;
  previewUrl?: string;
  typedQuery?: string;
}

interface Props {
  family: FamilyContext;
  onFamilyChange: (f: FamilyContext) => void;
  onSubmit: (input: ScanInput) => void;
}

export function ScanStep({ family, onFamilyChange, onSubmit }: Props) {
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

  function onType(e: FormEvent) {
    e.preventDefault();
    if (query.trim()) onSubmit({ typedQuery: query.trim() });
  }

  return (
    <section className="card scan">
      <h1>What are your kids reading, watching or playing?</h1>
      <p className="muted">
        Snap the cover of a book, movie, game or album. You'll get a quick, faith-informed guide you can share.
      </p>

      <label className="camera-button" htmlFor={`${id}-photo`}>
        📷 Take or choose a photo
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

      <form className="type-form" onSubmit={onType}>
        <label htmlFor={`${id}-q`}>…or type a title</label>
        <div className="row">
          <input
            id={`${id}-q`}
            value={query}
            maxLength={300}
            placeholder="e.g. The Hobbit, or Minecraft"
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="submit" disabled={!query.trim()}>
            Look up
          </button>
        </div>
      </form>

      <details className="family">
        <summary>Tailor for my family (optional)</summary>
        <label htmlFor={`${id}-age`}>Child's age</label>
        <input
          id={`${id}-age`}
          type="number"
          inputMode="numeric"
          min={1}
          max={18}
          value={family.childAge ?? ""}
          onChange={(e) => {
            const n = Number.parseInt(e.target.value, 10);
            onFamilyChange({ ...family, childAge: Number.isFinite(n) && n >= 1 && n <= 18 ? n : null });
          }}
        />
        <label htmlFor={`${id}-trad`}>Christian tradition</label>
        <select
          id={`${id}-trad`}
          value={family.tradition}
          onChange={(e) => onFamilyChange({ ...family, tradition: e.target.value as FamilyContext["tradition"] })}
        >
          <option value="general">General / non-denominational</option>
          <option value="protestant">Protestant / Evangelical</option>
          <option value="catholic">Catholic</option>
          <option value="orthodox">Orthodox</option>
        </select>
        <p className="hint">This is used only to word the guide and isn't included in shared links.</p>
      </details>
    </section>
  );
}
