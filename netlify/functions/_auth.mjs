// MWINDA DIGITAL — user accounts.
//
// Identity is Supabase Auth (GoTrue): it stores the password hashes, sends the
// verification and reset e-mails, and issues the tokens. Nothing here hashes a
// password or signs a token — that is exactly the code not to write by hand.
//
// What this module adds is the boundary around it:
//   * The browser never holds a token it can read. The access and refresh
//     tokens live in HttpOnly, Secure, SameSite=Lax cookies with the __Host-
//     prefix (no Domain, Path=/, Secure required), so an injected script cannot
//     lift a session, and a cross-site page cannot ride one on a POST.
//   * Every function that needs a user calls currentUser(req). It validates the
//     access token with Supabase on the server — a decoded JWT is never trusted
//     on its own — and refreshes it when it has expired.
//   * Supabase's own key never reaches the browser either: the anon key is used
//     here, server side, for the auth endpoints; the service key only for the
//     database and for deleting an account.
//
// Requires SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_KEY, for a
// Supabase project used by MWINDA alone (see docs/supabase-setup.md: a project
// shared with another product shares its user list).
import { createHash } from "node:crypto";
import { pseudonym } from "./_security.mjs";

const TIMEOUT_MS = 8000;
export const ACCESS_COOKIE = "__Host-mw_session";
export const REFRESH_COOKIE = "__Host-mw_refresh";
// Idle lifetime of a session: each refresh rotates the refresh token and
// restarts this clock. The absolute lifetime is Supabase's "time-box user
// sessions" setting (docs/supabase-setup.md).
const REFRESH_MAX_AGE = 7 * 24 * 3600;
const ACCESS_MAX_AGE = 3600;

export function authConfigured() {
  return Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY && process.env.SUPABASE_SERVICE_KEY);
}

const authBase = () => String(process.env.SUPABASE_URL).replace(/\/+$/, "") + "/auth/v1";

/**
 * One call to Supabase Auth. Never throws on an HTTP error — callers map the
 * status to a generic message — but does on a network failure or timeout.
 */
