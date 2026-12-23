# Test de charge de l'API

`apps/scripts/load-test.mjs` simule des clients connectés : chacun ouvre un écran (2 à 4
appels ensemble), le lit environ 3 secondes, puis en ouvre un autre. Il refuse toute adresse
autre que `localhost`, crée ses comptes (`load_user_*`) et les efface à la fin.

```bash
cd apps && npm run build
# Dans un autre terminal, avec CLERK_SECRET_KEY=sk_test_placeholder et ENVIRONMENT=development :
npm start
npm run load:test -- --steps 100,300,500 --seconds 15
# Deux exemplaires : un second `npm start` avec API_PORT=8001, et REDIS_URL sur les deux
npm run load:test -- --urls http://localhost:8000,http://localhost:8001 --steps 700,1000
```

## Mesures du 23/12/2026

Sur une machine de 4 cœurs, avec Postgres placé à 20 ms (la production met environ 25 ms à
répondre à `/ready`, une seule requête SQL), Redis local, base presque vide.

| Réglage | Personnes actives | Requêtes/s | Médiane | 95 % sous |
|---|---|---|---|---|
| 1 exemplaire, 10 connexions (avant) | 100 | 90 | 61 ms | 300 ms |
| | 200 | 144 | 574 ms | 2,2 s |
| | 300 | 173 | 1,3 s | 4,8 s |
| 1 exemplaire, 30 connexions | 300 | 271 | 47 ms | 176 ms |
| | 500 | 405 | 286 ms | 1,0 s |
| | 700 | 458 | 803 ms | 3,1 s |
| 2 exemplaires, 30 connexions chacun | 700 | 624 | 65 ms | 410 ms |
| | 1 000 | 811 | 278 ms | 1,2 s |

- **Ce qui lâche en premier est le nombre de connexions à Postgres**, pas le processeur.
  node-postgres s'arrête à 10 par défaut ; `DB_POOL_MAX` vaut maintenant 30.
- Supabase limite les clients de son pooler (200 sur la plus petite taille). Un déploiement
  double les exemplaires un instant : 2 × 30 × 2 = 120, sous la limite.
- Ces chiffres comparent des réglages ; ils ne garantissent pas la production. La base y est
  plus remplie, le processeur différent, et Supabase a ses propres limites. Le générateur
  tournait sur la même machine, ce qui tire les derniers paliers vers le bas.
