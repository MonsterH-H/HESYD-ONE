import { z } from "zod";
import { db } from "@/lib/db";
import { hashPassword, createSession, sha256Hex } from "@/lib/auth";
import { handle, readJson } from "@/lib/api";
import { createTrialOrganization } from "@/lib/provisioning";
import { issueAuthToken } from "@/lib/auth-tokens";
import { clientIp, consumeRateLimitWindow } from "@/lib/rate-limit";
import { appOriginFromRequest } from "@/lib/oauth-google";
import { resendConfigured, sendEmail } from "@/lib/connectors/resend";
import { verificationApplicable } from "@/lib/auth-policy";
import { emailVerification as contenuVerification, type Locale } from "@/lib/emails";
import { logAudit } from "@/lib/audit";

const schema = z.object({
  name: z.string().min(2).max(80),
  email: z.string().email(),
  password: z.string().min(8).max(72),
  organizationName: z.string().min(2).max(80),
  locale: z.enum(["fr", "en"]).optional(),
});

const REGISTER_LIMIT = 5;
const REGISTER_WINDOW_MS = 15 * 60 * 1000;

type EmailVerificationDelivery = {
  required: boolean;
  delivery: "email" | "local_reveal" | "verification_email_non_envoyee";
  verifyPath?: string;
  raison?: string;
};

/**
 * Inscription réelle (mission auth 2026-12) : organisation d'essai 14 jours
 * sans paiement, référentiel de départ (client Général + dépôt direct).
 *
 * Politique d'accès (src/lib/auth-policy.ts) : quand la vérification
 * d'adresse e-mail est applicable (Resend configuré, ou développement), le
 * compte est créé SANS session — l'accès à l'espace privé exige le clic sur
 * le lien de vérification (token réel à usage unique, 24 h) puis la
 * connexion. En production sans canal d'envoi, le compte est vérifié à la
 * création (mode dégradé documenté) et la session est posée : jamais de
 * « compte fantôme » bloqué sans possibilité de vérification.
 */
export async function POST(req: Request) {
  return handle(async () => {
    const body = schema.safeParse(await readJson<unknown>(req));
    if (!body.success) throw new Error("donnees_incompletes");

    // Anti-abus persisté : 5 inscriptions / 15 min par IP (audit P1)
    const rl = await consumeRateLimitWindow(`REGISTER:${sha256Hex(clientIp(req))}`, REGISTER_LIMIT, REGISTER_WINDOW_MS);
    if (!rl.allowed) {
      return Response.json({ error: "trop_de_tentatives", retryAfterSeconds: rl.retryAfterSeconds }, { status: 429 });
    }

    const email = body.data.email.toLowerCase().trim();
    const existing = await db.user.findUnique({ where: { email } });
    if (existing) throw new Error("email_deja_utilise");

    // L'origine des liens e-mail est résolue AVANT toute création de compte —
    // en production avec Resend configuré mais sans APP_URL, la requête
    // échoue proprement : plus jamais de « compte fantôme » créé derrière
    // une réponse d'erreur. Sans Resend, aucune origine n'est nécessaire.
    const origin = resendConfigured() ? appOriginFromRequest(req) : null;

    const applicable = verificationApplicable();
    const locale: Locale = body.data.locale === "en" ? "en" : "fr";

    const user = await db.user.create({
      data: {
        email,
        name: body.data.name.trim(),
        passwordHash: hashPassword(body.data.password),
        locale,
        // Mode dégradé (production sans canal d'envoi) : compte vérifié à la
        // création — aucun lien ne pourrait être délivré, bloquer serait
        // un verrouillage définitif sans recours.
        ...(applicable ? {} : { emailVerifiedAt: new Date() }),
      },
    });

    const { organization, trialEndsAt } = await createTrialOrganization(user.id, body.data.organizationName);

    let emailVerification: EmailVerificationDelivery;

    if (!applicable) {
      // Production sans Resend : vérification inapplicable, accès direct honnête.
      emailVerification = { required: false, delivery: "email" };
      await createSession(user.id);
    } else {
      // Vérification exigée : token réel à usage unique (24 h), aucune session.
      const verifyToken = await issueAuthToken(user.id, "VERIFICATION_EMAIL");

      if (resendConfigured()) {
        // Envoi réel via Resend : le lien n'est jamais révélé dans la réponse.
        const link = `${origin}/verification-email?token=${verifyToken}`;
        const contenu = contenuVerification(locale, email, link);
        const sent = await sendEmail({ to: email, ...contenu });
        if (sent.sent) {
          emailVerification = { required: true, delivery: "email" };
        } else if (process.env.NODE_ENV === "production") {
          // Le compte existe mais aucun lien n'a pu partir : le renvoi depuis
          // l'écran de connexion restera la voie de reprise honnête.
          emailVerification = { required: true, delivery: "verification_email_non_envoyee", raison: sent.code };
        } else {
          emailVerification = {
            required: true,
            delivery: "local_reveal",
            verifyPath: `/verification-email?token=${verifyToken}`,
          };
        }
      } else if (process.env.NODE_ENV === "production") {
        // Atteint uniquement en mode hybride non-applicable — défensif honnête.
        emailVerification = { required: true, delivery: "verification_email_non_envoyee", raison: "email_non_configure" };
      } else {
        // Développement sans Resend : reveal local, clairement libellé.
        emailVerification = {
          required: true,
          delivery: "local_reveal",
          verifyPath: `/verification-email?token=${verifyToken}`,
        };
      }
    }

    await logAudit({
      userId: user.id,
      action: "INSCRIPTION",
      entityType: "User",
      entityId: user.id,
      after: { verification: emailVerification.delivery, locale },
    });

    return {
      ok: true,
      organization: { slug: organization.slug, name: organization.name },
      trialEndsAt,
      emailVerification,
    };
  });
}
