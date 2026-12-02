# 242Konnect — l'agent administrateur

Un agent qui administre les comptes à votre place : il vérifie chaque nouveau
prestataire et chaque nouveau compte, approuve ce qui est conforme, demande
des corrections, vous soumet les cas graves, et suit les prises de contact
restées sans réponse.

Il n'apparaît nulle part sur la plateforme : pas de compte, pas de profil,
pas de message en son nom. Il vit ici, dans Claude, et agit sur Supabase.

## Ce qu'il fait

| | |
|---|---|
| **Prestataires** | Vérifie chaque nouvelle annonce et chaque annonce modifiée. Conforme : approuvée, donc visible dans sa catégorie pour les clients de son pays. Incomplète ou douteuse : mise en attente, avec le motif affiché au prestataire dans son espace. |
| **Comptes** | Contrôle chaque nouveau compte (particulier ou prestataire) et chaque changement de coordonnées. Signale les comptes incomplets et les doublons. |
| **Mise en relation** | Repère les clients qui ont écrit à un prestataire sans réponse depuis 24 h et les demandes que personne n'a prises, et indique les autres prestataires du même métier et du même pays. |
| **Rapport** | À chaque passage : ce qu'il a décidé, ce qui attend votre validation, les chiffres (comptes, prestataires par statut et par pays, contacts). |

## Les critères

**Critères objectifs — vérifiés par la base, l'agent ne peut pas passer outre.**
Une annonce n'est approuvée que si tout est présent :

- adresse e-mail vérifiée, profil Prestataire activé, dossier rempli ;
- photo de profil ;
- date de naissance valide, 16 ans ou plus ;
- métier choisi dans la liste, zone d'intervention, ville, pays identique à celui du compte ;
- modèle de prix, et montant sauf « sur devis » ;
- au moins une durée de mission acceptée ;
- biographie d'au moins 20 caractères (réglable) ;
- contrat Prestataire signé ;
- compte non suspendu.

Les pièces justificatives ne sont **pas** exigées par défaut, comme dans le
formulaire d'inscription actuel ; un réglage les rend obligatoires (voir plus
bas).

**Critères de jugement — appréciés par l'agent.** Le nom ressemble à un nom ;
la biographie décrit un service, et ce service correspond au métier choisi ;
la zone est un lieu ; aucun téléphone, e-mail ou lien dans les textes ; rien
d'illégal ; pas de doublon. En cas de doute, il met en attente plutôt que
d'approuver.

**Comptes particuliers.** Un compte complet est utilisable immédiatement,
sans attendre l'agent : l'inscription impose déjà l'e-mail vérifié, le nom, le
téléphone, l'adresse et les consentements. L'agent contrôle ensuite, et ne
peut qu'en proposer la suspension en cas d'abus.

## Ce qu'il décide seul, et ce qui vous revient

Le réglage `agent_mode` fixe son autonomie :

| Mode | Approuver, mettre en attente | Refuser, suspendre |
|---|---|---|
| `observe` | proposé | proposé |
| `supervised` (par défaut) | **appliqué** | proposé, vous validez |
| `auto` | appliqué | appliqué, dans la limite de 10 refus et 3 suspensions par jour |

Pourquoi `supervised` par défaut : approuver à tort se corrige en une minute ;
refuser ou suspendre à tort coûte un vrai prestataire. Passez à `auto` quand
ses propositions vous auront convaincu.

Dans tous les modes : il ne supprime jamais rien, ne réactive jamais un
compte suspendu, n'attribue pas le badge de vérification des pièces, et ne
lit ni e-mail, ni téléphone, ni adresse, ni date de naissance, ni pièce
d'identité — seulement leur présence.

## L'utiliser

- **À la demande** : tapez `/konnect-admin` dans Claude Code.
- **Répondre à une proposition** : « confirme la proposition 12 » ou
  « rejette la 12 ».
- **Décider vous-même** : « approuve l'annonce de … », « suspends le compte
  de … parce que … », « réactive le compte de … ».
- **Planifié** : depuis le 15 novembre 2026, la tâche planifiée « 242Konnect —
  agent administrateur (passage) » le lance toutes les 6 heures. Elle
  s'exécute dans la session Claude Code du projet, parce qu'une tâche
  planifiée créée par l'agent dans une session neuve n'a pas le connecteur
  Supabase. Pour l'arrêter : désactivez-la dans la liste de vos tâches
  planifiées sur claude.ai, ou coupez l'agent en base (réglage
  `agent_enabled`, ci-dessous). Pour une tâche indépendante de cette session,
  créez-la vous-même depuis claude.ai avec le connecteur Supabase et le texte
  de `.claude/agents/konnect-admin.md`.

## Les réglages (Supabase → SQL Editor)

```sql
-- Arrêt immédiat de l'agent (vos propres décisions restent possibles)
update public.admin_settings set value = 'false' where key = 'agent_enabled';

-- Autonomie : "observe", "supervised" ou "auto"
update public.admin_settings set value = '"supervised"' where key = 'agent_mode';

-- Rendre une pièce justificative obligatoire pour être approuvé
update public.admin_settings set value = 'true' where key = 'require_document';

-- Longueur minimale de la biographie
update public.admin_settings set value = '40' where key = 'min_bio_length';
```

Le journal complet, décisions appliquées et propositions :

```sql
select at, actor, subject_type, decision, reason, applied, resolution
  from public.admin_actions order by id desc limit 50;
```

## Mise en production

Fait le 15 novembre 2026 : les deux fichiers `supabase/apply/` ont été collés
par le fondateur dans l'éditeur SQL, l'installation a été vérifiée, le premier
passage a contrôlé les 16 comptes existants (aucune annonce en attente, aucune
proposition), et la tâche planifiée est active.

Pour réinstaller sur une autre base : coller
`supabase/apply/2026-11-11_contact_requests.sql` puis
`supabase/apply/2026-11-15_admin_agent.sql`, lancer `/konnect-admin`, puis
créer la tâche planifiée.

Les annonces que vous avez déjà approuvées sont conservées telles quelles :
l'agent part des nouvelles inscriptions et des modifications.

## Limites à connaître

- **Il ne vérifie pas l'identité.** Il juge la cohérence d'une annonce, pas
  l'authenticité d'une pièce. Le badge « vérifié » des documents reste une
  décision humaine.
- **Il ne peut pas relancer un prestataire.** Il n'existe encore ni e-mail,
  ni SMS, ni notification vers les utilisateurs : il vous signale qui
  relancer. Un canal de notification est l'étape suivante pour une mise en
  relation active.
- **Une annonce modifiée après approbation reste visible** jusqu'à son
  prochain passage.
- **Son accès à Supabase est celui du connecteur**, donc large : la limite à
  ses seules fonctions d'administration est une règle de l'agent, doublée
  d'un journal et de garde-fous en base, pas une impossibilité technique
  (risque R-14).
- **Il peut se tromper.** D'où le mode supervisé, le journal, et le motif
  toujours donné au prestataire, qui peut corriger et repasser.
