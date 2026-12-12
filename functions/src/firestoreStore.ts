import { FieldPath, FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import {
  byNewest,
  dayOf,
  decideReservation,
  emptyDay,
  newMember,
  normalizeMember,
  type AppSettings,
  type DailyUsage,
  type GuideSummary,
  type LoginProfile,
  type Member,
  type Quota,
  type SavedGuide,
  type Store,
  type UsageEvent,
} from "./store.js";

/** A guide as stored: expiresAt is a Timestamp so the TTL policy (infra/terraform/accounts.tf) can delete it. */
type GuideDoc = Omit<SavedGuide, "expiresAt"> & { expiresAt: Timestamp };

const SUMMARY_FIELDS = ["id", "title", "creator", "mediaType", "year", "createdAt", "expiresAt"] as const;

/**
 * Collections (only the Cloud Functions read or write them; firestore.rules denies all client access):
 *   members/{email}       one per person: profile, access, lifetime usage, today's request count
 *   usage/{auto-id}       one per AI request made with the included key
 *   usageDaily/{YYYY-MM-DD} running totals for the admin dashboard
 *   config/app            admin-editable settings (daily limit, prices)
 *   guides/{key}          saved guides, deleted by a TTL policy on expiresAt (30 days)
 *   quotas/{key}:{day}    daily counters that limit how many guides can be saved, also TTL-deleted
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

  async reserveRequest(email: string, opts: { isAdmin: boolean; limit: number; now: Date }) {
    const ref = this.member(email);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const m = snap.exists ? normalizeMember(email, snap.data() as Partial<Member>) : null;
      const r = decideReservation(m, opts);
      if (r.ok) tx.set(ref, { email, usageDay: dayOf(opts.now), usageDayRequests: r.used }, { merge: true });
      return r;
    });
  }

  async recordUsage(e: UsageEvent): Promise<void> {
    const inc = FieldValue.increment;
    const cost = e.costUsd ?? 0;
    const batch = this.db.batch();
    batch.create(this.db.collection("usage").doc(), e);
    batch.set(
      this.member(e.email),
      {
        email: e.email,
        requests: inc(1),
        costUsd: inc(cost),
        inputTokens: inc(e.inputTokens),
        outputTokens: inc(e.outputTokens),
        searches: inc(e.searches),
        lastUsedAt: e.at,
      },
      { merge: true },
    );
    // Nested objects (not dotted field paths) so model names and emails with dots stay single keys.
    batch.set(
      this.db.collection("usageDaily").doc(e.at.slice(0, 10)),
      {
        day: e.at.slice(0, 10),
        requests: inc(1),
        errors: inc(e.status >= 400 ? 1 : 0),
        inputTokens: inc(e.inputTokens),
        outputTokens: inc(e.outputTokens),
        searches: inc(e.searches),
        costUsd: inc(cost),
        unpricedRequests: inc(e.costUsd === null && e.status < 400 ? 1 : 0),
        byModel: {
          [e.model]: { requests: inc(1), costUsd: inc(cost), inputTokens: inc(e.inputTokens), outputTokens: inc(e.outputTokens), searches: inc(e.searches) },
        },
        byUser: { [e.email]: { requests: inc(1), costUsd: inc(cost) } },
      },
      { merge: true },
    );
    await batch.commit();
  }

  async getSettings(defaults: AppSettings): Promise<AppSettings> {
    const snap = await this.db.collection("config").doc("app").get();
    const data = (snap.data() ?? {}) as Partial<AppSettings>;
    return {
      dailyRequestLimit: typeof data.dailyRequestLimit === "number" ? data.dailyRequestLimit : defaults.dailyRequestLimit,
      prices: data.prices && typeof data.prices === "object" ? data.prices : defaults.prices,
    };
  }

  async saveSettings(s: AppSettings): Promise<void> {
    await this.db.collection("config").doc("app").set(s);
  }

  async usageReport(sinceDay: string, recentLimit: number) {
    const [days, recent] = await Promise.all([
      this.db.collection("usageDaily").where(FieldPath.documentId(), ">=", sinceDay).get(),
      this.db.collection("usage").orderBy("at", "desc").limit(recentLimit).get(),
    ]);
    return {
      days: days.docs
        .map((d) => ({ ...emptyDay(d.id), ...(d.data() as Partial<DailyUsage>), day: d.id }))
        .sort((a, b) => a.day.localeCompare(b.day)),
      recent: recent.docs.map((d) => d.data() as UsageEvent),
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

  async listGuides(owner: string, now: Date, limit: number): Promise<GuideSummary[]> {
    // Equality on one field needs no composite index; there are at most a few hundred per person.
    const snap = await this.db.collection("guides").where("owner", "==", owner).select(...SUMMARY_FIELDS).limit(1000).get();
    const at = now.toISOString();
    return snap.docs
      .map((d) => {
        const g = d.data() as Pick<GuideDoc, (typeof SUMMARY_FIELDS)[number]>;
        return { ...g, expiresAt: g.expiresAt.toDate().toISOString() };
      })
      .filter((g) => g.expiresAt > at)
      .sort(byNewest)
      .slice(0, limit);
  }

  async deleteGuide(id: string, owner: string): Promise<boolean> {
    const ref = this.db.collection("guides").doc(id);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists || snap.get("owner") !== owner) return false;
      tx.delete(ref);
      return true;
    });
  }

  async moveGuides(from: string, to: string): Promise<number> {
    const snap = await this.db.collection("guides").where("owner", "==", from).limit(1000).get();
    for (let i = 0; i < snap.docs.length; i += 400) {
      const batch = this.db.batch();
      for (const d of snap.docs.slice(i, i + 400)) batch.update(d.ref, { owner: to });
      await batch.commit();
    }
    return snap.size;
  }
}
