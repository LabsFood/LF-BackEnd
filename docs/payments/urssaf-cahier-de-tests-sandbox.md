<!--
MODE OPÉRATOIRE (interne, invisible une fois le fichier rendu). Ce fichier est le modèle :
`npm run urssaf:sandbox` remplace chaque marqueur « trace » par les appels enregistrés et
écrit le cahier rempli à côté des traces. Ne pas remplir ce modèle à la main.

Version à envoyer à URSSAF (traces des appels faits depuis les écrans) :
1. API en local, apps/.env : URSSAF_GATEWAY=sandbox, les six URSSAF_* du bac-à-sable,
   SAP_DECLARATION_NUMBER, LEGACY_INVOICING_ENABLED=false, INVOICING_MODE=upload, KYC_ENCRYPTION_KEY, des clés
   Stripe de test (sandbox est refusé à côté de sk_live_), et
   URSSAF_TRACE_DIR=./urssaf-traces/ui-AAAAMMJJ. Le disque de Railway est effacé à chaque
   déploiement : les traces ne se font qu'en local.
2. batchcooking-web en local, branché sur cette API. Un batch cooker éligible à l'avance
   (voir urssaf-manual-mode-testbook.md §1 et §2) et une prestation déjà passée avec lui :
   la date de prestation ne peut pas être dans le futur (règle URSSAF).
3. Client de test : identité fictive (celle du script convient : Camille Testeur, née le
   15/06/1985 à Nanterre, IBAN FR76 3000 6000 0112 3456 7890 189, BIC AGRIFRPP), email
   réel dont vous lisez la boîte. Faire les captures de la section 3 au fil du parcours.
4. « Demander le rattachement » : 010 puis 020. Activer le compte depuis l'email URSSAF.
   La tâche urssaf-links-refresh relit le statut toutes les 30 min.
5. Régler la prestation par l'avance immédiate : 050. La tâche urssaf-payments-refresh
   lit le statut (070) toutes les 30 min.
6. cd apps && npm run urssaf:sandbox -- --render ./urssaf-traces/ui-AAAAMMJJ
   Copier les captures dans ./urssaf-traces/ui-AAAAMMJJ/captures/ sous les noms de la
   section 3, relire, exporter en PDF, envoyer à habilitation-api@urssaf.fr.

Version rapide sans écrans (contrôle technique, ne remplace pas la précédente) :
   cd apps && npm run urssaf:sandbox -- --email vous+sbx1@labsfood.fr
   puis, une fois le compte activé : npm run urssaf:sandbox -- --id-client <idClient>

Les traces contiennent les données envoyées : données fictives uniquement, jamais de
données réelles de client, jamais d'identifiant de connexion (le jeton n'est pas tracé).
-->

# Cahier de tests — API Tiers de prestation, environnement bac-à-sable

| | |
|---|---|
| Société | Lab’s Food Batchcooking SAS (nom commercial Lab’s Food) |
| Logiciel | Plateforme Lab’s Food : site client et API Lab’s Food |
| Identifiant tiers de facturation | _à compléter_ |
| Environnement | Bac-à-sable URSSAF |
| Méthodes testées | 010 inscription, 020 statut d’inscription, 050 transmission de demande de paiement, 070 recherche de demande de paiement |
| Date des tests | _à compléter_ |
| Contact technique | _à compléter_ |

## 1. Objet

Ce cahier justifie le bon déroulement de nos tests sur le bac-à-sable de l’API Tiers de
prestation, en vue de l’accès à l’environnement de production. Il présente :

- les écrans de notre logiciel où sont saisies les informations véhiculées par l’API ;
- les traces des requêtes et réponses des appels faits depuis ces écrans.

Toutes les données sont fictives, sauf l’adresse email du client de test, active et
accessible, qui a permis de finaliser l’inscription.

## 2. Fonctionnement

Lab’s Food est prestataire de services à la personne (préparation de repas à domicile).
Lab’s Food facture le client et transmet les demandes de paiement sous sa propre
déclaration SAP.

1. Le client remplit une fois son dossier (identité, lieu de naissance, coordonnées,
   compte bancaire). Le dossier est chiffré et n’est pas conservé en clair.
2. Le client demande à régler ses prestations par l’avance immédiate : la plateforme
   l’inscrit (010) puis lit le statut de l’inscription (020). Le statut est relu toutes les
   30 minutes tant que le compte n’est pas activé.
3. Après une prestation, le client choisit l’avance immédiate : la plateforme émet la
   facture et transmet la demande de paiement (050).
4. Toutes les 30 minutes, la plateforme lit le statut des demandes en cours (070). Une
   demande payée règle la prestation ; une demande refusée ou annulée est présentée au client,
   qui peut régler par un autre moyen.

## 3. Écrans et traces

### 3.1 Recueil des informations du client pour son inscription

Écran : espace client → Mon compte → « Avance immédiate »
(`/espace-client/compte/avance-immediate`), « Mon dossier pour l’avance immédiate ».

![Dossier : état civil et lieu de naissance](captures/01-dossier-etat-civil.png)

![Dossier : coordonnées et compte prélevé par l’URSSAF](captures/02-dossier-coordonnees.png)

![Dossier enregistré](captures/03-dossier-enregistre.png)

Correspondance entre l’écran et la requête d’inscription :

