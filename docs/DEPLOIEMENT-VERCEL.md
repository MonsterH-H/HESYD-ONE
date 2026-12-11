# Déploiement HESYD ONE — Vercel · Neon · UploadThing

Ce document décrit la procédure réelle de déploiement, conforme au code du dépôt
(mission Vercel, décembre 2026). Il remplace définitivement l'ancienne
documentation VPS/Docker (supprimée). Aucune étape décrite ici n'est simulée ;
les prérequis externes sont signalés explicitement.

---

## 1. Stack et responsabilités

| Composant | Rôle | État |
|---|---|---|
| Vercel | Hébergement Next.js 16 (App Router), Preview, Production, Cron Jobs | Prêt — `vercel.json` committé |
| Neon PostgreSQL | Base de données (dev + prod), pooling applicatif | Prêt — schéma `postgresql`, migrations versionnées |
| Prisma 6 | ORM, migrations (`DIRECT_URL`), client généré au build | Prêt |
| UploadThing | Stockage documentaire central (ACL privée, URL signées) | Intégré — actif dès `UPLOADTHING_TOKEN` |
| Google Drive | Miroir de conservation facultatif, par organisation (OAuth) | Intégré — dormant sans `GOOGLE_*` |
| Google Document AI | OCR (unique moteur) | Intégré — dormant sans config |
| Azure AI Foundry | Fournisseur IA de production (repli GLM sandbox explicite) | Intégré — dormant sans config |
| Polar | Paiement/abonnements (webhooks Standard Webhooks signés) | Intégré — dormant sans config |
| Resend | E-mails transactionnels | Intégré — dormant sans config |
| WhatsApp Cloud API | Collecte (webhook HMAC) | Intégré — dormant sans config |
| Inngest | — | **Non retenu** (décision D27) : worker interne + Vercel Cron couvrent la reprise |

## 2. Trois environnements

1. **Local** — base Postgres locale ou branch Neon dev, stockage fs local
   (`storage/`, repli dev assumé), pipeline complet.
2. **Preview / préproduction** — chaque PR ouvre un déploiement Vercel Preview ;
   utiliser une **branch** Neon dédiée (isolation des données).
3. **Production** — Vercel Production + Neon main branch + UploadThing (ACL privée).

Ne jamais réutiliser les variables de développement en production (le
fournisseur IA journalise le fournisseur réellement utilisé ; l'origine des
liens e-mail est vérifiée — `app_url_requise_en_production` en production sans
`APP_URL`).

## 3. Base de données Neon

1. Créer le projet Neon (région recommandée : eu-central / Francfort — proche des
   utilisateurs Maroc/Afrique, cf. décision D24-région).
2. Récupérer DEUX chaînes (Project → Connection Details) :
   - **Pooled** (`-pooler` dans l'hôte) → `DATABASE_URL` (trafic applicatif
     serverless — obligations de connexions maîtrisées) ;
   - **Direct** → `DIRECT_URL` (migrations `prisma migrate`).
3. SSL requis (`sslmode=require`, déjà inclus dans les chaînes Neon).
4. Migrations : voir [MIGRATIONS.md](MIGRATIONS.md). AUCUNE commande
   `prisma db push --accept-data-loss` n'existe dans ce dépôt (supprimée —
   décision D28) ; la mise à jour de production passe par
   `prisma migrate deploy` (versionnée, non destructive).
5. Sauvegarde/restauration : Point-in-Time Restore Neon (Console → Settings →
   History) + `pg_dump` sur `DIRECT_URL` en renfort froid — procédure §10.

## 4. Stockage documentaire UploadThing

1. Créer l'application sur uploadthing.com (plan Free : 100 Mo puis quota —
   évaluer la consommation documentaire).
2. **Settings → Regions & ACL → activer l'ACL** — indispensable : la couche
   `src/lib/storage/uploadthing.ts` pose `acl: "private"` à chaque dépôt et
   délivre des URL signées à durée limitée via `generateSignedURL` (15 min pour
   les téléchargements).
3. Récupérer l'API token → `UPLOADTHING_TOKEN` (Vercel env + local `.env`).
4. Vérification réelle : la page Admin → Intégrations affiche
   `UploadThing — stockage documentaire` ; l'API `/api/integrations` renvoie
   `storageSetup.backend = "UPLOADTHING"`.
5. Région de stockage : Francfort recommandé (latence Maroc/Afrique) —
   dashboard UploadThing, non committé (choix de compte).

Règles d'accès implémentées (mission §5) :
- une URL de stockage n'est JAMAIS une autorisation : le téléchargement passe
  par `/api/files/[id]/download` (session + organisation vérifiées serveur
  AVANT toute redirection vers l'URL signée, journal d'audit à chaque remise) ;
