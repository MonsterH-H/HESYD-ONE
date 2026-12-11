import { resendConfigured } from "@/lib/connectors/resend";

/**
 * Politique d'accès — vérification d'adresse e-mail (mission auth 2026-12).
 *
 * Principe : l'accès à l'espace privé exige une adresse e-mail vérifiée
 * LORSQUE le système peut réellement délivrer le lien de vérification.
 * Aucune session n'est créée pour un compte non vérifié tant que la politique
 * s'applique (inscription, connexion, MFA, getAuth — aucune route de
 * contournement).
 *
 * Trois régimes honnêtes :
 *  1. Production avec Resend configuré  → vérification EXIGÉE : e-mail réel,
 *     aucun accès avant le clic sur le lien (usage unique, 24 h).
 *  2. Développement (avec ou sans Resend) → vérification exigée, lien révélé
 *     localement (LOCAL_REVEAL) pour tester le parcours réel de bout en bout.
 *  3. Production SANS canal d'envoi (Resend absent) → la vérification est
 *     inapplicable : aucun lien ne peut être délivré, bloquer l'accès
 *     verrouillerait définitivement tous les comptes. Le compte est donc
 *     vérifié à la création/connexion (mode dégradé documenté — configurer
 *     RESEND_API_KEY pour rétablir la vérification stricte).
 */

export function verificationApplicable(): boolean {
  return resendConfigured() || process.env.NODE_ENV !== "production";
}

/** Réponse standard d'un renvoi de lien sans divulgation d'existence de compte. */
export const RENVOI_GENERIQUE = {
  ok: true,
  message: "Si un compte existe pour cette adresse, un lien a été envoyé. Il expire dans 24 heures.",
} as const;
