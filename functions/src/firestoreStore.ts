import { createHash } from "node:crypto";
import { FieldPath, FieldValue, Timestamp, type DocumentReference, type Firestore } from "firebase-admin/firestore";
import { bucketOf } from "./latency.js";
import {
  addSpend,
  dayOf,
  decideReservation,
  emptyDay,
  healthUpdates,
  isUnpriced,
  mergeHistory,
  newMember,
  normalizeMember,
  reservationFields,
  spendFor,
  summarize,
  summarizeRef,
  scanKey,
  timesRequest,
  FEATURE_IDS,
  isFeatureScope,
  type AppSettings,
  type Feedback,
  type ScanDaily,
  type ScanTiming,
  type DailyUsage,
  type GuideRef,
  type GuideSummary,
  type Limits,
  type LoginProfile,
  type Member,
  type ScanLevel,
  type Quota,
  type SavedGuide,
  type ScanJob,
  type Store,
  type UsageEvent,
} from "./store.js";

/** The per-task model health a usage event adds to its day's totals (nested, so model names with dots stay single keys). */
function healthFields(e: UsageEvent): Record<string, unknown> {
  const inc = FieldValue.increment;
  const byTask: Record<string, Record<string, Record<string, unknown>>> = {};
  for (const h of healthUpdates(e)) {
    (byTask[h.task] ??= {})[h.model] = {
      requests: inc(h.requests),
      failures: inc(h.failure ? 1 : 0),
      ...(h.role ? { role: h.role } : {}),
      ...(h.failure ? { lastError: h.failure, lastFailureAt: e.at } : {}),
    };
  }
  return Object.keys(byTask).length ? { byTask } : {};
}

/** Increments that add one time to a Latency map (see latency.ts). */
function latencyIncrement(ms: number): Record<string, unknown> {
  const inc = FieldValue.increment;
  return { count: inc(1), totalMs: inc(ms), buckets: { [String(bucketOf(ms))]: inc(1) } };
}

/** The response time a usage event adds to its day's totals. */
function latencyFields(e: UsageEvent): Record<string, unknown> {
  return timesRequest(e) ? { latency: { [e.task!]: { [e.model]: latencyIncrement(e.durationMs) } } } : {};
}

/** Feedback as stored: expiresAt is a Timestamp for the TTL policy. */
type FeedbackDoc = Omit<Feedback, "expiresAt"> & { expiresAt: Timestamp };

/** A guide as stored: expiresAt is a Timestamp so the TTL policy (infra/terraform/accounts.tf) can delete it. */
type GuideDoc = Omit<SavedGuide, "expiresAt"> & { expiresAt: Timestamp };

type RefDoc = Omit<GuideRef, "expiresAt"> & { expiresAt: Timestamp };

/** A background scan as stored: expiresAt is a Timestamp for the TTL policy. */
type ScanDoc = Omit<ScanJob, "expiresAt"> & { expiresAt: Timestamp };

/** Firestore refuses undefined fields; a JSON round trip drops them (scan inputs have optional ones). */
function scanDoc(job: Partial<ScanJob>): Partial<ScanDoc> {
  const { expiresAt, ...rest } = job;
  return { ...(JSON.parse(JSON.stringify(rest)) as Partial<ScanDoc>), ...(expiresAt ? { expiresAt: Timestamp.fromDate(new Date(expiresAt)) } : {}) };
}

function fromScanDoc(d: ScanDoc): ScanJob {
  return { ...d, expiresAt: iso(d.expiresAt) };
}

const SUMMARY_FIELDS = ["id", "title", "creator", "mediaType", "year", "createdAt", "expiresAt", "kind", "level"] as const;

const iso = (t: Timestamp) => t.toDate().toISOString();

