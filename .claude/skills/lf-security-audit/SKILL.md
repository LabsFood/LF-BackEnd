---
name: lf-security-audit
description: "Audit de sécurité relançable des 3 applications : API (LF-BackEnd, NestJS/Fastify/Prisma), console (admin-dashboard, Next.js) et site client (batchcooking-web, Next.js), avec Clerk et Stripe. Relit les surfaces sensibles (auth, autorisation objet/BOLA, webhooks, config, secrets, injections, logique paiement, relais et en-têtes des fronts) sur l'état COURANT du code, fait la veille CVE / avis éditeurs / supply chain sur les dépendances, le runtime et les images, régénère un bilan noir/rouge/orange en diff vs le dernier rapport, et sort une checklist de tests dynamiques. Lecture seule : ne touche ni DB ni prod, ne commit rien. Déclencher avec /lf-security-audit, ou pour toute demande d'audit sécu / revue de menaces / pentest théorique / CVE sur l'API, la console ou le site."
---

# /lf-security-audit

Self-audit de sécurité des **3 applications**. Méthodologie de threat modeling + revue boîte grise,
rejouable à tout moment pour produire un bilan à jour en **diff vs le dernier rapport**
(`docs/security/audit-securite-rapport-*.md`), à défaut vs la baseline du 2026-10-20
(plan de référence, API seule : `docs/security/audit-securite-plan.md`).

| App | Dépôt | Lockfile | Garde d'accès |
|---|---|---|---|
| `api` | `LF-BackEnd` | `apps/package-lock.json` | `ClerkAuthGuard` + `AdminGuard` : **la seule vraie frontière d'autorisation** |
| `console` | `admin-dashboard` | `package-lock.json` | `proxy.ts` (session) + `app/(admin)/layout.tsx` (rôle, côté navigateur) |
| `site` | `batchcooking-web` | `package-lock.json` | `middleware.ts` (session) + layouts des espaces |

Les 3 dépôts sont des dossiers voisins. Toutes les commandes partent de leur dossier parent :
```bash
cd "$(git -C <LF-BackEnd> rev-parse --show-toplevel)/.."
for r in LF-BackEnd admin-dashboard batchcooking-web; do
  git -C $r rev-parse --abbrev-ref HEAD; git -C $r log -1 --format='%h %ad'; git -C $r status -sb | head -1; done
```
Noter la branche et le commit audités de chaque dépôt. Un dépôt absent ou en retard sur `origin/develop`
est signalé en tête du rapport, jamais ignoré en silence.

## Garde-fous (NON négociables)
- **Lecture seule.** Grep/Read/revue statique. Aucune écriture DB, aucune migration, rien en prod.
- **Ne jamais exécuter d'attaque réelle** ici. Les tests dynamiques sont **décrits** (checklist) pour
  être lancés par l'humain sur un **env de test** (jamais prod, jamais clés Stripe `live`).
- **Ne rien committer.** L'utilisateur possède git (cf. mémoire projet).
- **Pas de secrets en clair** dans le rapport. Si un secret en dur est trouvé → signaler l'emplacement, pas la valeur.
- Périmètre = `apps/src/**` de LF-BackEnd, plus tout le code de `admin-dashboard` et `batchcooking-web` (hors `node_modules`, `.next`).
- Le blog (`labsfood-web`) est hors périmètre : site statique, sans compte ni donnée.

## Usage
```
/lf-security-audit                 # audit complet des 3 apps, bilan en diff vs le dernier rapport
/lf-security-audit --app console   # une seule app : api | console | site (cumulable avec les autres options)
/lf-security-audit --quick         # 3 cibles connues de l'API + F1/F2 des fronts + npm audit (régression express)
/lf-security-audit --surface auth  # cible une surface : auth | authz | webhooks | config | secrets | injections | logic | fronts | veille
/lf-security-audit --surface veille  # seulement la Phase 4bis (CVE, avis éditeurs, supply chain)
```
`--quick` lance `npm audit --omit=dev` sur les 3 apps (Phase 4bis B) et compare les versions au tableau
« Risques à surveiller », sans la veille web.
Phases 0 à 4 = API ; phase 4F = console et site ; phases 4bis et 5 = les 3 apps.

