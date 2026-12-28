# Suivi technique : PostHog, Sentry et journaux

Mis à jour le 11/12/2026, copie du doc « Suivi technique » du projet. À tenir à jour ici quand le branchement change.

## Qui fait quoi

Un outil par question. PostHog dit ce que font les gens, Sentry dit ce qui casse, les journaux Railway et `audit_log` disent ce qui s'est passé côté serveur. Décision du 11/12 : les erreurs du navigateur vont à Sentry seul (site #162 et console #97, fusionnées dans develop).

| Outil | Question | Site | Console | API |
| --- | --- | --- | --- | --- |
| PostHog (UE) | Qui fait quoi, d'où, jusqu'où | Pages, parcours, événements, après consentement | Actions des admins | Non |
| Sentry (UE) | Qu'est-ce qui casse, où | Erreurs navigateur et serveur | Erreurs navigateur et serveur, replay masqué sur erreur | Erreurs (`AppLogger.error`), traces |
| Railway | Que s'est-il passé sur le serveur | Journaux du service | Journaux du service | Journaux JSON, rétention courte |
| `audit_log` (Postgres) | Qui a décidé quoi, sur quel dossier | Non | Non | Décisions, lectures sensibles, échecs |
| Google Tag Manager | Mesure Google | Après consentement | Non | Non |

## Comprendre les interfaces

Dans PostHog, tout part d'un **insight** (un graphique sur des événements) qu'on range dans un **dashboard**. Dans Sentry, tout part d'une **issue** (un bug regroupé) qu'on trie, et les **alertes** préviennent quand il en arrive. Les noms de menu peuvent bouger d'une version à l'autre ; les notions restent.

### PostHog (eu.posthog.com)

| Écran ou notion | Ce que c'est | À quoi ça nous sert |
| --- | --- | --- |
| **Event** | Une chose arrivée : une page vue, un clic, un `track()` (`booking_requested`…) | La matière première de tout le reste |
| **Action** | Un regroupement d'events sous un nom (« a réservé » = tel event ou tel clic) | Nommer une étape une fois, la réutiliser partout |
| **Person** | Un visiteur ou un compte, reconnu par son id Clerk après connexion | Voir le parcours d'un client qui signale un problème |
| **Cohort** | Un groupe de personnes défini par une règle (« a réservé en novembre ») | Suivre la récurrence d'un groupe dans le temps |
| **Insight : Trends** | Une courbe d'events dans le temps | Visites, réservations, candidatures par semaine |
| **Insight : Funnel** | Le taux de passage d'une étape à la suivante | Où les clients abandonnent le tunnel |
| **Insight : Retention** | Qui revient après une première action | La north star : refont-ils une session ? |
| **Insight : Paths** | Les chemins réels entre les pages | Par où passent ceux qui réservent, et ceux qui partent |
| **Insight : Lifecycle** | Nouveaux, revenus, réactivés, endormis | Santé générale de la base de clients |
| **Insight : SQL** | Une requête libre sur les données PostHog | Un chiffre qu'aucun graphique ne donne |
| **Dashboard** | Une page qui réunit plusieurs insights | Le regard du lundi en un écran |
| **Alerte d'insight** | Un e-mail quand une courbe passe un seuil | Être prévenu d'une chute de réservations |
| **Web analytics** | Tableau tout fait : visiteurs, pages, sources, appareils | Les sources (Instagram, blog) sans rien construire |
| **Error tracking, Session replay** | Erreurs et enregistrements d'écran | Éteints chez nous : erreurs dans Sentry, pas d'enregistrement (données sensibles) |

### Sentry (labs-food.sentry.io)

