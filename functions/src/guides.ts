import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { ServerConfig } from "./config.js";
import { error, identify, isResult, json, parseBody, type HttpRequest, type HttpResult, type VerifyIdToken } from "./http.js";
import { GUIDE_RETENTION_DAYS, kindField, levelField, type Quota, type SavedGuide, type Store } from "./store.js";

/**
 * Saved guides: a short share link for every finished guide, and a 30-day history for its owner.
 *
 *   POST   /api/guides          { payload }  save a guide; returns { id, createdAt, expiresAt }
 *   GET    /api/guides          the caller's saved guides (titles and dates only), newest first
 *   GET    /api/guides/{key}    one guide, for anyone who has its key (this is what a share link opens)
 *   POST   /api/guides/{key}/keep  add someone else's guide to the caller's history (the page that
 *                               opens a link calls it); returns { added, mine }
 *   DELETE /api/guides/{key}    take a guide out of the caller's history: their own is deleted (for
 *                               everyone), a shared one is only removed from their list
 *   POST   /api/guides/claim    move this device's guest history into the signed-in account
 *
 * Who is "the caller": a signed-in person (Authorization: Bearer <Firebase ID token>), or else a
 * guest, identified by a random key their browser keeps (X-Guest-Key). The server stores only a
 * hash of that key, so the database alone can't be used to list a guest's guides.
 *
 * Access rules: a history (own guides, plus shared guides the person opened) is for its owner only. Opening a guide needs only its key,
 * which is 96 random bits, so a guide can't be found by guessing: whoever has the link was given it.
 * Every guide expires GUIDE_RETENTION_DAYS after it was saved. After that no one can open it, and
 * Firestore's TTL policy deletes it (usually within a day).
 */

export interface GuidesDeps {
  config: ServerConfig;
  store: Store;
  verify: VerifyIdToken;
  now: () => Date;
}

const DAY_MS = 86_400_000;
const GUIDE_KEY = /^[\w-]{16}$/;
const KEEP_PATH = /^([\w-]{16})\/keep$/;
const GUEST_KEY = /^[\w-]{32,64}$/;
const MAX_PAYLOAD_CHARS = 100_000;
const MAX_LISTED = 200;
/** Guides one person or one guest device may save per day. A scan makes one. */
export const OWNER_DAILY_GUIDES = 100;
/** Shared guides one person or guest device may add to their history per day (each is a tiny record). */
export const OWNER_DAILY_KEEPS = 300;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Just enough structure to list the guide. The web app validates the whole guide with its zod schema
 * before showing it, and renders it as plain text.
 */
const Payload = z.looseObject({
  report: z.looseObject({
    media: z.looseObject({
      title: z.string().trim().min(1).max(300),
      creator: z.string().max(300),
      mediaType: z.enum(["book", "movie", "tv", "game", "music", "other"]),
      year: z.string().max(20),
    }),
  }),
  model: z.string().max(80),
  generatedAt: z.string().max(40),
  /** The slider stop it was made at; older guides have none. */
  level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
});

interface Caller {
  owner: string;
  /** Daily quotas for saving guides and for adding shared ones. */
  quotas: { save: Quota[]; keep: Quota[] };
}

/** The caller's owner id and daily quotas; null when they sent neither a sign-in nor a guest key. */
async function caller(req: HttpRequest, deps: GuidesDeps): Promise<Caller | HttpResult | null> {
  if (req.headers.authorization) {
    const who = await identify(req.headers, deps.verify, deps.config);
    if (isResult(who)) return who;
    const id = `user-${sha256(who.email).slice(0, 32)}`;
    return {
      owner: `user:${who.email}`,
      quotas: { save: [{ key: id, limit: OWNER_DAILY_GUIDES }], keep: [{ key: `keep-${id}`, limit: OWNER_DAILY_KEEPS }] },
    };
  }
  const guest = guestOwner(req);
  if (!guest) return null;
  const id = `guest-${guest.slice("guest:".length, "guest:".length + 32)}`;
  return {
    owner: guest,
    quotas: {
      // Guests need no account, so cap them all together too: it bounds what anyone can store.
      save: [{ key: id, limit: OWNER_DAILY_GUIDES }, { key: "guests", limit: deps.config.guestGuidesPerDay }],
      keep: [{ key: `keep-${id}`, limit: OWNER_DAILY_KEEPS }, { key: "guest-keeps", limit: deps.config.guestGuidesPerDay * 5 }],
    },
  };
}

function guestOwner(req: HttpRequest): string | null {
  const key = req.headers["x-guest-key"]?.trim();
  return key && GUEST_KEY.test(key) ? `guest:${sha256(key)}` : null;
}

const needCaller = () => error(401, "unauthenticated", "Sign in, or send this device's guest key.");