## Procédure

### Phase 0 — Cartographie de l'API (toujours)
```bash
cd LF-BackEnd      # phases 0 à 4 : depuis ce dossier
find apps/src -name "*.controller.ts" | grep -v spec | sort
find apps/src -type f \( -name "*.guard.ts" -o -name "*auth*.ts" \) | grep -v spec
```
But : repérer tout **nouveau** contrôleur/guard depuis la baseline. Un nouveau contrôleur **sans `@UseGuards`** = public par défaut → à signaler.

### Phase 1 — Authentification & bootstrap  (⚫ Cible 1)
Lire `apps/src/auth/clerk-auth.guard.ts`, `apps/src/config/env.validation.ts`, `apps/src/main.ts`.
Vérifier :
- `shouldVerifyClerkJwt()` : la vérif de signature est-elle **fail-closed** hors `test`/stub ? Le fallback `decodeUnverifiedJwt` est-il atteignable sur un env déployé ?
- `env.validation.ts` : `CLERK_SECRET_KEY required+pattern` est-il étendu à **staging** (pas seulement `production`) ?
- `main.ts` : `trustProxy` = nombre de hops (pas `true`) ? Helmet/CSP ? Swagger `/docs` + `/openapi.json` protégés en prod ?

### Phase 2 — Autorisation objet/fonction  (🟠 Cible 2 — anti-régression)
Lire `apps/src/modules/bookings/bookings.service.ts` (`caller`/`scope`/`view`), `apps/src/modules/users/users.service.ts` (`chefIdentity`).
```bash
# Matrice des guards (tout admin doit avoir ClerkAuthGuard + AdminGuard)
grep -rn "UseGuards" apps/src --include="*.controller.ts" | sort
# Lookups par id NON scopés sur chemins potentiellement non-admin (le risque de régression)
grep -rn "findUnique({ *$\|findFirst(" apps/src/modules --include="*.service.ts" | grep -v spec
grep -rn "where: { id }" apps/src/modules --include="*.service.ts" | grep -v spec
```
Pour chaque `findUnique/findFirst({ where:{ id } })` **sans** `clientId`/`chefProfileId`/owner : tracer l'appelant.
Attendu (baseline) : scopé via `scope(caller)` OU méthode **admin-gated** (`load(id)`, `recordX(id)`). Tout autre cas = **régression BOLA** → 🔴.
Vérifier que **chaque** route `chef/*` résout l'utilisateur via `chefIdentity` (gate `NOT_A_CHEF` / `CHEF_NOT_VERIFIED`).

### Phase 3 — Webhooks & secrets
Lire `apps/src/modules/stripe-webhooks/stripe-webhooks.service.ts` + `clerk-webhooks.service.ts` (`verifyAndHandle`).
- Vérif signature **fail-closed** (503 si secret absent) ? Toujours `constructEvent` / `verifyWebhook` ?
```bash
git ls-files | grep -iE "\.env|secret|credential"          # attendu : uniquement *.env.example
grep -iE "env|secret" .gitignore                            # attendu : .env / .env.* / !.env.example
grep -rniE "(sk_live_|sk_test_[a-z0-9]{20,}|whsec_|AKIA|-----BEGIN)" apps/src --include="*.ts" \
  | grep -v spec | grep -v "generated/prisma"               # attendu : 0 (le blob Prisma = faux positif)
```
Vérifier aussi : secrets webhook `required` en prod (pas `allow('')`), rappel « nouveaux env sur Railway ».

### Phase 4 — Injections & logique métier
```bash
grep -rniE "queryRawUnsafe|executeRawUnsafe" apps/src --include="*.ts" | grep -v generated   # attendu : 0
```
- `ValidationPipe` global toujours `whitelist + forbidNonWhitelisted + transform` dans `main.ts` ?
- **Logique paiement** : `domain/pricing.ts` recalcule-t-il le montant côté serveur (jamais depuis le body) ? `URSSAF_GATEWAY=simulated` impossible avec `sk_live_` ? Commission : verrou `FOR UPDATE`, nb max de tentatives ?
- Transitions d'état booking (`PATCH /me/bookings/:id`) : pas de saut `pending→completed` sans paiement.

