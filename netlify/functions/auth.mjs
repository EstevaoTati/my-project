// MWINDA DIGITAL — account endpoint: sign up, verify, sign in, sign out,
// password reset, profile, account deletion.
//
// GET  ?action=me          → { user } or 401
// POST { action, ... }     → see the switch below
//
// Rules this file keeps (OWASP ASVS 5.0, chapters 6-7):
//   * Messages never say whether an e-mail address has an account: sign-up and
//     "forgot password" answer the same thing either way.
//   * Failed sign-ins are throttled per address and per IP, with a lockout,
//     and every failure leaves an audit line (no address, no password in it).
//   * Changing the password or deleting the account asks for the current
//     password again, and a password change signs every other device out.
//   * State-changing calls are POST, same-origin and JSON only, so a form on
//     another site cannot submit them even before SameSite cookies apply.
import { json, clientIp, SlidingWindow, originRejected, readJson, audit } from "./_security.mjs";
import {
  authConfigured, gotrue, currentUser, sessionCookies, clearCookies, withCookies,
  readCookies, ACCESS_COOKIE, forgetToken, publicUser, normEmail, passwordProblem,
  cleanName, emailKey,
} from "./_auth.mjs";

const MAX_BODY = 8 * 1024;
const SIGNUP_IP = new SlidingWindow({ windowMs: 3_600_000, max: 5 });
const SIGNUP_GLOBAL = new SlidingWindow({ windowMs: 3_600_000, max: 300 });
const LOGIN_IP = new SlidingWindow({ windowMs: 15 * 60_000, max: 20 });
const RECOVER_IP = new SlidingWindow({ windowMs: 3_600_000, max: 5 });
const RECOVER_EMAIL = new SlidingWindow({ windowMs: 3_600_000, max: 3 });
const LINK_IP = new SlidingWindow({ windowMs: 15 * 60_000, max: 20 });
const ACCOUNT_IP = new SlidingWindow({ windowMs: 15 * 60_000, max: 30 });
const ME_IP = new SlidingWindow({ windowMs: 60_000, max: 120 });

/**
 * Sign-in failures, per address and per IP: 5 in 15 minutes locks that key for
 * 15 minutes. Kept apart from the founder-key lockout in _security.mjs so a
 * customer mistyping a password never locks the founder out, or the reverse.
 */
class Lockout {
  constructor(max = 5, windowMs = 15 * 60_000, lockMs = 15 * 60_000) {
    Object.assign(this, { max, windowMs, lockMs, map: new Map() });
  }
  locked(k) {
    const r = this.map.get(k);
    if (!r) return 0;
    if (r.until > Date.now()) return Math.ceil((r.until - Date.now()) / 1000);
    if (r.until) this.map.delete(k);
    return 0;
  }
  fail(k) {
    const now = Date.now();
    const r = this.map.get(k) || { n: 0, first: now, until: 0 };
    if (now - r.first > this.windowMs) { r.n = 0; r.first = now; }
    if (++r.n >= this.max) r.until = now + this.lockMs;
    this.map.set(k, r);
    if (this.map.size > 5000) for (const [key, v] of this.map) { if (!v.until || v.until < now) this.map.delete(key); if (this.map.size < 4000) break; }
  }
  ok(k) { this.map.delete(k); }
}
const BY_EMAIL = new Lockout();
const BY_IP = new Lockout(15);

const limited = (wait) => json(429, { error: "too many attempts — try again later", code: "rate_limited" }, { "retry-after": String(wait) });
const sameOriginGet = (req) => {
  const site = req.headers.get("sec-fetch-site");
  return !site || site === "same-origin" || site === "none";
};

/** Sign in with a password. Used by `login` and to re-check the password before sensitive changes. */
async function passwordGrant(email, password) {
  return gotrue("/token?grant_type=password", { body: { email, password } });
}

