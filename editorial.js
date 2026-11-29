/* LES ÉLITES — editorial dashboard (front). Every permission is enforced by
 * /api/editorial; this file only shows what the server allows. Text from the
 * database is always inserted with textContent, never as HTML. */
(function () {
  const API = '/api/editorial';
  const $ = (s, r = document) => r.querySelector(s);
  const LABEL = { received: 'Reçu', in_review: 'En évaluation', assessment: 'Évaluation éditoriale', more_info: 'Informations complémentaires', accepted: 'Accepté', declined: 'Refusé', in_production: 'En production', published: 'Publié', decision_sent: 'Décision envoyée', pending_upload: 'Envoi inachevé' };
  const ROLE = { admin: 'Administrateur', editor: 'Éditeur', reviewer: 'Relecteur' };
  const MS = { idea: 'Idée ou plan', draft: 'Brouillon en cours', 'first-draft': 'Premier jet terminé', revised: 'Manuscrit révisé', ready: 'Prêt à publier' };
  let me = null, statuses = [], team = [], rows = [], current = null;

  async function call(action, data = {}) {
    const r = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-requested-with': 'editorial' }, body: JSON.stringify({ action, ...data }) });
    let j = {}; try { j = await r.json(); } catch (e) {}
    j.status = r.status;
    if (r.status === 401 && action !== 'login' && action !== 'password') { me = null; show('login'); }
    return j;
  }
  const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const k in props) { if (k === 'class') e.className = props[k]; else if (k.startsWith('on')) e.addEventListener(k.slice(2), props[k]); else if (props[k] !== undefined && props[k] !== null) e.setAttribute(k, props[k]); } kids.flat().forEach((c) => e.append(c instanceof Node ? c : document.createTextNode(c == null ? '' : String(c)))); return e; };
  const date = (d) => (d ? new Date(d).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  function flash(msg, bad) { const f = $('#flash'); f.textContent = msg; f.className = 'ed-flash ' + (bad ? 'bad' : 'ok'); clearTimeout(flash.t); flash.t = setTimeout(() => { f.textContent = ''; f.className = 'ed-flash'; }, 6000); }
  const errMsg = (j) => ({ credentials: 'E-mail ou mot de passe incorrect.', locked: 'Compte verrouillé 15 minutes après plusieurs échecs.', rate_limited: 'Trop de tentatives, réessayez plus tard.', not_configured: 'Espace non configuré : variables Netlify manquantes (voir le guide).', forbidden: 'Action réservée à un autre rôle.', weak: 'Mot de passe trop court (12 caractères minimum).', exists: 'Ce compte existe déjà.', github_not_configured: 'Édition du catalogue non activée (GITHUB_TOKEN manquant).', self: 'Vous ne pouvez pas retirer vos propres droits.' }[j.error] || (j.error ? 'Erreur : ' + j.error : 'Erreur réseau.'));

  function show(view) {
    ['login', 'list', 'catalog', 'team', 'audit', 'account'].forEach((v) => { $('#v-' + v).hidden = v !== view; });
    $('#nav').hidden = !me;
    document.querySelectorAll('#nav [data-view]').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.view === view));
      const need = b.dataset.need; b.hidden = !me || (need === 'admin' && me.role !== 'admin') || (need === 'editor' && me.role === 'reviewer');
    });
    if (view === 'list') loadList();
    if (view === 'catalog') loadCatalog();
    if (view === 'team') loadTeam();
    if (view === 'audit') loadAudit();
    if (view === 'account') $('#whoami').textContent = `${me.name} · ${me.email} · ${ROLE[me.role]}`;
  }

  /* ---------- manuscripts ---------- */
  async function loadList() {
    const j = await call('list', { status: $('#fStatus').value, q: $('#q').value });
    if (!j.ok) return flash(errMsg(j), true);
    rows = j.rows; team = j.team || [];
    const tb = $('#rows'); tb.innerHTML = '';
    rows.forEach((r) => {
      const who = team.find((u) => u.id === r.assigned_to);
      const tr = el('tr', { tabindex: '0', class: current === r.id ? 'sel' : '', onclick: () => open(r.id), onkeydown: (e) => { if (e.key === 'Enter') open(r.id); } },
        el('td', {}, r.ref), el('td', {}, date(r.received_at || r.created_at)), el('td', {}, r.title), el('td', {}, r.name), el('td', {}, el('span', { class: 'pill s-' + r.status }, LABEL[r.status] || r.status)), el('td', {}, who ? who.name : '—'));
      tb.append(tr);
    });
    $('#empty').hidden = rows.length > 0;
  }
  async function open(id) {
    current = id;
    document.querySelectorAll('#rows tr').forEach((tr, i) => tr.classList.toggle('sel', rows[i] && rows[i].id === id));
    const j = await call('get', { id });
    if (!j.ok) return flash(errMsg(j), true);
    renderDetail(j);
  }
  function renderDetail(j) {
    const s = j.submission, d = $('#detail'); d.hidden = false; d.innerHTML = '';
    const isEditor = me.role !== 'reviewer';
    const kv = (k, v) => v ? [el('dt', {}, k), el('dd', {}, v)] : [];
    d.append(
      el('div', { class: 'ed-dh' }, el('h2', {}, s.title), el('button', { type: 'button', class: 'x', 'aria-label': 'Fermer', onclick: () => { d.hidden = true; current = null; } }, '×')),
      el('p', { class: 'muted' }, `${s.ref} · reçu le ${date(s.received_at || s.created_at)}`),
      el('dl', { class: 'ed-kv' },
        kv('Auteur', `${s.name} — ${s.email}${s.phone ? ' — ' + s.phone : ''}`), kv('Pays', s.country), kv('Langue de communication', s.comm_lang),
        kv('Genre', s.genre), kv('Langue du manuscrit', s.language), kv('Longueur', s.length), kv('État', MS[s.ms_status] || s.ms_status),
        kv('Lectorat visé', s.readership), kv('Services souhaités', (s.services || []).join(', ')), kv('Résumé', s.summary), kv('Message', s.message),
        kv('Autorisé à soumettre', s.authorized === true ? 'Oui' : s.authorized === false ? 'Non' : ''),
        kv('Fichier', `${s.file_name} (${Math.round((s.file_size || 0) / 1024)} Ko)`)),
      el('div', { class: 'ed-actions' }, el('button', { type: 'button', class: 'btn btn-gold btn-sm', onclick: () => dl(s.id, 'manuscript') }, 'Télécharger le manuscrit')),
    );
    // AI deliverables
    if (j.ai) {
      const files = [];
      if (j.ai.edit_outputs && j.ai.edit_outputs.docx) files.push(['Manuscrit corrigé (IA)', j.ai.edit_outputs.docx], ['Rapport éditorial (IA)', j.ai.edit_outputs.report]);
      (j.ai.design_outputs || []).forEach((f) => files.push(['Couverture : ' + f.name, f.file]));
      d.append(el('h3', {}, 'Travail des agents IA'), el('p', { class: 'muted' }, `Édition : ${j.ai.edit_status}${j.ai.edit_error ? ' — ' + j.ai.edit_error : ''} · Couverture : ${j.ai.design_status}${j.ai.design_error ? ' — ' + j.ai.design_error : ''}`),
        el('div', { class: 'ed-actions' }, files.map(([n, p]) => el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => dl(s.id, 'ai:' + p) }, n)), j.ai.manus_task_url ? el('a', { class: 'btn btn-ghost btn-sm', href: j.ai.manus_task_url, target: '_blank', rel: 'noopener' }, 'Tâche Manus') : ''));
    }
    // status + assignment
    if (isEditor) {
      const st = el('select', { 'aria-label': 'Statut' }, statuses.map((v) => { const o = el('option', { value: v }, LABEL[v] || v); if (v === s.status) o.selected = true; return o; }));
      const as = el('select', { 'aria-label': 'Assigné à' }, el('option', { value: '' }, '— personne —'), team.filter((u) => u.active).map((u) => { const o = el('option', { value: u.id }, `${u.name} (${ROLE[u.role]})`); if (u.id === s.assigned_to) o.selected = true; return o; }));
      d.append(el('h3', {}, 'Suivi'), el('div', { class: 'ed-grid' },
        el('label', {}, 'Statut', st, el('button', { type: 'button', class: 'btn btn-gold btn-sm', onclick: async () => { const r = await call('status', { id: s.id, status: st.value }); r.ok ? (flash('Statut enregistré.'), loadList(), open(s.id)) : flash(errMsg(r), true); } }, 'Enregistrer')),
        el('label', {}, 'Assigné à', as, el('button', { type: 'button', class: 'btn btn-gold btn-sm', onclick: async () => { const r = await call('assign', { id: s.id, user_id: as.value || null }); r.ok ? (flash('Assignation enregistrée.'), loadList()) : flash(errMsg(r), true); } }, 'Assigner'))));
    } else d.append(el('p', {}, 'Statut : ', el('span', { class: 'pill s-' + s.status }, LABEL[s.status] || s.status)));
    // notes
    const notes = el('ul', { class: 'ed-notes' }, (j.notes || []).map((n) => { const a = team.find((u) => u.id === n.author_id); return el('li', {}, el('small', {}, `${a ? a.name : 'Équipe'} · ${date(n.created_at)}`), el('p', {}, n.body)); }));
    const nb = el('textarea', { rows: '3', maxlength: '4000', 'aria-label': 'Nouvelle note' });
    d.append(el('h3', {}, 'Notes internes'), el('p', { class: 'muted' }, 'Jamais visibles par l’auteur.'), notes, nb,
      el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: async () => { if (!nb.value.trim()) return; const r = await call('note', { id: s.id, body: nb.value }); r.ok ? (flash('Note ajoutée.'), open(s.id)) : flash(errMsg(r), true); } }, 'Ajouter la note'));
    // message to the author
    if (isEditor) {
      const sub = el('input', { maxlength: '200', 'aria-label': 'Objet', placeholder: 'Objet' }), body = el('textarea', { rows: '5', maxlength: '6000', 'aria-label': 'Message', placeholder: 'Votre message à l’auteur' });
      d.append(el('h3', {}, 'Écrire à l’auteur'), el('ul', { class: 'ed-notes' }, (j.messages || []).map((m) => el('li', {}, el('small', {}, `${date(m.sent_at)} · ${m.delivered ? 'envoyé' : 'non envoyé : ' + (m.error || '')}`), el('p', {}, el('b', {}, m.subject), ' — ', m.body)))),
        sub, body, el('button', { type: 'button', class: 'btn btn-gold btn-sm', onclick: async () => { if (!sub.value.trim() || !body.value.trim()) return; const r = await call('message', { id: s.id, subject: sub.value, body: body.value }); r.ok ? (flash('Message envoyé à l’auteur.'), open(s.id)) : (flash('Message non envoyé : ' + (r.error || 'erreur'), true), open(s.id)); } }, 'Envoyer'),
        el('p', { class: 'fine' }, 'Tant que le domaine n’est pas vérifié chez Resend, les e-mails vers d’autres adresses que celle du compte Resend sont refusés.'));
    }
    // history
    if ((j.events || []).length) d.append(el('h3', {}, 'Historique'), el('ul', { class: 'ed-notes' }, j.events.map((e) => el('li', {}, el('small', {}, date(e.at)), ' ', LABEL[e.status] || e.status))));
  }
  async function dl(id, what) {
    const j = await call('download', { id, what });
    if (!j.ok) return flash(errMsg(j), true);
    window.open(j.url, '_blank', 'noopener');
  }

  /* ---------- catalogue ---------- */
  async function loadCatalog() {
    const j = await call('catalog');
    if (!j.ok) return flash(errMsg(j), true);
    $('#catNote').textContent = j.editable ? 'Les modifications sont publiées sur le site quelques minutes après l’enregistrement (redéploiement automatique). Laissez un champ vide pour garder le texte d’origine.' : 'Lecture seule : ajoutez GITHUB_TOKEN dans Netlify pour activer l’édition (voir le guide).';
    const box = $('#catList'); box.innerHTML = '';
    j.books.forEach((b) => {
      const o = (j.overrides.books || {})[b.id] || {};
      const f = (k, val, ph, big) => { const i = el(big ? 'textarea' : 'input', { name: k, placeholder: ph || '', rows: big ? '4' : null, disabled: j.editable ? null : '' }); i.value = val || ''; return i; };
      const form = el('form', { class: 'ed-card' },
        el('h2', {}, b.fr.title),
        el('div', { class: 'ed-grid' },
          el('label', {}, 'Titre (FR)', f('fr_title', o.fr && o.fr.title, b.fr.title)), el('label', {}, 'Titre (EN)', f('en_title', o.en && o.en.title, b.en.title)),
          el('label', {}, 'Description (FR)', f('fr_desc', o.fr && o.fr.desc, b.fr.desc, true)), el('label', {}, 'Description (EN)', f('en_desc', o.en && o.en.desc, b.en.desc, true)),
          el('label', {}, 'Lien d’achat (https://…)', f('buy_url', o.buy ? o.buy.url : '', b.buy ? b.buy.url : '')), el('label', {}, 'Libellé du lien', f('buy_label', o.buy ? o.buy.label : '', b.buy ? b.buy.label : 'Amazon')),
          el('label', {}, 'Langues (séparées par des virgules)', f('languages', (o.languages || []).join(', '), (b.languages || []).join(', '))), el('label', {}, 'Prix (tel qu’affiché, facultatif)', f('price', o.price, b.price || ''))),
        j.editable ? el('button', { class: 'btn btn-gold btn-sm', type: 'submit' }, 'Enregistrer') : '');
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const v = Object.fromEntries(new FormData(form));
        const edit = { fr: { title: v.fr_title, desc: v.fr_desc }, en: { title: v.en_title, desc: v.en_desc }, languages: v.languages ? v.languages.split(',').map((x) => x.trim()).filter(Boolean) : undefined, price: v.price || undefined };
        if (v.buy_url) edit.buy = { url: v.buy_url, label: v.buy_label };
        const r = await call('catalog_save', { book: b.id, edit });
        r.ok ? flash('Enregistré. Le site sera mis à jour après le redéploiement.') : flash(errMsg(r), true);
      });
      box.append(form);
    });
  }

  /* ---------- team & audit ---------- */
  async function loadTeam() {
    const j = await call('users');
    if (!j.ok) return flash(errMsg(j), true);
    const tb = $('#users'); tb.innerHTML = '';
    j.users.forEach((u) => {
      const role = el('select', { 'aria-label': 'Rôle' }, Object.keys(ROLE).map((r) => { const o = el('option', { value: r }, ROLE[r]); if (r === u.role) o.selected = true; return o; }));
      const act = el('input', { type: 'checkbox', 'aria-label': 'Actif' }); act.checked = u.active;
      const save = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: async () => { const r = await call('user_save', { id: u.id, role: role.value, active: act.checked }); r.ok ? flash('Membre mis à jour.') : flash(errMsg(r), true); loadTeam(); } }, 'Enregistrer');
      const reset = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: async () => { const pw = prompt('Nouveau mot de passe provisoire (12 caractères min.) pour ' + u.name); if (!pw) return; const r = await call('user_save', { id: u.id, password: pw }); r.ok ? flash('Mot de passe réinitialisé. Transmettez-le de vive voix.') : flash(errMsg(r), true); } }, 'Réinitialiser le mot de passe');
      tb.append(el('tr', {}, el('td', {}, u.name), el('td', {}, u.email), el('td', {}, role), el('td', {}, act), el('td', {}, date(u.last_login_at)), el('td', {}, save, ' ', reset)));
    });
  }
  async function loadAudit() {
    const j = await call('audit');
    if (!j.ok) return flash(errMsg(j), true);
    const tb = $('#auditRows'); tb.innerHTML = '';
    j.rows.forEach((r) => tb.append(el('tr', {}, el('td', {}, date(r.at)), el('td', {}, r.action), el('td', {}, r.target || ''), el('td', {}, Object.keys(r.meta || {}).length ? JSON.stringify(r.meta) : ''))));
  }

  /* ---------- wiring ---------- */
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const j = await call('login', { email: f.get('email'), password: f.get('password') });
    if (!j.ok) return flash(errMsg(j), true);
    e.target.reset(); await boot();
  });
  $('#logout').addEventListener('click', async () => { await call('logout'); me = null; show('login'); });
  $('#pwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const j = await call('password', { current: f.get('current'), next: f.get('next') });
    if (!j.ok) return flash(errMsg(j), true);
    flash('Mot de passe changé. Reconnectez-vous.'); me = null; show('login');
  });
  $('#userForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const j = await call('user_save', Object.fromEntries(new FormData(e.target)));
    if (!j.ok) return flash(errMsg(j), true);
    e.target.reset(); flash('Compte créé. Transmettez le mot de passe provisoire de vive voix.'); loadTeam();
  });
  document.querySelectorAll('#nav [data-view]').forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));
  let qt; $('#q').addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(loadList, 250); });
  $('#fStatus').addEventListener('change', loadList);

  async function boot() {
    const j = await call('me');
    if (!j.ok) { if (j.status === 501) flash(errMsg(j), true); return show('login'); }
    me = j.user; statuses = j.statuses;
    const fs = $('#fStatus'); fs.length = 1; statuses.forEach((v) => fs.append(el('option', { value: v }, LABEL[v] || v)));
    show('list');
  }
  boot();
})();
