# Migrations de base de données — Neon PostgreSQL

Décision D23 (mission Vercel 2026-12) : la base est **PostgreSQL (Neon)** en
dev comme en production. Les migrations sont **versionnées et non
destructives** ; `prisma db push --accept-data-loss` a été supprimé des
scripts (décision D28) et ne doit jamais être utilisé hors branche jetable de
développement.

## 1. État du dépôt

- `prisma/schema.prisma` — provider `postgresql`, `DIRECT_URL` (connexion
  directe réservée aux migrations).
- `prisma/migrations/0_init_postgres/migration.sql` — baseline complète
  (39 modèles, 38 index/contraintes uniques, clés étrangères) générée depuis
  le schéma (dialecte PostgreSQL).
- `prisma/migrations/migration_lock.toml` — `provider = "postgresql"`.
- L'ancienne baseline dialecte SQLite a été supprimée : aucune base de
  production n'a jamais existé sur ce dépôt (dev uniquement) — le
  re-baselining est donc sûr et documenté.

## 2. Premier déploiement (base vierge)

```bash
# depuis un poste avec les variables Neon (DIRECT_URL)
bun install
bunx prisma generate
bunx prisma migrate deploy          # applique 0_init_postgres
DATABASE_URL=$DATABASE_URL bun scripts/seed-plans.ts   # référentiel des plans
```

Vérification : `bunx prisma migrate status` → « up to date ».

## 3. Évolution du schéma (développement)

```bash
bunx prisma migrate dev --name nom_explicite   # crée la migration + l'applique en dev
```

La migration générée est relue et committée (jamais de `--create-only` oublié :
la CI exécute `prisma validate`). En production :

```bash
bunx prisma migrate deploy        # idempotent, applique uniquement les migrations en attente
```

## 4. Règles non négociables

1. **Jamais** de migration destructrice automatique en production : toute
   migration retirant une table/colonne doit passer par une PR distincte avec
   revue, et la suppression des données doit être explicitée dans la PR.
2. **Jamais** de `prisma db push` sur la base de production — pas de script
   le permettant (supprimé de package.json).
3. `migrate deploy` est l'unique voie en production ; `migrate dev` reste
   confiné au développement (branche Neon dédiée de préférence).
4. Le verrou `migration_lock.toml` n'est jamais édité à la main.
5. Chaque PR modifiant `schema.prisma` DOIT livrer la migration
   correspondante — la CI bloque les dérives (`prisma validate`).

## 5. Rollback applicatif et base

- **Déploiement applicatif** : Vercel → Deployments → « Promote to Production »
  du déploiement précédent. Si le schéma n'a pas changé, rien d'autre à faire.
- **Migration appliquée à tort** : Neon → PITR (restore à un point antérieur),
  ou `pg_restore` de la sauvegarde froide la plus récente. Le downgrade
  manuel de migrations n'est pas pratiqué (les migrations sont des points
  immuables) — on restaure l'état, puis on relance `migrate deploy` après
  correction de la migration fautive dans une nouvelle PR.
- Procédure de test : appliquer les migrations sur une **branch Neon** de
  préproduction avant toute promotion.

## 6. Pooled vs direct

- `DATABASE_URL` (chaîne `-pooler`) : trafic applicatif serverless — Vercel
  gère le cycle de vie des fonctions, Neon le pooling.
- `DIRECT_URL` : `prisma migrate` (dev/deploy) uniquement.
- Le schéma des deux chaînes doit pointer la même base (prod) — la CI utilise
  des chaînes factices (aucune connexion au build).
