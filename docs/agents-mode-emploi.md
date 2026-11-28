# Agents IA — mode d'emploi (LES ÉLITES)

## La demande du fondateur (résumé)

Deux agents IA reliés au site. Quand un auteur soumet son manuscrit en ligne,
tout se déclenche **automatiquement** :

1. **Agent d'édition** : édition professionnelle du livre (demandé sur
   Genspark).
2. **Agent de design** : création de la couverture professionnelle du livre,
   via l'API de **Manus**.
3. Dès qu'ils ont fini, ils **envoient leur travail par e-mail** à
   **leselitespublishinghouse@gmail.com**.

Deux écarts assumés (voir `docs/decisions/2026-11-28-les-elites-ai-agents.md`) :

- **L'édition passe par Claude (Anthropic), pas par Genspark.** Genspark ne
  publie aucune documentation d'API vérifiable. Un adaptateur Genspark pourra
  remplacer Claude si leur documentation officielle est fournie.
- **Pas de mot de passe Gmail.** L'envoi passe par Resend, un service d'e-mail
  par API ; le mot de passe partagé dans la conversation doit être changé.

## Fonctionnement, côté auteur

1. Page **Manuscrit** : l'auteur remplit le formulaire et joint son fichier
   (DOCX recommandé, ou PDF, 20 Mo maximum).
2. Il envoie. Le site lui confirme la réception avec sa référence (MS-…).
   **Aucune mention des agents sur le formulaire** (décision du fondateur) ;
   la politique de confidentialité, acceptée par la case obligatoire, indique
   l'usage d'outils d'IA. Un auteur qui refuse l'écrit à la maison : son
   manuscrit est alors traité sans IA.

## Fonctionnement, côté maison d'édition

| Étape | Ce qui se passe | Durée indicative |
|---|---|---|
| 1 | Le manuscrit est stocké dans un espace privé (Supabase) **et envoyé immédiatement par e-mail** à leselitespublishinghouse@gmail.com (fichier en pièce jointe jusqu'à 15 Mo, lien privé 7 jours ; « Répondre » écrit à l'auteur) | instantané |
| 2 | **Agent d'édition (Claude)** : il lit le texte et le corrige morceau par morceau (orthographe, grammaire, ponctuation, style, cohérence) sans réécrire la voix de l'auteur | 10 à 60 min selon la longueur |
| 3 | **Agent de couverture (Manus)** : il reçoit le manuscrit et le logo de la maison, et crée la couverture | 20 min à quelques heures |
| 4 | Le site vérifie toutes les 10 minutes si Manus a terminé et récupère les fichiers | automatique |
| 5 | Quand **les deux** ont fini : **un second e-mail** avec tout leur travail | automatique |

### Ce que contient l'e-mail

- Le titre, l'auteur, la référence (MS-…) et le statut de chaque agent.
- **Édition** :
  - `manuscrit-corrige.docx` : le texte complet corrigé ;
  - `rapport-editorial.docx` : évaluation, recommandations et liste des
    corrections importantes.
- **Couverture** :
  - la face avant (PNG) ;
  - la couverture complète avec dos (PDF) ;
  - le texte de 4e de couverture ;
  - des variantes.
- Les pièces jointes, jusqu'à 25 Mo, plus un lien de téléchargement pour chaque
  fichier (valable 7 jours).
- Un lien vers la tâche Manus, pour demander des retouches directement.
- Un lien vers le manuscrit original.

**Tout est un brouillon à relire par l'équipe éditoriale** avant d'être
renvoyé à l'auteur.

### Cas particuliers

- **Fichier non lisible** (format autre que DOCX/PDF, ou PDF scanné) : seule
  la couverture est faite ; l'e-mail l'explique.
- **Un passage refusé ou en échec** : le texte original est gardé et signalé
  dans le rapport ; rien n'est perdu.
- **Manus pose une question** : relance automatique (3 fois maximum), puis
  l'e-mail invite à ouvrir la tâche dans Manus.
- **Plus de 6 h pour la couverture** : l'e-mail part avec l'édition, et la
  tâche Manus reste ouverte.
- **Plus de 10 manuscrits dans la journée** (plafond de coût) : le manuscrit
  est reçu, mais les agents ne sont pas lancés ; la maison est prévenue.

## Mise en service (une seule fois)

1. **Changer** le mot de passe Gmail et **régénérer** les clés Manus et
   Genspark : elles ont été partagées dans une conversation.
2. **Supabase** : exécuter `supabase/migrations/0001_init.sql` puis
   `0002_ai_agents.sql`.
3. **Resend** : créer le compte **avec leselitespublishinghouse@gmail.com** et
   copier la clé API.
4. **Netlify** : créer un site relié à ce dépôt GitHub (le zip Netlify Drop ne
   contient pas les agents), puis ajouter ces variables d'environnement :
   - `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `IP_SALT` ;
   - `ANTHROPIC_API_KEY` ;
   - `MANUS_API_KEY` (la nouvelle) ;
   - `RESEND_API_KEY` ;
   - `AGENTS_SECRET` (au moins 24 caractères aléatoires).
5. **Tester** : soumettre un court DOCX, puis attendre les deux e-mails (réception immédiate, puis travail des agents)
   l'e-mail.

## Réglages

| Variable | Effet |
|---|---|
| `AGENTS_ENABLED=false` | coupe les deux agents immédiatement |
| `AGENTS_DAILY_MAX` | manuscrits par jour confiés à l'IA (10 par défaut) |
| `AGENTS_MAX_WORDS` | longueur maximale corrigée automatiquement (250 000 mots) |
| `AGENTS_NOTIFY_TO` | autre adresse de réception |
| `NOTIFY_FROM` | expéditeur, une fois un domaine vérifié chez Resend |