/**
 * Collections (only the Cloud Functions read or write them; firestore.rules denies all client access):
 *   members/{email}       one per person: profile, access, canary, lifetime usage, today's request count,
 *                         follow-up questions asked per hashed guide key (31 days)
 *   usage/{auto-id}       one per AI request made with the included key
 *   usageDaily/{YYYY-MM-DD} running totals for the admin dashboard
 *   config/app            admin-editable settings (daily limit, prices, size limits, feature flags, follow-up limits)
 *   guides/{key}          saved guides, deleted by a TTL policy on expiresAt (30 days)
 *   guideRefs/{hash}      shared guides in someone's history (hash of owner and guide key), same TTL
 *   quotas/{key}:{day}    daily counters that limit how many guides can be saved, also TTL-deleted
 *   scanDaily/{YYYY-MM-DD} how long scans took, by stop and phase (no people, no titles)
 *   feedback/{hash}       thumbs up or down on a guide, one per person and guide, TTL-deleted after 180 days
 *   scans/{key}           background scans: what each works from while it runs, its progress, then the
 *                         guide it made (until opened) or why it failed (7 days); creating one starts
 *                         the scanWorker function; TTL-deleted on expiresAt
 */
export class FirestoreStore implements Store {
  constructor(private readonly db: Firestore) {}

  private member(email: string) {
    return this.db.collection("members").doc(email);
  }