| Écran ou notion | Ce que c'est | À quoi ça nous sert |
| --- | --- | --- |
| **Projet** | Une application : `lf-api`, `batchcooking-web`, `admin-dashboard` | Filtrer par application |
| **Event** | Une erreur précise, à un instant, chez quelqu'un | Le détail : pile, navigateur, page, `requestId` |
| **Issue** | Les events d'une même erreur regroupés, avec leur nombre et les personnes touchées | L'unité de travail : une issue = un bug à traiter |
| **États d'une issue** | Non résolue, résolue (rouverte seule si elle revient : régression), archivée (mise de côté) | Le tri du lundi : corriger, résoudre ou archiver |
| **Priorité** | Haute, moyenne, basse, proposée par Sentry et modifiable | Traiter d'abord le haut de la liste |
| **Pile d'appels (stack trace)** | Le fichier et la ligne où l'erreur est née, lisibles grâce aux source maps | Savoir quoi corriger |
| **Breadcrumbs** | Ce qui s'est passé juste avant : clics, navigations, appels réseau | Reproduire le bug |
| **Replay** | Rejeu masqué de l'écran, console seulement, sur erreur | Voir le geste de l'admin qui a déclenché l'erreur |
| **Release** | Une version déployée (le commit) | Savoir quelle mise en production a cassé quelque chose |
| **Environment** | production ou develop | Ne pas mélanger les tests et la réalité |
| **Explore (traces, logs)** | Recherche libre dans les requêtes et leur durée | Trouver une requête lente de l'API |
| **Dashboards** | Graphiques d'erreurs et de performance | Facultatif à notre taille |
| **Alertes** | Règles d'issue (nouvelle issue, régression) et alertes sur un nombre (« plus de 50 erreurs en une heure ») | Être prévenu sans ouvrir Sentry |
| **Stats** | Le quota consommé dans le mois | Surveiller les 5 000 erreurs de l'offre gratuite |

Sources : [termes clés Sentry](https://docs.sentry.io/product/sentry-basics/key-terms/), [types d'insights PostHog](https://posthog.com/docs/product-analytics/insights.md), consultés le 11/12/2026.

## S'en servir au quotidien

Trois gestes suffisent : un tri des erreurs chaque semaine, un coup d'œil après chaque mise en production, et la même enquête à chaque bug signalé.

### Chaque lundi, 15 minutes

1. **Sentry, Issues**, filtre `is:unresolved`, tri par utilisateurs touchés, un projet après l'autre. Pour chaque issue : corriger (Artemis, section Amélioration continue), ignorer si elle vient d'ailleurs (extension, WebView Instagram), ou résoudre si elle ne revient plus.
2. **PostHog, tableau de bord produit** : le tunnel de réservation, les candidatures, les sources de visite. Noter ce qui bouge de plus de 20 % d'une semaine à l'autre.

### Après chaque mise en production

1. **Sentry, Releases** : la version du commit déployé. Une issue née avec cette version est un bug de la livraison.
2. **Railway, journaux de l'API** : filtrer `level = error` sur l'heure qui suit.

### Un utilisateur signale un problème

1. Noter l'heure, la page et le compte.
2. **Sentry** : chercher les issues de cette heure. L'issue donne le fichier, la ligne, la version et, côté API, le `requestId`.
3. **Railway** : filtrer les journaux par ce `requestId` pour voir toute la requête.
4. **audit\_log** : la même `request_id`, ou le dossier (`subject_id`), pour voir les décisions et les échecs enregistrés.
5. **PostHog, Persons** : chercher l'id Clerk du compte pour voir son parcours juste avant (pages et événements, sans enregistrement d'écran).

### À mettre en place une fois

| Outil | Quoi | Pourquoi |
| --- | --- | --- |
| Sentry | Alerte « nouvelle issue » en production, par e-mail, sur les 3 projets | Savoir le jour même qu'un bug apparaît |
| Sentry | Alerte « plus de 50 erreurs en une heure » sur `lf-api` | Voir une panne avant d'épuiser le quota de 5 000 |
| PostHog | Entonnoir : `/menu` → réservation (`booking_requested`) → paiement (`session_regler`) | Savoir où les clients s'arrêtent |
| PostHog | Entonnoir : `/devenir-chef` → `candidature_submitted` | Mesurer l'acquisition des batch cookers |
| PostHog | Tendance des visites par source (`$referring_domain`, `utm_source`) | Voir ce qu'apporte Instagram |
| PostHog | Un tableau de bord qui réunit les trois | Le regard du lundi en un écran |