export async function handleGuides(req: HttpRequest, path: string, deps: GuidesDeps): Promise<HttpResult> {
  const now = deps.now();
  const rest = path.slice("/guides".length).replace(/^\//, "");

  if (rest === "") {
    const who = await caller(req, deps);
    if (isResult(who)) return who;
    if (!who) return needCaller();
    if (req.method === "GET") return json(200, { guides: await deps.store.listGuides(who.owner, now, MAX_LISTED), retentionDays: GUIDE_RETENTION_DAYS });
    if (req.method === "POST") return save(req, who, deps, now);
    return error(405, "method_not_allowed", "Use GET or POST.");
  }

  if (rest === "claim") {
    if (req.method !== "POST") return error(405, "method_not_allowed", "Use POST.");
    const who = await identify(req.headers, deps.verify, deps.config);
    if (isResult(who)) return who;
    const guest = guestOwner(req);
    if (!guest) return error(400, "bad_request", "Send this device's guest key.");
    return json(200, { moved: await deps.store.moveGuides(guest, `user:${who.email}`) });
  }

  const keep = KEEP_PATH.exec(rest);
  if (keep) {
    if (req.method !== "POST") return error(405, "method_not_allowed", "Use POST.");
    const who = await caller(req, deps);
    if (isResult(who)) return who;
    if (!who) return needCaller();
    return keepGuide(keep[1]!, who, deps, now);
  }

  if (!GUIDE_KEY.test(rest)) return error(404, "not_found", "Not found.");

  if (req.method === "GET") {
    const guide = await deps.store.getGuide(rest);
    if (!guide || guide.expiresAt <= now.toISOString()) {
      return error(404, "not_found", `This guide is no longer available. Saved guides are kept for ${GUIDE_RETENTION_DAYS} days.`);
    }
    return json(200, { id: guide.id, payload: JSON.parse(guide.payload) as unknown, createdAt: guide.createdAt, expiresAt: guide.expiresAt }, {
      "X-Robots-Tag": "noindex",
    });
  }

  if (req.method === "DELETE") {
    const who = await caller(req, deps);
    if (isResult(who)) return who;
    if (!who) return needCaller();
    // The same answer whether the guide is missing or someone else's that isn't in their list.
    if (!(await deps.store.deleteGuide(rest, who.owner))) return error(404, "not_found", "No such guide in your history.");
    return json(200, { deleted: true });
  }

  return error(405, "method_not_allowed", "Use GET or DELETE.");
}

async function save(req: HttpRequest, who: Caller, deps: GuidesDeps, now: Date): Promise<HttpResult> {
  const parsed = Payload.safeParse(parseBody(req)?.payload);
  if (!parsed.success) return error(400, "bad_request", "Send { payload: { report, model, generatedAt } }.");
  const payload = JSON.stringify(parsed.data);
  if (payload.length > MAX_PAYLOAD_CHARS) return error(400, "bad_request", "That guide is too large to save.");

  if (!(await deps.store.takeQuota(who.quotas.save, now))) {
    return error(429, "rate_limited", "Too many guides saved today. The share link holds the whole guide instead.");
  }

  const { media } = parsed.data.report;
  const guide: SavedGuide = {
    id: randomBytes(12).toString("base64url"),
    owner: who.owner,
    title: media.title.trim(),
    creator: media.creator,
    mediaType: media.mediaType,
    year: media.year,
    payload,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + GUIDE_RETENTION_DAYS * DAY_MS).toISOString(),
    // Quick checks from fast mode are labelled as such in history lists.
    ...kindField(parsed.data.report.kind),
    ...levelField(parsed.data.level),
  };
  await deps.store.saveGuide(guide);
  return json(201, { id: guide.id, createdAt: guide.createdAt, expiresAt: guide.expiresAt });
}

/** Adds a guide someone shared to the caller's history, so they can find it again. */
async function keepGuide(id: string, who: Caller, deps: GuidesDeps, now: Date): Promise<HttpResult> {
  const guide = await deps.store.getGuide(id);
  if (!guide || guide.expiresAt <= now.toISOString()) return error(404, "not_found", "This guide is no longer available.");
  if (guide.owner === who.owner) return json(200, { added: false, mine: true });
  if (await deps.store.hasRef(who.owner, id)) return json(200, { added: false, mine: false });
  if (!(await deps.store.takeQuota(who.quotas.keep, now))) return error(429, "rate_limited", "Too many guides added to your history today.");
  const { title, creator, mediaType, year, createdAt, expiresAt } = guide;
  const added = await deps.store.addRef({
    owner: who.owner,
    guideId: id,
    title,
    creator,
    mediaType,
    year,
    createdAt,
    addedAt: now.toISOString(),
    expiresAt,
    ...kindField(guide.kind),
    ...levelField(guide.level),
  });
  return json(200, { added, mine: false });
}