  async recordLogin(p: LoginProfile, now: Date): Promise<Member> {
    const ref = this.member(p.email);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const m = normalizeMember(p.email, snap.data() as Partial<Member> | undefined);
      const at = now.toISOString();
      const next: Member = {
        ...m,
        uid: p.uid,
        displayName: p.displayName,
        photoURL: p.photoURL,
        firstLoginAt: m.firstLoginAt ?? at,
        lastLoginAt: at,
        loginCount: m.loginCount + 1,
      };
      tx.set(ref, next);
      return next;
    });
  }

  async getMember(email: string): Promise<Member | null> {
    const snap = await this.member(email).get();
    return snap.exists ? normalizeMember(email, snap.data() as Partial<Member>) : null;
  }

  async listMembers(): Promise<Member[]> {
    // Small user base: return everyone (capped) and let the admin page search client-side.
    const snap = await this.db.collection("members").limit(5000).get();
    return snap.docs.map((d) => normalizeMember(d.id, d.data() as Partial<Member>));
  }

  async setAllowed(email: string, allowed: boolean, by: string, now: Date): Promise<Member> {
    const ref = this.member(email);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const m = snap.exists ? normalizeMember(email, snap.data() as Partial<Member>) : newMember(email);
      const next = { ...m, allowed, allowedChangedBy: by, allowedChangedAt: now.toISOString() };
      tx.set(ref, next);
      return next;
    });
  }

  async setCanary(email: string, canary: boolean, by: string, now: Date): Promise<Member> {
    const ref = this.member(email);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const m = snap.exists ? normalizeMember(email, snap.data() as Partial<Member>) : newMember(email);
      const next = { ...m, canary, canaryChangedBy: by, canaryChangedAt: now.toISOString() };
      tx.set(ref, next);
      return next;
    });
  }

  async setLevel(email: string, level: ScanLevel): Promise<void> {
    await this.member(email).set({ email, level }, { merge: true });
  }

  async reserveRequest(email: string, opts: Limits) {
    const ref = this.member(email);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const m = snap.exists ? normalizeMember(email, snap.data() as Partial<Member>) : null;
      const r = decideReservation(m, opts);
      // followUps is replaced whole (a merge would keep the entries addFollowUp dropped).
      if (r.ok) tx.set(ref, { email, ...reservationFields(m, opts, r.used) }, { mergeFields: ["email", "usageDay", "usageDayRequests", ...(opts.followUp && !opts.isAdmin ? ["followUps"] : [])] });
      return r;
    });
  }

  async recordUsage(e: UsageEvent): Promise<void> {
    const inc = FieldValue.increment;
    const cost = e.costUsd ?? 0;
    const memberRef = this.member(e.email);
    // A transaction, because today's and this month's spending start afresh on a new day or month.
    await this.db.runTransaction(async (tx) => {
      const m = normalizeMember(e.email, (await tx.get(memberRef)).data() as Partial<Member> | undefined);
      tx.create(this.db.collection("usage").doc(), e);
      tx.set(
        memberRef,
        {
          email: e.email,
          requests: inc(1),
          costUsd: inc(cost),
          inputTokens: inc(e.inputTokens),
          outputTokens: inc(e.outputTokens),
          searches: inc(e.searches),
          lastUsedAt: e.at,
          ...addSpend(m, spendFor(e), new Date(e.at)),
        },
        { merge: true },
      );
      // Nested objects (not dotted field paths) so model names and emails with dots stay single keys.
      tx.set(
        this.db.collection("usageDaily").doc(e.at.slice(0, 10)),
        {
          day: e.at.slice(0, 10),
          requests: inc(1),
          errors: inc(e.status >= 400 ? 1 : 0),
          inputTokens: inc(e.inputTokens),
          outputTokens: inc(e.outputTokens),
          searches: inc(e.searches),
          costUsd: inc(cost),
          unpricedRequests: inc(isUnpriced(e) ? 1 : 0),
          byModel: {
            [e.model]: {
              requests: inc(1),
              costUsd: inc(cost),
              inputTokens: inc(e.inputTokens),
              outputTokens: inc(e.outputTokens),
              searches: inc(e.searches),
              unpricedRequests: inc(isUnpriced(e) ? 1 : 0),
            },
          },
          byUser: { [e.email]: { requests: inc(1), costUsd: inc(cost) } },
          ...healthFields(e),
          ...latencyFields(e),
        },
        { merge: true },
      );
    });
  }

  async getSettings(defaults: AppSettings): Promise<AppSettings> {
    const snap = await this.db.collection("config").doc("app").get();
    const data = (snap.data() ?? {}) as Partial<AppSettings>;
    // Settings saved before a field existed fall back to its default.
    const num = (
      k:
        | "dailyRequestLimit"
        | "maxImagesPerRequest"
        | "maxImageKB"
        | "maxRequestKB"
        | "dailySpendLimitUsd"
        | "monthlySpendLimitUsd"
        | "followUpsPerGuide"
        | "followUpMaxSearches"
        | "followUpMaxQuestionChars",
    ) => (typeof data[k] === "number" ? data[k] : defaults[k]);
    const features = { ...defaults.features };
    for (const f of FEATURE_IDS) if (isFeatureScope(data.features?.[f])) features[f] = data.features[f];
    return {
      dailyRequestLimit: num("dailyRequestLimit"),
      prices: data.prices && typeof data.prices === "object" ? data.prices : defaults.prices,
      maxImagesPerRequest: num("maxImagesPerRequest"),
      maxImageKB: num("maxImageKB"),
      maxRequestKB: num("maxRequestKB"),
      dailySpendLimitUsd: num("dailySpendLimitUsd"),
      monthlySpendLimitUsd: num("monthlySpendLimitUsd"),
      includedAiEnabled: typeof data.includedAiEnabled === "boolean" ? data.includedAiEnabled : defaults.includedAiEnabled,
      routing: data.routing && typeof data.routing === "object" && data.routing.tasks ? { ...defaults.routing, ...data.routing, tasks: { ...defaults.routing.tasks, ...data.routing.tasks } } : defaults.routing,
      features,
      followUpsPerGuide: num("followUpsPerGuide"),
      followUpMaxSearches: num("followUpMaxSearches"),
      followUpMaxQuestionChars: num("followUpMaxQuestionChars"),
    };
  }

  async saveSettings(s: AppSettings): Promise<void> {
    await this.db.collection("config").doc("app").set(s);
  }

  async usageReport(sinceDay: string, recentLimit: number) {
    const [days, recent] = await Promise.all([
      this.db.collection("usageDaily").where(FieldPath.documentId(), ">=", sinceDay).get(),
      recentLimit > 0 ? this.db.collection("usage").orderBy("at", "desc").limit(recentLimit).get() : null,
    ]);
    return {
      days: days.docs
        .map((d) => ({ ...emptyDay(d.id), ...(d.data() as Partial<DailyUsage>), day: d.id }))
        .sort((a, b) => a.day.localeCompare(b.day)),
      recent: recent?.docs.map((d) => d.data() as UsageEvent) ?? [],
    };
  }

  async takeQuota(quotas: Quota[], now: Date): Promise<boolean> {
    const day = dayOf(now);
    const refs = quotas.map((q) => this.db.collection("quotas").doc(`${q.key}:${day}`));
    return this.db.runTransaction(async (tx) => {
      const snaps = await tx.getAll(...refs);
      const counts = snaps.map((s) => (s.get("count") as number | undefined) ?? 0);
      if (quotas.some((q, i) => counts[i]! >= q.limit)) return false;
      // Kept a couple of days, then removed by the TTL policy.
      const expiresAt = Timestamp.fromMillis(now.getTime() + 2 * 86_400_000);
      refs.forEach((ref, i) => tx.set(ref, { count: counts[i]! + 1, expiresAt }));
      return true;
    });
  }

  async saveGuide(g: SavedGuide): Promise<void> {
    const doc: GuideDoc = { ...g, expiresAt: Timestamp.fromDate(new Date(g.expiresAt)) };
    await this.db.collection("guides").doc(g.id).create(doc);
  }

  async getGuide(id: string): Promise<SavedGuide | null> {
    const snap = await this.db.collection("guides").doc(id).get();
    if (!snap.exists) return null;
    const d = snap.data() as GuideDoc;
    return { ...d, expiresAt: d.expiresAt.toDate().toISOString() };
  }

  private refDoc(owner: string, guideId: string): DocumentReference {
    return this.db.collection("guideRefs").doc(createHash("sha256").update(`${owner}|${guideId}`).digest("hex").slice(0, 40));
  }

  async listGuides(owner: string, now: Date, limit: number): Promise<GuideSummary[]> {
    // Equality on one field needs no composite index; there are at most a few hundred per person.
    const [own, refs] = await Promise.all([
      this.db.collection("guides").where("owner", "==", owner).select(...SUMMARY_FIELDS).limit(1000).get(),
      this.db.collection("guideRefs").where("owner", "==", owner).limit(1000).get(),
    ]);
    return mergeHistory(
      own.docs.map((d) => {
        const g = d.data() as Pick<GuideDoc, (typeof SUMMARY_FIELDS)[number]>;
        return summarize({ ...g, expiresAt: iso(g.expiresAt) });
      }),
      refs.docs.map((d) => {
        const r = d.data() as RefDoc;
        return summarizeRef({ ...r, expiresAt: iso(r.expiresAt) });
      }),
      now,
      limit,
    );
  }

  async addRef(ref: GuideRef): Promise<boolean> {
    const doc: RefDoc = { ...ref, expiresAt: Timestamp.fromDate(new Date(ref.expiresAt)) };
    try {
      await this.refDoc(ref.owner, ref.guideId).create(doc);
      return true;
    } catch (e) {
      if ((e as { code?: number }).code === 6) return false; // ALREADY_EXISTS
      throw e;
    }
  }

  async hasRef(owner: string, guideId: string): Promise<boolean> {
    return (await this.refDoc(owner, guideId).get()).exists;
  }

  async deleteGuide(id: string, owner: string): Promise<boolean> {
    const ref = this.db.collection("guides").doc(id);
    const ownDeleted = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.get("owner") !== owner) return false;
      tx.delete(ref);
      return true;
    });
    if (ownDeleted) {
      // It leaves everyone's history with it.
      const refs = await this.db.collection("guideRefs").where("guideId", "==", id).limit(5000).get();
      await this.deleteAll(refs.docs.map((d) => d.ref));
      return true;
    }
    const mine = this.refDoc(owner, id);
    if (!(await mine.get()).exists) return false;
    await mine.delete();
    return true;
  }

  async moveGuides(from: string, to: string): Promise<number> {
    const [own, refs] = await Promise.all([
      this.db.collection("guides").where("owner", "==", from).limit(1000).get(),
      this.db.collection("guideRefs").where("owner", "==", from).limit(1000).get(),
    ]);
    for (let i = 0; i < own.docs.length; i += 400) {
      const batch = this.db.batch();
      for (const d of own.docs.slice(i, i + 400)) batch.update(d.ref, { owner: to });
      await batch.commit();
    }
    // Shared guides move too, unless the guide is the account's own.
    const guides = refs.empty ? [] : await this.db.getAll(...refs.docs.map((d) => this.db.collection("guides").doc(d.get("guideId") as string)), { fieldMask: ["owner"] });
    const ownedByTo = new Set(guides.filter((g) => g.exists && g.get("owner") === to).map((g) => g.id));
    for (let i = 0; i < refs.docs.length; i += 200) {
      const batch = this.db.batch();
      for (const d of refs.docs.slice(i, i + 200)) {
        const r = d.data() as RefDoc;
        if (!ownedByTo.has(r.guideId)) batch.set(this.refDoc(to, r.guideId), { ...r, owner: to });
        batch.delete(d.ref);
      }
      await batch.commit();
    }
    return own.size + refs.size;
  }

  private async deleteAll(refs: DocumentReference[]): Promise<void> {
    for (let i = 0; i < refs.length; i += 400) {
      const batch = this.db.batch();
      for (const r of refs.slice(i, i + 400)) batch.delete(r);
      await batch.commit();
    }
  }

  async recordScan(t: ScanTiming): Promise<void> {
    const inc = FieldValue.increment;
    const day = t.at.slice(0, 10);
    await this.db
      .collection("scanDaily")
      .doc(day)
      .set(
        {
          day,
          phases: {
            [scanKey(t)]: {
              ok: inc(t.outcome === "ok" ? 1 : 0),
              error: inc(t.outcome === "error" ? 1 : 0),
              cancelled: inc(t.outcome === "cancelled" ? 1 : 0),
              ...(t.outcome === "ok" ? { latency: latencyIncrement(t.durationMs) } : {}),
            },
          },
        },
        { merge: true },
      );
  }

  async scanReport(sinceDay: string): Promise<ScanDaily[]> {
    const snap = await this.db.collection("scanDaily").where(FieldPath.documentId(), ">=", sinceDay).get();
    return snap.docs.map((d) => ({ day: d.id, phases: (d.get("phases") as ScanDaily["phases"] | undefined) ?? {} })).sort((a, b) => a.day.localeCompare(b.day));
  }

  async getFeedback(key: string): Promise<Feedback | null> {
    const snap = await this.db.collection("feedback").doc(key).get();
    if (!snap.exists) return null;
    const d = snap.data() as FeedbackDoc;
    return { ...d, expiresAt: iso(d.expiresAt) };
  }

  async saveFeedback(key: string, f: Feedback): Promise<void> {
    const doc: FeedbackDoc = { ...f, expiresAt: Timestamp.fromDate(new Date(f.expiresAt)) };
    await this.db.collection("feedback").doc(key).set(doc);
  }

  async listFeedback(since: string, limit: number): Promise<Feedback[]> {
    // One field, so the automatic single-field index serves it.
    const snap = await this.db.collection("feedback").where("updatedAt", ">=", since).orderBy("updatedAt", "desc").limit(limit).get();
    return snap.docs.map((d) => {
      const f = d.data() as FeedbackDoc;
      return { ...f, expiresAt: iso(f.expiresAt) };
    });
  }

  private scan(id: string): DocumentReference {
    return this.db.collection("scans").doc(id);
  }

  async createScan(job: ScanJob): Promise<void> {
    await this.scan(job.id).create(scanDoc(job));
  }

  async getScan(id: string): Promise<ScanJob | null> {
    const snap = await this.scan(id).get();
    return snap.exists ? fromScanDoc(snap.data() as ScanDoc) : null;
  }

  async listScans(owner: string): Promise<ScanJob[]> {
    // Equality on one field; a person has a handful at a time (finished ones go when opened or expire).
    const snap = await this.db.collection("scans").where("owner", "==", owner).limit(200).get();
    return snap.docs.map((d) => fromScanDoc(d.data() as ScanDoc));
  }

  async updateScan(id: string, change: (job: ScanJob) => Partial<ScanJob> | null): Promise<ScanJob | null> {
    const ref = this.scan(id);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const job = fromScanDoc(snap.data() as ScanDoc);
      const patch = change(job);
      if (!patch) return null;
      tx.update(ref, scanDoc(patch));
      return { ...job, ...patch };
    });
  }

  async deleteScan(id: string): Promise<void> {
    await this.scan(id).delete();
  }

  async findScanByGuide(guideId: string): Promise<ScanJob | null> {
    const snap = await this.db.collection("scans").where("guideId", "==", guideId).limit(1).get();
    return snap.empty ? null : fromScanDoc(snap.docs[0]!.data() as ScanDoc);
  }

  watchScan(id: string, onChange: (job: ScanJob | null) => void): () => void {
    return this.scan(id).onSnapshot(
      (snap) => onChange(snap.exists ? fromScanDoc(snap.data() as ScanDoc) : null),
      () => {
        // Losing the listener only means a cancel is noticed at the next step instead of at once.
      },
    );
  }
}