### Phase 4F — Console et site (Next.js)
Un front n'autorise rien : une garde contournée dans un front est grave **si** l'API laisse passer derrière,
ou si la page contient déjà la donnée côté serveur. Pour chaque constat, dire ce que l'API répond.

**F1. Gardes et routes**
```bash
cd ..              # retour au dossier parent des 3 dépôts
cat admin-dashboard/proxy.ts batchcooking-web/middleware.ts
find admin-dashboard/app batchcooking-web/app -name "route.ts*"                          # baseline : app/api/avis-google (site)
grep -rlE "['\"]use server['\"]" admin-dashboard batchcooking-web --include=*.ts --include=*.tsx --exclude-dir=node_modules --exclude-dir=.next   # baseline : 0
```
- Console : tout est privé sauf `/login`. Site : `/espace-client` et `/espace-chef` protégés. Nouvelle zone privée absente du matcher ?
- Le matcher saute les chemins à extension (`.csv`, `.html`…), `/monitoring` et `/ingest` : aucune page ni route privée ne doit s'y trouver.
- **Next.js ne publie plus de CVE pour un contournement de proxy/middleware** (depuis le 15/12/2026 : « Proxy is not an
  authorization boundary »). Aucun scanner ne le dira : toute donnée protégée **seulement** par `proxy.ts`/`middleware.ts`
  ou par un layout est un constat. Attendu : la donnée vient de l'API, avec le jeton Clerk de l'appelant.
- Nouvelle Server Action ou nouveau Route Handler : vérifie-t-il lui-même la session et le rôle, valide-t-il ses entrées ?

**F2. Relais same-origin (`rewrites`, `tunnelRoute`)**
```bash
grep -nE -A14 "rewrites|tunnelRoute|remotePatterns|headers\(\)" admin-dashboard/next.config.ts batchcooking-web/next.config.mjs
```
- Un `rewrite` vers un domaine externe **transmet les cookies du navigateur**, dont `__session` (Clerk). `/ingest` (PostHog) est
  concerné sur les 2 fronts ; pour Sentry (`/monitoring`), vérifier `@sentry/nextjs` ≥ 11.9.0 (GHSA-fvxq-xq4h-rqgm).
- `/lf-api` (console) : cible fixe (`API_PROXY_TARGET`), jamais tirée de la requête. L'API voit l'IP de la console, pas celle de l'admin.
- `images.remotePatterns` : liste fermée, aucun domaine où un utilisateur peut déposer un fichier (R2, Supabase) sans relire les avis `/_next/image`.

**F3. Secrets et données côté navigateur**
```bash
grep -rhoE "NEXT_PUBLIC_[A-Z_]+" admin-dashboard batchcooking-web --include=*.ts --include=*.tsx --include=*.mjs --exclude-dir=node_modules --exclude-dir=.next | sort | uniq -c
grep -rnE "(sk_live_|sk_test_[A-Za-z0-9]{20,}|whsec_|AKIA|-----BEGIN)" admin-dashboard batchcooking-web --include=*.ts --include=*.tsx --include=*.mjs --exclude-dir=node_modules --exclude-dir=.next | cut -d: -f1,2   # attendu : 0
for r in admin-dashboard batchcooking-web; do git -C $r ls-files | grep -iE "(^|/)\.env" ; done   # attendu : .env.example seulement
grep -rnE "localStorage|sessionStorage" admin-dashboard batchcooking-web --include=*.ts --include=*.tsx --exclude-dir=node_modules --exclude-dir=.next
```
- Aucun secret derrière `NEXT_PUBLIC_*` (figé dans le bundle au build). Aucun jeton ni donnée de santé (allergies) en `localStorage`.
- Sentry et PostHog : replay masqué, textes masqués, pas d'e-mail ni d'adresse dans les événements. `public/sw.js` : aucune réponse privée en cache.