Les alertes Sentry et le tableau de bord PostHog peuvent être créés pour toi : il suffit de le demander.

## KPI à suivre et leviers

La north star est la récurrence : la part des foyers qui font au moins 3 sessions en 60 jours (Artemis, section 4 ; objectif T1 2027). Les autres KPI l'expliquent : ils disent si la panne vient de l'acquisition, de la conversion, de l'offre de batch cookers ou de la qualité. On les lit dans cet ordre, du résultat vers la cause.

### Produit (mensuel, sauf mention)

| KPI | Ce qu'il indique | Où le lire | Levier si ça baisse | Où l'appliquer |
| --- | --- | --- | --- | --- |
| **Foyers à ≥ 3 sessions en 60 jours** (north star) | Si le service devient une habitude | PostHog, cohorte sur `booking_requested` (à instrumenter : Artemis A4) | Renouvellement en un clic, relance à 21 jours sans réservation, même batch cooker reproposé | Espace client (accueil, fin de session), e-mails Brevo |
| **Visite → réservation** (hebdo) | Si l'offre convainc | PostHog, entonnoir `/menu` → `booking_requested` → `session_regler` | Clarté des prix (HT, TVA, TTC, crédit d'impôt), photos des plats, réassurance | Pages /menu, vitrine du batch cooker, tunnel de réservation |
| **Étape où l'on abandonne** (hebdo) | Quelle étape du tunnel bloque | Même entonnoir, étape par étape | Simplifier l'étape (champs, choix du créneau, paiement) | L'écran de l'étape en cause |
| **Sources de visite** | Ce qui amène du monde, et du monde qui réserve | PostHog, `$referring_domain`, `utm_source`, croisés avec l'entonnoir | Plus d'effort sur la source qui convertit, pas sur celle qui fait du volume | Instagram, blog, annuaires (Artemis, sections 12 et 13) |
| **Délai médian demande → créneau**, par ville | Si une ville a assez de batch cookers | Base (réservations et demandes), à sortir dans la console | Recruter des batch cookers là où le délai dépasse 7 jours (objectif : 80 % sous 7 jours) | Page /devenir-chef, annonces locales |
| **Candidatures → batch cookers en ligne** | Si l'offre se renouvelle | PostHog `candidature_submitted`, console (candidatures) | Raccourcir le dossier, relancer les pièces manquantes | Formulaire de candidature, e-mails de relance |
| **Batch cookers actifs à 90 jours** | Si les batch cookers restent | Base, console (fiche batch cooker) | Remplir leur agenda, payer vite, outils (menus, courses) | Espace batch cooker |
| **Sessions suivies d'un avis** | Confiance pour les prochains clients | Base (avis) | Demande d'avis au bon moment, après la livraison | E-mail et notification après la session |

### Technique (hebdo)

| KPI | Ce qu'il indique | Où le lire | Levier si ça monte | Où l'appliquer |
| --- | --- | --- | --- | --- |
| **Issues Sentry non résolues touchant des utilisateurs** | Des bugs que des gens rencontrent | Sentry, `is:unresolved`, tri par utilisateurs | Corriger d'abord ce qui touche le tunnel de réservation et le paiement | Le code indiqué par l'issue |
| **Erreurs par livraison** | Une mise en production qui a cassé quelque chose | Sentry, Releases | Corriger ou revenir à la version précédente | Railway (redéploiement), PR de correctif |
| **Erreurs 5xx de l'API** | L'API elle-même tombe | Sentry `lf-api`, journaux Railway | Lire la pile, puis `audit_log` du dossier touché | LF-BackEnd |
| **Quota Sentry consommé** | Risque de ne plus voir les erreurs | Sentry, Stats | Filtrer le bruit ou passer en Team | Configuration Sentry |

### Comment lire un KPI

