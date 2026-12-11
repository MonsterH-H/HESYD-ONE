# Tests E2E — scénarios métier minimaux (Playwright)

16 parcours métier **réels** exécutés contre le **build de production** (serveur
standalone `.next/standalone/server.js`), une base PostgreSQL dédiée et un
Chromium headless. Aucune donnée n'est simulée : chaque scénario exécute les
vraies routes, les vrais formulaires, le vrai pipeline documentaire.

## Exécution locale

```bash
bun install
bun run test:e2e        # build de production + suite complète
bun run test:e2e:ui     # explorateur interactif (débogage)
```

Le harnais (`e2e/global-setup.ts`) prépare tout seul :

1. **PostgreSQL de test** — cluster embarqué neuf sous `.e2e/pg` (binaire
   `@embedded-postgres/linux-x64`, devDependency). Si le système manque d'ICU 60
   (fréquent), une copie locale est extraite une fois sous `.e2e/icu60` — aucun
   accès root requis. Alternative : fournir `E2E_DATABASE_URL` (base déjà
   créée — c'est ce que fait le job CI avec un service `postgres:16`).
2. `prisma migrate deploy` (baseline `0_init_postgres`) — aucune commande
   destructive : le cluster de test est jetable et recréé à chaque exécution.
3. Seed du catalogue d'offres (`e2e/seed-plans.mjs`).
4. Démarrage du serveur de production avec les variables honnêtes de test
   (`APP_URL`, `CRON_SECRET`, `HESYD_STORAGE=local` — repli dev documenté D24 ;
   aucun identifiant d'intégration : tous les connecteurs restent
   `NON_CONFIGURE`, états honnêtes).
5. Attente de `/api/health` (`operational`).

Les fenêtres anti-abus persistées (`RateLimitWindow`, `LoginAttempt`) sont
réinitialisées entre scénarios (`e2e/helpers.ts`) : la suite teste le
**comportement métier**, pas les limites elles-mêmes (vérifiées unitairement).

## Les 16 scénarios

| # | Scénario | Fichier |
|---|----------|---------|
| 01 | Landing publique lisible, aucune erreur console | `01-auth.spec.ts` |
| 02 | Inscription réelle → organisation d'essai, 500 crédits, client « Général » | `01-auth.spec.ts` |
| 03 | Email déjà utilisé → refus honnête, aucune session | `01-auth.spec.ts` |
| 04 | Déconnexion puis connexion → session restaurée | `01-auth.spec.ts` |
| 05 | Mauvais mot de passe → réponse générique, aucune session | `01-auth.spec.ts` |
| 06 | Verrouillage progressif après 5 échecs (429 persisté) | `01-auth.spec.ts` |
| 07 | Création d'un client réel depuis l'interface | `02-documents.spec.ts` |
| 08 | Dépôt web réel → pipeline complet (réception → parse → classification IA → archivage confirmé → indexation) | `02-documents.spec.ts` |
| 09 | Fichier déguisé (PNG en .pdf) → réception en erreur, jamais archivé | `02-documents.spec.ts` |
| 10 | Registre : recherche, filtre fermé, statut inconnu → 400 | `02-documents.spec.ts` |
| 11 | Téléchargement : 401 sans session, octets réels avec session | `02-documents.spec.ts` |
| 12 | Isolation inter-organisations (registre, fiche, téléchargement) | `03-securite.spec.ts` |
| 13 | Routes protégées : 401 `auth_required` sans session | `03-securite.spec.ts` |
| 14 | Cron signé : 403 sans Bearer, 200 avec secret temps constant | `03-securite.spec.ts` |
| 15 | Intégrations : états réels `NON_CONFIGURE`, aucun succès simulé | `04-integrations.spec.ts` |
| 16 | Accessibilité : tabs clavier WAI-ARIA + mobile 375px sans débordement | `05-accessibilite.spec.ts` |

## Comportement IA dans la suite

Sans configuration Azure (`AZURE_ENDPOINT`/`AZURE_MODEL`/`AZURE_AI_API_KEY` ou `AZURE_AI_FOUNDRY_*`) en CI, environnement vierge, la classification IA
échoue **honnêtement** : le document est quand même archivé (catégorie
`NON_CLASSES`) — la suite asserte les états réels et les preuves
(`archivedPath`, `sha256`, journal `ARCHIVE:CONFIRME`), jamais un succès
spécifique de l'IA. Avec un fournisseur configuré, le même scénario valide la
classification réelle. Un document archivé mais dont la confiance de
classification est < 0,6 est signalé `A_VERIFIER` (comportement produit).

## Ce que la suite a déjà attrapé (valeur réelle)

Le scénario 08 a révélé un défaut invisible au build : le traçage de fichiers
de sortie n'embarquait pas `pdf.worker.mjs` (chargé dynamiquement par
pdfjs-dist), donc **tout dépôt de PDF échouait en production** (fichier
`A_VERIFIER`, réception en erreur). Corrigé par `outputFileTracingIncludes`
dans `next.config.ts`. C'est l'illustration de la règle de mission : un build
réussi n'est pas une fonctionnalité vérifiée.