- métadonnées métier (rattachement, catégorie, sha256, preuves, historique)
  conservées dans Neon — le stockage ne porte que les octets ;
- cohérence intermédiaire : réception persistée AVANT traitement, statuts
  réels à chaque étape (`RECUE → EN_TRAITEMENT → TRAITEE / ERREUR_REPRENABLE`),
  reprise Cron depuis la matière première conservée.

## 5. Déploiement Vercel — procédure pas à pas

1. **Importer le dépôt** sur vercel.com (Framework : Next.js — détecté). Root
   Directory : racine du dépôt. `vercel.json` apporte la région `fra1` et le
   Cron `/api/cron/tick` **quotidien à 03:00 UTC**, seule cadence acceptée par
   le plan Hobby. Sur le plan Pro, passer l'expression à `*/10 * * * *` pour la
   reprise toutes les 10 minutes (voir §6).
2. **Variables d'environnement Production** (voir §8) : au minimum
   `DATABASE_URL`, `DIRECT_URL`, `APP_URL`, `PUBLIC_BASE_URL`,
   `UPLOADTHING_TOKEN`, `CRON_SECRET`. `APP_URL`/`PUBLIC_BASE_URL` = domaine
   prod réel en `https://` — ne pas recopier le `.env` local tel quel :
   `http://localhost:3000` y casserait tous les liens e-mail (vérification,
   réinitialisation) et les callbacks OAuth ; le code rejette cette valeur
   en production avec `app_url_localhost_interdite_en_production`.
3. **Cron Jobs** : Vercel → Projet → Settings → Cron Jobs. Le secret du cron
   doit être POSÉ PAR VOUS dans l'env `CRON_SECRET` — Vercel signe chaque
   appel avec `Authorization: Bearer ${CRON_SECRET}`, la route compare en temps
   constant et refuse (403) sinon.
4. **Build** : Vercel exécute le script package.json `vercel-build`
   (`prisma generate && next build`). Le script `build` ne copie le standalone
   qu'en local/CI. `postinstall` régénère aussi le client Prisma après une
   installation fraîche, pour que `bun run dev` fonctionne dès le clone.
5. **Migration initiale** : depuis un poste disposant de `DIRECT_URL` :
   `bunx prisma migrate deploy` (crée le schéma complet — 39 modèles).
   Puis amorcer les plans : `DATABASE_URL=... bun scripts/seed-plans.ts`.
6. **Vérifications post-déploiement** (checklist exécutable) :
   - `GET /api/health` → 200 (manifeste + versions) ;
   - `GET /api/plans` → 3 plans réels (seed appliqué) ;
   - (préalable local) `bun run test:e2e` vert — 16 scénarios métier réels
     contre le build de production, dont le dépôt PDF complet
     (voir `e2e/README.md` — ce scénario a révélé le défaut du worker
     pdfjs corrigé dans `next.config.ts`) ;
   - création de compte + connexion + MFA TOTP fonctionnels ;
   - dépôt d'un document réel → statut ARCHIVE avec preuve ;
   - `/api/files/[id]/download` → redirection vers URL signée (15 min) ;
   - `/api/cron/tick` sans en-tête → 403 ; avec Bearer → `{ ok: true, ... }` ;
   - Admin → Intégrations : UploadThing CONNECTÉ.

## 6. Comportement asynchrone (Vercel)

- **Dépôt web** : la route `/api/files/upload` valide, répond immédiatement
  (réception acceptée), puis exécute le pipeline dans `after()` (Next 16) —
  `maxDuration = 300` (plan Pro ; plan Hobby : 60 s — documents très lourds à
  traiter en plusieurs passes).
- **Reprise** : Vercel Cron appelle `/api/cron/tick` toutes les 10 minutes
  (Pro). Le tick reprend les jobs `RETRY_PROGRAMME` (claim atomique `updateMany`
  + verrou), le cycle de vie des essais et les automatisations dues
  (idempotence par `slotKey` unique).
- **WhatsApp webhook** : signature HMAC vérifiée AVANT tout traitement ;
  chaque message du lot est persisté individuellement (idempotence
  `providerEventKey`) — un échec n'entraîne jamais la perte du lot.
- En l'absence de `CRON_SECRET`, le scheduler in-process (60 s) reste actif
  dans les instances chaudes — c'est un garde-fou, pas le mécanisme canonique.

## 7. Rollback

1. **Application** : Vercel → Deployments → déploiement précédent →
   « Promote to Production » (instantané, aucune migration nécessaire si le
   schéma est inchangé).
