import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type { ServerConfig } from "./config.js";
import { error, identify, isResult, json, parseBody, type HttpRequest, type HttpResult, type VerifyIdToken } from "./http.js";
import { GUIDE_RETENTION_DAYS, type Quota, type SavedGuide, type Store } from "./store.js";

/**
 * Saved guides: a short share link for every finished guide, and a 30-day history for its owner.
 *
 *   POST   /api/guides          { payload }  save a guide; returns { id, createdAt, expiresAt }
 *   GET    /api/guides          the caller's saved guides (titles and dates only), newest first
 *   GET    /api/guides/{key}    one guide, for anyone who has its key (this is what a share link opens)
 *   DELETE /api/guides/{key}    delete one of the caller's guides
 *   POST   /api/guides/claim    move this device's guest guides into the signed-in account
 *
 * Who is "the caller": a signed-in person (Authorization: Bearer <Firebase ID token>), or else a
 * guest, identified by a random key their browser keeps (X-Guest-Key). The server stores only a
 * hash of that key, so the database alone can't be used to list a guest's guides.
 *
 * Access rules: listing and deleting are for the owner only. Opening a guide needs only its key,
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
const GUEST_KEY = /^[\w-]{32,64}$/;
const MAX_PAYLOAD_CHARS = 100_000;
const MAX_LISTED = 200;
/** Guides one person or one guest device may save per day. A scan makes one. */
export const OWNER_DAILY_GUIDES = 100;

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
});

interface Caller {
  owner: string;
  quotas: Quota[];
}

/** The caller's owner id and daily quotas; null when they sent neither a sign-in nor a guest key. */
async function caller(req: HttpRequest, deps: GuidesDeps): Promise<Caller | HttpResult | null> {
  if (req.headers.authorization) {
    const who = await identify(req.headers, deps.verify, deps.config);
    if (isResult(who)) return who;
    return { owner: `user:${who.email}`, quotas: [{ key: `user-${sha256(who.email).slice(0, 32)}`, limit: OWNER_DAILY_GUIDES }] };
  }
  const guest = guestOwner(req);
  if (!guest) return null;
  return {
    owner: guest,
    quotas: [
      { key: `guest-${guest.slice("guest:".length, "guest:".length + 32)}`, limit: OWNER_DAILY_GUIDES },
      // Guests need no account, so cap them all together too: it bounds what anyone can store.
      { key: "guests", limit: deps.config.guestGuidesPerDay },
    ],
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
    // The same answer whether the guide is missing or someone else's.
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

  if (!(await deps.store.takeQuota(who.quotas, now))) {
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
  };
  await deps.store.saveGuide(guide);
  return json(201, { id: guide.id, createdAt: guide.createdAt, expiresAt: guide.expiresAt });
}
