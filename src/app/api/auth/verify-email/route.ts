import { z } from "zod";
import { db } from "@/lib/db";
import { requireAuth, sha256Hex } from "@/lib/auth";
import { handle, readJson } from "@/lib/api";
import { consumeAuthToken, issueAuthToken, revokeAuthTokens } from "@/lib/auth-tokens";
import { consumeRateLimitWindow, clientIp } from "@/lib/rate-limit";
import { appOriginFromRequest } from "@/lib/oauth-google";
import { resendConfigured, sendEmail } from "@/lib/connectors/resend";
import { verificationApplicable, RENVOI_GENERIQUE } from "@/lib/auth-policy";
import { emailVerification, type Locale } from "@/lib/emails";
import { logAudit } from "@/lib/audit";

const schema = z.object({
  token: z.string().min(1).optional(),
  resend: z.boolean().optional(),
  email: z.string().email().optional(),
});

const VERIFY_LIMIT = 10;
const VERIFY_WINDOW_MS = 60 * 60 * 1000;

const VERIFY_TOKEN_LIMIT = 10; // consommations de token / fenêtre par IP
const VERIFY_TOKEN_WINDOW_MS = 15 * 60 * 1000;

const RESEND_IP_LIMIT = 5; // renvois sans session / 15 min par IP (anti-énumération en masse)
const RESEND_IP_WINDOW_MS = 15 * 60 * 1000;

/** Renvoi réel du lien de vérification pour un utilisateur donné (localisé).
 *  Origine résolue AVANT émission du jeton (amont f6d87e7 : une production mal
 *  configurée échoue sans jeton orphelin). Un seul lien actif : les jetons
 *  précédents non consommés sont révoqués avant l'émission du jeton frais. */
async function renvoyerLien(user: { id: string; email: string; locale: string }, req: Request) {
  const locale: Locale = user.locale === "en" ? "en" : "fr";
  const origin = resendConfigured() ? appOriginFromRequest(req) : null;
  await revokeAuthTokens(user.id, "VERIFICATION_EMAIL");
  const token = await issueAuthToken(user.id, "VERIFICATION_EMAIL");

  if (resendConfigured()) {
    const link = `${origin}/verification-email?token=${token}`;
    const contenu = emailVerification(locale, user.email, link);
    const sent = await sendEmail({ to: user.email, ...contenu });
    if (sent.sent) return { sent: true as const, token };
    return { sent: false as const, code: sent.code, token };
  }
  return { sent: false as const, code: "email_non_configure", token };
}

/**
 * Vérification d'adresse e-mail réelle (token usage unique, 24 h) et renvoi
 * du lien. Mission auth (2026-12) :
 *  - { token }        : consommation + emailVerifiedAt posé ;
 *  - { resend: true } : avec une session (compte vérifié → alreadyVerified) ;
 *  - { resend: true, email } : SANS session — voie de reprise depuis l'écran
 *    de connexion pour un compte non vérifié (réponse générique en
 *    production : aucune divulgation d'existence de compte).
 * Développement sans Resend : lien révélé localement (LOCAL_REVEAL).
 */