**F4. XSS, redirections, en-têtes**
```bash
grep -rnE "dangerouslySetInnerHTML|innerHTML|rehypeRaw" admin-dashboard batchcooking-web --include=*.tsx --include=*.ts --exclude-dir=node_modules --exclude-dir=.next   # baseline : JsonLd.tsx (échappe <)
grep -rnE "redirect_url|returnTo|searchParams.*(url|next|redirect)|window\.location(\.href)? *=|router\.(push|replace)\([a-z]" admin-dashboard batchcooking-web --include=*.tsx --include=*.ts --exclude-dir=node_modules --exclude-dir=.next
```
- Un `href` ou un `<Link>` construit depuis un texte saisi (bio, message, avis, demande) : protocole et domaine contrôlés ?
- Retour après connexion : un simple `startsWith('/')` laisse passer `//domaine` et `/\domaine`. Exiger une origine identique (`new URL(x, origin)`).
- En-têtes `Content-Security-Policy`, `frame-ancestors`/`X-Frame-Options`, `Strict-Transport-Security`, `X-Content-Type-Options` :
  posés par `next.config` ou par Cloudflare ? Priorité à la console (clickjacking).

**F5. Rendu et cache serveur** : un `fetch` avec `revalidate`, `'use cache'` ou `unstable_cache` ne sert que des données publiques, jamais une réponse obtenue avec un jeton.

### Phase 4bis — Veille vulnérabilités (CVE, avis éditeurs, supply chain), 3 apps
Ce qui n'est pas dans le code mais tourne avec lui : dépendances npm, runtime Node, images Docker, services gérés.
Toujours en lecture seule : on **mesure** l'exposition, on ne met rien à jour (proposer les montées de version dans le rapport).

**A. Inventaire des versions** (la base de toute la phase)
```bash
for l in LF-BackEnd/apps admin-dashboard batchcooking-web; do echo "== $l"
node -e 'const l=JSON.parse(require("fs").readFileSync(process.argv[1])).packages;
const re=/^(@nestjs\/(core|common|platform-fastify|platform-ws|throttler|swagger)|fastify|@fastify\/.+|find-my-way|ws|next|react|react-dom|react-server-dom-.+|@clerk\/.+|stripe|@prisma\/(client|config)|prisma|effect|deepmerge-ts|mysql2|pg|@supabase\/supabase-js|@aws-sdk\/client-s3|@sentry\/(nestjs|nextjs|node)|posthog-js|dompurify|@opentelemetry\/sdk-logs|ioredis|pdfkit|fontkit|class-validator|class-transformer|joi|zod|validator|swagger-ui-dist|path-to-regexp|cookie|semver|cross-spawn|sharp|postcss|js-yaml|undici|axios|keyv)$/;
const o={};for(const k in l){const n=k.split("node_modules/").pop();if(k&&re.test(n))(o[n]??=new Set).add(l[k].version+(l[k].dev?" (dev)":""))}
for(const n of Object.keys(o).sort())console.log(n,[...o[n]].join(", "))' "$l/package-lock.json"; done
grep -n "^FROM" LF-BackEnd/apps/Dockerfile LF-BackEnd/ops/db-backup/Dockerfile admin-dashboard/Dockerfile batchcooking-web/Dockerfile
head -1 LF-BackEnd/.nvmrc admin-dashboard/.nvmrc batchcooking-web/.nvmrc      # les 3 doivent suivre la même version corrigée
```
Lire **toutes** les copies d'un paquet (une copie imbriquée peut rester vulnérable). Next.js embarque sa propre
copie des paquets serveur de React : monter `react` seul ne corrige pas Next.js.