2. **Base** : Neon → Branch → « Restore to a previous point in time » (PITR ;
   avec la base d'un état antérieur) ; ou `pg_dump` de sauvegarde froid :
   ```
   pg_dump "$DIRECT_URL" --format=custom --file=backup-$(date +%F).dump
   pg_restore --clean --if-exists "$DIRECT_URL" --file? (usage : pg_restore -d "$DIRECT_URL" backup.dump)
   ```
3. **Procédure complète** : MIGRATIONS.md §Rollback (down via baseline
   contrôlée, restauration PITR, invariants).

## 8. Inventaire des variables d'environnement

Voir `.env.example` (source de vérité, groupée par service). Matrice de
nécessité (P = production, D = dev, V = preview) :

| Variable | P | D/V | Fournisseur | Statut dans le code |
|---|:--:|:--:|---|---|
| `DATABASE_URL` (poolée) | ✔ | ✔ | Neon | requise — schéma Prisma |
| `DIRECT_URL` (directe) | ✔ | ✔ | Neon | requise — migrations |
| `APP_URL` / `PUBLIC_BASE_URL` | ✔ | ✔ | vous | requise en prod (liens e-mail/OAuth) — domaine réel `https://…`, jamais `localhost` (rejeté en prod) |
| `UPLOADTHING_TOKEN` | ✔ | ○ | UploadThing | stockage central (D24) + dépôt direct > 4,5 Mo (D41) |
| `CRON_SECRET` | ✔ | ○ | vous | Cron Vercel (D26) |
| `HESYD_STORAGE=local` | ✖ | ○ | — | repli fs dev explicite |
| `GOOGLE_CLIENT_ID/SECRET` | ○ | ○ | Google | OAuth Google + Drive |
| `GOOGLE_REDIRECT_URI` | ○ | ○ | Google | callback Drive (optionnel : dérivé de `APP_URL`) |
| `DRIVE_ENCRYPTION_KEY` (64 hex) | ○ | ○ | vous | chiffrement jetons + TOTP |
| `GOOGLE_DOC_AI_*` | ○ | ○ | Google | OCR unique moteur |
| `AZURE_ENDPOINT`/`AZURE_MODEL`/`AZURE_AI_API_KEY` (v1) ou `AZURE_AI_FOUNDRY_*` | ○ | ○ | Azure | IA production (repli GLM interdit en prod — sandbox uniquement) |
| `WHATSAPP_*` (4) | ○ | ○ | Meta | collecte |
| `POLAR_*` (5) | ○ | ○ | Polar | abonnements |
| `RESEND_API_KEY` / `RESEND_FROM` | ○ | ○ | Resend | e-mails |
| `PLATFORM_ADMIN_EMAILS` | ○ | ○ | vous | console opérateur |
| `N8N_*` | ✖ | ○ | n8n | reprise optionnelle (Cron canonique) |
| `SENTRY_DSN` | ○ | ○ | Sentry | à provisionner (monitoring) |
| `HESYD_AGENT_DEBUG` | ✖ | ○ | — | debug agent |

○ = fonctionnel dormant si absent (état NON_CONFIGURE affiché honnêtement,
jamais de succès simulé). Aucun secret ne figure dans le dépôt.

## 9. Diagnostic (production)

1. `GET /api/health` : manifeste + variables configurées (aucune valeur de
   secret renvoyée).
2. Vercel → Logs : erreurs infrastructure masquées au client mais loggées
   serveur (`[api] erreur d'infrastructure…`, `[upload] traitement en
   arrière-plan échoué…`, `[scheduler]…`).
3. In-app : Admin → Intégrations (état réel par connecteur) ; registre
   fichiers → journal de traitement (`ProcessingLog`) ; Console plateforme →
   overview cross-organisations.
4. Cron : Vercel → Cron Jobs → historique des appels (403 = secret absent ou
   divergent).
5. Neon Console → SQL Editor : `SELECT status, count(*) FROM "ProcessingJob"
   GROUP BY 1;` — les `RETRY_PROGRAMME`/`BLOQUE` doivent être repris au tick
   suivant.

## 10. Sauvegarde et restauration

- **Neon PITR** (mécanisme principal) : restore à un point antérieur —
  configurer la fenêtre selon le plan de service.
- **Froid renfort** : `pg_dump` (ci-dessus §7.2) quotidien via cron machine
  opérateur ou GitHub Action planifiée (aucun secret de prod dans les workflows
  non approuvés — utiliser les environments GitHub protégés).
- **Documents** : UploadThing conserve les octets (quota dashboard) ; les
  métadonnées+preuves vivent dans Neon — une restauration de la base retrouve
  les références (`utfs://<fileKey>`) et l'accès signé est délivré après
  vérification des droits serveur.
- Exercice de restauration à exécuter avant l'ouverture réelle (A8 — A_CONFIRMER.md).

---

Historique : ce document remplace `docs/DEPLOIEMENT.md` (piste VPS/Docker,
supprimée — décision D23 : la cible d'hébergement est Vercel + Neon).