export async function gotrue(path, { method = "POST", body, token, admin = false } = {}) {
  const key = admin ? process.env.SUPABASE_SERVICE_KEY : process.env.SUPABASE_ANON_KEY;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(authBase() + path, {
      method,
      headers: {
        apikey: key,
        authorization: `Bearer ${token || key}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
    // Supabase's error text can name internal settings; log the code, keep
    // the body out of every response.
    if (!res.ok) console.error("auth upstream", path.split("?")[0], res.status, String(data.error_code || data.code || "").slice(0, 60));
    return { status: res.status, ok: res.ok, data };
  } finally {
    clearTimeout(timer);
  }
}

// ----------------------------------------------------------------- cookies --
const cookie = (name, value, maxAge) =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

/** Set-Cookie values for a fresh Supabase session. */
export function sessionCookies(session) {
  const ttl = Math.max(60, Math.min(ACCESS_MAX_AGE, Number(session.expires_in) || ACCESS_MAX_AGE));
  return [
    cookie(ACCESS_COOKIE, encodeURIComponent(session.access_token), ttl),
    cookie(REFRESH_COOKIE, encodeURIComponent(session.refresh_token), REFRESH_MAX_AGE),
  ];
}

export const clearCookies = () => [cookie(ACCESS_COOKIE, "", 0), cookie(REFRESH_COOKIE, "", 0)];

export function readCookies(req) {
  const out = {};
  for (const part of (req.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k !== ACCESS_COOKIE && k !== REFRESH_COOKIE) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* malformed: ignore */ }
  }
  return out;
}

/** Attach Set-Cookie headers to a Response (one header per cookie). */
export function withCookies(res, cookies) {
  for (const c of cookies || []) res.headers.append("set-cookie", c);
  return res;
}

// ------------------------------------------------------------------- users --
const isUuid = (v) => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
// Tokens are opaque to us; this only stops a megabyte cookie reaching Supabase.
const plausibleToken = (t) => typeof t === "string" && t.length >= 16 && t.length <= 4096 && /^[\w.\-~+/=]+$/.test(t);

/** The only fields of a Supabase user that leave the server. */
export function publicUser(u) {
  if (!u || !isUuid(u.id) || !u.email) return null;
  return {
    id: u.id,
    email: String(u.email).toLowerCase(),
    name: typeof u.user_metadata?.name === "string" ? u.user_metadata.name.slice(0, 80) : "",
    createdAt: u.created_at || null,
    verified: Boolean(u.email_confirmed_at || u.confirmed_at),
  };
}

// A validated token is cached briefly per warm instance: BI polls every few
// seconds, and a round trip to Supabase on each poll would double its latency.
// Keyed by the token's hash, never the token. 30 s bounds how long a revoked
// session can still be honoured by this instance.
const VALID = new Map();   // sha256(token) -> { user, until }
const CACHE_MS = Math.min(30_000, Math.max(0, Number(process.env.AUTH_CACHE_MS ?? 30_000)));
const tokenKey = (t) => createHash("sha256").update(t).digest("hex");

async function userFor(access) {
  if (!plausibleToken(access)) return null;
  const k = tokenKey(access);
  const hit = VALID.get(k);
  if (hit && hit.until > Date.now()) return hit.user;
  const r = await gotrue("/user", { method: "GET", token: access });
  const user = r.ok ? publicUser(r.data) : null;
  if (user && user.verified) {
    VALID.set(k, { user, until: Date.now() + CACHE_MS });
    if (VALID.size > 5000) VALID.delete(VALID.keys().next().value);
    return user;
  }
  VALID.delete(k);
  return null;
}

/** Forget a token at once (sign-out), instead of waiting for the cache to expire. */
export function forgetToken(access) {
  if (plausibleToken(access)) VALID.delete(tokenKey(access));
}

/**
 * The signed-in user, or null. `cookies` holds Set-Cookie values the caller
 * must attach to its response: a refreshed session, or a cleared one.
 * Fails closed: an unreachable Supabase means no user, never a guessed one.
 */
export async function currentUser(req) {
  if (!authConfigured()) return { user: null, cookies: [] };
  const c = readCookies(req);
  try {
    if (c[ACCESS_COOKIE]) {
      const user = await userFor(c[ACCESS_COOKIE]);
      if (user) return { user, cookies: [], access: c[ACCESS_COOKIE] };
    }
    if (plausibleToken(c[REFRESH_COOKIE])) {
      const r = await gotrue("/token?grant_type=refresh_token", { body: { refresh_token: c[REFRESH_COOKIE] } });
      const user = r.ok && r.data.access_token ? publicUser(r.data.user) : null;
      if (user && user.verified) {
        VALID.set(tokenKey(r.data.access_token), { user, until: Date.now() + CACHE_MS });
        return { user, cookies: sessionCookies(r.data), access: r.data.access_token };
      }
      return { user: null, cookies: clearCookies() };
    }
  } catch (error) {
    console.error("auth check failed", error?.name || "error");
    return { user: null, cookies: [] };
  }
  return { user: null, cookies: c[ACCESS_COOKIE] ? clearCookies() : [] };
}

// ------------------------------------------------------------ validation --
export function normEmail(v) {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  if (e.length < 6 || e.length > 254) return null;
  return /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/i.test(e) ? e : null;
}

// A short list of the passwords every credential-stuffing list starts with.
// Supabase's leaked-password protection (HaveIBeenPwned) is the real check;
// turn it on in the dashboard (docs/supabase-setup.md).
const COMMON = new Set([
  "123456789012", "password1234", "motdepasse12", "azertyuiop12", "qwertyuiop12",
  "000000000000", "111111111111", "123123123123", "iloveyou1234", "admin1234567",
  "mwindadigital", "mwinda123456", "password123!", "motdepasse123",
]);

/**
 * OWASP ASVS 5.0 §6.2: at least 12 characters (ASVS's minimum is 8; 15 is its
 * recommendation without MFA), any characters including spaces, no
 * composition rules, never truncated. The ceiling is Supabase's: bcrypt reads
 * 72 bytes, so longer passwords are refused rather than silently cut.
 * Returns an error code, or null when the password is acceptable.
 */
export function passwordProblem(pw, email) {
  if (typeof pw !== "string") return "weak_password";
  const chars = [...pw].length;
  if (chars < 12) return "password_too_short";
  if (Buffer.byteLength(pw, "utf8") > 72) return "password_too_long";
  const lower = pw.toLowerCase();
  if (COMMON.has(lower) || new Set(lower).size < 5) return "password_too_common";
  const local = email ? email.split("@")[0] : "";
  if (local.length >= 4 && lower.includes(local)) return "password_contains_email";
  return null;
}

/** Display name: optional, plain text, no control characters. */
export function cleanName(v) {
  if (typeof v !== "string") return "";
  return v.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 80);
}

export const emailKey = (email) => pseudonym("acct", email).slice(0, 24);