| Champ de l’écran | Champ de l’API | Traitement |
|---|---|---|
| Civilité | `civilite` | Monsieur `1`, Madame `2` |
| Nom de naissance, Nom d’usage, Prénoms | `nomNaissance`, `nomUsage`, `prenoms` | Accents retirés |
| Date de naissance | `dateNaissance` | |
| Lieu de naissance : « En France » et commune | `lieuNaissance.codePaysNaissance` `99100`, `departementNaissance`, `communeNaissance` | Commune choisie dans le référentiel INSEE |
| Lieu de naissance : « À l’étranger » et pays | `lieuNaissance.codePaysNaissance` | Ni département ni commune |
| Mobile, Email | `numeroTelephonePortable`, `adresseMail` | Mobile français uniquement (06, 07, +33) |
| Adresse, Complément | `adressePostale` : `numeroVoie`, `lettreVoie`, `codeTypeVoie`, `libelleVoie`, `complement`, `lieuDit` | Adresse découpée automatiquement |
| Code postal, Ville | `codePostal`, `libelleCommune`, `codeCommune` | Code INSEE de la commune |
| IBAN, BIC, Titulaire du compte | `coordonneeBancaire` | IBAN (clé, et clé RIB en France) et BIC (celui de la banque de l’IBAN) contrôlés avant envoi |

### 3.2 Inscription du client (méthode 010)

Le client lance l’inscription depuis l’écran de règlement d’une prestation (« Demander le
rattachement »).

![Demande d’avance immédiate depuis l’écran de règlement](captures/04-demande-rattachement.png)

<!-- trace: POST /particulier -->

### 3.3 Statut de l’inscription (méthode 020)

La plateforme lit le statut juste après l’inscription, puis toutes les 30 minutes jusqu’à
l’activation du compte par le client. Une fois le compte activé, l’avance immédiate est
proposée au client.

![Inscription en attente d’activation](captures/05-inscription-en-attente.png)

![Avance immédiate proposée après activation](captures/06-avance-proposee.png)

<!-- trace: GET /particulier -->

### 3.4 Recueil des données pour la demande de paiement (méthode 050)

Écran : espace client → la prestation → « Régler la prestation », option « Avance immédiate
(crédit d’impôt 50 %) ». Le client confirme que la prestation a eu lieu. Les montants et les
dates viennent de la prestation et de la facture Lab’s Food. Avec `INVOICING_MODE=upload`,
un admin téléverse la facture de la séance (console admin → la réservation → « Facture de la
séance ») : la demande attend ce dépôt et part aussitôt après.

![Récapitulatif avec l’avance immédiate](captures/07-recapitulatif.png)

![Confirmation de la prestation](captures/08-confirmation.png)

![Facture de la séance, téléversée par l’admin](captures/09-facture.png)

| Donnée | Champ de l’API |
|---|---|
| Identifiant Lab’s Food | `idTiersFacturation` |
| Client inscrit (méthode 010) et sa date de naissance | `idClient`, `dateNaissanceClient` |
| Numéro et date de la facture Lab’s Food | `numFactureTiers`, `dateFacture` |
| Jour de la prestation | `dateDebutEmploi`, `dateFinEmploi` |
| Prix de la prestation TTC et HT (TVA 10 %) | `mntFactureTTC`, `mntFactureHT` |
| Prestation : préparation de repas, 1 forfait | `inputPrestations` : `codeNature` `120`, `quantite` 1, `unite` `FORFAIT` |
| Numéro de déclaration SAP de Lab’s Food | `inputPrestations.complement2` |

<!-- trace: POST /demandePaiement -->

### 3.5 Statut de la demande de paiement (méthode 070)

La plateforme cherche les demandes en cours par leur identifiant, toutes les 30 minutes. Si
la réponse à une transmission est perdue, elle cherche la demande par son numéro de facture
avant de la transmettre à nouveau.

![Règlement en cours](captures/10-reglement-en-cours.png)

![Prestation réglée](captures/11-reglee.png)

<!-- trace: POST /demandePaiement/rechercher -->

## 4. Erreurs

| Situation | Traitement |
|---|---|
| URSSAF injoignable, quota (429), erreur serveur | Demande conservée et retentée par la tâche de 30 minutes. Pas de nouvelle facture. |
| Jeton expiré (401) | Nouveau jeton, un seul nouvel essai |
| Inscription refusée | Le motif URSSAF est conservé ; le client règle autrement |
| Demande refusée pour le compte du client (`ERR_CMPT_BLOQUE`, `ERR_MANDAT_ECHU`) | L’avance n’est plus proposée au client jusqu’à régularisation |
| Demande de paiement refusée à la transmission | Le motif URSSAF est conservé, la demande n’est pas réglée ; le client règle autrement |
| `ERR_FACTURE_DOUBLON` | Demande retrouvée par son numéro de facture (070), jamais transmise deux fois |
| Statut 40, 110, 111 ou 112 (refusée, annulée) | Motif URSSAF conservé ; la prestation est de nouveau à régler, par le moyen de son choix |
| Statut 60, 120 ou 260 (prélèvement du client en échec) | Alerte à l’équipe ; la prestation n’est réglée qu’au virement URSSAF |
| Toute réponse automatique | Corrigeable par un administrateur, action tracée |

## 5. Sécurité

- Identifiants de connexion en variables d’environnement du serveur, jamais dans le code,
  jamais dans les journaux.
- Les journaux enregistrent la méthode, le statut HTTP et le `x-request-id`, jamais le
  contenu des requêtes : il contient des données d’identité et bancaires.
- Dossier client chiffré (AES-256-GCM) dans un stockage privé ; la base ne garde que les
  quatre derniers chiffres de l’IBAN.
- Les traces de ce cahier ne sont produites que sur le bac-à-sable. Le serveur refuse
  de démarrer en production si l’enregistrement des traces est activé.
