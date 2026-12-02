@AGENTS.md

## Règles de MajorD (index)

Règles permanentes, à appliquer sans qu'on les redemande. Le détail est dans le fichier indiqué.

| Règle | Détail |
|-------|--------|
| Le nom s'écrit **Lab’s Food**, avec l'apostrophe, en majuscules comme en minuscules (LAB’S FOOD). Jamais « Labs Food ». Raison sociale « Lab's Food Batchcooking SAS » seulement en pied de facture et d'autofacture. Les identifiants techniques (domaine `labsfood.fr`, dépôts, variables) ne changent pas. | Textes, e-mails, PDF, docs |
| Justification des paragraphes : **uniquement dans les PDF générés**, sauf dans les tableaux. Jamais sur les écrans du site client, de l'espace cuisinier ni de la console. Exception : le blog, toujours justifié. | `apps/src/common/pdf/brand.ts` et les `*-document.ts` |
| Slogan : « We create what you love! », en anglais, tel quel, partout (e-mails compris). | — |
| L'IA du produit s'appelle **Artemis** dans l'interface et les textes (« Importer une recette via Artemis »), jamais « IA » comme nom de produit. | — |
| Chaque montant affiché détaille HT, taux de TVA et TTC ; le taux vient des données, jamais codé en dur. | — |
| Jamais de commit, push ou PR sans le demander ; jamais de fusion sans l'accord explicite de MajorD pour cette PR. Commits au nom de MajorD, sans mention de Claude. Branches `feat/` `fix/` `chore/` `docs/` `refactor/`. | — |
| Tout changement d'écran : maquettes avant/après dans le vrai thème, et accord avant de coder. | — |
