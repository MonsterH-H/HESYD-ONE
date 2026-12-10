# HESYD ONE — Documentation technique et produits

| Document | Contenu |
|---|---|
| [DEPLOIEMENT-VERCEL.md](DEPLOIEMENT-VERCEL.md) | Installation locale, configuration Neon, UploadThing, Vercel (3 environnements), variables, rollback, diagnostic |
| [MIGRATIONS.md](MIGRATIONS.md) | Stratégie de migrations versionnées PostgreSQL (baseline, premier déploiement, évolution, rollback) |
| [DEMO.md](DEMO.md) | Architecture de la démonstration publique isolée (à exécuter avant publication) |
| [AUDIT.md](AUDIT.md) | Journal des audits successifs — §18 : audit + corrections de la mission Vercel (2026-12) |
| [MODULES.md](MODULES.md) | Matrice des modules et de leur état réel |
| [SPECIFICATIONS.md](SPECIFICATIONS.md) | Spécifications du produit |
| [FICHE-PORTFOLIO.md](FICHE-PORTFOLIO.md) | Fiche projet (portfolio) |

## Architecture de référence (implémentée)

```
Utilisateur
  → Next.js 16 (App Router) sur Vercel — SPA + 63+ Route Handlers signés
  → Auth maison : scrypt, sessions en base, cookie httpOnly, MFA TOTP, OAuth Google (PKCE)
  → Neon PostgreSQL + Prisma 6 (provider postgresql, DIRECT_URL migrations)
  → UploadThing : stockage documentaire central (ACL privée, URL signées 15 min)
       · réceptions brutes, archives, livrables, attestations (couche objet unifiée)
       · miroir Google Drive facultatif par organisation (OAuth + confirmation API)
  → Pipeline documentaire : validation → sha256 → déduplication → parse →
       OCR Google Document AI (unique moteur) → classification (Azure AI Foundry /
       repli GLM explicite) → archivage prouvé → indexation → extraction financière
  → Traitements asynchrones : dépôt (after), reprise par Cron Vercel (/api/cron/tick,
       Bearer CRON_SECRET) — jobs ProcessingJob idempotents, verrous atomiques
  → Polar (abonnements, webhooks Standard Webhooks signés) · Resend (e-mails)
  → WhatsApp Cloud API (webhook HMAC X-Hub-Signature-256, média réel, appairage)
  → CI GitHub Actions : lint, tsc strict, Vitest, prisma validate, build
```

La documentation décrit UNIQUEMENT des mécanismes réellement implémentés — les
états « en attente de configuration » (services sans identifiants) sont signalés
explicitement, jamais présentés comme connectés.
