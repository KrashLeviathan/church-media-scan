import type { ServerConfig } from "./config.js";

export interface HttpResult {
  status: number;
  headers: Record<string, string>;
  body: string;
}

/** The parts of an HTTP request the handlers use, so they can be unit-tested without Express. */
export interface HttpRequest {
  method: string;
  /** Path without the query string. */
  path: string;
  /** The raw query string, without "?" (may be empty). */
  query: string;
  headers: Record<string, string | undefined>;
  rawBody?: Buffer;
}

/** Codes the web app understands (sent in the x-cms-error header and the JSON body). */
export type ErrorCode =
  | "unauthenticated"
  | "not_allowed"
  | "not_admin"
  | "daily_limit"
  | "spend_limit"
  | "not_configured"
  | "switched_off"
  | "feature_off"
  | "followup_limit"
  | "bad_request"
  | "not_found"
  | "method_not_allowed"
  | "conflict"
  | "rate_limited"
  | "too_large"
  | "forbidden_origin"
  | "upstream_auth"
  | "upstream_unreachable"
  | "upstream_error";

/** A JSON object body (at most 256 KB), or null. */
export function parseBody(req: HttpRequest): Record<string, unknown> | null {
  if (!req.rawBody || req.rawBody.length > 256 * 1024) return null;
  try {
    const v = JSON.parse(req.rawBody.toString("utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): HttpResult {
  return {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
    body: JSON.stringify(body),
  };
}

export function error(status: number, code: ErrorCode, message: string, headers: Record<string, string> = {}): HttpResult {
  // `type` mirrors the providers' error shape, so their client code can read the message too.
  return json(status, { error: { type: code, code, message } }, { "x-cms-error": code, ...headers });
}

export interface DecodedToken {
  uid: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  firebase?: { sign_in_provider?: string };
}

export type VerifyIdToken = (token: string) => Promise<DecodedToken>;

export interface Identity {
  uid: string;
  email: string;
  displayName: string | null;
  photoURL: string | null;
  isAdmin: boolean;
}

/**
 * The signed-in person, from a Firebase ID token in `Authorization: Bearer <token>`.
 * Only Google sign-ins with a verified email are accepted.
 */
export async function identify(
  headers: HttpRequest["headers"],
  verify: VerifyIdToken,
  config: ServerConfig,
): Promise<Identity | HttpResult> {
  const match = /^Bearer\s+(\S{20,4096})$/i.exec(headers.authorization ?? "");
  if (!match) return error(401, "unauthenticated", "Sign in to use this.");
  let decoded: DecodedToken;
  try {
    decoded = await verify(match[1]!);
  } catch {
    return error(401, "unauthenticated", "Your sign-in has expired. Sign in again.");
  }
  if (decoded.firebase?.sign_in_provider !== "google.com" || !decoded.email || decoded.email_verified !== true) {
    return error(403, "unauthenticated", "Sign in with a Google account to use this.");
  }
  const email = decoded.email.toLowerCase();
  return {
    uid: decoded.uid,
    email,
    displayName: decoded.name?.slice(0, 200) ?? null,
    photoURL: decoded.picture && /^https:\/\//.test(decoded.picture) ? decoded.picture.slice(0, 1000) : null,
    isAdmin: config.adminEmails.has(email),
  };
}

export const isResult = (v: unknown): v is HttpResult => !!v && typeof v === "object" && "status" in v && "body" in v;