- **Une tendance, pas un point.** Comparer à la semaine ou au mois d'avant ; un seul jour ne dit rien avec nos volumes.
- **Du résultat vers la cause.** La récurrence baisse ? Regarder d'abord les avis et le délai de créneau (qualité, offre), puis les sources (acquisition).
- **Un levier à la fois**, noté dans Artemis avec la date, pour savoir ce qui a marché.
- **Petits volumes** : tant qu'il y a moins de 100 réservations par mois, lire les parcours un par un dans PostHog plutôt que des pourcentages.

## PostHog

PostHog mesure l'usage du site et de la console, hébergé dans l'UE (projet 337877). Les appels passent par le relais same-origin `/ingest` (renvoyé vers `eu.i.posthog.com` par `proxy.ts` sur la console et `middleware.ts` sur le site, qui en retirent les cookies), ce qui passe les bloqueurs et reste dans l'UE.

### Site (batchcooking-web)

- **Consentement d'abord.** Tout passe par `lib/analytics.ts`. PostHog et Google Tag Manager ne démarrent qu'après « Tout accepter » : avant, aucune requête, rien de stocké. Le choix vaut 6 mois (politique de confidentialité §15), puis le bandeau revient. Un refus arrête PostHog et repasse GTM à « refusé ».
- **Identité.** `identify` avec l'id du compte Clerk à la connexion, `reset` à la déconnexion ou au changement de compte. `person_profiles: identified_only` : pas de profil pour un visiteur anonyme.
- **Données protégées.** Pas d'enregistrement de session (`disable_session_recording`). Un clic garde sa page et son sélecteur, jamais son texte ni ses attributs (`mask_all_text`, `mask_all_element_attributes`) : ni adresse, ni allergie, ni pièce d'identité.
- **Erreurs.** Non envoyées (`capture_exceptions: false`) : elles vont à Sentry.
- **Événements**, par `track()` : pages vues automatiques, plus les étapes qui ne changent pas d'URL.

