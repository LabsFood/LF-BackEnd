## [2.17.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.16.0...v2.17.0) (2027-01-01)

### Features

* **calendar:** link that opens one booking in the client's calendar app ([cfa9f1c](https://github.com/LabsFood/LF-BackEnd/commit/cfa9f1c22b4eac3fa21f02a9017201cf053d3ed6))
* **chefs:** document reminders say when the profile goes offline ([0bb17eb](https://github.com/LabsFood/LF-BackEnd/commit/0bb17eb85da77583fac83a74f20155aab466fead))
* heure d'arrivée au quart d'heure sur les demandes et offres sur-mesure ([acbb5a8](https://github.com/LabsFood/LF-BackEnd/commit/acbb5a8c4f28f5193a696912bce2863807ee7963))
* trois interrupteurs pour le parrainage, les codes promo et la vente de cartes cadeaux ([0493805](https://github.com/LabsFood/LF-BackEnd/commit/0493805392f203531f73c902888992068e2a2ef5))
* **urssaf:** check that the BIC is the one of the IBAN's bank before sending ([6c2b867](https://github.com/LabsFood/LF-BackEnd/commit/6c2b86751f552311344d0ebc67d8c753b457520d))
* **vitrine:** find batch cookers by their radius, not only the towns they declared ([c85bb72](https://github.com/LabsFood/LF-BackEnd/commit/c85bb7296279c76a54f4f217212d9438397026b3))

### Bug Fixes

* **api:** vrai PDF, menu vide et régimes contradictoires refusés par l'API ([cd63726](https://github.com/LabsFood/LF-BackEnd/commit/cd637268c55fd70a9d4accb7829f03f9e48b89ae))
* **chefs:** a replaced document no longer warns nor takes the batch cooker offline ([845a2ef](https://github.com/LabsFood/LF-BackEnd/commit/845a2effd11b7e3267187164ab48a48947cca087))
* **deps:** bump @isaacs/nonrecursive-glob-match in /apps ([#193](https://github.com/LabsFood/LF-BackEnd/issues/193)) ([d9ac98c](https://github.com/LabsFood/LF-BackEnd/commit/d9ac98c73dee635dbe50bb28389c6724a24e75ad))
* **deps:** corriger les vulnérabilités signalées par Dependabot ([eba2fbc](https://github.com/LabsFood/LF-BackEnd/commit/eba2fbcb4a5ac8120ce03247367d40011929b936))
* les liens des e-mails mènent à www.labsfood.fr ([#192](https://github.com/LabsFood/LF-BackEnd/issues/192)) ([7504de2](https://github.com/LabsFood/LF-BackEnd/commit/7504de2f5b2d7b33fb4faeb54cbb14b43125ce01))
* **quotes:** refuse an offer sent by a batch cooker who is offline ([a84f7e9](https://github.com/LabsFood/LF-BackEnd/commit/a84f7e92112a4331d68f19db2adc7350f217cd22))

### Performance Improvements

* **dishes:** list the week for 1 000 batch cookers, keep our own town base ([dd93dc5](https://github.com/LabsFood/LF-BackEnd/commit/dd93dc5c1d6c2711e29ce6009083053c78e2d43f))

## [2.16.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.15.0...v2.16.0) (2026-12-28)

### Features

* **api:** deux exemplaires, limite de requêtes par compte et compatibilité des anciennes versions ([#182](https://github.com/LabsFood/LF-BackEnd/issues/182)) ([1b81577](https://github.com/LabsFood/LF-BackEnd/commit/1b8157736d996d387e9d1cc81af7cffcf2cb994f))
* **chefs:** grille des paliers et abonnement des batch cookers ([#180](https://github.com/LabsFood/LF-BackEnd/issues/180)) ([f21dd0b](https://github.com/LabsFood/LF-BackEnd/commit/f21dd0bd3fc94a3015687d9d7c0002a56b1cac9a))
* **clients:** fiche client en un appel, préinscription par email, plus aucun changement de rôle ([a0310a4](https://github.com/LabsFood/LF-BackEnd/commit/a0310a49e0cdf44bf641bc85d0f540bf557033a2))
* **codes:** codes promo, parrainage et cartes cadeaux ([#185](https://github.com/LabsFood/LF-BackEnd/issues/185)) ([bd2f351](https://github.com/LabsFood/LF-BackEnd/commit/bd2f351f8d12dd75ad78470212558508c0342df8))
* **menus:** menu de la semaine et assistants Artemis ([#181](https://github.com/LabsFood/LF-BackEnd/issues/181)) ([e9cd363](https://github.com/LabsFood/LF-BackEnd/commit/e9cd363b69cdd848b7cc056db919b8574dbeaa15))
* **ops:** copier aussi les fichiers dans la sauvegarde ([#187](https://github.com/LabsFood/LF-BackEnd/issues/187)) ([e239008](https://github.com/LabsFood/LF-BackEnd/commit/e23900888cc25e75435110874a7f132081e13d92))
* protection contre les attaques automatisées ([1e68a69](https://github.com/LabsFood/LF-BackEnd/commit/1e68a69a43f27db9889f62646e320ac2017e1632))
* **push:** notifications du téléphone ([#186](https://github.com/LabsFood/LF-BackEnd/issues/186)) ([d21a3cf](https://github.com/LabsFood/LF-BackEnd/commit/d21a3cfc2d214758270e1daec591f3aa553acf06))
* **push:** notifications du téléphone par sujet ([#188](https://github.com/LabsFood/LF-BackEnd/issues/188)) ([dcbbcba](https://github.com/LabsFood/LF-BackEnd/commit/dcbbcba1a1d2530ad8f956824dcb558952408ee1))
* **reservations:** sessions régulières ([737a397](https://github.com/LabsFood/LF-BackEnd/commit/737a3977598476d3026e39f4fad292e3a4e342de))
* **urssaf:** inscrire, relancer et corriger un client depuis la console ([2606e99](https://github.com/LabsFood/LF-BackEnd/commit/2606e9904eda94c4e103ce8cf24db0ce5f870b40))
* **vitrines:** towns, region and radius of each city page ([8ae4232](https://github.com/LabsFood/LF-BackEnd/commit/8ae42327da21eb13acc69251039efb99b9f053a3))

### Bug Fixes

* argent, tâches automatiques, données personnelles et recherche ([c21b91d](https://github.com/LabsFood/LF-BackEnd/commit/c21b91d06b90ca18900068bb8ebd844572f60b78))
* **bookings:** statut forcé depuis la console et courses déjà chez le client ([da2712e](https://github.com/LabsFood/LF-BackEnd/commit/da2712e3a8bdb09da4a26aba602d96a53cc19226))
* **cesu:** déclarer un e-CESU sans justificatif ([#183](https://github.com/LabsFood/LF-BackEnd/issues/183)) ([45f29f0](https://github.com/LabsFood/LF-BackEnd/commit/45f29f0fdebb7ac2f4a4ea441a8e2a552345c7d4))
* **paiements:** contestations tranchées et une seule page de paiement ([6ed7504](https://github.com/LabsFood/LF-BackEnd/commit/6ed7504f6a931787605f37c534ecc6188165569d))
* **paiements:** remboursements, contestations et débits automatiques fiables ([75ea380](https://github.com/LabsFood/LF-BackEnd/commit/75ea38004222441f957036dee73733d7cd445472))
* **reservations:** carte refusée par la banque, prévenir le client et distinguer la demande non envoyée ([eb29bbc](https://github.com/LabsFood/LF-BackEnd/commit/eb29bbc49df47f554ccda8a0d9a678cd45ac384c))
* revue complète, points 32 à 48 ([64cf194](https://github.com/LabsFood/LF-BackEnd/commit/64cf194bee3577ee95f9a52befc25bfa4d172123))
* **security:** corriger les failles de Fastify, Clerk et Node ([#179](https://github.com/LabsFood/LF-BackEnd/issues/179)) ([8d63af6](https://github.com/LabsFood/LF-BackEnd/commit/8d63af679e156f13c151a97eac326bd3ecf9d9d7))

### Performance Improvements

* **catalog:** liste des plats sans les recettes, lecture d'un plat à la demande ([56ba6fc](https://github.com/LabsFood/LF-BackEnd/commit/56ba6fcae5c685715a8c4d2c2acad2e41bdb0735))

## [2.15.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.14.0...v2.15.0) (2026-12-19)

### Features

* **urssaf:** lire le dossier URSSAF d'un client sans rattachement ([ca0372c](https://github.com/LabsFood/LF-BackEnd/commit/ca0372cffb70eee64544427c106f5b11e47828de))

## [2.14.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.13.0...v2.14.0) (2026-12-19)

### Features

* **messagerie:** marquer un fil support comme non lu ([#166](https://github.com/LabsFood/LF-BackEnd/issues/166)) ([00fcf8a](https://github.com/LabsFood/LF-BackEnd/commit/00fcf8a67175ce2ae01f302e7138b8d85af61bbe))
* **paiement:** cases du contrat dans payment-options, texte d'exécution anticipée raccourci ([#171](https://github.com/LabsFood/LF-BackEnd/issues/171)) ([99cdfac](https://github.com/LabsFood/LF-BackEnd/commit/99cdfac3f009b5afeadfba8ade5799e73982cbd8))
* **prestations:** frais d'annulation tardive, reports, aucune double réservation ([#174](https://github.com/LabsFood/LF-BackEnd/issues/174)) ([f96b237](https://github.com/LabsFood/LF-BackEnd/commit/f96b237aff5b4d94fedb1df6bce40fbd68efe4e0))
* **prestations:** le batch cooker change les plats jusqu'au gel du menu ([#173](https://github.com/LabsFood/LF-BackEnd/issues/173)) ([0ddec4c](https://github.com/LabsFood/LF-BackEnd/commit/0ddec4c825b2b916616a101ccc4c0cc42fa35789))
* **urssaf:** endpoints de la page URSSAF de la console ([#169](https://github.com/LabsFood/LF-BackEnd/issues/169)) ([e5d20f9](https://github.com/LabsFood/LF-BackEnd/commit/e5d20f94ae1ddd34f7c5d264f75d5951cac3ad9a))
* **urssaf:** journal des appels URSSAF et traçage de bout en bout ([#168](https://github.com/LabsFood/LF-BackEnd/issues/168)) ([d4418c3](https://github.com/LabsFood/LF-BackEnd/commit/d4418c35dcf34ee911feb15fa960902c54f88604))

### Bug Fixes

* **deps:** bump node from 24.22.3-alpine3.24 to 24.23.0-alpine3.24 in /apps ([#164](https://github.com/LabsFood/LF-BackEnd/issues/164)) ([acb5db6](https://github.com/LabsFood/LF-BackEnd/commit/acb5db60b6b3bd46ea4fe0b6610ff39281fa9891))
* **urssaf:** heure réelle de la séance et date d'acceptation du 020 ([#172](https://github.com/LabsFood/LF-BackEnd/issues/172)) ([129d8b3](https://github.com/LabsFood/LF-BackEnd/commit/129d8b3fb2955fd74efa374ae23a4f4beb51d8f9))
* **urssaf:** recouv.application.id facultatif et message d'erreur journalisé ([#167](https://github.com/LabsFood/LF-BackEnd/issues/167)) ([cb9dea8](https://github.com/LabsFood/LF-BackEnd/commit/cb9dea840c89ed99aa8632c0f3c81c1cc9fea0cc))
* **urssaf:** une recherche 070 vide n'est pas un échec ([#170](https://github.com/LabsFood/LF-BackEnd/issues/170)) ([0cb3e6e](https://github.com/LabsFood/LF-BackEnd/commit/0cb3e6e8cdd4a68e571a74e60a4529362aee45ae))

### Performance Improvements

* **db:** index des requêtes et suppression des tables inutilisées ([#175](https://github.com/LabsFood/LF-BackEnd/issues/175)) ([0cd95f4](https://github.com/LabsFood/LF-BackEnd/commit/0cd95f47a001bb6ae25903f05f16870767ed9a4c))

## [2.13.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.12.0...v2.13.0) (2026-12-15)

### Features

* **bookings:** proposition du batch cooker à accepter et gel adapté à la confirmation ([4665e6c](https://github.com/LabsFood/LF-BackEnd/commit/4665e6c28c947a2ab4a0819813c05be34d010d71))
* **chef-onboarding:** la file des candidatures sans les approuvées, avec la dernière connexion ([e418e6b](https://github.com/LabsFood/LF-BackEnd/commit/e418e6bae2157801b5e81bd2c0a240493c421107))
* **messaging:** fiche du batch cooker au support, vitrine du batch cooker pour le client ([59cc3c3](https://github.com/LabsFood/LF-BackEnd/commit/59cc3c3eb067acfdfd5f7d5b7710341fea57f491))
* **quotes:** offre libre du batch cooker ([a15597f](https://github.com/LabsFood/LF-BackEnd/commit/a15597fb792b5ce0f414576ec6627be507be17b6))

### Bug Fixes

* **logs:** journaux API lisibles, version de build et connexion plus rapide ([#159](https://github.com/LabsFood/LF-BackEnd/issues/159)) ([cc79a76](https://github.com/LabsFood/LF-BackEnd/commit/cc79a76bd2ffcaae5d11d132aa80551b5592a4ef))
* **quotes:** le batch cooker touche le net de son offre, TVA ajoutée au prix client ([#163](https://github.com/LabsFood/LF-BackEnd/issues/163)) ([104bcb9](https://github.com/LabsFood/LF-BackEnd/commit/104bcb9a9c084a1e8e9386d6658056203cb40297))
* **referentials:** communes de naissance via l'API, toute la France ([#160](https://github.com/LabsFood/LF-BackEnd/issues/160)) ([44f32bb](https://github.com/LabsFood/LF-BackEnd/commit/44f32bbf732d041132c8004c63bdb85387ed7d09))
* **users:** une seule lecture Clerk par visite, plus une par appel ([ad13efc](https://github.com/LabsFood/LF-BackEnd/commit/ad13efc6b6972e0723499e9645f60df68eece581))

## [2.12.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.11.0...v2.12.0) (2026-12-10)

### Features

* **cache:** no-store by default, public reads cached 60 s in Redis ([#155](https://github.com/LabsFood/LF-BackEnd/issues/155)) ([882dad1](https://github.com/LabsFood/LF-BackEnd/commit/882dad1e66d8772816978627b85bd5ac9ed5e96b))
* **payments:** détail HT/TVA avant paiement, versements datés et virements vers la banque ([#156](https://github.com/LabsFood/LF-BackEnd/issues/156)) ([0cf47ed](https://github.com/LabsFood/LF-BackEnd/commit/0cf47edb37472f6167dae1768d8b105ce381bdcc))

### Bug Fixes

* **candidature:** numéro unique, communes lues dans la copie locale, limite sur les envois réussis ([cad6ffb](https://github.com/LabsFood/LF-BackEnd/commit/cad6ffbae1478cbe84bb83485b188462980e904d))
* **comptes:** supprimer un compte l'archive jusqu'à la fin de la conservation légale ([2ce67e2](https://github.com/LabsFood/LF-BackEnd/commit/2ce67e26df976c618db11a7cdb3328bb704f3513))

## [2.11.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.10.0...v2.11.0) (2026-12-08)

### Features

* **invoices:** la console lit la facture d'une séance et les demandes URSSAF qui l'attendent ([383821c](https://github.com/LabsFood/LF-BackEnd/commit/383821cfa1a23bd770343d7a6682cd6b4f68889b))
* **invoices:** les admins téléversent la facture de chaque séance (INVOICING_MODE=upload) ([1326adf](https://github.com/LabsFood/LF-BackEnd/commit/1326adf9586c68a6462c7dbf4ae69799f12a3122))
* **monaco:** avance immédiate et CESU pour un client rattaché fiscalement à la France ([ea1509b](https://github.com/LabsFood/LF-BackEnd/commit/ea1509b6a15857589c432fb92ad9564c8c71e95e))
* **paiements:** le batch cooker choisit s'il accepte le CESU et l'avance immédiate ([45a5624](https://github.com/LabsFood/LF-BackEnd/commit/45a56248e4158d338f5a113825b78b0f6c2284d3))
* **payments:** admin override of every URSSAF answer, links closed on account refusals, unpaid flagged ([88dcd9c](https://github.com/LabsFood/LF-BackEnd/commit/88dcd9ccf8abdc2bf6403c9f2582e55fe3cc9e60))
* **payments:** URSSAF API sandbox and live modes, client registration ([8138cf3](https://github.com/LabsFood/LF-BackEnd/commit/8138cf3eb56e52f554aac50d2a9392b4649d7be9))
* **payments:** URSSAF payment requests (050) and their status job (070) ([2176ef8](https://github.com/LabsFood/LF-BackEnd/commit/2176ef857093f02420739b99969ea6bf9d22c03c))
* **payments:** URSSAF trace recorder and sandbox test book scenario ([93ada29](https://github.com/LabsFood/LF-BackEnd/commit/93ada293f0f61fd80cdef81fd4285a2219526ad8))
* **reservations:** filtre par état de demande, recherche et nombres par statut pour la console ([98c805b](https://github.com/LabsFood/LF-BackEnd/commit/98c805b4be52a4b50564ad07cf3d8ba6868a2c77))
* **sap:** rouvrir l'inscription aux batch cookers membres d'une coopérative ([b788ba1](https://github.com/LabsFood/LF-BackEnd/commit/b788ba1def7d05959c20208b336985a0ec67ddd5))

### Bug Fixes

* **email:** nom d'expéditeur LAB’S FOOD par défaut ([d787241](https://github.com/LabsFood/LF-BackEnd/commit/d787241260eb68cb48b8cfec21e8cea59e2cbf49))
* **emails:** contrat client sans le bloc du batch cooker, médiateur de la SAS seul ([1513e91](https://github.com/LabsFood/LF-BackEnd/commit/1513e91ab23473dcf5d9c996d710889b18efd908))
* **identite:** le client ne voit plus que le nom du batch cooker ([134edb0](https://github.com/LabsFood/LF-BackEnd/commit/134edb061c82ca3f2a2d64ac06343f4dbf683c73))
* **paiements:** CB, avance immédiate et CESU proposés avec tous les batch cookers ([fb4859e](https://github.com/LabsFood/LF-BackEnd/commit/fb4859ec62360cd7433184f2aecc563a8ddd8700))
* **payments:** une page carte abandonnée ne bloque plus l'avance immédiate ([69ac8c7](https://github.com/LabsFood/LF-BackEnd/commit/69ac8c7809e284b3340b703bc683dcc33cdcfabc))

## [2.10.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.9.0...v2.10.0) (2026-12-06)

### Features

* **clients:** la liste des clients classée par activité ([3f64edd](https://github.com/LabsFood/LF-BackEnd/commit/3f64eddb056451a6974c574c2f05ff4bf2062318))
* **contenu:** retours du client du 03/12 ([b792ef9](https://github.com/LabsFood/LF-BackEnd/commit/b792ef913b7b90449d49f04852057a2818cb8c69))
* **prestations:** retours utilisateurs du 06/12 ([56c0e61](https://github.com/LabsFood/LF-BackEnd/commit/56c0e613b5f6316fe9d17b213aeec9e3cacef26a))
* **prestations:** signalements tranchés par l'équipe, conservation calculée ([089f136](https://github.com/LabsFood/LF-BackEnd/commit/089f136a4694c3106d6c3364a0f20604ad4f7579))

## [2.9.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.8.0...v2.9.0) (2026-12-03)

### Features

* **pdf:** filigrane mascotte sur tous les PDF générés et légaux ([#146](https://github.com/LabsFood/LF-BackEnd/issues/146)) ([64969c0](https://github.com/LabsFood/LF-BackEnd/commit/64969c02cbf6aff4d16e2ec6f62ac23ecd0e54be))
* **vitrine:** adresse publique des batch cookers et pages villes ([ac515e3](https://github.com/LabsFood/LF-BackEnd/commit/ac515e35d594e3cc882e9fa59f01840f38684cf1))

## [2.8.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.7.0...v2.8.0) (2026-12-02)

### Features

* **allergies:** prévenir le client au lieu de bloquer sa réservation ([dd80e59](https://github.com/LabsFood/LF-BackEnd/commit/dd80e59742b6b42af144bdb095ba2146893138f9))
* **communes:** Monaco (98000) dans toutes les listes de villes, carte bancaire uniquement ([38465c1](https://github.com/LabsFood/LF-BackEnd/commit/38465c14e0d9222004ea07012f8c4bf3bbd81611))
* **email:** images du gabarit selon l'environnement ([770a786](https://github.com/LabsFood/LF-BackEnd/commit/770a7863190a53d23cf73bdfbd22946aaee446d4))
* **email:** refonte des e-mails Brevo à la charte Lab's Food ([e5966af](https://github.com/LabsFood/LF-BackEnd/commit/e5966af9388215d06c875355e645e4d4e8ec8a07))
* **emails:** slogan « We create what you love! » dans le pied des e-mails ([0d01dee](https://github.com/LabsFood/LF-BackEnd/commit/0d01deedca7eaa09e8bd21938c80f5d30533df9d))
* **offers:** personnes et portions comprises, prix du supplément par offre ([3c77976](https://github.com/LabsFood/LF-BackEnd/commit/3c779762c138a346f3236070222534c3b11304bf))
* **paiements:** RIB de l'entreprise du batch cooker ([#144](https://github.com/LabsFood/LF-BackEnd/issues/144)) ([e2c7c6a](https://github.com/LabsFood/LF-BackEnd/commit/e2c7c6ac29966522fd43a8e1c06656401e861af4))
* **payments:** dire au batch cooker ce qui manque a son dossier Stripe ([ccd8b61](https://github.com/LabsFood/LF-BackEnd/commit/ccd8b61a45d1c48fa4cbfd3d3c77c211a49a31c9))
* **plats:** archiver et restaurer un plat du batch cooker ([4df79f8](https://github.com/LabsFood/LF-BackEnd/commit/4df79f80c06a989e8b6243a9e8ce26236b422433))
* **recettes:** les propositions en vedette passent en tête, avec isFeatured ([8d71f89](https://github.com/LabsFood/LF-BackEnd/commit/8d71f894f2b14b3bf8c9f3db2fa29730c62db601))
* **reviews:** avis clients vérifiés, réponse, signalement et modération ([#134](https://github.com/LabsFood/LF-BackEnd/issues/134)) ([c06421e](https://github.com/LabsFood/LF-BackEnd/commit/c06421e059015197838dd08df5988951db4c98a7))
* **sap:** fermer la voie coopérative aux nouvelles saisies ([#132](https://github.com/LabsFood/LF-BackEnd/issues/132)) ([861e249](https://github.com/LabsFood/LF-BackEnd/commit/861e249d04def34d030aa33bbfc119504b3b6077))
* **shopping-list:** personnes côté client, portions par plat, version finale ([#137](https://github.com/LabsFood/LF-BackEnd/issues/137)) ([c3e4c50](https://github.com/LabsFood/LF-BackEnd/commit/c3e4c50c8402bfbaf7c71e89b6541b5fe6b51698))
* **vitrine:** « à partir de » hors forfait courses, prix de la formule seule par offre ([#139](https://github.com/LabsFood/LF-BackEnd/issues/139)) ([b8be1b9](https://github.com/LabsFood/LF-BackEnd/commit/b8be1b945829a456e8b354b9072fec5dcaeae32a))
* **vitrine:** la recherche lit les villes des zones, la carte donne le rayon ([1528436](https://github.com/LabsFood/LF-BackEnd/commit/1528436c110dd062182a3a6287e3b32a27237b67))

### Bug Fixes

* **bookings:** une offre sans courses les laisse toujours au client ([b202ab2](https://github.com/LabsFood/LF-BackEnd/commit/b202ab24ce30a246a25c4e7cb9806049f3544ab7))
* **deps:** bump cross-spawn from 7.0.6 to 7.1.2 in /apps ([#135](https://github.com/LabsFood/LF-BackEnd/issues/135)) ([a068def](https://github.com/LabsFood/LF-BackEnd/commit/a068def917c06257f6ae944fd57af6dd64c7a807))
* **deps:** bump glob from 14.0.4 to 14.0.7 in /apps ([#140](https://github.com/LabsFood/LF-BackEnd/issues/140)) ([13d18af](https://github.com/LabsFood/LF-BackEnd/commit/13d18af60fb3d542f42d19b54156733d782003fb))
* **deps:** bump minimatch from 11.0.7 to 11.0.10 in /apps ([#138](https://github.com/LabsFood/LF-BackEnd/issues/138)) ([e7721fd](https://github.com/LabsFood/LF-BackEnd/commit/e7721fd9c966a818c9f9c8c53ed60c4ffb1101ed))
* **deps:** bump terser from 5.49.2 to 5.51.4 in /apps ([#142](https://github.com/LabsFood/LF-BackEnd/issues/142)) ([fbd1474](https://github.com/LabsFood/LF-BackEnd/commit/fbd14743be3538baeb093893284dea6ea654a3bc))
* **deps:** bump ws and @nestjs/platform-ws in /apps ([#141](https://github.com/LabsFood/LF-BackEnd/issues/141)) ([7464741](https://github.com/LabsFood/LF-BackEnd/commit/74647410bf05b4147de087a03899d2d1e86088fa))
* **deps:** realigner @nestjs/common et platform-ws sur NestJS 11 ([#145](https://github.com/LabsFood/LF-BackEnd/issues/145)) ([e393243](https://github.com/LabsFood/LF-BackEnd/commit/e3932431c9db621dfba291b881842ca7be836870))
* **groceries:** contester un seul article, relevé téléchargeable, mandat 2.1 ([#136](https://github.com/LabsFood/LF-BackEnd/issues/136)) ([eb3030f](https://github.com/LabsFood/LF-BackEnd/commit/eb3030f66abeee04abe7bd88b07d409b489950cc))
* **payments:** attestation fiscale et avance immédiate sous le SAP de la SAS ([#130](https://github.com/LabsFood/LF-BackEnd/issues/130)) ([0342e26](https://github.com/LabsFood/LF-BackEnd/commit/0342e26f9a8de8fdb4fc24b7be4e8a6923262b20))
* **payments:** raison sociale par défaut « Lab’s Food Batchcooking SAS » avec l'apostrophe ([d4c3306](https://github.com/LabsFood/LF-BackEnd/commit/d4c3306294a1ac7e770b936797395f5df8c5aac6))
* **payments:** rendre le justificatif e-CESU facultatif ([e05c2c0](https://github.com/LabsFood/LF-BackEnd/commit/e05c2c074dfc3573a789ecf7e17c3870459ce821))
* **pdf:** justifier le texte courant de tous les PDF générés ([7d84893](https://github.com/LabsFood/LF-BackEnd/commit/7d84893897322e792ed89a9678a874419c1d42c9))
* **referentials:** every French commune in memory, searchable by name or postcode ([4dfc574](https://github.com/LabsFood/LF-BackEnd/commit/4dfc574b006f5f64bb4f13023de0402174d07f89))
* **shopping-list:** le client qui fait ses courses lit sa liste ([5e40847](https://github.com/LabsFood/LF-BackEnd/commit/5e408472407c4cdf92d77871bcda9df9385719a0)), closes [#129](https://github.com/LabsFood/LF-BackEnd/issues/129)

## [2.7.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.6.0...v2.7.0) (2026-11-26)

### Features

* **payments:** prix net flow, Lab’s Food invoices the household and pays batch cookers ([#126](https://github.com/LabsFood/LF-BackEnd/issues/126)) ([08477d8](https://github.com/LabsFood/LF-BackEnd/commit/08477d89778c41fd8802f9e3258a30ebb94e95a1))
* release develop → main (prix net, factures Lab’s Food, versements aux batch cookers) ([#128](https://github.com/LabsFood/LF-BackEnd/issues/128)) ([97e917c](https://github.com/LabsFood/LF-BackEnd/commit/97e917ce922eca36543a42fe6ee3b2ed1c850d78)), closes [#124](https://github.com/LabsFood/LF-BackEnd/issues/124) [#126](https://github.com/LabsFood/LF-BackEnd/issues/126) [#129](https://github.com/LabsFood/LF-BackEnd/issues/129)
* **shopping-list:** le client lit la version envoyée, coche au fil de l'eau, le batch cooker répond ([#129](https://github.com/LabsFood/LF-BackEnd/issues/129)) ([2f527b3](https://github.com/LabsFood/LF-BackEnd/commit/2f527b309efea299cb24ea29e60d88489e1ecd8e))

### Bug Fixes

* **recettes:** « Velouté » et « velouté » forment un seul groupe dans la fiche PDF ([db556c0](https://github.com/LabsFood/LF-BackEnd/commit/db556c08752c3996a25f1aa714c08ee7002d3ae9))
* **recettes:** la fiche PDF titre chaque groupe d'ingrédients et met une puce à chaque ligne ([92493b2](https://github.com/LabsFood/LF-BackEnd/commit/92493b24fe6111b3e6a4a48fe547e302c4fd9ab3))

## [2.6.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.5.0...v2.6.0) (2026-11-25)

### Features

* **recipe-import:** l'IA remplit les fiches d'ingrédients et les champs du plat à l'import ([aef04d0](https://github.com/LabsFood/LF-BackEnd/commit/aef04d0386b7f9133ed7a5bd11d043fac130f17d))

## [2.5.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.4.0...v2.5.0) (2026-11-24)

### Features

* **ai:** import de recettes IA (banc, passerelle et budgets, API d'import) ([#113](https://github.com/LabsFood/LF-BackEnd/issues/113)) ([82c2b59](https://github.com/LabsFood/LF-BackEnd/commit/82c2b5902364bd80db9b8d7c28eac216c353b84d))
* **recipe-import:** import par IA depuis la console ([#115](https://github.com/LabsFood/LF-BackEnd/issues/115)) ([5706c12](https://github.com/LabsFood/LF-BackEnd/commit/5706c1276470af3dcd8424501fbed65d3a2ad7b8))
* **recipe-import:** reformuler les étapes de toute source publiée ([#114](https://github.com/LabsFood/LF-BackEnd/issues/114)) ([3c0b056](https://github.com/LabsFood/LF-BackEnd/commit/3c0b0562b3a1b68d6b502586e19143c6a0d38f73))
* **recipe-imports:** créer plusieurs brouillons d'un même import ([#118](https://github.com/LabsFood/LF-BackEnd/issues/118)) ([1aaee01](https://github.com/LabsFood/LF-BackEnd/commit/1aaee01590df04988a4769ed5177e3ea0f6e52a3))
* **recipe-imports:** expose la trace de lecture (console et espace chef) ([#117](https://github.com/LabsFood/LF-BackEnd/issues/117)) ([d0b7619](https://github.com/LabsFood/LF-BackEnd/commit/d0b7619a5c2acad12fd5f16afc33c2fda8744275))
* release develop → main (import de recettes IA, mandat de débours, mise en route du batch cooker) ([#121](https://github.com/LabsFood/LF-BackEnd/issues/121)) ([136847e](https://github.com/LabsFood/LF-BackEnd/commit/136847e9b2b49a2f6929c595ec0cc8e332a0a8c5)), closes [#113](https://github.com/LabsFood/LF-BackEnd/issues/113) [#114](https://github.com/LabsFood/LF-BackEnd/issues/114) [#115](https://github.com/LabsFood/LF-BackEnd/issues/115) [#116](https://github.com/LabsFood/LF-BackEnd/issues/116) [#117](https://github.com/LabsFood/LF-BackEnd/issues/117) [#118](https://github.com/LabsFood/LF-BackEnd/issues/118) [#119](https://github.com/LabsFood/LF-BackEnd/issues/119) [#120](https://github.com/LabsFood/LF-BackEnd/issues/120)
* **users:** GET /me/chef-onboarding, la mise en route du batch cooker ([#120](https://github.com/LabsFood/LF-BackEnd/issues/120)) ([7cd365b](https://github.com/LabsFood/LF-BackEnd/commit/7cd365b5e2b1e13337a848063efc63fd81414fd2))

### Bug Fixes

* **groceries:** ouvrir les courses dès la prestation acceptée, preuve du mandat à la case ([dd1639e](https://github.com/LabsFood/LF-BackEnd/commit/dd1639ee4c14166ad73ec7690f04e033e092f22a))
* **payments:** no onboarding link once the Stripe file is complete ([#119](https://github.com/LabsFood/LF-BackEnd/issues/119)) ([4789ba3](https://github.com/LabsFood/LF-BackEnd/commit/4789ba3d6d9273ed27e17606fc91f1f0532c7063))
* **recipe-import:** lire les modes de réchauffage, les contenants et la congélation ([042133e](https://github.com/LabsFood/LF-BackEnd/commit/042133e787ed08bc692798707342398c0b6ea442))
* **recipe-import:** type de chaque étape, conservation et cuisson pré-remplis ([#116](https://github.com/LabsFood/LF-BackEnd/issues/116)) ([24aeb82](https://github.com/LabsFood/LF-BackEnd/commit/24aeb823dca72f421984fb350144a8e643763721))

## [2.4.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.3.0...v2.4.0) (2026-11-21)

### Features

* **payments:** create the Stripe account from a browser account token ([5c64dcd](https://github.com/LabsFood/LF-BackEnd/commit/5c64dcd1f94fca3ad3f2b0b1c7bf18a4f3a9f66c))

### Bug Fixes

* **payments:** add the recipient configuration after Stripe onboarding ([4de358c](https://github.com/LabsFood/LF-BackEnd/commit/4de358c910002357502b9c9a26bf0f3fd4c32aea))

## [2.3.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.2.1...v2.3.0) (2026-11-21)

### Features

* **dishes:** la décongélation n'est plus requise pour qu'une fiche soit Prête ([74ba0a3](https://github.com/LabsFood/LF-BackEnd/commit/74ba0a307056c43bdd0e4382291645ebfcdf5c7b))
* **payments:** upfront Stripe onboarding and real return/refresh URLs ([fe8c487](https://github.com/LabsFood/LF-BackEnd/commit/fe8c4873cd8ae5454c30f619dce741c2a651d41b))
* **vitrine:** formules au prix client, courses comprises, et filtre courses ([7b777d8](https://github.com/LabsFood/LF-BackEnd/commit/7b777d806277dd56b539390329d045bb78634f30))

## [2.2.1](https://github.com/LabsFood/LF-BackEnd/compare/v2.2.0...v2.2.1) (2026-11-20)

### Bug Fixes

* **deps:** bump node in /apps ([#104](https://github.com/LabsFood/LF-BackEnd/issues/104)) ([3ff95e9](https://github.com/LabsFood/LF-BackEnd/commit/3ff95e93fd6f783849406bc7a6171db8597aeca1))
* **payments:** unblock Stripe Connect onboarding for a platform in France ([#105](https://github.com/LabsFood/LF-BackEnd/issues/105)) ([45b4e84](https://github.com/LabsFood/LF-BackEnd/commit/45b4e849c948151da33c8ea834bf83f70d744d12)), closes [#104](https://github.com/LabsFood/LF-BackEnd/issues/104) [#104](https://github.com/LabsFood/LF-BackEnd/issues/104)

## [2.2.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.1.0...v2.2.0) (2026-11-20)

### Features

* add mealsIncluded field to ServiceOffer model and update contract document withdrawal section ([9efc0c0](https://github.com/LabsFood/LF-BackEnd/commit/9efc0c0249053fc9e1574d41c603dbaa01a88c0e))
* add mealsIncluded to service offers and enforce fixed meal count rules ([6aea1ab](https://github.com/LabsFood/LF-BackEnd/commit/6aea1abf10275d726ca61e2895eca63caf55511e))
* address of test feedback 2026-11-09 (referentials, street check, dish notes) ([2400715](https://github.com/LabsFood/LF-BackEnd/commit/2400715c7551f1b55a89f715a0f44216d4dc7da0))
* **bookings:** a booking made without an address takes the client's profile address ([e210365](https://github.com/LabsFood/LF-BackEnd/commit/e2103656ba833a300e061aca80adc3a7ab3d55dd))
* **bookings:** CGV V1 legal backend (consents, withdrawal, contract documents, chef identity) ([a91f4c7](https://github.com/LabsFood/LF-BackEnd/commit/a91f4c74d75bdcd6abdbf0a67a3b831418d233dc))
* **bookings:** CGV V1 request flow — method chosen at booking, chef accepts within 48 h, charged after the session ([#100](https://github.com/LabsFood/LF-BackEnd/issues/100)) ([64963c1](https://github.com/LabsFood/LF-BackEnd/commit/64963c19e03b2523131587f03d6ba2fa51489647))
* **brevo:** the two Recettes e-mails, recipes migrated and allergens to confirm ([d3efc42](https://github.com/LabsFood/LF-BackEnd/commit/d3efc42ca0c79a81369641b2fd9b23c717fe5ed1)), closes [#88](https://github.com/LabsFood/LF-BackEnd/issues/88)
* **catalog:** publish a Lab's Food meal only when its recipe is ready ([2f2257c](https://github.com/LabsFood/LF-BackEnd/commit/2f2257c4709929e13bb6ae9774bcbca70547e653))
* **chef-onboarding:** admins can open a candidature for a batch cooker ([c3c431b](https://github.com/LabsFood/LF-BackEnd/commit/c3c431b35a1c8fe2338f791b8886edaa2b02c44a))
* **chef-zones:** a batch cooker changes their own zones; zones and countries listed alphabetically ([994da6f](https://github.com/LabsFood/LF-BackEnd/commit/994da6fd90d2c2a4fccf31a2d2d397a4b869207c))
* **ingredients:** seed a starting common ingredient list ([bbc7b43](https://github.com/LabsFood/LF-BackEnd/commit/bbc7b433a62e5c75a9e88b0ae30f8b63d94cd04d))
* **messaging:** email the team when a support thread gets a message ([69253f2](https://github.com/LabsFood/LF-BackEnd/commit/69253f207528d143459878c59856f1e798ae19f5))
* **observability:** keep develop out of Sentry production and monitor every job ([e0c780b](https://github.com/LabsFood/LF-BackEnd/commit/e0c780b0f60f6c945059f3c4a7743873a8cd92a7))
* **payments:** avance immédiate, manual route through Unipros ([#92](https://github.com/LabsFood/LF-BackEnd/issues/92)) ([368cc19](https://github.com/LabsFood/LF-BackEnd/commit/368cc19687a66ae1c303eee89f8d05d7f54c699d))
* **privacy:** dietary preferences need the health consent; ship the V1 legal PDFs ([aa28ec4](https://github.com/LabsFood/LF-BackEnd/commit/aa28ec421b5192960d9e9f5bf68f5d1425920a2d))
* **quotes:** dishes and menus in a custom request's offer ([#94](https://github.com/LabsFood/LF-BackEnd/issues/94)) ([554db9e](https://github.com/LabsFood/LF-BackEnd/commit/554db9e2ced72387db75be33fa060df674e7cb7b))
* **quotes:** GET /chefs lists the batch cookers covering a town; street check no longer blocks ([e6d4e5f](https://github.com/LabsFood/LF-BackEnd/commit/e6d4e5faea2be94085740e72bc987f2795639131))
* **recettes:** « Courses faites », list reminders and re-send after a menu change ([#89](https://github.com/LabsFood/LF-BackEnd/issues/89)) ([07cc713](https://github.com/LabsFood/LF-BackEnd/commit/07cc71330208582763dc731672298c99c1b6dc07))
* **recettes:** lot 6 groundwork — payment purpose, grocery amounts, « Forfait courses » ([#90](https://github.com/LabsFood/LF-BackEnd/issues/90)) ([e35728d](https://github.com/LabsFood/LF-BackEnd/commit/e35728df46411bad71383ec05eb5abf567fc2e9c))
* **recettes:** lot 6, groceries paid apart under the débours mandate ([#97](https://github.com/LabsFood/LF-BackEnd/issues/97)) ([d398478](https://github.com/LabsFood/LF-BackEnd/commit/d39847815c6bb7e3dc4bd36c9e6279afac3dcf4f))
* **recettes:** recipe foundation V4 (lot 2b) and frozen menu (lot 3 API) ([#88](https://github.com/LabsFood/LF-BackEnd/issues/88)) ([5db849f](https://github.com/LabsFood/LF-BackEnd/commit/5db849f4b5982fc54bd1794a75361ea65a33cdf6))
* **service-offers:** dish count required, duration optional ([4775232](https://github.com/LabsFood/LF-BackEnd/commit/4775232b2837eb4f1bd7cafef8d92f43dee6ecba))

### Bug Fixes

* **bookings:** name Lab's Food's postal address on the withdrawal form ([d60938c](https://github.com/LabsFood/LF-BackEnd/commit/d60938c73f03c4ef1b0a6027b75f1ab8d48aa208))
* **ci:** resolve a branch name in Deploy production ([6e218bb](https://github.com/LabsFood/LF-BackEnd/commit/6e218bb6e8b27ad92ee9ff5af8fba6507b6bd419)), closes [#86](https://github.com/LabsFood/LF-BackEnd/issues/86)
* **deps:** patch glob and minimatch flagged by Dependabot ([fb566d2](https://github.com/LabsFood/LF-BackEnd/commit/fb566d2fb25f22ab8e68368d29027a0afc3a8096))
* **groceries,urssaf:** closed bookings offer no groceries; dossier needs an address ([97aaef9](https://github.com/LabsFood/LF-BackEnd/commit/97aaef969e454d88e544a4cc8d592e35aba524b3))
* **ops:** bump db-backup image to postgres 17.12 ([#101](https://github.com/LabsFood/LF-BackEnd/issues/101)) ([4cf74be](https://github.com/LabsFood/LF-BackEnd/commit/4cf74be77ada79c8a8910d4406651b776208eaf3))
* **recettes:** tie the loose ends of the Recettes v5 report ([#96](https://github.com/LabsFood/LF-BackEnd/issues/96)) ([2bfbc14](https://github.com/LabsFood/LF-BackEnd/commit/2bfbc141f3ba07d05c3947bf61e3390039c7c4c3))
* **users:** close getSapProfileByClerkUserId before updateOwnChefZones ([e35affe](https://github.com/LabsFood/LF-BackEnd/commit/e35affe4fa351a917dfa819b682b371dd7b47e61))
* **users:** give the chef legal identity insurance and mediator as text ([6b27030](https://github.com/LabsFood/LF-BackEnd/commit/6b27030d399a0b4ea29bd9824ff81ebe020ca23b))
* **users:** journal a self-deletion without the actor id once the row is gone ([00dd7c6](https://github.com/LabsFood/LF-BackEnd/commit/00dd7c612f56bc1b43b867deb6ffa9cf7d078329))
* **users:** record the CGU consent on Clerk at sign-up ([c180c50](https://github.com/LabsFood/LF-BackEnd/commit/c180c50c68cbdf32e7a1deb8f36464513192cc71))

## [2.1.0](https://github.com/LabsFood/LF-BackEnd/compare/v2.0.0...v2.1.0) (2026-11-10)

### Features

* launch readiness, security fixes ([#85](https://github.com/LabsFood/LF-BackEnd/issues/85)) ([0d8b02d](https://github.com/LabsFood/LF-BackEnd/commit/0d8b02d5931ac71c0cc042c2995b13fb0d9e5d5a))

### Bug Fixes

* **users:** keep the phone typed in the app when Clerk has none ([1b219a8](https://github.com/LabsFood/LF-BackEnd/commit/1b219a886dbd1b93d5a0e74cab2c6cc8b6e4181a))

## [2.0.0](https://github.com/LabsFood/LF-BackEnd/compare/v1.5.0...v2.0.0) (2026-11-09)

### ⚠ BREAKING CHANGES

* the dishes returned by GET /menus/week, GET /chefs/{id} and
GET /chefs/{id}/showcase no longer have prepMinutes, cookMinutes or calories. Read them
from the chef and admin routes, which still return them.

* feat(users): add four chef tiers with admin-editable names

Recettes lot 0, step 2 (LF-0192; LF-0193 stays blocked on BLK-26).

- ChefTier enum (tier_1 to tier_4) on chef_profiles, tier_1 by default. Migration
  20261031120000_chef_tiers is written, not applied.
- GET/PUT /admin/settings/chef-tiers: the name of each code in the chef_tiers platform
  setting, neutral ("Palier 1".."Palier 4") until an admin renames them; audited.
- PATCH /admin/chefs/{id}/tier: logged and audited with before and after.
- tier and tierLabel on GET /admin/chefs, GET /admin/chefs/{id} and GET /me/profile.
- No billing and no publication rule: assertCanPublish marks where the tier check goes.

* feat(notifications): add the in-app notification feed

Recettes lot 0, step 3 (LF-0194).

- Notification model: recipient, type, subject (type and id), readAt. It never holds
  what the notification says, so no allergy or personal data. Migration
  20261031130000_notifications is written, not applied.
- GET /me/notifications: the caller's own, newest first, paginated (100 at most per
  page), with unreadCount for the bell.
- POST /me/notifications/{id}/read: once; someone else's answers 404
  NOTIFICATION_NOT_FOUND.
- NotificationsService.notify() is exported for lots 1, 3 and 4. No e-mail is sent.

* fix(notifications): replace the unused legacy notifications table

The first schema (20250522130000_spec_domain) created a "notifications" table
(channel, payload) and a notification_channel enum. Their model was removed later
but no migration dropped them, so CREATE TABLE "notifications" failed on every
database, and in the image check that replays all migrations.

The migration now drops the legacy table and enum before creating the new table.
A guard stops it, with an explicit error, if the legacy table holds any row: data
is moved by hand, never dropped silently. Empty on DEV; no code references either.

Not applied anywhere yet, so the file can still change.

* feat(shopping-lists): the client answers the shopping list until noon the day before

Recettes lot 4, client part (LF-0279 to LF-0282, part of LF-0286), when the batch
cooker does the shopping.

- POST /chef-missions/{id}/shopping-list/send: the chef sends the list, or sends it
  again after a correction. Each send bumps the version and tells the client in the
  app (shopping_list.sent, then shopping_list.updated).
- POST /me/bookings/{id}/shopping-list/submit: the client sends their final list, what
  they already have and a comment per line, with the version they saw. A newer send
  answers 409 SHOPPING_LIST_UPDATED, before any send 409 SHOPPING_LIST_NOT_SENT, from
  noon (Paris) the day before 409 SHOPPING_LIST_FROZEN. The chef is told
  (shopping_list.final_received).
- Both answer 409 SHOPPING_BY_CLIENT when the client does the shopping.
- The answers live on the list (client_marks), keyed by ingredient and unit, because
  the lines are rebuilt on every recalculation. An answer lapses when its quantity
  changes.
- Status (preparing, sent, update_sent, final_received, frozen) and deadline are
  computed, not stored: shopping-lists/domain/shopping-list.rules.ts.
- Logs carry the number of answers, never the comments. A failed notification is
  logged and does not undo the send.

Migration 20261031140000_shopping_list_answers adds four columns to shopping_lists. It
is written, not applied.

* feat(allergies)!: clients declare their allergies with consent, or none

Recettes lot 1, step 1 (LF-0205, LF-0206, LF-0207, profile part of LF-0209).

- client_profiles: allergies holds only the 14 regulated codes (a CHECK enforces
  it), customAllergies the rest in the client's words, then allergiesNone,
  allergiesDeclaredAt (null: never answered), healthConsentAt and
  healthConsentVersion.
- PUT /me/profile/allergies: a list with consent to the current text, or
  { "none": true }. A list without consent, or with an older version, answers 422
  HEALTH_CONSENT_REQUIRED with the version to accept; "none" next to a list, or an
  empty list, 422 VALIDATION_FAILED.
- DELETE /me/profile/health-consent erases the allergies with the consent: the
  question comes back.
- GET /me/profile adds healthConsent (text and version) and, on the profile,
  allergyCheck with its reasons. The text is a draft until legal validates it
  (BLK-25).
- The batch cooker reads the allergies in French, free text included: booking
  detail, client card in the messaging.
- Rules in allergies/domain/allergies.rules.ts, tested first. Logs carry counts,
  never an allergy. A separate module, because NotificationsModule already imports
  UsersModule.
* PATCH /me/profile and PATCH /admin/clients/{id} refuse
`allergies` (400). GET /admin/clients rows no longer carry allergies nor
customAllergies. The booking detail's `allergies` are French labels.

Migration 20261102100000_client_allergies moves the existing free text, word for
word, into custom_allergies, in place of the mapping script LF-0207 planned. It is
written, not applied.

* feat(bookings)!: refuse a menu the client's allergies do not clear

Recettes lot 1, step 2 (LF-0208, booking part of LF-0209).

- Creating a booking with dishes, or changing its dishes, is refused for every
  caller, admins included, in this order: 422 ALLERGIES_NOT_DECLARED while the
  client never answered, 422 ALLERGENS_UNVERIFIED (mealIds) for a dish that
  declares neither allergens nor "none", 422 ALLERGEN_CONFLICT (conflicts) for a
  dish holding a declared allergen. Free text that names one of the 14, from the
  client or the quote request, counts.
- Booking rows and details carry allergyCheck ("verified" only when nothing is
  left to check by hand) and allergyCheckReasons. A row never carries the
  allergies themselves.
- The rule is menuRefusal in allergies.rules.ts, tested first.
* booking a menu now requires declared allergies; every existing
client has to declare before their next menu (LF-0221).

* feat(allergies): re-check upcoming menus when the client's allergies change

Recettes lot 1, step 3 (LF-0210, R41).

- After a declaration, each prestation still to cook (pending to cooking, not yet
  over, with dishes) is checked again. A dish newly in conflict notifies the
  client (allergy.conflict) and the batch cooker (mission.allergy_conflict), in
  the app, with the booking as subject. A conflict already there stays quiet.
- Best effort: the declaration stands whatever happens, a failure is logged
  (client.allergies_recheck_failed), and the booking shows its conflicts live.
- The booking detail lists allergyConflicts: each dish to replace and the
  allergens it holds.
- Logs carry ids and counts, never an allergy.

* feat(bookings): replace a dish in conflict with the client's allergies

Recettes lot 1, step 4 (LF-0211).

- POST /me/bookings/{id}/meals/replace and POST /chef/bookings/{id}/meals/replace,
  body { from, to }: swaps a dish in conflict for another, keeping its portions,
  then rebuilds the shopping list.
- Any status before delivery: there is no menu freeze yet (lot 3), and this route
  is the exception it will need. 409 BOOKING_LOCKED once delivered, completed or
  cancelled.
- Only a dish in conflict, and only for a safe one: 422 VALIDATION_FAILED when
  `from` is not in conflict or `to` is already on the menu, then the usual checks
  on the new dish alone (MEAL_UNAVAILABLE, ALLERGENS_UNVERIFIED,
  ALLERGEN_CONFLICT).
- Logged as booking.allergy_meal_replaced, with ids and the caller's role.

* chore(release): 1.5.0 [skip ci]

## [1.5.0](https://github.com/LabsFood/LF-BackEnd/compare/v1.4.0...v1.5.0) (2026-11-02)

### Features

* integrate geo.api.gouv.fr for address validation across modules ([427dd75](https://github.com/LabsFood/LF-BackEnd/commit/427dd75190ac4701b173e2a1ddde03309efd2ca9))
* **users:** add listUsers endpoint for admin to retrieve user accounts ([070b2f8](https://github.com/LabsFood/LF-BackEnd/commit/070b2f88c8ea7a22253f923a9009fc21436e580a))

### Bug Fixes

* **tls:** distrust eMudhra (emSign) root CAs ([164a4cb](https://github.com/LabsFood/LF-BackEnd/commit/164a4cb95b398f2e5554ae1b7daec11dd17af967))

* refactor(pdf): share the brand helpers and the PDF text extraction

The batchcooking identity (logo, palette, embedded fonts, header, panels,
footer) moves out of the SEPA mandate into common/pdf/brand.ts so every
document the API prints wears it. The specs' text extraction moves to
common/pdf/pdf.test-helpers.ts.

The extraction no longer accepts \r\n before endstream: PDFKit always
writes a bare \n, and the optional \r ate the last byte of a compressed
stream ending in 0x0D, which made inflate fail at random.

* feat(payments): rules for the lines and number of invoice A

Invoice A is the invoice the client receives for a card payment, in the
chef's name. Pure rules, test-first:
- numbering <prefix>-<year>-NNNN, the year read in Paris;
- a payment covering the whole booking shows its breakdown (base,
  shopping, extra adults, extra dishes); a part payment is one line,
  since the booking does not record which share of the extras it paid;
- the lines always add up to the amount paid.

* refactor(pdf): share the brand helpers and the PDF text extraction

The batchcooking identity (logo, palette, embedded fonts, header, panels,
footer) moves out of the SEPA mandate into common/pdf/brand.ts so every
document the API prints wears it. The specs' text extraction moves to
common/pdf/pdf.test-helpers.ts.

The extraction no longer accepts \r\n before endstream: PDFKit always
writes a bare \n, and the optional \r ate the last byte of a compressed
stream ending in 0x0D, which made inflate fail at random.

* feat(recettes): lot 2 work in progress

Work in progress on Recettes lot 2, carried over in one commit from the
working tree of 2026-11-02:
- migrations (not applied): recipe equipment, typed steps, allergen
  verification, recipe versions, half portions, catalog ingredients,
  recipe classification, dish variants;
- new ingredients module (catalogue);
- dishes: classification rules, duplication, recipe sheet PDF, and the
  rules, views and routes those migrations need;
- platform settings: recipe lists;
- follow-ups in allergies, bookings, catalog, referentials, shopping
  lists and R2 storage.

* feat(payments): payment_invoices table for invoice A

One invoice per card payment (unique on payment_id), numbered with a
unique invoice_number. The row exists before its PDF: snapshot freezes
everything the PDF is drawn from, so a failed upload is redrawn
identically; storage_path stays null until the file is stored.

Idempotent migration, not applied. No backfill: an invoice invented
after the fact for a past payment would be a false document.

* feat(payments): draw invoice A as a branded PDF

PDF/A-3b in the batchcooking identity, like the SEPA mandate: number,
issue and payment dates, the chef (with their SAP number when declared),
the client, the prestation, the lines and the total paid. Drawn only from
the frozen snapshot. Amounts are formatted by hand: Intl narrow no-break
spaces are missing from the embedded face.

* feat(payments): the chef is merchant of record on card payments

Card PaymentIntents, direct and through Checkout, now carry on_behalf_of
the chef's connected account, beside the unchanged destination charge and
application fee: the step decided on 2026-09-05 so invoice A can be issued
in the chef's name. The commission debit still never carries it.

Intents already open before this change are reused as they are, without
on_behalf_of.

* feat(payments): issue invoice A on card payment and serve it to the client

On payment_intent.succeeded, once the payment is settled and its
commission collected, invoice A is numbered in the same transaction: a
settled card payment always has its invoice. Its PDF is then drawn and
stored in the private Supabase bucket SUPABASE_INVOICES_BUCKET
(labsfood-invoices). A storage failure is logged
(payment_invoice.archive_failed), never thrown: the next download redraws
the PDF from the frozen snapshot and stores it.

Two routes for the order and document spaces:
- GET /me/payment-invoices (?bookingId= for one order), newest first;
- GET /me/payment-invoices/:id/download-url, a 5-minute signed link.
A client sees the invoices addressed to them, a chef those issued for
them; anyone else's answers 404 INVOICE_NOT_FOUND.

New settings: SUPABASE_INVOICES_BUCKET, PAYMENTS_INVOICE_PREFIX (LF-FAC).
CESU and URSSAF payments get no invoice A yet.
* **bookings:** booking a menu now requires declared allergies; every existing
client has to declare before their next menu (LF-0221).
* **allergies:** PATCH /me/profile and PATCH /admin/clients/{id} refuse
`allergies` (400). GET /admin/clients rows no longer carry allergies nor
customAllergies. The booking detail's `allergies` are French labels.

Migration 20261102100000_client_allergies moves the existing free text, word for
word, into custom_allergies, in place of the mapping script LF-0207 planned. It is
written, not applied.
* **dishes:** the dishes returned by GET /menus/week, GET /chefs/{id} and
GET /chefs/{id}/showcase no longer have prepMinutes, cookMinutes or calories. Read them
from the chef and admin routes, which still return them.

### Features

* **allergies:** clients declare their allergies with consent, or none ([206738b](https://github.com/LabsFood/LF-BackEnd/commit/206738b7537f444a3eedab2723fb173256df81da))
* **allergies:** re-check upcoming menus when the client's allergies change ([92f9a58](https://github.com/LabsFood/LF-BackEnd/commit/92f9a5869b797f6e184d096db81307e3ebb217ba))
* **bookings:** refuse a menu the client's allergies do not clear ([e9fc26b](https://github.com/LabsFood/LF-BackEnd/commit/e9fc26b149267ce85b1e2e1e8cd3a525f2444584))
* **bookings:** replace a dish in conflict with the client's allergies ([cd826a7](https://github.com/LabsFood/LF-BackEnd/commit/cd826a768cd0b09607ae6459d9d8e736acdeebec))
* **dishes:** add Recettes reason codes and hide times and calories on the storefront ([6daf5de](https://github.com/LabsFood/LF-BackEnd/commit/6daf5de90f9b77e44b1c8e4e13de3109a0a557af))
* **notifications:** add the in-app notification feed ([0a76385](https://github.com/LabsFood/LF-BackEnd/commit/0a763851a34400c8e5d917ad563b0351f9629aee))
* **observability:** report error logs to Sentry ([#78](https://github.com/LabsFood/LF-BackEnd/issues/78)) ([bba6105](https://github.com/LabsFood/LF-BackEnd/commit/bba6105aa4b04d4024e5c807c0c008d7ea4e5364))
* **payments:** draw invoice A as a branded PDF ([cb63f8e](https://github.com/LabsFood/LF-BackEnd/commit/cb63f8e1a7e25783a1d57a9e475286a82585d782))
* **payments:** issue invoice A on card payment and serve it to the client ([5b8963f](https://github.com/LabsFood/LF-BackEnd/commit/5b8963ff204c98e710f6e839abb573bbd7a3e225))
* **payments:** LF-CUSYY-XXXXX numbering and backfill of invoice A ([#77](https://github.com/LabsFood/LF-BackEnd/issues/77)) ([9cdd778](https://github.com/LabsFood/LF-BackEnd/commit/9cdd77841748dc46f99bd796a95f4cadc8759ac3))
* **payments:** payment_invoices table for invoice A ([b88002c](https://github.com/LabsFood/LF-BackEnd/commit/b88002cd7e22b63f71840beb93e21d18e58a319b))
* **payments:** rules for the lines and number of invoice A ([a5a3425](https://github.com/LabsFood/LF-BackEnd/commit/a5a34252893e07c1aee1a42cad767c6d1eb9dffc))
* **payments:** the chef is merchant of record on card payments ([a40b95e](https://github.com/LabsFood/LF-BackEnd/commit/a40b95ea1f70ca980e61350b629318cf223f54f9))
* **recettes:** lot 2 work in progress ([574be4e](https://github.com/LabsFood/LF-BackEnd/commit/574be4e605d49238287db98cccd00eef133b9c33))
* **shopping-lists:** the client answers the shopping list until noon the day before ([4246933](https://github.com/LabsFood/LF-BackEnd/commit/42469336beb7ec48d0029174a43a3239e06079cb))
* **users:** add four chef tiers with admin-editable names ([17fdb10](https://github.com/LabsFood/LF-BackEnd/commit/17fdb105db11893231c79394c4bc1c2e8bf204be))

### Bug Fixes

* **notifications:** replace the unused legacy notifications table ([87846bd](https://github.com/LabsFood/LF-BackEnd/commit/87846bdfae5affbddeb8787c739349f9466f2ebe))

### Miscellaneous Chores

* promote develop to main for the Recettes, invoice A and Sentry release ([#79](https://github.com/LabsFood/LF-BackEnd/issues/79)) ([f92911f](https://github.com/LabsFood/LF-BackEnd/commit/f92911fe400d13393b449e3156dbc86a4ae628ae)), closes [#77](https://github.com/LabsFood/LF-BackEnd/issues/77) [#78](https://github.com/LabsFood/LF-BackEnd/issues/78)

## [1.5.0](https://github.com/LabsFood/LF-BackEnd/compare/v1.4.0...v1.5.0) (2026-11-02)

### Features

* integrate geo.api.gouv.fr for address validation across modules ([427dd75](https://github.com/LabsFood/LF-BackEnd/commit/427dd75190ac4701b173e2a1ddde03309efd2ca9))
* **users:** add listUsers endpoint for admin to retrieve user accounts ([070b2f8](https://github.com/LabsFood/LF-BackEnd/commit/070b2f88c8ea7a22253f923a9009fc21436e580a))

### Bug Fixes

* **tls:** distrust eMudhra (emSign) root CAs ([164a4cb](https://github.com/LabsFood/LF-BackEnd/commit/164a4cb95b398f2e5554ae1b7daec11dd17af967))

## [1.4.0](https://github.com/LabsFood/LF-BackEnd/compare/v1.3.0...v1.4.0) (2026-10-31)

### Features

* add service offers management with shopping options and fees ([dc052f8](https://github.com/LabsFood/LF-BackEnd/commit/dc052f81f836b2db9ba73934c4b32d2a3ec678a3))
* **admin:** list and read every batch cooker (LF-0164) ([27b3bd3](https://github.com/LabsFood/LF-BackEnd/commit/27b3bd3a7832288b49f47787675234b13b706ee7))
* **bookings:** add endpoint to list user's bookings with pagination ([3448da2](https://github.com/LabsFood/LF-BackEnd/commit/3448da2c26396c217f843430990f35c268b014a0))
* **bookings:** add support for booking supplements including extra meals and persons ([60ec84e](https://github.com/LabsFood/LF-BackEnd/commit/60ec84edfe00f67956a15714741c5d0c73af1e8e))
* **bookings:** enhance booking data structure with meal details in booking list and examples ([153dfe8](https://github.com/LabsFood/LF-BackEnd/commit/153dfe841de8e6ad000b51469bc7ea3e3584c381))
* **bookings:** implement booking status transitions and earnings calculations ([c9241e2](https://github.com/LabsFood/LF-BackEnd/commit/c9241e21c58296ebca782bd3ea790904a33afe24))
* **bookings:** update conflict responses to reflect chef availability status ([3e76cde](https://github.com/LabsFood/LF-BackEnd/commit/3e76cde86104d7e4de4201a84eed2056f62f377f))
* **calendar:** add calendar module with availability and connection services ([cdda46d](https://github.com/LabsFood/LF-BackEnd/commit/cdda46d8d5e12b141e328d2a535c7b67c7c16a27))
* **calendar:** agenda, calendar feed, rescheduling and a temporary disputed status ([99b09b1](https://github.com/LabsFood/LF-BackEnd/commit/99b09b1b7bb19575414db31f97a3671c4245df96))
* **catalog:** give meals an owner and an author ([2308499](https://github.com/LabsFood/LF-BackEnd/commit/2308499f4a9975e05e05c61221b9b1783129bb87))
* **chef-onboarding:** admin candidature list and detail return isActive ([7aa9ec3](https://github.com/LabsFood/LF-BackEnd/commit/7aa9ec3568a80c6ab535f87d9bea6f66825b7dca))
* **chef-onboarding:** candidature, KYC and admin validation (FLOW-01) ([46a3b8e](https://github.com/LabsFood/LF-BackEnd/commit/46a3b8e15a177fbe37c04cf4c9f3d35a1a3e6298))
* **chef-onboarding:** create the account at candidature submission ([20107f9](https://github.com/LabsFood/LF-BackEnd/commit/20107f9d7681a11fde0644c6adea2ff196ef20c4))
* **chef-onboarding:** lift automatic suspension on deposit, not on review ([36f26d1](https://github.com/LabsFood/LF-BackEnd/commit/36f26d17e684e437e8f6dd24fbca812e77efb5d4))
* **chef:** add languages support for chef profiles and update related endpoints ([8249eca](https://github.com/LabsFood/LF-BackEnd/commit/8249eca28f3f93688aa0303d4457539b20e0b07e))
* **ci:** add CI workflow for quality checks and security audits ([631c0ae](https://github.com/LabsFood/LF-BackEnd/commit/631c0ae5530028f4af870a6e8c3b243f92dcf040))
* **contact:** public contact forms and their admin inbox ([fa7acec](https://github.com/LabsFood/LF-BackEnd/commit/fa7acec59c8ff83b8fb0f6bb9e424be220a71214))
* **dishes:** a prestation leaves its recipe sheet and shopping list ([32ec358](https://github.com/LabsFood/LF-BackEnd/commit/32ec358c190ac8863edb678a290e6329458be512))
* **dishes:** dish photos on Cloudflare R2 ([34789d0](https://github.com/LabsFood/LF-BackEnd/commit/34789d0247a4ad0509e74cb4d18cdf1ad2d353d9))
* **dishes:** enhance dish and menu representations with chef details and usage metrics ([22a9c01](https://github.com/LabsFood/LF-BackEnd/commit/22a9c01393b039b2670f77658927213cac5556e8))
* **dishes:** Lab's Food suggestions, adoption and offers ([ed89543](https://github.com/LabsFood/LF-BackEnd/commit/ed89543398c2b1ff1a874fa3fad81e2f90511971))
* **dishes:** let a batch cooker compose, publish and schedule menus ([a79fe83](https://github.com/LabsFood/LF-BackEnd/commit/a79fe83fdd3a484dcbeec124ac27d53ec1f9b655))
* **dishes:** let a batch cooker write and publish their own dishes ([83f797d](https://github.com/LabsFood/LF-BackEnd/commit/83f797d1fdf0c5a40f6a8745bc023e6444463dcc))
* **dishes:** moderation after the fact ([8e1316e](https://github.com/LabsFood/LF-BackEnd/commit/8e1316e2cd0f00e7484d1961facda667cbc710d8))
* **dishes:** the public page lists cooks, not dishes ([d9fd0d2](https://github.com/LabsFood/LF-BackEnd/commit/d9fd0d29dce09dbc4ea99a98ade6a07592a1ac2c))
* **earnings:** add collectedNetCents to track actual received amounts ([72b8ef3](https://github.com/LabsFood/LF-BackEnd/commit/72b8ef310d65911d9daee0ade9c4c44bd4d2fa2c))
* enhance dish and payment features with CESU support and improved API responses ([017ebed](https://github.com/LabsFood/LF-BackEnd/commit/017ebed66a255d6823a795a03c6720c77a52d8cb))
* enhance documentation and implement missingDocuments count in chef applications ([#54](https://github.com/LabsFood/LF-BackEnd/issues/54)) ([cf2f8dd](https://github.com/LabsFood/LF-BackEnd/commit/cf2f8dd86f19f58f589fc9abf224e66280c24f06))
* implement account deletion functionality with admin and user roles ([56c1d93](https://github.com/LabsFood/LF-BackEnd/commit/56c1d93458ddc45df2a147c30d783340e9e6cbe3))
* implement CORS allow PATCH,PUT,DELETE ([e7927e8](https://github.com/LabsFood/LF-BackEnd/commit/e7927e897f37b30295d2459b9c75f22412596d18))
* implement user avatar management and update related services ([9cd88f4](https://github.com/LabsFood/LF-BackEnd/commit/9cd88f49ae0b856c427d2f56d327dbd9607ed642))
* **logging:** ensure JSON response type for AllExceptionsFilter ([9453055](https://github.com/LabsFood/LF-BackEnd/commit/9453055791213841a2b4d7a5fd4cfa72ea9524a1))
* **menu-weeks:** implement CRUD operations for weekly menus and update DTOs ([3f46278](https://github.com/LabsFood/LF-BackEnd/commit/3f462787570000486860bd7a2253b6ed7feb70b6))
* **messaging:** in-house conversations, realtime and attachments ([bfd39f6](https://github.com/LabsFood/LF-BackEnd/commit/bfd39f6269a368bd3fa34f3962aee3a51c7260a5))
* **payments:** add createDashboardLink for accessing Stripe Express dashboard ([2cba58b](https://github.com/LabsFood/LF-BackEnd/commit/2cba58b30d764082bafa174fdc61ef8be3e6edef))
* **payments:** bring the payment module onto develop ([5954401](https://github.com/LabsFood/LF-BackEnd/commit/595440113d55c668fa8a8b2264366b4e75adb269))
* **payments:** enhance commission debit handling with admin retry logic ([d541a31](https://github.com/LabsFood/LF-BackEnd/commit/d541a31b9819872719955a3c3624f15c24f3db7c))
* **payments:** enhance SEPA mandate PDF generation with embedded fonts and logo ([1d8906c](https://github.com/LabsFood/LF-BackEnd/commit/1d8906c761bb84771546db8b8c1fe6b5ac2df52a))
* **payments:** ensure only later signatures can replace active SEPA mandates ([67e5a95](https://github.com/LabsFood/LF-BackEnd/commit/67e5a95318f6508fc2aa476c327e4f15209a66f3))
* **payments:** implement Accounts v2 integration for Stripe, enhancing chef onboarding and payment processing ([4bd829c](https://github.com/LabsFood/LF-BackEnd/commit/4bd829ccc22bb066f6fe88f0108ee54ef92b16d0))
* **payments:** implement CESU pending handling and update payment methods ([ee57d87](https://github.com/LabsFood/LF-BackEnd/commit/ee57d87195011651ec6d8a3fc070417e60f1661f))
* **payments:** implement e-CESU proof handling and related functionality ([20ec006](https://github.com/LabsFood/LF-BackEnd/commit/20ec0065f2e6d2f6d1e446a27e047b843d98bd10))
* **payments:** implement SEPA mandate checkout and confirmation endpoints ([166e1d9](https://github.com/LabsFood/LF-BackEnd/commit/166e1d9c89750237885742c36f18d0768d056063))
* **payments:** pay a prestation after it took place, three ways (FLOW-03) ([a22fb83](https://github.com/LabsFood/LF-BackEnd/commit/a22fb83961e64092bda85c83d9ed277a78851b90))
* **payments:** payment options name the batch cooker ([ab7d27c](https://github.com/LabsFood/LF-BackEnd/commit/ab7d27cfb413e005dedc19f5f19f13fd616a5a76))
* **quotes:** custom requests, offers and the booking they create (BLK-10) ([57592f4](https://github.com/LabsFood/LF-BackEnd/commit/57592f47bbce9a5064cfff839171be91d0f4b76d))
* **release:** update release workflow to trigger on push to main and improve semantic-release handling ([3c775a7](https://github.com/LabsFood/LF-BackEnd/commit/3c775a77ab6d7dd91e7661996739ad6d6052b327))
* **sap:** add upsert functionality for SAP profile in chef application approval process ([389a3e5](https://github.com/LabsFood/LF-BackEnd/commit/389a3e590f5aed9f47923ed31af843612aab0f3e))
* **service-offers:** add admin endpoint to list all batch cooker's offers with chef details ([5ee2f8c](https://github.com/LabsFood/LF-BackEnd/commit/5ee2f8c841798b471333f1ff39b242c1efa9ff3a))
* **stats:** update dashboard and stats methods to include next booking and improved totals ([9fe2c14](https://github.com/LabsFood/LF-BackEnd/commit/9fe2c140e6508d41678ae772779485e66cf1c141))
* **users:** add endpoint to export user data with auditing and compliance ([74be7d7](https://github.com/LabsFood/LF-BackEnd/commit/74be7d7e25ddb4a9f7d9d7c7ec85dd015a878366))
* **users:** enhance client profile update with auditing and status validation ([e997da3](https://github.com/LabsFood/LF-BackEnd/commit/e997da325b90133c285e34f348bcea37cb4cb685))
* **users:** enhance SAP status update with auditing and error handling ([4caf940](https://github.com/LabsFood/LF-BackEnd/commit/4caf940d48391c288db02fda1eab0468e028b826))
* **users:** restore chef self-edit as update-only PATCH /me/chef-profile ([defd04f](https://github.com/LabsFood/LF-BackEnd/commit/defd04f9ee912c75c389f96394d7c85eb696721b))

### Bug Fixes

* **clerk-webhooks:** stop retrying a user deletion that bookings block ([f0fcba5](https://github.com/LabsFood/LF-BackEnd/commit/f0fcba5f9fda11be7cca51a642ffd52752f1f7f6))
* **deps:** bump prisma, @prisma/client and @prisma/adapter-pg to 7.10.1 ([d46a912](https://github.com/LabsFood/LF-BackEnd/commit/d46a91295d18894d26f9a2f1f3b086c8f835319e))
* **deps:** override js-yaml to ^5.4.1 under @nestjs/swagger ([e057590](https://github.com/LabsFood/LF-BackEnd/commit/e057590d1dc68a441e4b5d147ab6cb258650b40d))
* **husky:** the pre-commit hook runs on Windows ([d389e35](https://github.com/LabsFood/LF-BackEnd/commit/d389e35713785b0fcee1194e3975fca04400b8cf))
* **migrations:** the avatar migration applies on a fresh database ([5214357](https://github.com/LabsFood/LF-BackEnd/commit/521435758e6b261134996b436134c8fd7a351215))
* **payments:** tie the URSSAF simulation guard to live Stripe keys ([678321e](https://github.com/LabsFood/LF-BackEnd/commit/678321eee29f0f3242f82cfbbf6cdef14dcdb7bc))
* **quotes:** never trust what a form sends ([6dec812](https://github.com/LabsFood/LF-BackEnd/commit/6dec812b1b0b76b85a6359bfd32b4ba584c53eac))
* **r2-storage:** adjust requestChecksumCalculation for presigned PUT compatibility ([b945837](https://github.com/LabsFood/LF-BackEnd/commit/b945837e2e58a87fae9c97b5ccbc9ae0c03f00fa))
* **r2-storage:** update R2 endpoint to use EU region for compatibility ([9cb940a](https://github.com/LabsFood/LF-BackEnd/commit/9cb940aeb6705f7c31ece6efcfbaf7138007de82))
* restrict GET /bookings to admins ([#39](https://github.com/LabsFood/LF-BackEnd/issues/39)) ([7561562](https://github.com/LabsFood/LF-BackEnd/commit/75615627f2ebe12db156df7c72bd36ae5caa8046))
* **security:** harden the Node runtime and Supabase connections ([#61](https://github.com/LabsFood/LF-BackEnd/issues/61)) ([709c06c](https://github.com/LabsFood/LF-BackEnd/commit/709c06cd383e0b236c3406cd36cc02fd7521eac6))
* **users:** anonymise a deleted account its bookings still reference ([7fb48a4](https://github.com/LabsFood/LF-BackEnd/commit/7fb48a43abf46bc5792e92544f47f60730da7361))
