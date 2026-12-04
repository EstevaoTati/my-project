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

  function fields(form) {
    const o = {};
    new FormData(form).forEach((v, k) => { if (typeof v === 'string') o[k] = v; });
    o.consent = !!form.querySelector('[name=consent]:checked');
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
  function check(form) {
    const errs = {};
    form.querySelectorAll('[required]').forEach((el) => {
      if (el.type === 'checkbox' ? !el.checked : el.type === 'file' ? !el.files.length : !el.value.trim()) errs[el.name] = 'required';
    });
    const em = form.querySelector('[name=email]');
    if (em && em.value && !/^\S+@\S+\.\S{2,}$/.test(em.value.trim())) errs.email = 'invalid';
    const f = form.querySelector('[type=file]');
    if (f && f.files[0]) {
      const ext = f.files[0].name.toLowerCase().split('.').pop();
      if (!EXT.includes(ext)) errs.file = 'type';
      else if (f.files[0].size > MAX) errs.file = 'size';
    }
    return mark(form, errs);
  }
  // Elevated-risk visitors get a proof-of-work challenge (HTTP 428) instead of
  // a CAPTCHA: find n with SHA-256(token ":" n) starting with `bits` zero bits
  // (~1 s at the default 14 bits), then resend. Ordinary visitors never see it.
  function zeroBits(d, bits) { for (let i = 0; i < bits; i++) if (d[i >> 3] & (0x80 >> (i & 7))) return false; return true; }
  async function solve(token, bits) {
    if (!(window.crypto && crypto.subtle) || !(bits > 0 && bits <= 24)) return null;
    const enc = new TextEncoder();
    // 256 digests per await: one await per hash costs ~10x in round trips.
    for (let base = 0; base < (1 << 24); base += 256) {
      const batch = [];
      for (let n = base; n < base + 256; n++) batch.push(crypto.subtle.digest('SHA-256', enc.encode(token + ':' + n)));
      const ds = await Promise.all(batch);
      for (let i = 0; i < ds.length; i++) if (zeroBits(new Uint8Array(ds[i]), bits)) return String(base + i);
      if ((base >> 8) % 16 === 15) await new Promise((r) => setTimeout(r));
    }
    return null;
  }
  async function post(body, tries) {
    const r = await fetch(API, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let j = {};
    try { j = await r.json(); } catch (e) {}
    if (r.status === 428 && j.challenge && (tries || 0) < 2) {
      const solution = await solve(j.challenge.token, j.challenge.bits);
      if (solution !== null) return post({ ...body, pow: { token: j.challenge.token, solution } }, (tries || 0) + 1);
    }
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
        if (m.ok) {
          form.reset();
          say(form, 'm.ok', { ref: m.ref }, 'ok');
          return;
        }
        if (m.status === 422 || m.status === 429) return fail(form, 'M' + m.status, m);
        code += '/M' + m.status;
      } catch (e) { code += '/MN'; }
    }
    mailFallback(form, data);
    const st = form.querySelector('.form-status');
    if (st) st.append(` [${code}]`);
  }
  function busy(form, on) {
    const b = form.querySelector('[type=submit]');
    b.disabled = on; b.setAttribute('aria-busy', String(on));
  }

  document.querySelectorAll('form[data-kind]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!check(form)) return;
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
          if (r.status === 422 || r.status === 429) return fail(form, 'R' + r.status, r); // the visitor can fix these
          code = 'R' + r.status + (r.upstream ? '-' + r.upstream : '') + (r.rid ? '-' + r.rid : '');
        }
        if (!code) {
          let up = null;
          try { up = await fetch(r.upload.url, { method: 'PUT', headers: { 'content-type': r.upload.type, 'x-upsert': 'false' }, body: file }); } catch (e) {}
          if (!up || !up.ok) code = 'U' + (up ? up.status : 0);
        }
        if (!code) {
          let done = {};
          try { done = await post({ kind: 'manuscript-done', ref: r.ref, claim: r.claim }); } catch (e) {}
          // A file refused by the security inspection is not retried by e-mail.
          if (done.status === 422) return fail(form, 'D422', done);
          if (!done.ok) code = 'D' + (done.status || 0) + (done.upstream ? '-' + done.upstream : '') + (done.rid ? '-' + done.rid : '');
        }
        if (code) return directMail(form, data, file, code);
        form.reset();
        say(form, 'm.ok', { ref: r.ref }, 'ok');
        try { localStorage.setItem('le.lastRef', r.ref); } catch (e2) {}
      } catch (err) {
        fail(form, 'N', null);
      } finally {
        busy(form, false);
      }
    });
  });
})();
