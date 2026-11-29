/*
 * Contact + manuscript forms. Client-side checks are for the visitor's
 * comfort only — netlify/functions/submit.mjs re-validates everything.
 * When the server endpoint is absent (static host: 501/404), the form never
 * dead-ends: it opens the visitor's email app pre-filled to the house's real
 * address, so every button does something real on any host.
 */
(function () {
  const t = (k, v) => window.i18n.t(k, v);
  const API = '/api/submit';
  const EXT = ['pdf', 'docx', 'doc', 'odt', 'rtf'];
  const MAX = 20 * 1024 * 1024;

  // Checkbox groups (services, readership) come back as arrays; single
  // checkboxes (consent, authorized) as booleans.
  const GROUPS = ['services', 'readership'];
  function fields(form) {
    const o = {};
    new FormData(form).forEach((v, k) => {
      if (typeof v !== 'string') return;
      if (GROUPS.includes(k)) (o[k] = o[k] || []).push(v); else o[k] = v;
    });
    o.consent = !!form.querySelector('[name=consent]:checked');
    if (form.querySelector('[name=authorized]')) o.authorized = !!form.querySelector('[name=authorized]:checked');
    if (form.querySelector('[name=ai_consent]')) o.ai_consent = !!form.querySelector('[name=ai_consent]:checked');
    return o;
  }
  function mark(form, errs) {
    form.querySelectorAll('[aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
    form.querySelectorAll('.err').forEach((el) => el.remove());
    let first = null;
    for (const [name, code] of Object.entries(errs)) {
      const el = form.querySelector(`[name="${name}"]`);
      if (!el) continue;
      el.setAttribute('aria-invalid', 'true');
      const id = `err-${form.id}-${name}`;
      const s = document.createElement('span');
      s.className = 'err'; s.id = id;
      s.textContent = code === 'required' ? t('f.req') : code === 'size' ? '≤ 20 Mo / MB' : code === 'type' ? EXT.join(', ').toUpperCase() : '✕';
      (el.closest('label') || el.parentNode).appendChild(s);
      el.setAttribute('aria-describedby', id);
      first = first || el;
    }
    if (first) first.focus();
    return !first;
  }
  function check(form, scope) {
    const errs = {};
    (scope || form).querySelectorAll('[required]').forEach((el) => {
      if (el.type === 'checkbox' ? !el.checked : el.type === 'file' ? !el.files.length : !el.value.trim()) errs[el.name] = 'required';
    });
    const em = (scope || form).querySelector('[name=email]');
    if (em && em.value && !/^\S+@\S+\.\S{2,}$/.test(em.value.trim())) errs.email = 'invalid';
    const f = (scope || form).querySelector('[type=file]');
    if (f && f.files[0]) {
      const ext = f.files[0].name.toLowerCase().split('.').pop();
      if (!EXT.includes(ext)) errs.file = 'type';
      else if (f.files[0].size > MAX) errs.file = 'size';
    }
    return mark(form, errs);
  }
  async function post(body) {
    const r = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let j = {};
    try { j = await r.json(); } catch (e) {}
    return { status: r.status, ...j };
  }
  function say(form, key, vars, cls) {
    const s = form.querySelector('.form-status');
    s.className = 'form-status ' + (cls || '');
    s.textContent = t(key, vars);
  }
  // Static host fallback: hand the message to the visitor's mail client.
  function mailFallback(form, data) {
    const C = (window.LE_DATA && window.LE_DATA.site.contact) || {};
    const to = data.kind === 'manuscript' ? (C.manuscripts || C.email) : C.email;
    if (!to) return say(form, 'f.off', null, 'bad');
    const typeSel = form.querySelector('[name=type]');
    const typeLabel = typeSel ? typeSel.options[typeSel.selectedIndex].text : '';
    const subject = data.kind === 'manuscript' ? `[Manuscrit] ${data.title || ''}` : `[${typeLabel || 'Contact'}] ${data.subject || ''}`;
    const lines = [
      `${t('f.name')}: ${data.name || ''}`, `${t('f.email')}: ${data.email || ''}`,
      data.phone ? `${t('f.phone')}: ${data.phone}` : '', data.country ? `${t('f.country')}: ${data.country}` : '',
      data.kind === 'manuscript' ? `${t('m.genre')}: ${data.genre || ''} — ${t('m.lang')}: ${data.language || ''} — ${t('m.length')}: ${data.length || ''}` : '',
      '', data.summary || '', data.message || '',
      data.kind === 'manuscript' ? `\n(${t('m.attach')})` : '',
    ].filter((x, i) => x !== '' || i === 6);
    const href = `mailto:${to}?subject=${encodeURIComponent(subject.trim())}&body=${encodeURIComponent(lines.join('\n'))}`;
    const st = form.querySelector('.form-status');
    st.className = 'form-status ok';
    st.innerHTML = `${t('f.mailOpen')} <a href="${href}">${to}</a>`;
    location.href = href;
  }
  // A failure names its cause and carries a short code (step + HTTP status),
  // so the house can tell exactly where it broke: R = register, U = upload,
  // D = confirm, N = network.
  function fail(form, code, r) {
    const f = (r && r.fields) || {};
    if (r && r.fields) mark(form, r.fields);
    const key = f.file === 'size' ? 'f.errSize' : f.file === 'type' ? 'f.errType'
      : (r && r.status === 429) ? 'f.errRate' : (r && r.fields) ? 'f.errFields' : 'f.err';
    say(form, key, null, 'bad');
    const s = form.querySelector('.form-status');
    s.textContent += ` [${code}]`;
    try { console.warn('LES ÉLITES form error', code, r); } catch (e) {}
  }
  // Fallback: the file goes in the request and the server e-mails it to the
  // house (≤ 4 MB, Netlify's request cap). Larger files: the visitor's own
  // mail app opens, addressed to the house, asking them to attach the file.
  const toBase64 = (file) => new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(',')[1] || '');
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(file);
  });
  async function directMail(form, data, file, code) {
    try { console.warn('LES ÉLITES: storage route failed', code, '- sending by e-mail'); } catch (e) {}
    if (file.size <= 4 * 1024 * 1024) {
      try {
        const payload = { ...data, kind: 'manuscript-mail', file: { name: file.name, type: file.type, size: file.size, data: await toBase64(file) } };
        const m = await post(payload);
        if (m.ok) return done(form, m.ref, false);
        if (m.status === 422 || m.status === 429) return fail(form, 'M' + m.status, m);
        code += '/M' + m.status;
      } catch (e) { code += '/MN'; }
    }
    mailFallback(form, data);
    const st = form.querySelector('.form-status');
    if (st) st.append(` [${code}]`);
  }
  /* ---------- the 6-step submission (manuscrit.html) ---------- */
  const fmtSize = (n) => { const en = document.documentElement.lang === 'en'; return n >= 1048576 ? (n / 1048576).toFixed(1) + (en ? ' MB' : ' Mo') : Math.max(1, Math.round(n / 1024)) + (en ? ' KB' : ' Ko'); };
  function wizard(form) {
    const steps = [...form.querySelectorAll('.wstep[data-wstep]')].filter((el) => +el.dataset.wstep <= 5);
    const bar = [...form.querySelectorAll('.wiz-bar li')];
    const count = form.querySelector('[data-wcount]');
    const back = form.querySelector('[data-back]'), next = form.querySelector('[data-next]'), send = form.querySelector('[type=submit]');
    let cur = 1;
    form.classList.add('wiz-on');
    function show(n, focus) {
      cur = Math.max(1, Math.min(5, n));
      steps.forEach((el) => { el.hidden = +el.dataset.wstep !== cur; });
      bar.forEach((li) => { li.classList.toggle('cur', +li.dataset.w === cur); li.classList.toggle('done', +li.dataset.w < cur); });
      if (count) count.textContent = t('w.stepOf', { n: cur });
      back.hidden = cur === 1; next.hidden = cur === 5; send.hidden = cur !== 5;
      if (cur === 5) review();
      if (focus) { const st = steps.find((el) => +el.dataset.wstep === cur); const first = st && st.querySelector('input:not([type=hidden]):not([tabindex="-1"]), select, textarea'); (first || st).focus({ preventScroll: true }); form.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    }
    function review() {
      const d = fields(form), dl = form.querySelector('[data-review]');
      const file = form.querySelector('[type=file]').files[0];
      const lab = (name) => { const el = form.querySelector(`[name="${name}"]`); const l = el && (el.closest('label') || el.closest('fieldset')); const sp = l && l.querySelector('span, legend'); return sp ? sp.textContent.trim() : name; };
      const opt = (name) => { const el = form.querySelector(`[name="${name}"]`); return el && el.selectedIndex > 0 || (el && el.value) ? el.options[el.selectedIndex].text : ''; };
      const svc = (d.services || []).map((v) => { const i = form.querySelector(`[name=services][value="${v}"]`); return i ? i.nextElementSibling.textContent.trim() : v; });
      const rows = [
        [t('j.steps.0'), [d.name, d.email, d.phone, d.country, opt('comm_lang')].filter(Boolean).join(' · '), 1],
        [lab('title'), [d.title, d.genre, d.language, d.length, opt('ms_status')].filter(Boolean).join(' · '), 2],
        [lab('summary'), d.summary, 2],
        [t('w.readers'), (d.readership || []).join(' · '), 2],
        [t('w.needs'), svc.join(' · '), 3],
        [t('j.steps.3'), file ? `${file.name} (${fmtSize(file.size)})` : '', 4],
      ];
      dl.innerHTML = '';
      rows.forEach(([k, v, step]) => {
        const dt = document.createElement('dt'); dt.textContent = k;
        const dd = document.createElement('dd'); dd.textContent = v || t('w.none');
        const b = document.createElement('button'); b.type = 'button'; b.className = 'linkish'; b.textContent = t('w.edit'); b.addEventListener('click', () => show(step, true));
        dd.append(' ', b); dl.append(dt, dd);
      });
    }
    next.addEventListener('click', () => { const st = steps.find((el) => +el.dataset.wstep === cur); if (check(form, st)) show(cur + 1, true); });
    back.addEventListener('click', () => show(cur - 1, true));
    form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT' && cur < 5) { e.preventDefault(); next.click(); } });
    // Drag-and-drop zone around the native file input.
    const drop = form.querySelector('[data-drop]'), input = drop.querySelector('input'), info = drop.querySelector('[data-file]');
    const paint = () => { const f = input.files[0]; drop.classList.toggle('has', !!f); info.textContent = f ? t('w.fileOk', { name: f.name, size: fmtSize(f.size) }) : ''; if (f) check(form, drop.closest('.wstep')); };
    input.addEventListener('change', paint);
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) { input.files = e.dataTransfer.files; paint(); } });
    document.addEventListener('le:lang', () => { show(cur); paint(); });
    // Jump to the step holding a field the server refused.
    form.wizGoto = (name) => { const el = form.querySelector(`[name="${name}"]`); const st = el && el.closest('.wstep'); if (st) show(+st.dataset.wstep, false); };
    form.wizDone = (ref, mailed) => {
      steps.forEach((el) => { el.hidden = true; });
      form.querySelector('.wiz-nav').hidden = true; form.querySelector('[data-up]').hidden = true;
      bar.forEach((li) => { li.classList.remove('cur'); li.classList.add('done'); });
      if (count) count.textContent = t('w.stepOf', { n: 6 });
      const done = form.querySelector('.wiz-done');
      done.querySelector('[data-ref]').textContent = ref;
      done.querySelector('[data-mailed]').hidden = !mailed;
      done.hidden = false; form.classList.add('wiz-finished');
      const st = form.querySelector('.form-status'); st.textContent = ''; st.className = 'form-status';
      done.focus({ preventScroll: true }); done.scrollIntoView({ behavior: 'smooth', block: 'center' });
    };
    show(1);
  }
  // Real upload progress (XMLHttpRequest exposes it, fetch does not).
  function upload(url, type, file, onp) {
    return new Promise((res) => {
      const x = new XMLHttpRequest();
      x.open('PUT', url);
      x.setRequestHeader('content-type', type);
      x.setRequestHeader('x-upsert', 'false');
      x.upload.onprogress = (e) => { if (e.lengthComputable) onp(e.loaded / e.total); };
      x.onload = () => res(x.status);
      x.onerror = x.onabort = x.ontimeout = () => res(0);
      x.send(file);
    });
  }
  function progressUI(form) {
    const box = form.querySelector('[data-up]');
    if (!box) return { set() {}, retry: () => Promise.resolve(false), hide() {} };
    const barEl = box.querySelector('[data-upbar]'), txt = box.querySelector('[data-uptxt]'), btn = box.querySelector('[data-retry]');
    return {
      set(f) { box.hidden = false; btn.hidden = true; barEl.style.width = (f * 100).toFixed(1) + '%'; txt.textContent = t('w.uploading', { pct: Math.round(f * 100) }); },
      retry() { btn.hidden = false; txt.textContent = t('f.err'); return new Promise((res) => btn.addEventListener('click', () => res(true), { once: true })); },
      hide() { box.hidden = true; },
    };
  }
  function done(form, ref, mailed) {
    if (form.wizDone) return form.wizDone(ref, mailed);
    form.reset(); say(form, 'm.ok', { ref }, 'ok');
  }

  function busy(form, on) {
    const b = form.querySelector('[type=submit]');
    b.disabled = on; b.setAttribute('aria-busy', String(on));
  }

  document.querySelectorAll('form[data-kind]').forEach((form) => {
    if (form.classList.contains('wiz')) wizard(form);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (form.wizGoto) {
        // Re-check every step; open the first one with a problem.
        for (const st of form.querySelectorAll('.wstep[data-wstep]')) {
          if (+st.dataset.wstep > 5) continue;
          if (!check(form, st)) { form.wizGoto(form.querySelector('[aria-invalid=true]').name); check(form, st); return; }
        }
      } else if (!check(form)) return;
      busy(form, true); say(form, 'f.sending');
      const data = { kind: form.dataset.kind, ...fields(form) };
      try {
        if (form.dataset.kind === 'contact') {
          const r = await post(data);
          if (r.ok) { form.reset(); say(form, 'f.ok', { ref: r.ref }, 'ok'); }
          else if ((r.status === 501 || r.status === 404)) mailFallback(form, data);
          else if (r.fields) { mark(form, r.fields); say(form, 'f.err', null, 'bad'); }
          else say(form, 'f.err', null, 'bad');
          return;
        }
        // Manuscript: 1) register, 2) PUT the file to the signed URL, 3) confirm.
        const file = form.querySelector('[type=file]').files[0];
        delete data.file;
        data.file = { name: file.name, size: file.size, type: file.type };
        // Normal route: private storage + agents. Any server-side failure falls
        // back to e-mailing the manuscript straight to the house.
        let r = {}, code = '';
        try { r = await post(data); } catch (e) { code = 'N'; }
        if (!code && !r.ok) {
          if (r.status === 422 || r.status === 429) { // the visitor can fix these
            if (r.fields && form.wizGoto) form.wizGoto(Object.keys(r.fields)[0]);
            return fail(form, 'R' + r.status, r);
          }
          code = 'R' + r.status + (r.upstream ? '-' + r.upstream : '') + (r.code ? '-' + r.code : '');
        }
        if (!code) {
          const ui = progressUI(form);
          ui.set(0);
          let st = await upload(r.upload.url, r.upload.type, file, ui.set);
          if (!(st >= 200 && st < 300) && await ui.retry()) { ui.set(0); st = await upload(r.upload.url, r.upload.type, file, ui.set); }
          if (!(st >= 200 && st < 300)) code = 'U' + st; else ui.set(1);
        }
        let lastDone = {};
        if (!code) {
          try { lastDone = await post({ kind: 'manuscript-done', ref: r.ref, claim: r.claim }); } catch (e) {}
          if (!lastDone.ok) code = 'D' + (lastDone.status || 0) + (lastDone.upstream ? '-' + lastDone.upstream : '');
        }
        if (code) return directMail(form, data, file, code);
        try { localStorage.setItem('le.lastRef', r.ref); } catch (e2) {}
        return done(form, r.ref, !!lastDone.author_mailed);
      } catch (err) {
        fail(form, 'N', null);
      } finally {
        busy(form, false);
      }
    });
  });
})();