export async function POST(req: Request) {
  return handle(async () => {
    const body = schema.safeParse(await readJson<unknown>(req));
    if (!body.success) throw new Error("donnees_incompletes");

    // ——— Renvoi du lien ———
    if (body.data.resend) {
      // 1) Via une session existante (déjà vérifié → réponse honnête)
      if (!body.data.email) {
        const auth = await requireAuth();
        const user = await db.user.findUnique({ where: { id: auth.user.id } });
        if (!user) throw new Error("utilisateur_introuvable");
        if (user.emailVerifiedAt) return { ok: true, alreadyVerified: true };

        // Anti-abus persisté : 10 renvois / heure par email (audit P1)
        const rl = await consumeRateLimitWindow(
          `VERIFY:${sha256Hex(user.email.toLowerCase().trim())}`,
          VERIFY_LIMIT,
          VERIFY_WINDOW_MS
        );
        if (!rl.allowed) {
          return Response.json({ error: "trop_de_tentatives", retryAfterSeconds: rl.retryAfterSeconds }, { status: 429 });
        }

        const resultat = await renvoyerLien(user, req);
        if (resultat.sent) return { ok: true, delivery: "email" };
        if (process.env.NODE_ENV === "production") throw new Error("envoi_email_echoue");
        return {
          ok: true,
          delivery: "local_reveal",
          deliveryNote:
            "Aucun service e-mail n'est configuré sur ce déploiement (connecteur Resend absent) : le lien est affiché ici uniquement en développement — il ne le sera plus dès que RESEND_API_KEY sera configurée.",
          verifyPath: `/verification-email?token=${resultat.token}`,
        };
      }

      // 2) Sans session (compte non vérifié, écran de connexion) — l'e-mail
      // du corps remplace toute session : c'est la voie de reprise honnête.
      const email = body.data.email.toLowerCase().trim();
      // Anti-énumération en masse : 5 appels / 15 min par IP, indépendamment
      // des adresses essayées.
      const rlIp = await consumeRateLimitWindow(
        `VERIFY_RESEND_IP:${sha256Hex(clientIp(req))}`,
        RESEND_IP_LIMIT,
        RESEND_IP_WINDOW_MS
      );
      if (!rlIp.allowed) {
        return Response.json({ error: "trop_de_tentatives", retryAfterSeconds: rlIp.retryAfterSeconds }, { status: 429 });
      }
      const rl = await consumeRateLimitWindow(`VERIFY:${sha256Hex(email)}`, VERIFY_LIMIT, VERIFY_WINDOW_MS);
      if (!rl.allowed) {
        return Response.json({ error: "trop_de_tentatives", retryAfterSeconds: rl.retryAfterSeconds }, { status: 429 });
      }

      const user = await db.user.findUnique({ where: { email } });
      // Réponse générique en production : aucune divulgation d'existence.
      if (!user || user.emailVerifiedAt || !verificationApplicable()) {
        return process.env.NODE_ENV === "production"
          ? RENVOI_GENERIQUE
          : { ...RENVOI_GENERIQUE, note: "dev: compte introuvable, déjà vérifié ou vérification inapplicable." };
      }

      const resultat = await renvoyerLien(user, req);
      if (resultat.sent) return RENVOI_GENERIQUE;
      if (process.env.NODE_ENV === "production") throw new Error("envoi_email_echoue");
      return {
        ...RENVOI_GENERIQUE,
        delivery: "local_reveal",
        deliveryNote:
          "Aucun service e-mail n'est configuré sur ce déploiement (connecteur Resend absent) : le lien est affiché ici uniquement en développement — il ne le sera plus dès que RESEND_API_KEY sera configurée.",
        verifyPath: `/verification-email?token=${resultat.token}`,
      };
    }

    // ——— Consommation du lien à jeton ———
    if (!body.data.token) throw new Error("token_requis");
    // MINEURE-6 (audit) : fenêtre de débit sur la CONSOMMATION du token, avant
    // toute lecture en base — même motif persisté par IP que register /
    // reset-password : la force brute de tokens devient impraticable.
    const rlToken = await consumeRateLimitWindow(
      `VERIFY_TOKEN:${sha256Hex(clientIp(req))}`,
      VERIFY_TOKEN_LIMIT,
      VERIFY_TOKEN_WINDOW_MS
    );
    if (!rlToken.allowed) {
      return Response.json({ error: "trop_de_tentatives", retryAfterSeconds: rlToken.retryAfterSeconds }, { status: 429 });
    }
    const userId = await consumeAuthToken(body.data.token, "VERIFICATION_EMAIL");
    if (!userId) throw new Error("lien_invalide_ou_expire");
    const user = await db.user.findUnique({ where: { id: userId } });
    if (!user) throw new Error("utilisateur_introuvable");
    if (!user.emailVerifiedAt) {
      await db.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
      await logAudit({ userId, action: "EMAIL_VERIFIE", entityType: "User", entityId: userId });
    }
    return { ok: true, verified: true, email: user.email };
  });
}