| Espace | Événements |
| --- | --- |
| Public | `candidature_submitted`, `contact_message_sent` |
| Client | `booking_requested`, `session_regler`, `session_recommander`, `payment_settlement_initiated`, `message_sent`, `account_deletion_completed` |
| Batch cooker | `chef_booking_proposed`, `prestation_repondre`, `offre_composer`, `offre_envoyee`, `message_sent` (`prepare: true` quand la réponse vient d'Artemis), `recipe_form_opened`, `recipe_form_saved`, `recipe_import_opened`, `recipe_import_done`, `recipe_import_failed`, `liste_filtre_statut`, `liste_recherche` |

### Console (admin-dashboard)

- Initialisé dans `instrumentation-client.ts` si `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` existe. Pas de bandeau : outil interne.
- Mêmes protections : pas d'enregistrement de session, textes et attributs masqués, erreurs non envoyées.
- `identify` / `reset` dans `components/Providers.tsx`.
- Événements des décisions d'admin : `chef_application_approved`, `chef_application_changes_requested`, `chef_application_rejected`, `chef_profile_visibility_changed`, `meal_created`, `meal_updated`, `menu_created`, `menu_updated`, `menu_week_created`, `moderation_item_reviewed`, `moderation_items_reviewed`, `moderation_item_suspended`, `moderation_items_suspended`, `moderation_item_reinstated`, `booking_status_overridden`, `booking_shopping_list_regenerated`.

### API

L'API n'envoie rien à PostHog.

## Sentry

Sentry reçoit les erreurs des trois applications, dans l'organisation `labs-food` (région UE). Chaque application a son projet : `lf-api`, `batchcooking-web`, `admin-dashboard`. Sans DSN, le SDK reste éteint et rien ne part (dev, préversions).

|  | API (`lf-api`) | Site (`batchcooking-web`) | Console (`admin-dashboard`) |
| --- | --- | --- | --- |
| Démarrage | `apps/src/instrument.ts`, première ligne de `main.ts` | `instrumentation-client.ts` (navigateur), `instrumentation.ts` (serveur) | Mêmes fichiers que le site |
| Ce qui part | Chaque `AppLogger.error` (les `warn` jamais), avec `requestId`, route, étape et code | Erreurs JS, rendus cassés (`global-error.tsx`, `RouteError`) | Erreurs JS, rendus cassés (`error.tsx`, `global-error.tsx`) |
| Filtré | Adresses e-mail masquées (`[email]`) | Réponses 4xx de l'API (métier, pas un bug) ; ni utilisateur, ni corps de requête, ni IP | Pareil que le site |
| Replay | Non | Non (adresses, allergies, pièces d'identité) | Sur erreur seulement, tout masqué |
| Traces | 10 % en production, 100 % ailleurs | 10 % | 10 % |
| Version (release) | `RAILWAY_GIT_COMMIT_SHA`, sinon `APP_VERSION` (SHA passé à l'image) | `RAILWAY_GIT_COMMIT_SHA` | `RAILWAY_GIT_COMMIT_SHA` |
| Source maps | Sans objet (Node) | Envoyées au build par `withSentryConfig` (jeton `SENTRY_AUTH_TOKEN`) | Pareil que le site |

- **Environnement.** L'API develop tourne avec `ENVIRONMENT=production` (contrôles Clerk stricts) : `SENTRY_ENVIRONMENT=develop` sépare ses erreurs de celles de la production. Les fronts lisent `NEXT_PUBLIC_ENVIRONMENT`.
- **Tunnel.** Le site et la console envoient leurs événements par `/monitoring` (même domaine) : les bloqueurs de pub ne les coupent pas.
- **Sans jeton au build**, le build passe quand même : seules les source maps sont sautées, et les piles redeviennent illisibles.
- **Erreurs d'hydratation.** L'erreur React #418 du /menu (corrigée le 11/12) apparaissait dans PostHog mais pas dans Sentry. Les erreurs que React rattrape sans casser la page peuvent donc échapper à Sentry : à régler dans Sentry si une autre apparaît.

## Journaux Railway et audit\_log

Les journaux Railway servent à voir une requête qui vient de passer ; `audit_log` sert à retrouver ce qui est arrivé à un dossier des semaines plus tard.

### Journaux Railway (API)

- **Format.** `LOG_JSON=true` (par défaut en production) : une ligne JSON par message, filtrable par champ dans l'explorateur Railway. `LOG_LEVEL` règle le détail.
- **Identifiant de requête.** Chaque réponse porte `x-request-id`, repris d'un proxy s'il en envoie un. Le même identifiant est écrit dans `audit_log.request_id` et dans le tag `requestId` de Sentry : on passe d'un outil à l'autre avec lui.
- **Version.** Chaque ligne porte `version` = le commit déployé (`RAILWAY_GIT_COMMIT_SHA`, sinon `APP_VERSION`).
- **Bruit retiré (LF-BackEnd #159).** Le démarrage ne liste plus chaque module et route en JSON ; `/health` et `/ready` ne sont plus journalisés. Railway coupe au-delà de 500 lignes par seconde : c'est ce qui faisait perdre des messages au déploiement.
- **Rétention courte**, et aucune recherche par dossier : pour l'historique, c'est `audit_log`.

### audit\_log (Postgres)

Journal de conformité et piste de débogage : lectures de documents, décisions, validations, suspensions, et échecs (`outcome = 'failed'`, erreur dans `metadata`). Exemple pour suivre une candidature :

```sql
SELECT created_at, actor_type, action, outcome, metadata
FROM audit_log WHERE subject_id = '<uuid de la candidature>' ORDER BY created_at;
```

## Variables d'environnement

Toutes se posent sur Railway, service par service. Une variable vide éteint l'outil sans casser l'application. Les `NEXT_PUBLIC_*` et `SENTRY_*` des fronts sont lues **au build** : changer leur valeur demande un nouveau déploiement.

| Variable | API | Site | Console | Rôle |
| --- | --- | --- | --- | --- |
| `SENTRY_DSN` | Oui |  |  | Projet `lf-api` |
| `SENTRY_ENVIRONMENT` | develop seulement |  |  | Sépare develop de la production |
| `LOG_JSON`, `LOG_LEVEL` | Oui |  |  | Format et détail des journaux |
| `NEXT_PUBLIC_SENTRY_DSN` |  | Oui | Oui | Projet Sentry du front |
| `NEXT_PUBLIC_ENVIRONMENT` |  | Oui | Oui | Environnement affiché dans Sentry |
| `SENTRY_ORG`, `SENTRY_AUTH_TOKEN` |  | Oui | Oui | Envoi des source maps au build |
| `NEXT_PUBLIC_POSTHOG_KEY` |  | Oui |  | Projet PostHog du site |
| `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN`, `NEXT_PUBLIC_POSTHOG_HOST` |  |  | Oui | Projet PostHog de la console |
| `NEXT_PUBLIC_GTM_ID` |  | Oui |  | Google Tag Manager (défaut dans le code) |

La version du build (`APP_VERSION`) n'est pas à poser : la CI la passe à l'image de l'API (`GIT_SHA`), et Railway fournit `RAILWAY_GIT_COMMIT_SHA` aux fronts.

## Ajouter un événement ou une erreur

Un événement répond à une question produit précise ; une erreur signale un bug. Avant d'en ajouter un, écrire la question qu'il sert.

### Un événement PostHog

1. Seulement pour une étape qui ne change pas d'URL : les pages vues sont déjà captées.
2. Site : `track('nom', {…})` depuis `lib/analytics.ts`, jamais `posthog.capture` en direct (le consentement est vérifié là). Console : `posthog.capture('nom', {…})`.
3. Nom en `snake_case`, objet puis action au passé (`recipe_form_saved`, `chef_application_approved`). Garder la langue déjà utilisée dans l'espace.
4. Propriétés : des identifiants, des nombres, des étapes. **Jamais** d'adresse, d'allergie, de nom, d'e-mail ni de texte libre.
5. Ajouter l'événement au tableau de la section PostHog de ce doc.

### Une erreur Sentry

- **API** : `logger.error(...)` suffit, `AppLogger` l'envoie à Sentry avec la requête. Un échec attendu (refus métier, 4xx) va en `warn`, qui ne part pas. Passer `step` et `code` dans l'objet pour pouvoir chercher par étape.
- **Fronts** : une exception non rattrapée part seule. Une erreur rattrapée qu'on veut voir : `Sentry.captureException(error)`. Une erreur d'API 4xx est filtrée d'office.
- Jamais d'adresse ni de donnée de santé dans un message d'erreur : l'API masque les e-mails, pas le reste.

## Limites des offres gratuites

Les deux outils sont gratuits à notre taille ; la limite qui peut se faire sentir est le quota d'erreurs de Sentry.

| Outil | Inclus chaque mois | Ce qui se passe au-delà |
| --- | --- | --- |
| Sentry Developer | 5 000 erreurs, 1 utilisateur, 30 jours d'historique, 50 replays | Les erreurs ne sont plus reçues jusqu'au mois suivant |
| Sentry Team | 50 000 erreurs, utilisateurs illimités ; 26 $/mois (annuel) ou 29 $ (mensuel) | Facturation à l'usage |
| PostHog | 1 000 000 d'événements, 100 000 exceptions, 5 000 enregistrements de session, sans carte | Payant au-delà, selon l'usage |

- **Panne de l'API** : une boucle d'erreurs peut épuiser les 5 000 erreurs Sentry en quelques heures. On choisit alors entre l'offre Team et un filtrage plus fin.
- **Un deuxième lecteur** des erreurs (associé, développeur) impose l'offre Team.
- **Railway** : 500 lignes de journal par seconde au plus, et rétention courte.

Sources : [tarifs Sentry](https://sentry.io/pricing), [tarifs PostHog](https://posthog.com/pricing.md), consultés le 11/12/2026.
