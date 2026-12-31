/* ============================================================
   MWINDA DIGITAL — shared page behaviour
   Header (scroll state, services menu, mobile menu), reveal on
   scroll, the signed-in state in the header, and the contact
   form. No dependency. Every feature degrades to plain links.
   ============================================================ */
(() => {
  'use strict';
  const root = document.documentElement;
  root.classList.remove('no-js');
  const t = (k, v) => (window.i18n ? window.i18n.t(k, v) : k);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- header ---------- */
  const header = document.querySelector('.site-header');
  if (header) {
    const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 8);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  // Services menu: click or keyboard, closes on Escape and outside click.
  document.querySelectorAll('.nav-drop').forEach((drop) => {
    const btn = drop.querySelector('button');
    const set = (open) => { drop.classList.toggle('open', open); btn.setAttribute('aria-expanded', String(open)); };
    btn.addEventListener('click', (e) => { e.stopPropagation(); set(!drop.classList.contains('open')); });
    drop.addEventListener('keydown', (e) => { if (e.key === 'Escape') { set(false); btn.focus(); } });
    document.addEventListener('click', (e) => { if (!drop.contains(e.target)) set(false); });
    drop.addEventListener('focusout', (e) => { if (!drop.contains(e.relatedTarget)) set(false); });
  });

  // Mobile menu.
  const menuBtn = document.querySelector('.menu-btn');
  const menu = document.getElementById('mobile-menu');
  if (menuBtn && menu) {
    const set = (open) => { document.body.classList.toggle('menu-open', open); menuBtn.setAttribute('aria-expanded', String(open)); };
    menuBtn.addEventListener('click', () => set(!document.body.classList.contains('menu-open')));
    menu.addEventListener('click', (e) => { if (e.target.closest('a')) set(false); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') set(false); });
    window.addEventListener('resize', () => { if (window.innerWidth > 1020) set(false); });
  }

  document.querySelectorAll('[data-year]').forEach((el) => { el.textContent = String(new Date().getFullYear()); });

  /* ---------- reveal on scroll ---------- */
  const reveals = document.querySelectorAll('.reveal');
  if (reduced || !('IntersectionObserver' in window)) {
    reveals.forEach((el) => el.classList.add('in'));
  } else {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.05 });
    reveals.forEach((el) => io.observe(el));
  }

  /* ---------- contact form ---------- */
  const pageLoadedAt = Date.now();
  const form = document.getElementById('contactForm');
  if (form) {
    const note = document.getElementById('formNote');
    const topic = form.querySelector('#topic');
    const fromUrl = new URLSearchParams(location.search).get('topic');
    if (fromUrl && topic && [...topic.options].some((o) => o.value === fromUrl)) topic.value = fromUrl;

    const say = (msg, kind) => { note.textContent = msg; note.className = 'form-note ' + (kind || ''); };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = form.querySelector('#name').value.trim();
      const email = form.querySelector('#email').value.trim();
      const topicValue = topic.value;
      const topicLabel = topic.options[topic.selectedIndex] ? topic.options[topic.selectedIndex].text : topicValue;
      const message = form.querySelector('#message').value.trim();
      if (!name || !email || !topicValue || !message) return say(t('form.err.empty'), 'err');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return say(t('form.err.email'), 'err');
      say(t('form.ok', { name: name.split(' ')[0] }), 'ok');

      // Record the lead first: a visitor who abandons the WhatsApp hop is not
      // lost. Fire-and-forget — a storage failure never blocks the handoff.
      fetch('/.netlify/functions/lead', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name, email, topic: topicValue, message,
          source: 'website', handedOff: true,
          website: (form.querySelector('#hp_site') || {}).value || '',
          elapsed: Date.now() - pageLoadedAt,
        }),
      }).catch(() => { /* the WhatsApp handoff below still happens */ });

      const nl = String.fromCharCode(10);
      const waText = 'Nouveau message via le site MWINDA DIGITAL' + nl +
        'Nom / Name: ' + name + nl + 'Email: ' + email + nl + 'Sujet / Topic: ' + topicLabel + nl + nl + message;
      const waUrl = 'https://wa.me/17065725957?text=' + encodeURIComponent(waText);
      // Not the 'noopener' feature: with it window.open() always returns null,
      // which read as "popup blocked" every time. Cut the opener by hand.
      const win = window.open(waUrl, '_blank');
      if (win) {
        try { win.opener = null; } catch { /* cross-origin already */ }
      } else {
        // Popup blocked: a direct link instead.
        note.textContent = '';
        const a = document.createElement('a');
        a.href = waUrl; a.target = '_blank'; a.rel = 'noopener';
        a.textContent = t('form.wa') + ' →';
        note.appendChild(a);
      }
      form.reset();
    });
  }
})();