**B. Scanners automatiques** (dans chacun des 3 dossiers de lockfile)
```bash
npm audit --omit=dev --json   # prod (ce que la CI gate, au niveau critical seulement)
npm audit --json              # tout, dev inclus (runners CI = surface supply chain)
# OSV : osv-scanner --lockfile=package-lock.json, ou l'API https://api.osv.dev/v1/querybatch.
#   Si le proxy réseau la refuse : le noter dans le rapport. Pour un CVE précis : https://api.osv.dev/v1/vulns/<CVE>.
# Image : trivy image <image> (ou docker scout) si Docker/trivy sont disponibles ; sinon décrire la commande
#   dans la checklist humaine.
```
Ces scanners ne suffisent pas : le 22/12/2026, ni `npm audit` ni OSV par version (1 584 paquets) ne signalaient les avis
Next.js 16.5.2, Fastify 5.12.9/5.12.10 ou `@clerk/backend` 3.28.0, tous publiés et tous dans nos plages. OSV ne connaît ceux de
Fastify que par leur numéro de CVE, sans lien avec la version npm. D'où C.

**C. Veille web (WebSearch, mode `extended`, requêtes envoyées dans le même tour)**
Chercher les avis des **60 derniers jours** pour chaque brique, puis croiser chaque CVE avec la version de A :
- runtime : `Node.js security release <mois> <année>` ; image `node:<ver>-alpine<ver>` (OpenSSL, musl, busybox) ;
- fronts : Next.js (blog `nextjs.org/blog`, avis `vercel/next.js`), React (`react-server-dom-*`), `@sentry/nextjs`, `posthog-js`, `dompurify`, `sharp` ;
- framework : NestJS (core, platform-fastify, platform-ws, throttler, swagger), Fastify + plugins (`@fastify/*`, find-my-way) ;
- auth / paiement : `@clerk/backend`, `@clerk/nextjs`, `@clerk/shared` (avis GHSA de `clerk/javascript`), SDK `stripe` Node ;
- données : Prisma (et ses dépendances `effect`, `deepmerge-ts`), `pg`, PostgreSQL (Supabase géré + image db-backup) ;
- autres : `ws`, `@supabase/supabase-js`, `@sentry/nestjs`, `pdfkit`/`fontkit`, `class-validator`/`class-transformer` ;
- supply chain : `npm supply chain attack compromised packages <mois> <année>`. Pour chaque campagne,
  chercher les noms dans le lockfile (prod **et** dev) et vérifier la date de publication de la version
  installée (`npm view <pkg>@<ver> time --json`) par rapport à la fenêtre de compromission.

Règles :
- **Sources primaires d'abord** : GHSA (github.com/advisories), NVD/cve.org, blog/annonce de l'éditeur
  (nodejs.org, postgresql.org, postmortem). Les agrégateurs (SentinelOne, Strix, VulDB, OffSeq, Aikido…)
  se contredisent souvent sur les versions et les scores : un CVE vu **seulement** chez un agrégateur
  est marqué « non confirmé ».
- **Applicabilité** : une version vulnérable n'est pas une faille tant que le code n'emprunte pas le
  chemin touché (option activée, transport utilisé, HTTP/2 ou TLS servi par Node ou terminé au bord Railway…).
  Le dire, preuve à l'appui (grep).
- Ne mettre dans les requêtes que des **noms et versions publics** de paquets ; jamais le nom du
  projet, de domaine, d'utilisateur ni de dépôt.

