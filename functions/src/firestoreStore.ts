import { FieldPath, FieldValue, type Firestore } from "firebase-admin/firestore";
import {
  dayOf,
  decideReservation,
  emptyDay,
  newMember,
  normalizeMember,
  type AppSettings,
  type DailyUsage,
  type LoginProfile,
  type Member,
  type Store,
  type UsageEvent,
} from "./store.js";

/**
 * Collections (only the Cloud Functions read or write them; firestore.rules denies all client access):
 *   members/{email}       one per person: profile, access, lifetime usage, today's request count
 *   usage/{auto-id}       one per AI request made with the included key
 *   usageDaily/{YYYY-MM-DD} running totals for the admin dashboard
 *   config/app            admin-editable settings (daily limit, prices)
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
}
