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
| P4 | `LEGACY_INVOICING_ENABLED=false`, `INVOICING_MODE=upload` (factures téléversées par séance), `KYC_ENCRYPTION_KEY` inchangée (les dossiers déjà scellés restent lisibles) | |
| P5 | `URSSAF_TRACE_DIR` absente | |
| P6 | Migrations URSSAF appliquées sur la base de production | |
| P7 | Demandes encore « À saisir manuellement » ou « En attente de l'URSSAF » du mode manuel : la tâche ne les lit pas (elle ne lit que `metadata.urssafGateway = live`). L’admin les termine dans la console après la bascule, avec la référence de l’espace en ligne. Les rattachements en attente passent par l’inscription (010) au premier passage de la tâche | |
| P8 | `URSSAF_GATEWAY=live`, redéploiement, le serveur démarre (la validation de l’environnement refuse toute variable manquante) | |

## 2. Premier parcours réel

| # | Étape | Preuve attendue | Résultat |
|---|---|---|---|
| L1 | Le client volontaire remplit son dossier | « Dossier enregistré » | |
| L2 | « Demander le rattachement » : inscription (010) | journal `urssaf.call` `POST /particulier` 200, audit `urssaf.client_registered` | |
| L3 | Statut de l’inscription (020), juste après puis toutes les 30 min | journaux `urssaf.call` `GET /particulier` et `urssaf.transmission_status` | |
| L4 | Le client active son compte URSSAF | statut relu, l’avance est proposée au client | |
| L5 | Règlement de la prestation par l’avance immédiate, puis dépôt de la facture de la séance par un admin (050) | journal `urssaf.payment_awaiting_invoice` avant le dépôt ; après : audit `session_invoice.uploaded`, journal `urssaf.call` `POST /demandePaiement` 200, audit `urssaf.payment_transmitted` avec l’`idDemandePaiement` | |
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
| `urssaf.links_closed` | refus sur le compte du client (`ERR_CMPT_BLOQUE`, `ERR_MANDAT_ECHU`) : ses rattachements sont fermés | une fois le compte régularisé, rouvrir le rattachement dans la console |
| `urssaf.payment_unpaid` (audit, et champ `unpaid` de `GET /admin/urssaf-payments`) | prélèvement du client en échec (60, 120, 260) | suivre avec avance-immediate@urssaf.fr ; l’admin peut régler la demande à la main |
| `urssaf.payment_duplicate` | facture déjà connue d’URSSAF | rien : la tâche retrouve la demande |
| `urssaf.registration_unavailable`, `urssaf.link_refresh_failed` | inscription non aboutie | voir le code |
| `job.urssaf_*_failed` | la tâche a échoué | alerte Sentry, corriger avant le passage suivant |

## 4. Reprise à la main

Toute réponse automatique se corrige dans la console, en `live` comme en manuel
(audit `urssaf.link_recorded` / `urssaf.payment_recorded`, avec le mode) :

- rattachement : « Rattacher » ou « Refuser », y compris pour rouvrir un rattachement fermé par un refus URSSAF ;
- demande de paiement en attente : « Marquer payé » ou « Refuser », par exemple une demande impayée réglée par virement URSSAF, ou bloquée. Une demande que l’API n’a jamais reçue demande la référence de l’espace en ligne.

## 5. Retour arrière

`URSSAF_GATEWAY=manual` puis redéploiement : les nouvelles demandes repassent par la
console. Les demandes déjà transmises par l’API ne sont plus relues par la tâche : les
suivre sur l’espace en ligne et les noter à la main. `disabled` retire l’avance immédiate
de l’offre.
