# Cahier de tests — avance immédiate, mode manuel

Version du cahier pour `URSSAF_GATEWAY=manual` : aucune requête ne part de la plateforme.
Un admin saisit l’inscription et la demande de paiement sur l’espace en ligne de
l’intermédiaire, puis note la référence et la réponse dans la console. Il n’y a donc pas de
trace d’API : la preuve de chaque étape est une capture de l’espace en ligne et la ligne
d’audit correspondante.

Les mêmes écrans client servent dans les trois versions (manuel, [bac-à-sable](urssaf-cahier-de-tests-sandbox.md),
[production](urssaf-cahier-de-tests-production.md)) : les captures 01 à 11 se reprennent.
Le pas à pas des clics est dans [urssaf-manual-mode-testbook.md](urssaf-manual-mode-testbook.md).

| | |
|---|---|
| Environnement | _develop ou production_, `URSSAF_GATEWAY=manual` |
| Date | _à compléter_ |
| Testeur | _à compléter_ |

## 1. Correspondance avec les méthodes de l’API

| Étape | En API | En manuel | Preuve |
|---|---|---|---|
| Recueil du dossier client | écran 3.1 du cahier bac-à-sable | identique | captures 01 à 03 |
| Inscription | 010 | l’admin ouvre « Dossier » dans la console et recopie le dossier sur l’espace en ligne | capture de l’espace en ligne, audit `urssaf.dossier_revealed` |
| Statut de l’inscription | 020 | l’admin clique « Rattacher » ou « Refuser » quand l’espace en ligne donne la réponse | capture de l’espace en ligne, audit `urssaf.link_recorded` |
| Demande de paiement | 050 | « Noter la saisie » avec la référence donnée par l’espace en ligne | captures 07 et 08, capture de la saisie, audit `urssaf.payment_transmitted` |
| Statut de la demande | 070 | « Marquer payé » ou « Refuser » | capture de l’espace en ligne, audit `urssaf.payment_recorded` |

## 2. Déroulé

Cocher chaque ligne, coller la capture ou la référence dans la colonne « Résultat ».

| # | Étape (testbook) | Attendu | Résultat |
|---|---|---|---|
| M1 | Dossier client rempli (§3) | « Dossier enregistré le JJ/MM/AAAA », IBAN non réaffiché | |
| M2 | Contrôles du formulaire (§3.3) | chaque refus sous son champ | |
| M3 | « Demander le rattachement » (§4) | « …en cours d’instruction. » | |
| M4 | Dossier ouvert dans la console, saisi sur l’espace en ligne (§5) | ligne d’audit `urssaf.dossier_revealed` | |
| M5 | « Rattacher » (§5) | « Rattachement actif », l’avance est proposée au client | |
| M6 | Règlement par l’avance immédiate (§6) | « Règlement en cours », rien de débité sur le site | |
| M7 | « Noter la saisie » avec la référence (§7) | badge « En attente de l'URSSAF » | |
| M8 | « Marquer payé » (§7) | « Réglée. » côté client, commission à prélever | |
| M9 | Refus d’une seconde demande (§7) | le client peut régler autrement | |
| M10 | Prélèvement de la commission (§8) | « Facture … émise », audit `commission.collect_manual` | |
| M11 | Cas d’erreur (§9) | les messages du tableau | |

## 3. Contrôle de l’audit

La requête du [testbook §11](urssaf-manual-mode-testbook.md#11-check-the-audit-trail) doit
montrer, du plus récent au plus ancien : `commission.collect_manual`,
`urssaf.payment_recorded`, `urssaf.payment_transmitted`, `urssaf.link_recorded`,
`urssaf.dossier_revealed`.
