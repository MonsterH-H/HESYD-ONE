# Démonstration publique — architecture isolée (à exécuter avant publication)

Objectif : permettre à un visiteur de tester les VRAIS parcours documentaires
(inscription → dépôt → OCR/classification → recherche → question-réponse avec
sources → livrable) sans jamais toucher les données réelles.

**Statut : architecture documentée, volontairement NON publiée** — mission §13 :
« ne publie pas cette démonstration avant d'avoir vérifié son isolation et sa
sécurité ». Aucune dépense externe ne doit être engagée sans autorisation.

## 1. Principes d'isolation (invariants)

1. **Déploiement séparé** : un projet Vercel DISTINCT (`hesyd-one-demo`) + une
   **branch Neon dédiée** (`demo`) — jamais la base de production.
2. **Données de démonstration identifiées** : organisations
   `DEMO-*`, utilisateur demo@…, documents factices LIBELLÉS comme tels
   (bannière permanente « Démonstration — données fictives »).
3. **Comptes jetables** : inscription par e-mail + vérification obligatoire ;
   purge automatique des organisations de démo et de leurs documents
   (`status PURGE`, purge à J+3 — job Cron dédié `PURGE_DEMO`).
4. **Quotas stricts** : plan `DEMO` (en base) — 20 documents/mois, 50 crédits,
   1 utilisateur, 2 conversations/heure (les fenêtres de débit existantes
   s'appliquent déjà : REGISTER 5/15 min/IP, AGENT_CHAT 40/5 min).
5. **Protection anti-abus** : les fenêtres `RateLimitWindow` persistées sont
   multi-instances par construction (base commune) ; ajouter `captcha` à
   l'inscription si trafic public réel.
6. **Aucun accès administrateur** : `PLATFORM_ADMIN_EMAILS` vide dans l'env
   démo → la console plateforme est inaccessible (`requirePlatformAdmin`
   échoue pour tous) ; les rôles créés sont plafonnés à EMPLOYE.
7. **Intégrations externes désactivées** : env démo SANS
   `WHATSAPP_*`/`POLAR_*`/`RESEND_*`/`AZURE_*`/`GOOGLE_DOC_AI_*` — les
   connecteurs affichent honnêtement NON_CONFIGURE ; l'IA de classification
   utilise le repli sandbox (journalisé `GLM (repli explicite)`), l'OCR
   échoue honnêtement (`docai_non_configure`, fichier A_VERIFIER — documenter
   ce comportement dans la bannière démo).
8. **Stockage** : espace UploadThing de l'application démo (quota surveillé) —
   le même mécanisme d'ACL privée et d'URL signées s'applique.

## 2. Amorçage (scripts à exécuter une fois la décision prise)

- `scripts/seed-plans.ts` étendu d'un plan `DEMO` (quota réduits).
- Un jeu de documents de démonstration (PDF/textes factices marqués « DÉMO »)
  déposé via le pipeline réel — la démonstration montre de vrais statuts et
  preuves, jamais des données injectées en base.
- Compte de démonstration pré-créé (mot de passe public de démo + MFA désactivée
  sur CE compte uniquement) — option « accès simple » sans inscription.

## 3. Vérifications avant publication (checklist de sécurité)

1. Depuis un compte démo : tentative d'accès direct à un `fileId` d'une autre
   organisation → `document_introuvable` (403/404) — testable en double
   inscription.
2. Console plateforme inaccessible sans `PLATFORM_ADMIN_EMAILS` (403).
3. Webhooks (Polar/WhatsApp) refusés sans secrets (503 honnête).
4. Cron démo : purge J+3 exécutée (vérifier `status PURGE` + suppression des
   objets UploadThing associés via la couche objet).
5. Quotas démo appliqués (`limite_*` en erreur métier claire).
6. Vercel Analytics/logs : alerte si consommation UploadThing > seuil.

## 4. Coûts induits (évaluation avant décision — mission §Q)

| Service | Gratuit | Risque de dépassement |
|---|---|---|
| Vercel (Projet démo) | Hobby suffisant en démo faible trafic | trafic public → Pro |
| Neon branch démo | inclu au plan Neon existant | stockage de la branch |
| UploadThing | 100 Mo (plan gratuit) → quota doc démo ~50 Mo | à surveiller |
| IA (repli sandbox) | nul en sandbox | prod Azure non activé en démo |

Aucune dépense engagée sans validation du commanditaire (règle absolue).
