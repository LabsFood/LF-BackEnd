# Cahier de tests — API Tiers de prestation, mise en production

Version du cahier pour `URSSAF_GATEWAY=live`, à dérouler une fois les identifiants de
production reçus d’URSSAF. Mêmes écrans et mêmes appels que le
[cahier bac-à-sable](urssaf-cahier-de-tests-sandbox.md), avec deux différences :

- **Aucune trace de contenu.** Le serveur refuse `URSSAF_TRACE_DIR` en `live` : les
  requêtes portent l’identité et l’IBAN de vrais clients. La preuve de chaque appel est
  dans les journaux (méthode, chemin, statut HTTP, `x-request-id`, durée) et dans l’audit.
- **Données réelles.** Premier client : un volontaire informé, avec une vraie prestation.

| | |
|---|---|
| Environnement | production, `URSSAF_GATEWAY=live` |
| Date de bascule | _à compléter_ |
| Testeur | _à compléter_ |

## 1. Avant la bascule

| # | Contrôle | Résultat |
|---|---|---|
| P1 | Cahier bac-à-sable envoyé à habilitation-api@urssaf.fr et accès production accordé | |
| P2 | Railway production : `URSSAF_API_BASE_URL`, `URSSAF_TOKEN_URL`, `URSSAF_CLIENT_ID`, `URSSAF_CLIENT_SECRET`, `URSSAF_APPLICATION_ID`, `URSSAF_ID_TIERS_FACTURATION` de **production** (ceux du bac-à-sable n’y fonctionnent pas) | |
| P3 | `SAP_DECLARATION_NUMBER` = déclaration SAP de la SAS (`SAP` + 9 chiffres) | |
| P4 | `LEGACY_INVOICING_ENABLED=false`, `KYC_ENCRYPTION_KEY` inchangée (les dossiers déjà scellés restent lisibles) | |
| P5 | `URSSAF_TRACE_DIR` absente | |
| P6 | Migrations URSSAF appliquées sur la base de production | |
| P7 | Plus aucune demande « À saisir manuellement » ni « En attente de l'URSSAF » dans la console : en `live`, l’admin ne peut plus y répondre et la tâche ne lit que les demandes faites par l’API (`metadata.urssafGateway = live`). Les rattachements en attente, eux, passent par l’inscription (010) au premier passage de la tâche | |
| P8 | `URSSAF_GATEWAY=live`, redéploiement, le serveur démarre (la validation de l’environnement refuse toute variable manquante) | |

## 2. Premier parcours réel

| # | Étape | Preuve attendue | Résultat |
|---|---|---|---|
| L1 | Le client volontaire remplit son dossier | « Dossier enregistré » | |
| L2 | « Demander le rattachement » : inscription (010) | journal `urssaf.call` `POST /particulier` 200, audit `urssaf.client_registered` | |
| L3 | Statut de l’inscription (020), juste après puis toutes les 30 min | journaux `urssaf.call` `GET /particulier` et `urssaf.transmission_status` | |
| L4 | Le client active son compte URSSAF | statut relu, l’avance est proposée au client | |
| L5 | Règlement de la prestation par l’avance immédiate (050) | journal `urssaf.call` `POST /demandePaiement` 200, audit `urssaf.payment_transmitted` avec l’`idDemandePaiement`, facture émise | |
| L6 | Statut de la demande (070), toutes les 30 min | journaux `urssaf.call` `POST /demandePaiement/rechercher` et `job.urssaf_payments_refresh` | |
| L7 | Demande payée (statut 70) | prestation « Réglée. », commission due | |
| L8 | Tâches planifiées | check-ins Sentry `urssaf-links-refresh` et `urssaf-payments-refresh` au vert | |

Noter pour chaque appel le `x-request-id` du journal : c’est la référence à donner à URSSAF
en cas d’anomalie (outil JIRA du portail API).

## 3. À surveiller la première semaine

| Journal | Signification | Action |
|---|---|---|
| `urssaf.payment_deferred` | URSSAF injoignable, demande gardée | rien si elle part au passage suivant de la tâche |
| `urssaf.payment_refused` | demande refusée, codes URSSAF dans le journal | voir le code ; le client règle autrement |
| `urssaf.payment_unpaid` | prélèvement du client en échec (60, 120, 260) | suivre avec avance-immediate@urssaf.fr |
| `urssaf.payment_duplicate` | facture déjà connue d’URSSAF | rien : la tâche retrouve la demande |
| `urssaf.registration_unavailable`, `urssaf.link_refresh_failed` | inscription non aboutie | voir le code |
| `job.urssaf_*_failed` | la tâche a échoué | alerte Sentry, corriger avant le passage suivant |

## 4. Retour arrière

`URSSAF_GATEWAY=manual` puis redéploiement : les nouvelles demandes repassent par la
console. Les demandes déjà transmises par l’API ne sont plus relues par la tâche : les
suivre sur l’espace en ligne et les noter à la main. `disabled` retire l’avance immédiate
de l’offre.
