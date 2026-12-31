/* ============================================================
   MWINDA DIGITAL — account pages
   /account            dashboard (projects, profile, security)
   /account/login      sign in
   /account/signup     create an account
   /account/confirm    e-mail verification link (?token_hash=…)
   /account/forgot     request a reset link
   /account/reset      choose a new password (?token_hash=…)

   The browser never sees a token: the server sets HttpOnly cookies.
   Everything shown to the user is text (textContent), never markup
   from the server.
   ============================================================ */
(() => {
  'use strict';
  const API = '/.netlify/functions/auth';
  const PROJECTS = '/.netlify/functions/project';
  const HINT = 'mwinda.signedIn';
  const t = (k, v) => (window.i18n ? window.i18n.t(k, v) : k);
  const $ = (s, el = document) => el.querySelector(s);

  // ---------------------------------------------------------- routing --
  const path = location.pathname.replace(/\/+$/, '');
  const route = (path.match(/^\/account\/(login|signup|confirm|forgot|reset)$/) || [])[1] || 'dashboard';
  const params = new URLSearchParams(location.search);

  /** Only same-site paths we know: never an open redirect. */
  function safeNext() {
    const n = params.get('next') || '';
    return /^\/(bi|account)(\/[\w\-/]*)?(\?[\w=&\-]*)?(#[\w\-.]*)?$/.test(n) ? n : null;
  }
  const next = safeNext();
  // Links between the auth pages keep the destination.
  document.querySelectorAll('a[data-keep-next]').forEach((a) => { if (next) a.href += '?next=' + encodeURIComponent(next); });
  window.addEventListener('mwinda:lang', () => {
    document.querySelectorAll('a[data-keep-next]').forEach((a) => { if (next && !a.href.includes('next=')) a.href += '?next=' + encodeURIComponent(next); });
  });

  // A token in the address bar would end up in history and screenshots.
  const tokenHash = params.get('token_hash');
  const linkType = params.get('type');
  if (tokenHash) history.replaceState(null, '', location.pathname);

  function show(view) {
    document.querySelectorAll('[data-view]').forEach((s) => { s.hidden = s.dataset.view !== view; });
    const first = $(`[data-view="${view}"] input:not([type=hidden]):not([readonly])`);
    if (first && view !== 'dashboard') first.focus({ preventScroll: true });
  }

  // -------------------------------------------------------------- api --
  async function call(url, body) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      return { ok: false, status: 0, data: { code: 'network' } };
    }
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }
  async function me() {
    try {
      const r = await fetch(API + '?action=me', { credentials: 'same-origin' });
      if (r.status === 501) return { unavailable: true };
      if (!r.ok) return null;
      return (await r.json()).user || null;
    } catch { return null; }
  }
  const errorText = (r) => {
    if (r.status === 501) return t('acct.e.unavailable');
    const key = 'acct.e.' + (r.data && r.data.code);
    const msg = t(key);
    return msg === key ? t('acct.e.generic') : msg;
  };
  function alertIn(form, msg, kind) {
    const el = $('.alert', form);
    if (!el) return;
    el.hidden = !msg;
    el.className = 'alert ' + (kind || 'err');
    el.textContent = msg || '';
  }
  function busy(form, on) {
    const b = $('button[type=submit]', form);
    if (b) { b.disabled = on; b.setAttribute('aria-busy', on ? 'true' : 'false'); }
  }
  function signedIn() {
    try { localStorage.setItem(HINT, '1'); } catch { /* ignore */ }
  }
  /** Sign-out leaves nothing of the account in this browser. */
  function forgetLocal() {
    try {
      Object.keys(localStorage).filter((k) => k.startsWith('mwinda.bi') || k === HINT).forEach((k) => localStorage.removeItem(k));
      Object.keys(sessionStorage).filter((k) => k.startsWith('mwinda.bi')).forEach((k) => sessionStorage.removeItem(k));
    } catch { /* ignore */ }
  }
  const go = (url) => { location.href = url; };

  // ------------------------------------------------- password helpers --
  document.querySelectorAll('.pw-toggle').forEach((b) => {
    b.addEventListener('click', () => {
      const input = b.parentElement.querySelector('input');
      const showIt = input.type === 'password';
      input.type = showIt ? 'text' : 'password';
      b.setAttribute('data-i18n', showIt ? 'acct.hide' : 'acct.show');
      b.textContent = t(showIt ? 'acct.hide' : 'acct.show');
    });
  });
  // A rough guide only: length matters most. The server decides.
  document.querySelectorAll('input[autocomplete="new-password"]').forEach((input) => {
    const bar = input.closest('.field').querySelector('.meter i');
    if (!bar) return;
    input.addEventListener('input', () => {
      const v = input.value, n = [...v].length, kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^\w]/, /\s/].filter((r) => r.test(v)).length;
      const score = n < 12 ? Math.min(30, n * 2.5) : Math.min(100, 45 + (n - 12) * 4 + kinds * 6);
      bar.style.width = score + '%';
      bar.style.background = score < 45 ? 'var(--err)' : score < 75 ? 'var(--gold-2)' : 'var(--ok)';
    });
  });

  // ------------------------------------------------------------ forms --
  const login = $('#loginForm');
  login.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertIn(login, '');
    const email = login.email.value.trim(), password = login.password.value;
    if (!email || !password) return alertIn(login, t('acct.e.invalid_credentials'));
    busy(login, true);
    const r = await call(API, { action: 'login', email, password });
    busy(login, false);
    if (!r.ok) return alertIn(login, errorText(r));
    signedIn();
    go(next || '/account');
  });

  const signup = $('#signupForm');
  signup.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertIn(signup, '');
    const email = signup.email.value.trim(), password = signup.password.value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return alertIn(signup, t('acct.e.invalid_email'));
    if ([...password].length < 12) return alertIn(signup, t('acct.e.password_too_short'));
    if (!signup.accept.checked) return alertIn(signup, t('acct.e.terms_required'));
    busy(signup, true);
    const r = await call(API, { action: 'signup', email, password, name: signup.name.value.trim(), accept: true });
    busy(signup, false);
    if (!r.ok) return alertIn(signup, errorText(r));
    if (r.data.signedIn) { signedIn(); return go(next || '/account'); }
    show('check');
  });

  const forgot = $('#forgotForm');
  forgot.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = forgot.email.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return alertIn(forgot, t('acct.e.invalid_email'));
    busy(forgot, true);
    const r = await call(API, { action: 'recover', email });
    busy(forgot, false);
    if (!r.ok) return alertIn(forgot, errorText(r));
    alertIn(forgot, t('acct.recover.sent'), 'ok');
    forgot.reset();
  });

  const reset = $('#resetForm');
  reset.addEventListener('submit', async (e) => {
    e.preventDefault();
    alertIn(reset, '');
    if (!tokenHash) return alertIn(reset, t('acct.e.invalid_link'));
    const password = reset.password.value;
    if ([...password].length < 12) return alertIn(reset, t('acct.e.password_too_short'));
    busy(reset, true);
    const r = await call(API, { action: 'reset', token_hash: tokenHash, password });
    busy(reset, false);
    if (!r.ok) {
      // The link is single-use: once tried, a new one is needed.
      alertIn(reset, errorText(r) + (r.data.linkSpent ? ' ' + t('acct.e.invalid_link') : ''));
      return;
    }
    signedIn();
    alertIn(reset, t('acct.reset.done'), 'ok');
    setTimeout(() => go('/account'), 900);
  });

  // ------------------------------------------------------- dashboard --
  async function dashboard() {
    const user = await me();
    if (user && user.unavailable) { show('login'); return alertIn(login, t('acct.e.unavailable')); }
    if (!user) { try { localStorage.removeItem(HINT); } catch { /* ignore */ } return go('/account/login?next=/account'); }
    signedIn();
    show('dashboard');
    const hello = $('#hello');
    const name = user.name || user.email.split('@')[0];
    const setHello = () => { hello.textContent = t('acct.dash.hello', { name }); };
    setHello();
    window.addEventListener('mwinda:lang', setHello);
    $('#pf-email').value = user.email;
    $('#pf-name').value = user.name || '';
    document.querySelectorAll('form input[name=username]').forEach((i) => { i.value = user.email; });
    loadProjects();
  }

  async function loadProjects() {
    const list = $('#projectList'), empty = $('#projectsEmpty'), panel = $('#projects');
    const r = await call(PROJECTS, { action: 'list' });
    list.textContent = '';
    if (!r.ok) {
      if (r.status === 401) return go('/account/login?next=/account');
      return alertIn(panel, errorText(r));
    }
    const items = r.data.projects || [];
    empty.hidden = items.length > 0;
    const lang = window.i18n ? window.i18n.current() : 'fr';
    for (const p of items) {
      const li = document.createElement('li');
      const grow = document.createElement('div'); grow.className = 'grow';
      const nm = document.createElement('div'); nm.className = 'name'; nm.textContent = p.name || t('acct.projects.untitled');
      const meta = document.createElement('div'); meta.className = 'meta';
      const when = p.updatedAt ? new Date(p.updatedAt).toLocaleDateString(lang === 'fr' ? 'fr-FR' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
      meta.textContent = [p.country, p.sector, when && t('acct.projects.updated', { date: when })].filter(Boolean).join(' · ');
      grow.append(nm, meta);
      const bar = document.createElement('div'); bar.className = 'progress';
      const fill = document.createElement('i'); fill.style.width = Math.max(0, Math.min(100, Number(p.progress) || 0)) + '%';
      bar.appendChild(fill);
      const open = document.createElement('a'); open.className = 'btn btn-sm'; open.href = '/bi#p=' + encodeURIComponent(p.id); open.textContent = t('acct.projects.open');
      const del = document.createElement('button'); del.type = 'button'; del.className = 'btn btn-sm btn-ghost'; del.textContent = t('acct.projects.delete');
      del.addEventListener('click', async () => {
        if (!window.confirm(t('acct.projects.confirm'))) return;
        del.disabled = true;
        const d = await call(PROJECTS, { action: 'delete', id: p.id });
        if (d.ok) { li.remove(); empty.hidden = list.children.length > 0; }
        else { del.disabled = false; alertIn(panel, errorText(d)); }
      });
      li.append(grow, bar, open, del);
      list.appendChild(li);
    }
  }

  const profile = $('#profileForm');
  profile.addEventListener('submit', async (e) => {
    e.preventDefault();
    busy(profile, true);
    const r = await call(API, { action: 'update_profile', name: profile.name.value.trim() });
    busy(profile, false);
    alertIn(profile, r.ok ? t('acct.profile.saved') : errorText(r), r.ok ? 'ok' : 'err');
  });

  const pw = $('#passwordForm');
  pw.addEventListener('submit', async (e) => {
    e.preventDefault();
    if ([...pw.password.value].length < 12) return alertIn(pw, t('acct.e.password_too_short'));
    busy(pw, true);
    const r = await call(API, { action: 'change_password', current: pw.current.value, password: pw.password.value });
    busy(pw, false);
    alertIn(pw, r.ok ? t('acct.security.pwdone') : errorText(r), r.ok ? 'ok' : 'err');
    if (r.ok) pw.reset();
  });

  async function signOut(all) {
    await call(API, { action: all ? 'logout_all' : 'logout' });
    forgetLocal();
    go('/');
  }
  $('#signOut').addEventListener('click', (e) => { e.preventDefault(); signOut(false); });
  $('#signOutAll').addEventListener('click', () => signOut(true));

  const del = $('#deleteForm');
  del.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!window.confirm(t('acct.security.deletedesc'))) return;
    busy(del, true);
    const r = await call(API, { action: 'delete_account', current: del.current.value });
    busy(del, false);
    if (!r.ok) return alertIn(del, errorText(r));
    forgetLocal();
    go('/');
  });

  // -------------------------------------------------------------- go --
  async function confirmLink() {
    show('confirm');
    const box = $('[data-view="confirm"] .alert');
    if (!tokenHash) { box.className = 'alert err'; box.textContent = t('acct.e.invalid_link'); return; }
    const r = await call(API, { action: 'confirm', token_hash: tokenHash, type: linkType === 'email_change' ? 'email_change' : 'email' });
    if (!r.ok) { box.className = 'alert err'; box.textContent = errorText(r); return; }
    signedIn();
    box.className = 'alert ok';
    box.textContent = t('acct.confirmed');
    setTimeout(() => go(next || '/bi'), 1200);
  }

  async function start() {
    if (route === 'dashboard') return dashboard();
    if (route === 'confirm') return confirmLink();
    if (route === 'reset' && !tokenHash) { show('reset'); return alertIn(reset, t('acct.e.invalid_link')); }
    if (route === 'login' || route === 'signup') {
      // Already signed in: straight to where they were going.
      let hint = null;
      try { hint = localStorage.getItem(HINT); } catch { /* ignore */ }
      if (hint) {
        const user = await me();
        if (user && !user.unavailable) return go(next || '/account');
      }
    }
    show(route);
  }
  start();
})();
