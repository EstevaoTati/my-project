// Legal and security pages: long prose in both languages, shown by
// html[lang] (data-only="fr" / "en"). Rendered by build.mjs.
// Reviewed facts only: what the code actually does. Items marked
// "founder review" in SECURITY_REPORT.md need a human decision.
export const UPDATED = { fr: "31 décembre 2026", en: "31 December 2026" };
export const CONTACT = "estevaomacumba@gmail.com";

export const PAGES = {
  privacy: {
    title: { fr: "Politique de confidentialité", en: "Privacy policy" },
    desc: { fr: "Quelles données MWINDA DIGITAL collecte, pourquoi, combien de temps et vos droits.", en: "What data MWINDA DIGITAL collects, why, for how long, and your rights." },
    fr: `
<p>Cette politique explique quelles données MWINDA DIGITAL traite lorsque vous utilisez ce site, MWINDA AI Business Intelligence et le formulaire de contact. Nous collectons le minimum nécessaire au service.</p>
<h2>Qui est responsable</h2>
<p>MWINDA DIGITAL est responsable du traitement. Pour toute question ou demande : <a href="mailto:${CONTACT}">${CONTACT}</a>.</p>
<h2>Données que nous traitons</h2>
<ul>
<li><strong>Compte</strong> : adresse e-mail, nom facultatif, date de création. Votre mot de passe est transmis de façon chiffrée et conservé uniquement sous forme d'empreinte par notre fournisseur d'authentification ; personne chez MWINDA DIGITAL ne peut le lire.</li>
<li><strong>Projets AI Business Intelligence</strong> : la description de votre idée, le contexte que vous indiquez (pays, secteur, budget) et les contenus générés. Ils sont rattachés à votre compte et visibles par vous seul.</li>
<li><strong>Formulaire de contact</strong> : nom, e-mail, sujet et message.</li>
<li><strong>Journaux techniques</strong> : date, type d'action et une empreinte non réversible de l'adresse IP, pour la sécurité et la lutte contre les abus. Aucun mot de passe ni contenu de projet n'y figure.</li>
<li><strong>Mesures d'usage</strong> : des événements anonymes (projet créé, dossier exporté) sans donnée personnelle.</li>
</ul>
<p>Les conversations avec l'assistant public de la page MWINDA OS ne sont pas enregistrées par MWINDA DIGITAL.</p>
<h2>Pourquoi</h2>
<ul>
<li>Fournir le service que vous demandez : votre compte, vos projets, la génération des dossiers (exécution du contrat).</li>
<li>Répondre à vos messages (votre demande).</li>
<li>Protéger le service contre la fraude et les abus (intérêt légitime).</li>
</ul>
<p>Nous ne vendons pas vos données et ne les utilisons pas pour de la publicité.</p>
<h2>Cookies et stockage local</h2>
<p>Deux cookies strictement nécessaires maintiennent votre session lorsque vous êtes connecté. Ils sont inaccessibles aux scripts de la page et ne servent à aucun suivi. Le navigateur conserve aussi votre choix de langue et, pendant que vous travaillez, une copie de votre projet en cours ; elle est effacée à la déconnexion. Aucun cookie publicitaire ou de mesure d'audience tiers n'est utilisé.</p>
<h2>Prestataires</h2>
<ul>
<li><strong>Netlify</strong> : hébergement du site et exécution des fonctions serveur.</li>
<li><strong>Supabase</strong> : base de données et authentification.</li>
<li><strong>Anthropic</strong> : modèle d'IA qui rédige les dossiers. Le contenu de votre projet lui est transmis pour chaque génération, dans le cadre d'une offre professionnelle qui exclut l'entraînement des modèles sur ces données.</li>
<li><strong>Google Fonts</strong> : polices de caractères ; votre adresse IP est visible de Google lors de leur chargement.</li>
<li><strong>WhatsApp</strong> : uniquement si vous choisissez de poursuivre la conversation par WhatsApp depuis le formulaire de contact.</li>
</ul>
<p>Ces prestataires peuvent traiter les données hors de votre pays, notamment aux États-Unis et dans l'Union européenne.</p>
<h2>Durées de conservation</h2>
<ul>
<li>Compte et projets : jusqu'à ce que vous les supprimiez. La suppression du compte efface tous ses projets.</li>
<li>Résultats de génération en attente : supprimés dès que votre navigateur les a reçus ; à défaut, ils expirent après 20 minutes et sont effacés au nettoyage suivant.</li>
<li>Compteurs d'utilisation quotidienne : 31 jours.</li>
<li>Messages de contact : 18 mois après leur réception.</li>
<li>Mesures d'usage anonymes : 12 mois.</li>
</ul>
<h2>Vos droits</h2>
<p>Vous pouvez accéder à vos données, les corriger, les exporter, vous opposer à un traitement ou demander leur suppression. Depuis <a href="/account">votre compte</a>, vous pouvez modifier votre profil, supprimer un projet ou supprimer définitivement votre compte. Pour toute autre demande, écrivez à <a href="mailto:${CONTACT}">${CONTACT}</a>. Vous pouvez aussi saisir l'autorité de protection des données de votre pays.</p>
<h2>Sécurité</h2>
<p>Les échanges sont chiffrés (HTTPS), les accès aux données sont vérifiés côté serveur à chaque requête, et aucune clé d'accès à la base de données n'est jamais transmise au navigateur. Voir la page <a href="/security">Sécurité</a>.</p>
<h2>Modifications</h2>
<p>Nous mettrons cette page à jour si nos pratiques changent, avec la date ci-dessous.</p>`,
    en: `
<p>This policy explains what data MWINDA DIGITAL processes when you use this website, MWINDA AI Business Intelligence and the contact form. We collect the minimum the service needs.</p>
<h2>Who is responsible</h2>
<p>MWINDA DIGITAL is the data controller. For any question or request: <a href="mailto:${CONTACT}">${CONTACT}</a>.</p>
<h2>Data we process</h2>
<ul>
<li><strong>Account</strong>: e-mail address, optional name, creation date. Your password is sent encrypted and kept only as a hash by our authentication provider; nobody at MWINDA DIGITAL can read it.</li>
<li><strong>AI Business Intelligence projects</strong>: your idea description, the context you give (country, sector, budget) and the generated content. They are tied to your account and visible to you only.</li>
<li><strong>Contact form</strong>: name, e-mail, topic and message.</li>
<li><strong>Technical logs</strong>: date, type of action and a non-reversible hash of the IP address, for security and abuse prevention. No password or project content is written to them.</li>
<li><strong>Usage measures</strong>: anonymous events (project created, dossier exported) with no personal data.</li>
</ul>
<p>Conversations with the public assistant on the MWINDA OS page are not stored by MWINDA DIGITAL.</p>
<h2>Why</h2>
<ul>
<li>To provide the service you ask for: your account, your projects, dossier generation (performance of the contract).</li>
<li>To answer your messages (your request).</li>
<li>To protect the service against fraud and abuse (legitimate interest).</li>
</ul>
<p>We do not sell your data and do not use it for advertising.</p>
<h2>Cookies and local storage</h2>
<p>Two strictly necessary cookies keep your session while you are signed in. Page scripts cannot read them and they are not used for tracking. The browser also keeps your language choice and, while you work, a copy of your current project; it is erased when you sign out. No third-party advertising or analytics cookie is used.</p>
<h2>Service providers</h2>
<ul>
<li><strong>Netlify</strong>: website hosting and server functions.</li>
<li><strong>Supabase</strong>: database and authentication.</li>
<li><strong>Anthropic</strong>: the AI model that writes the dossiers. Your project content is sent to it for each generation, under a business offering that excludes training models on that data.</li>
<li><strong>Google Fonts</strong>: typefaces; your IP address is visible to Google when they load.</li>
<li><strong>WhatsApp</strong>: only if you choose to continue the conversation on WhatsApp from the contact form.</li>
</ul>
<p>These providers may process data outside your country, including in the United States and the European Union.</p>
<h2>Retention</h2>
<ul>
<li>Account and projects: until you delete them. Deleting the account erases all its projects.</li>
<li>Pending generation results: deleted as soon as your browser has received them; otherwise they expire after 20 minutes and are erased at the next clean-up.</li>
<li>Daily usage counters: 31 days.</li>
<li>Contact messages: 18 months after they are received.</li>
<li>Anonymous usage events: 12 months.</li>
</ul>
<h2>Your rights</h2>
<p>You can access, correct and export your data, object to processing or ask for deletion. From <a href="/account">your account</a> you can edit your profile, delete a project or permanently delete your account. For anything else, write to <a href="mailto:${CONTACT}">${CONTACT}</a>. You may also contact the data protection authority in your country.</p>
<h2>Security</h2>
<p>Traffic is encrypted (HTTPS), access to data is checked on the server for every request, and no database credential is ever sent to the browser. See the <a href="/security">Security</a> page.</p>
<h2>Changes</h2>
<p>We will update this page if our practices change, with the date below.</p>`,
  },

  terms: {
    title: { fr: "Conditions d'utilisation", en: "Terms of use" },
    desc: { fr: "Conditions d'utilisation de MWINDA AI Business Intelligence et du site MWINDA DIGITAL.", en: "Terms of use for MWINDA AI Business Intelligence and the MWINDA DIGITAL website." },
    fr: `
<p>Ces conditions s'appliquent à l'utilisation du site MWINDA DIGITAL et de MWINDA AI Business Intelligence (« le service »). En créant un compte, vous les acceptez.</p>
<h2>Le service</h2>
<p>MWINDA AI Business Intelligence aide à structurer un projet d'entreprise : analyse, business model, business plan, prévisions financières, checklist réglementaire, feuille de route et dossier téléchargeable. Les contenus sont rédigés par un modèle d'intelligence artificielle à partir des informations que vous fournissez.</p>
<h2>Votre compte</h2>
<ul>
<li>Un compte est personnel. Indiquez une adresse e-mail que vous contrôlez et gardez votre mot de passe confidentiel.</li>
<li>Prévenez-nous sans délai si vous pensez que votre compte a été utilisé par quelqu'un d'autre.</li>
<li>Vous pouvez supprimer votre compte à tout moment depuis la page <a href="/account">Mon compte</a>.</li>
</ul>
<h2>Usage acceptable</h2>
<p>Vous vous engagez à ne pas :</p>
<ul>
<li>utiliser le service pour une activité illégale, frauduleuse ou trompeuse ;</li>
<li>tenter d'accéder aux données d'autres utilisateurs, de contourner les limites d'utilisation ou de perturber le service ;</li>
<li>automatiser l'accès au service ou en extraire massivement le contenu ;</li>
<li>soumettre des données personnelles de tiers sans droit de le faire.</li>
</ul>
<h2>Nature des contenus générés</h2>
<p>Les dossiers sont une aide à la réflexion et à la structuration. Ils ne constituent pas un conseil juridique, fiscal, comptable ou financier. Les prévisions financières sont calculées à partir d'hypothèses que vous pouvez modifier et ne garantissent aucun résultat. Les obligations réglementaires indiquées doivent être vérifiées auprès des autorités ou d'un professionnel compétent avant toute décision.</p>
<h2>Vos contenus</h2>
<p>Vous restez propriétaire de vos idées et de vos projets. Vous nous autorisez à les traiter dans le seul but de fournir le service, comme décrit dans la <a href="/privacy">politique de confidentialité</a>.</p>
<h2>Limites d'utilisation et disponibilité</h2>
<p>L'utilisation gratuite est soumise à une limite quotidienne de générations, qui peut évoluer. Nous faisons de notre mieux pour que le service soit disponible, sans pouvoir garantir une disponibilité permanente.</p>
<h2>Suspension</h2>
<p>Nous pouvons suspendre un compte en cas d'abus, de tentative d'atteinte à la sécurité ou de violation de ces conditions.</p>
<h2>Responsabilité</h2>
<p>Dans les limites permises par la loi applicable, MWINDA DIGITAL n'est pas responsable des décisions prises sur la base des contenus générés, ni des pertes indirectes liées à l'utilisation du service.</p>
<h2>Modifications et contact</h2>
<p>Nous pouvons modifier ces conditions ; la date de mise à jour figure ci-dessous. Questions : <a href="mailto:${CONTACT}">${CONTACT}</a>.</p>`,
    en: `
<p>These terms apply to the use of the MWINDA DIGITAL website and MWINDA AI Business Intelligence ("the service"). By creating an account, you accept them.</p>
<h2>The service</h2>
<p>MWINDA AI Business Intelligence helps structure a business project: analysis, business model, business plan, financial forecasts, regulatory checklist, roadmap and a downloadable dossier. The content is written by an artificial intelligence model from the information you provide.</p>
<h2>Your account</h2>
<ul>
<li>An account is personal. Use an e-mail address you control and keep your password confidential.</li>
<li>Tell us without delay if you think someone else has used your account.</li>
<li>You can delete your account at any time from the <a href="/account">My account</a> page.</li>
</ul>
<h2>Acceptable use</h2>
<p>You agree not to:</p>
<ul>
<li>use the service for any illegal, fraudulent or misleading activity;</li>
<li>try to access other users' data, bypass usage limits or disrupt the service;</li>
<li>automate access to the service or extract its content at scale;</li>
<li>submit third parties' personal data without the right to do so.</li>
</ul>
<h2>Nature of the generated content</h2>
<p>Dossiers are an aid to thinking and structuring. They are not legal, tax, accounting or financial advice. Financial forecasts are computed from assumptions you can change and guarantee no result. The regulatory obligations listed must be checked with the authorities or a qualified professional before any decision.</p>
<h2>Your content</h2>
<p>You remain the owner of your ideas and projects. You authorise us to process them only to provide the service, as described in the <a href="/privacy">privacy policy</a>.</p>
<h2>Usage limits and availability</h2>
<p>Free use is subject to a daily generation limit, which may change. We do our best to keep the service available, but cannot guarantee permanent availability.</p>
<h2>Suspension</h2>
<p>We may suspend an account in case of abuse, attempts to compromise security or breach of these terms.</p>
<h2>Liability</h2>
<p>To the extent permitted by applicable law, MWINDA DIGITAL is not liable for decisions taken on the basis of generated content, nor for indirect losses linked to the use of the service.</p>
<h2>Changes and contact</h2>
<p>We may change these terms; the update date is shown below. Questions: <a href="mailto:${CONTACT}">${CONTACT}</a>.</p>`,
  },

  security: {
    title: { fr: "Sécurité", en: "Security" },
    desc: { fr: "Comment MWINDA DIGITAL protège ce site et vos données, et comment nous signaler une vulnérabilité.", en: "How MWINDA DIGITAL protects this site and your data, and how to report a vulnerability." },
    fr: `
<p>La sécurité fait partie de la conception de ce site et de MWINDA AI Business Intelligence. Aucun système n'est invulnérable ; voici ce que nous faisons pour réduire les risques, et comment nous aider.</p>
<h2>Ce que nous appliquons</h2>
<ul>
<li>Nous prenons l'OWASP ASVS 5.0 (niveau 2) comme référence pour les comptes et les données, et l'OWASP Top 10 pour les applications LLM pour l'IA. Ce sont des objectifs vérifiés par nos propres tests, pas une certification.</li>
<li>Sessions dans des cookies sécurisés inaccessibles aux scripts, vérifiées côté serveur à chaque requête.</li>
<li>Chaque projet n'est accessible qu'à son propriétaire ; la vérification est faite par le serveur, jamais par le navigateur.</li>
<li>Limitation des tentatives de connexion et des usages, messages d'erreur qui ne révèlent pas l'existence d'un compte.</li>
<li>Politique de sécurité du contenu stricte, HTTPS imposé, aucune clé d'accès dans le code envoyé au navigateur.</li>
<li>Tests de sécurité automatisés à chaque modification du code.</li>
</ul>
<h2>Signaler une vulnérabilité</h2>
<p>Si vous pensez avoir trouvé une faille, écrivez à <a href="mailto:${CONTACT}">${CONTACT}</a> avec une description et les étapes pour la reproduire. Nous accusons réception, nous vous tenons informé de la correction et nous ne poursuivons pas les recherches menées de bonne foi dans le respect des règles suivantes :</p>
<ul>
<li>n'accédez qu'à vos propres données et n'en modifiez aucune autre ;</li>
<li>pas de déni de service, de test de charge, d'hameçonnage ni d'ingénierie sociale ;</li>
<li>laissez-nous un délai raisonnable pour corriger avant toute publication.</li>
</ul>
<p>Le fichier <a href="/.well-known/security.txt">security.txt</a> reprend ces informations.</p>`,
    en: `
<p>Security is part of how this site and MWINDA AI Business Intelligence are designed. No system is invulnerable; here is what we do to reduce risk, and how you can help.</p>
<h2>What we apply</h2>
<ul>
<li>We use OWASP ASVS 5.0 (Level 2) as the reference for accounts and data, and the OWASP Top 10 for LLM Applications for AI. These are targets checked by our own tests, not a certification.</li>
<li>Sessions in secure cookies that scripts cannot read, verified on the server on every request.</li>
<li>Each project is accessible to its owner only; the check is made by the server, never by the browser.</li>
<li>Rate limits on sign-in attempts and usage, and error messages that do not reveal whether an account exists.</li>
<li>A strict content security policy, enforced HTTPS, and no access key in the code sent to the browser.</li>
<li>Automated security tests on every code change.</li>
</ul>
<h2>Reporting a vulnerability</h2>
<p>If you think you have found a weakness, write to <a href="mailto:${CONTACT}">${CONTACT}</a> with a description and the steps to reproduce it. We acknowledge receipt, keep you informed of the fix, and do not pursue good-faith research that follows these rules:</p>
<ul>
<li>access only your own data and change nothing else;</li>
<li>no denial of service, load testing, phishing or social engineering;</li>
<li>give us reasonable time to fix before any publication.</li>
</ul>
<p>The <a href="/.well-known/security.txt">security.txt</a> file repeats this information.</p>`,
  },
};
