/**
 * Checks every ground-truth file for shape and internal consistency, and lists the works that
 * have none yet. `npm run bench:validate`; exits non-zero on errors (warnings don't fail).
 */
import { CONTENT_CATEGORIES } from "../../web/src/lib/schema";
import { loadGroundTruth, loadWorks } from "./config";
import { LEVEL_ORDER, type GroundTruth, type TruthLevel } from "./types";

export function checkTruth(gt: GroundTruth, expectedType?: string): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const level = (where: string, t: TruthLevel | undefined) => {
    if (!t) return errors.push(`${where}: missing`);
    if (!LEVEL_ORDER.includes(t.level)) errors.push(`${where}: level "${t.level}"`);
    if (!Array.isArray(t.acceptable) || t.acceptable.some((l) => !LEVEL_ORDER.includes(l))) errors.push(`${where}: acceptable ${JSON.stringify(t.acceptable)}`);
    else if (!t.acceptable.includes(t.level)) errors.push(`${where}: acceptable doesn't include "${t.level}"`);
    else if (t.acceptable.length >= 3) warnings.push(`${where}: ${t.acceptable.length} acceptable levels`);
  };
  for (const id of ["lgbtq", "nudity", "selfHarm", "mocksFaith"] as const) {
    const f = gt.flags?.[id];
    if (!f || !["yes", "no", "borderline"].includes(f.answer)) errors.push(`flags.${id}: ${JSON.stringify(f?.answer)}`);
  }
  for (const id of ["violence", "sex", "language", "substances", "occult"] as const) level(`levels.${id}`, gt.levels?.[id]);
  for (const c of CONTENT_CATEGORIES) level(`categories["${c}"]`, gt.categories?.[c]);
  const a = gt.age;
  if (!a || ![a.suggested, a.min, a.max].every(Number.isFinite) || !(a.min <= a.suggested && a.suggested <= a.max)) errors.push(`age: ${JSON.stringify(a)}`);
  if (!gt.faith || !Number.isFinite(gt.faith.score) || gt.faith.score < 0 || gt.faith.score > 4) errors.push(`faith: ${JSON.stringify(gt.faith)}`);
  if (!Array.isArray(gt.keyFacts) || gt.keyFacts.length < 3) errors.push(`keyFacts: need at least 3`);
  if (!Array.isArray(gt.sources) || gt.sources.length === 0) errors.push("sources: none");
  if (expectedType && gt.mediaType !== expectedType) errors.push(`mediaType ${gt.mediaType}, works.json says ${expectedType}`);
  // Consistency rules from GROUND_TRUTH.md.
  const sexuality = gt.categories?.["Sexuality & gender identity"]?.level;
  if (gt.flags?.lgbtq?.answer === "no" && sexuality && sexuality !== "none") warnings.push(`lgbtq "no" but Sexuality & gender identity is "${sexuality}"`);
  if (gt.flags?.lgbtq?.answer === "yes" && sexuality === "none") warnings.push(`lgbtq "yes" but Sexuality & gender identity is "none"`);
  if (gt.levels?.language && gt.categories?.Language && gt.levels.language.level !== gt.categories.Language.level) warnings.push("language level differs from the Language category");
  return { errors, warnings };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const works = loadWorks();
  const truth = loadGroundTruth();
  let errorCount = 0;
  for (const [id, gt] of truth) {
    const work = works.find((w) => w.id === id);
    const { errors, warnings } = checkTruth(gt, work?.mediaType);
    if (!work) errors.push("not in works.json");
    errorCount += errors.length;
    for (const e of errors) console.log(`ERROR ${id}: ${e}`);
    for (const w of warnings) console.log(`warn  ${id}: ${w}`);
  }
  const missing = works.filter((w) => !truth.has(w.id)).map((w) => w.id);
  const certainty = [...truth.values()].reduce<Record<string, number>>((m, g) => ({ ...m, [g.certainty]: (m[g.certainty] ?? 0) + 1 }), {});
  console.log(`\n${truth.size}/${works.length} works have ground truth (certainty: ${JSON.stringify(certainty)}); ${errorCount} error(s).`);
  if (missing.length) console.log(`Missing: ${missing.join(" ")}`);
  process.exit(errorCount ? 1 : 0);
}