export default async (req) => {
  const ip = clientIp(req);
  if (!authConfigured()) return json(501, { error: "accounts are not available yet", code: "unavailable" });

  // ------------------------------------------------------------------ me --
  if (req.method === "GET") {
    if (!sameOriginGet(req)) return json(403, { error: "forbidden" });
    const wait = ME_IP.check(ip);
    if (wait) return limited(wait);
    const { user, cookies } = await currentUser(req);
    return withCookies(user ? json(200, { user }) : json(401, { error: "not signed in", code: "signed_out" }), cookies);
  }

  if (req.method !== "POST") return json(405, { error: "method not allowed" });
  if (originRejected(req)) {
    audit("auth.origin_rejected", { ip });
    return json(403, { error: "forbidden" });
  }
  if (!/^application\/json\b/i.test(req.headers.get("content-type") || "")) {
    return json(415, { error: "JSON only" });
  }
  const parsed = await readJson(req, MAX_BODY);
  if (parsed.tooLarge) return json(413, { error: "request too large" });
  if (parsed.invalid || !parsed.value || typeof parsed.value !== "object") return json(400, { error: "invalid JSON body" });
  const b = parsed.value;

  try {
    switch (b.action) {
      // ------------------------------------------------------------ signup --
      case "signup": {
        const wait = SIGNUP_IP.check(ip) || SIGNUP_GLOBAL.check("global");
        if (wait) { audit("auth.signup_rate_limited", { ip }); return limited(wait); }
        const email = normEmail(b.email);
        if (!email) return json(400, { error: "invalid e-mail address", code: "invalid_email" });
        const problem = passwordProblem(b.password, email);
        if (problem) return json(400, { error: "password not accepted", code: problem });
        if (b.accept !== true) return json(400, { error: "terms must be accepted", code: "terms_required" });

        const r = await gotrue("/signup", { body: { email, password: b.password, data: { name: cleanName(b.name) } } });
        if (r.status === 422 && /weak_password/.test(r.data.error_code || r.data.code || "")) {
          return json(400, { error: "password not accepted", code: "password_breached" });
        }
        if (r.status === 429) return limited(600);
        if (r.ok && r.data.access_token) {
          // E-mail confirmation is off in Supabase: the account is usable at
          // once. docs/supabase-setup.md says to turn it on — without it, an
          // existing address answers differently and accounts can be guessed.
          audit("auth.signup_signed_in", { ip, who: emailKey(email) });
          return withCookies(json(200, { ok: true, signedIn: true, user: publicUser(r.data.user) }), sessionCookies(r.data));
        }
        // Same answer whether the address was new, already registered, or
        // refused for a reason we will not disclose.
        audit("auth.signup_requested", { ip, who: emailKey(email), upstream: r.status });
        return json(200, { ok: true, code: "check_email" });
      }

      // ----------------------------------------------- e-mail confirmation --
      case "confirm": {
        const wait = LINK_IP.check(ip);
        if (wait) return limited(wait);
        const type = b.type === "email_change" ? "email_change" : "email";
        if (typeof b.token_hash !== "string" || !/^[\w-]{10,200}$/.test(b.token_hash)) {
          return json(400, { error: "invalid or expired link", code: "invalid_link" });
        }
        const r = await gotrue("/verify", { body: { type, token_hash: b.token_hash } });
        if (!r.ok || !r.data.access_token) {
          audit("auth.confirm_failed", { ip, upstream: r.status });
          return json(400, { error: "invalid or expired link", code: "invalid_link" });
        }
        audit("auth.confirmed", { ip, user: r.data.user?.id });
        return withCookies(json(200, { ok: true, user: publicUser(r.data.user) }), sessionCookies(r.data));
      }

      // ------------------------------------------------------------- login --
      case "login": {
        const wait = LOGIN_IP.check(ip);
        if (wait) return limited(wait);
        const email = normEmail(b.email);
        if (!email || typeof b.password !== "string" || !b.password || b.password.length > 512) {
          return json(400, { error: "e-mail or password incorrect", code: "invalid_credentials" });
        }
        const who = emailKey(email);
        const lock = BY_EMAIL.locked(who) || BY_IP.locked(ip);
        if (lock) { audit("auth.login_locked", { ip, who }); return limited(lock); }

        const r = await passwordGrant(email, b.password);
        if (r.ok && r.data.access_token) {
          BY_EMAIL.ok(who); BY_IP.ok(ip);
          audit("auth.login_ok", { ip, user: r.data.user?.id });
          return withCookies(json(200, { ok: true, user: publicUser(r.data.user) }), sessionCookies(r.data));
        }
        const code = String(r.data.error_code || r.data.code || "");
        if (/email_not_confirmed/.test(code)) {
          // Supabase only says this after checking the password, so it tells
          // nothing to someone who does not already know it.
          return json(403, { error: "e-mail address not verified yet", code: "email_not_confirmed" });
        }
        if (r.status === 429) return limited(600);
        if (r.status >= 500) return json(503, { error: "accounts temporarily unavailable", code: "unavailable" });
        BY_EMAIL.fail(who); BY_IP.fail(ip);
        audit("auth.login_failed", { ip, who });
        return json(401, { error: "e-mail or password incorrect", code: "invalid_credentials" });
      }

      // ------------------------------------------------------------ logout --
      case "logout":
      case "logout_all": {
        const c = readCookies(req);
        const access = c[ACCESS_COOKIE];
        if (access) {
          forgetToken(access);
          await gotrue("/logout?scope=" + (b.action === "logout_all" ? "global" : "local"), { token: access }).catch(() => {});
        }
        audit(b.action === "logout_all" ? "auth.logout_all" : "auth.logout", { ip });
        return withCookies(json(200, { ok: true }), clearCookies());
      }

      // ------------------------------------------------ forgotten password --
      case "recover": {
        const email = normEmail(b.email);
        const wait = RECOVER_IP.check(ip) || (email ? RECOVER_EMAIL.check(emailKey(email)) : 0);
        if (wait) return limited(wait);
        if (email) {
          const r = await gotrue("/recover", { body: { email } });
          audit("auth.recover_requested", { ip, who: emailKey(email), upstream: r.status });
        }
        return json(200, { ok: true, code: "check_email" });
      }

      case "reset": {
        const wait = LINK_IP.check(ip);
        if (wait) return limited(wait);
        if (typeof b.token_hash !== "string" || !/^[\w-]{10,200}$/.test(b.token_hash)) {
          return json(400, { error: "invalid or expired link", code: "invalid_link" });
        }
        const v = await gotrue("/verify", { body: { type: "recovery", token_hash: b.token_hash } });
        if (!v.ok || !v.data.access_token) return json(400, { error: "invalid or expired link", code: "invalid_link" });
        const problem = passwordProblem(b.password, v.data.user?.email);
        if (problem) {
          // The link is spent once verified; its session is dropped too, so a
          // rejected password does not leave a signed-in tab behind.
          await gotrue("/logout?scope=local", { token: v.data.access_token }).catch(() => {});
          return json(400, { error: "password not accepted", code: problem, linkSpent: true });
        }
        const u = await gotrue("/user", { method: "PUT", token: v.data.access_token, body: { password: b.password } });
        if (!u.ok) {
          await gotrue("/logout?scope=local", { token: v.data.access_token }).catch(() => {});
          return json(400, { error: "password not accepted", code: /same_password/.test(u.data.error_code || "") ? "same_password" : "password_breached", linkSpent: true });
        }
        // Whoever knew the old password is signed out everywhere.
        await gotrue("/logout?scope=others", { token: v.data.access_token }).catch(() => {});
        audit("auth.password_reset", { ip, user: v.data.user?.id });
        return withCookies(json(200, { ok: true, user: publicUser(v.data.user) }), sessionCookies(v.data));
      }

      // --------------------------------------------- signed-in account calls --
      case "update_profile":
      case "change_password":
      case "delete_account": {
        const wait = ACCOUNT_IP.check(ip);
        if (wait) return limited(wait);
        const { user, cookies, access } = await currentUser(req);
        if (!user) return withCookies(json(401, { error: "not signed in", code: "signed_out" }), cookies);

        if (b.action === "update_profile") {
          const r = await gotrue("/user", { method: "PUT", token: access, body: { data: { name: cleanName(b.name) } } });
          if (!r.ok) return withCookies(json(503, { error: "could not save — please retry", code: "unavailable" }), cookies);
          audit("auth.profile_updated", { ip, user: user.id });
          return withCookies(json(200, { ok: true, user: publicUser(r.data) || user }), cookies);
        }

        // Re-authentication: the current password, checked by Supabase.
        const who = emailKey(user.email);
        const lock = BY_EMAIL.locked(who);
        if (lock) return limited(lock);
        const check = typeof b.current === "string" && b.current ? await passwordGrant(user.email, b.current) : { ok: false };
        if (!check.ok || !check.data?.access_token) {
          BY_EMAIL.fail(who);
          audit("auth.reauth_failed", { ip, user: user.id, action: b.action });
          return withCookies(json(401, { error: "current password incorrect", code: "invalid_credentials" }), cookies);
        }
        BY_EMAIL.ok(who);
        const fresh = check.data;

        if (b.action === "change_password") {
          const problem = passwordProblem(b.password, user.email);
          if (problem) return withCookies(json(400, { error: "password not accepted", code: problem }), cookies);
          const r = await gotrue("/user", { method: "PUT", token: fresh.access_token, body: { password: b.password } });
          if (!r.ok) return withCookies(json(400, { error: "password not accepted", code: /same_password/.test(r.data.error_code || "") ? "same_password" : "password_breached" }), cookies);
          await gotrue("/logout?scope=others", { token: fresh.access_token }).catch(() => {});
          forgetToken(access);
          audit("auth.password_changed", { ip, user: user.id });
          return withCookies(json(200, { ok: true }), sessionCookies(fresh));
        }

        // delete_account: projects go with the account (projects.user_id
        // references auth.users ON DELETE CASCADE, migration 0006).
        const del = await gotrue(`/admin/users/${user.id}`, { method: "DELETE", admin: true });
        if (!del.ok) return withCookies(json(503, { error: "could not delete — please retry", code: "unavailable" }), cookies);
        forgetToken(access);
        audit("auth.account_deleted", { ip, user: user.id });
        return withCookies(json(200, { ok: true }), clearCookies());
      }

      default:
        return json(400, { error: "unknown action" });
    }
  } catch (error) {
    console.error("auth function error", error?.name || "error");
    audit("auth.failed", { ip, action: String(b.action).slice(0, 20) });
    return json(503, { error: "accounts temporarily unavailable", code: "unavailable" });
  }
};
