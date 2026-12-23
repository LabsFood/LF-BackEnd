# Compatibilité de l'API avec les applications installées

Un site se met à jour pour tout le monde au même instant. Une application iOS ou Android,
non : d'anciennes versions restent sur les téléphones pendant des mois. L'API doit donc
continuer de répondre à ce que la production sait demander aujourd'hui.

## Ce qui est permis, ce qui ne l'est pas

| Changement | Permis |
|---|---|
| Ajouter une route, un champ dans une réponse, un champ facultatif dans une requête | Oui |
| Retirer ou renommer une route, ou un champ d'une réponse | Non |
| Rendre obligatoire un champ d'une requête | Non |
| Retirer un champ d'une requête | Non : l'API refuse un champ inconnu (`400`) |
| Changer le type ou le sens d'un champ | Non : ajouter un champ à côté |

Pour remplacer un champ : ajouter le nouveau, garder l'ancien, puis retirer l'ancien quand
plus aucune version installée ne le lit. Un écran doit aussi supporter une valeur de statut
qu'il ne connaît pas, car une réponse peut en gagner une.

Les routes `/admin/*` ne sont pas concernées : seule la console les appelle, et elle est
livrée avec l'API.

## Le contrôle automatique

Le travail `api-compat` de `.github/workflows/ci.yml` compare le document OpenAPI de la
branche à celui de `main` avec [oasdiff](https://github.com/oasdiff/oasdiff), et bloque la
pull request vers `main` en cas de rupture. Il ne voit que ce que Swagger décrit : beaucoup
de réponses y sont déduites d'un exemple, donc un exemple faux ou incomplet le trompe.

```bash
cd apps
npm run openapi:export -- /tmp/branche.json   # sans base ni clé
```

Une rupture voulue s'ajoute à `.github/api-compat/accepted.txt`, une ligne par message
d'oasdiff, avec l'accord de MajorD.