**Sévérité** : version vulnérable **et** chemin atteignable → appliquer la rubrique (RCE / contournement
d'auth exploitable à distance = ⚫, DoS distant non authentifié ou fuite mémoire = 🔴). Version
vulnérable mais chemin non atteignable, ou avis non confirmé → 🟠 « mettre à jour ».

### Phase 5 — Bilan & livrable
Produire un seul rapport pour les 3 apps, `LF-BackEnd/docs/security/audit-securite-rapport-AAAA-MM-JJ.md` (colonne ou section `api` / `console` / `site`) :
1. **Diff vs le dernier rapport** (console et site : premier passage = nouvelle baseline) : NOUVEAU / RÉSOLU / INCHANGÉ pour chaque item.
2. **Bilan ⚫🔴🟠** (rubrique ci-dessous).
3. **Checklist tests dynamiques** à lancer sur env de test (ci-dessous).
4. Mapping CNIL art. 32 / Fiche 25 / OWASP API Top 10 pour chaque ⚫🔴.
5. **Veille vulnérabilités** (Phase 4bis) : tableau `CVE / avis | app | composant | version chez nous | version corrigée | applicable ? | action`,
   résultat des scanners (et ceux qui n'ont pas pu tourner), campagnes supply chain vérifiées, liste des sources.
6. **Mise à jour proposée du tableau « Risques à surveiller »** ci-dessous (lignes à ajouter, à retirer car corrigées partout), à montrer à l'humain avant de modifier ce fichier.

## Rubrique de sévérité
- **⚫ NOIR (critique)** : contournement d'auth, prise de contrôle de compte, fuite massive de PII, mouvement de fonds non autorisé. Exploitable seul ou sous mauvaise config plausible.
- **🔴 ROUGE (haute)** : BOLA/BFLA active, brute force/énumération non limitée, escalade de privilège conditionnelle, précédent de sanction CNIL.
- **🟠 ORANGE (moyenne)** : défense en profondeur manquante, risque de régression, divulgation d'info, durcissement de config.

## Risques à surveiller (veille du 2026-12-22)
Point de départ de chaque run, pas une liste close : relire les versions (4bis A), puis chercher ce qui est sorti depuis cette date.
Versions relevées sur `develop` : api `ca0372c`, console `b39591d`, site `5acee68`.
Sources lues : nextjs.org, nodejs.org, base OSV. Les plages Clerk, NestJS et React viennent de bases d'avis tierces (cve.now, GitLab, cvefeed) : à confirmer sur la page GHSA de l'éditeur.

**À corriger : version touchée chez nous**
| Avis | Composant, app et version | Corrigé en | Chemin atteignable ? |
|---|---|---|---|
| CVE-2026-135218 (DoS mémoire par corps envoyé en très petits morceaux, sans compte) | `fastify` 5.12.7, api | 5.12.9 | 🔴 **Oui, sauf si le bord Railway met les corps en tampon** : ni `requestTimeout` ni `connectionTimeout` dans le code |
| GHSA-wpqf-h9rq-rg73 (jeton d'identité OIDC accepté comme jeton de session) | `@clerk/backend` 3.16.1, api ; 3.26.5, site | 3.28.0 | 🔴 **À vérifier** : l'API appelle `verifyToken()`, qui en 3.16.1 ne refuse que les jetons machine (lu dans le paquet). Regarder dans Clerk si une « OAuth application » existe (Clerk fournisseur d'identité) ; sans elle, a priori aucun jeton de ce type n'est émis |
| CVE-2026-133326 (la route s'exécute malgré un 401 si le client coupe) ; CVE-2026-154395 (DoS HTTP/2) ; CVE-2026-147697 et 120216 (`handlerTimeout`) ; CVE-2026-147708 (schémas d'en-têtes) | `fastify` 5.12.7, api | 5.12.10 | 🟠 Peu probable : auth par guards Nest et non par hook Fastify, HTTP/1.1, ni `handlerTimeout` ni schéma d'en-tête |
| GHSA-8887-pcm3-cj28 et GHSA-7v27-pfr2-q832 (DoS de `/_next/image` par TIFF ou PNG) | `next` 16.4.6, console et site | 16.5.2 | 🟠 Site : `remotePatterns` limité à Unsplash et randomuser.me. Devient 🔴 si un domaine de photos déposées (R2) y entre |
| GHSA-88fg-wmqf-r2vf (DoS `HEAD` sur Route Handler en flux), GHSA-v7pf-f7p7-pj9g (XSS par préchargement de `Link` externe), GHSA-v3w4-h9c5-whmh (paramètres dupliqués), GHSA-4f2j-f7g9-g3gf, GHSA-rq6j-fh97-5944, GHSA-ccxq-p9j9-rxm5 | `next` 16.4.6, console et site | 16.5.2 | 🟠 Pas de Route Handler en flux, de Server Action, ni de `distDir` modifié. `Link` : voir F4. Polices Google au build : ccxq |
| CVE-2026-130165 (DoS des Server Functions) | `react` 19.2.4, console ; copie embarquée par Next.js 16.4.6 : à vérifier | 19.2.9 / 19.3.1 | 🟠 Aucune Server Function dans le code. La console a un `react` plus ancien que le site (19.3.1) |
| Release Node du 09/12/2026 : CVE-2026-143941, 143942, 143943, 143948 (hautes) et 12 autres ; release du 10/11 en plus pour les fronts | Node 24.23.0, api ; 24.22.1, console et site | 24.24.0 | 🟠 Surtout TLS et HTTP/2 servis par Node (terminés au bord Railway). À surveiller : 143948 si on lit un PEM envoyé par un utilisateur |
| GHSA-fvjq-6m4v-mw3m (contournement de middleware par chemin) | `@nestjs/platform-fastify` 11.2.8, api | 11.2.9 | 🟠 Aucun `MiddlewareConsumer` dans le code |
| CVE-2026-133250 (même famille, critique 9.1) | `@fastify/middie` 9.3.4, api (transitif) | 9.3.8 | 🟠 Aucun middleware monté sur un chemin |
| CVE-2026-130811 (fichiers cachés listés) ; CVE-2026-120215 (crash CORS) | `@fastify/static` 10.1.10 ; `@fastify/cors` 11.3.0, api | 10.1.12 ; 11.4.0 | 🟠 Pas de listing de dossier ; option `onSend` de CORS non utilisée |
| GHSA-qm7q-q8h9-jg8q et GHSA-hrxw-jjj6-2g2j (`SAFE_FOR_TEMPLATES`) | `dompurify` 3.4.17, console (transitif) | 3.5.0 | 🟠 Option non utilisée par notre code |
| GHSA-f763-mv98-7rv9 (injection SQL) ; GHSA-rfgr-cjwv-66j6 (ReDoS) ; CVE-2026-137197 à 137199 (`cross-spawn`, Windows seulement) | `mysql2` 3.24.4 (via Prisma), api ; `semver` 7.8.5, les 3 ; `cross-spawn` 7.0.6, console (dev) | 3.25.0 ; 7.8.6 ; 7.1.1 | 🟠 Base PostgreSQL, pas de MySQL ; plages de versions non fournies par un utilisateur ; pas de Windows |

**Corrigé chez nous : ne jamais redescendre**
| Avis | Version minimale |
|---|---|
| CVE-2026-126187 / GHSA-673q-mjm6-r5xr (exécution de code sans compte, React Server Components, codes d'attaque publics) | `next` 16.4.1 |
| GHSA-2464-fhr4-w9xw (exécution de code par SVG dans `/_next/image`) ; fuites de cache CVE-2026-119346 à 119351 | `next` 16.4.1 ; 16.4.5 |
| CVE-2026-41248 (contournement de `createRouteMatcher`, critique 9.1) | `@clerk/nextjs` 7.2.1 |
| CVE-2026-114139 (contournement de middleware par `tunnelRoute`, que nos 2 fronts utilisent) ; GHSA-fvxq-xq4h-rqgm (cookies envoyés à Sentry) | `@sentry/nextjs` 11.9.0 |
| CVE-2026-6460 et suivantes (PostgreSQL, 12/11/2026) | image db-backup 17.12 ; Supabase : à lire dans son tableau de bord |

**Constats de configuration des fronts (22/12/2026)**
- 🟠 `/ingest` (console et site) : le `rewrite` transmet les cookies, `__session` compris, à PostHog. Reproduit en local avec Next.js 16.4.6, pas testé en production.
  Piste : passer par un Route Handler qui retire `cookie` et `authorization`.
- 🟠 Page d'accueil du site et `/login` de la console, en production : ni CSP, ni protection contre l'affichage en iframe, ni HSTS dans la réponse.

**Supply chain** : campagnes à chercher dans les **3** lockfiles (prod et dev) : Shai-Hulud et ses reprises (`chalk`, `debug`, 09/2025 ; `keyv`, `@cacheable/*`, 08/2026
et 11/2026), `axios` 1.14.1 et 0.30.4 (03/2026), `@tanstack/*` (11/05/2026), `@antv/*` (05/2026), `tensorlake` (10/2026), vague de début 12/2026 (plus de 416 versions, liste à retrouver).

## Baseline connue de l'API (2026-10-20), et état au rapport du 2026-11-20
**⚫ Cible 1** — fallback JWT non vérifié hors prod (`shouldVerifyClerkJwt`). → **Résolu** ; reste 🟠 : atteignable par mauvaise config (`ENVIRONMENT=test`, ou `development` + clé stub).
**🔴 Cible 3** — `trustProxy: true` + throttler non global. Précédent CNIL 27/01/2021. → **Résolu** ; reste 🟠 : compteurs par réplica.
**🟠 Cible 2** — BOLA : **pas de vuln active** (scope propriétaire correct + gate `chefIdentity` sur `isVerified`) ; risque de régression, pas de guard. Ajouter `ChefGuard`.
**🟠 autres** — pas d'`APP_GUARD` global d'auth ; Swagger exposé ; secrets webhook `allow('')` en prod ; CSP off ; chef suspendu qui peut encore accepter ; 2 routes `admin/` sans `AdminGuard`.
**🟢 sains (ne pas casser)** — guards admin disciplinés, webhooks fail-closed signés, `ValidationPipe` strict, CORS exact, Prisma paramétré (aucun `*Unsafe`), rôles non auto-assignables, secrets hors dépôt, logs PII-filtrés.

## Checklist tests dynamiques (pour l'humain, env de test uniquement)
- [ ] **Cible 1** : envoyer un JWT à signature bidon → doit être **rejeté** (401) sur tout env déployé.
- [ ] **Cible 2 BOLA** : compte B rejoue les UUID de A sur `GET /me/bookings/:id`, `/quotes/:id`, `/me/conversations/:id`, `fiscal-attestations`, `payment-options`, `calendar.ics` → attendu **404**.
- [ ] **Cible 2 BFLA** : compte client appelle `chef/*` → attendu **NOT_A_CHEF** ; chef non vérifié → **CHEF_NOT_VERIFIED**.
- [ ] **Cible 3** : dépasser le seuil register/paiement en faisant tourner `X-Forwarded-For` → la limite doit tenir.
- [ ] **Logique** : tenter de régler un booking avec un `amount` du body inférieur au prix serveur → doit être recalculé/refusé.
- [ ] **Console** : compte client puis chef sur `/`, et appel direct de `/lf-api/admin/clients` avec son jeton → l'API répond **403**, aucune donnée dans le HTML.
- [ ] **Site** : sans session, `/espace-client/*` et `/espace-chef/*` (aussi avec `//`, `%2e`, extension `.csv`, paramètre dupliqué) → connexion demandée, aucune donnée dans le HTML.
- [ ] **Relais** : sur `/ingest`, vérifier ce qui part vers PostHog (faux cookie, cible locale) → ni `__session` ni `authorization`.
- [ ] **En-têtes** : console affichée dans une iframe d'un autre domaine → refusée.

## Références
- CNIL — Guide sécurité données personnelles éd. 2024 (art. 32, **Fiche 25 API**, journalisation 6 mois–1 an) ; sanction credential stuffing 27/01/2021 (150k€+75k€).
- OWASP API Security Top 10 (2023) ; OWASP ASVS.
- ANSSI — Architecture d'un système de journalisation (v2.0, 2022) ; Note Sécurité Web DAT-NT-009 (2013, datée). (Pas de guide ANSSI « API REST » : pour l'API → CNIL Fiche 25 + OWASP.)
- Next.js, sécurité : `https://nextjs.org/blog/december-2026-security-release` ; avis : `https://github.com/vercel/next.js/security/advisories`, `https://github.com/clerk/javascript/security/advisories`, `https://github.com/fastify/fastify/security/advisories`, `https://nodejs.org/en/blog/vulnerability`.
- Plan de référence complet (API) : `docs/security/audit-securite-plan.md`.
