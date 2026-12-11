import { systemEmailHtml } from "@/lib/connectors/resend";

/**
 * E-mails transactionnels localisés (mission auth 2026-12, §4.6) —
 * vérification d'adresse et réinitialisation de mot de passe, dans la langue
 * du compte (fr/en). Contenu sobre, gabarit système partagé, lien unique
 * jamais journalisé.
 */

export type Locale = "fr" | "en";

type ModeleEmail = { subject: string; title: string; bodyHtml: string; ctaLabel: string };

function verification(locale: Locale, email: string): ModeleEmail {
  if (locale === "en") {
    return {
      subject: "Verify your e-mail address — HESYD ONE",
      title: "E-mail verification",
      bodyHtml: `<p>Welcome to your HESYD ONE workspace. Confirm the address ${email} to unlock every feature.</p><p>This link is valid for 24 hours and can be used only once.</p>`,
      ctaLabel: "Verify my e-mail address",
    };
  }
  return {
    subject: "Vérification de votre adresse e-mail — HESYD ONE",
    title: "Vérification de l'adresse e-mail",
    bodyHtml: `<p>Bienvenue dans votre espace HESYD ONE. Confirmez l'adresse ${email} pour activer toutes les fonctions.</p><p>Ce lien est valable 24 heures et à usage unique.</p>`,
    ctaLabel: "Vérifier mon adresse e-mail",
  };
}

function reinitialisation(locale: Locale, email: string): ModeleEmail {
  if (locale === "en") {
    return {
      subject: "Reset your password — HESYD ONE",
      title: "Password reset",
      bodyHtml: `<p>A password reset was requested for the address ${email}.</p><p>This link is valid for 1 hour and can be used only once. If you did not request it, ignore this e-mail — your current password remains unchanged.</p>`,
      ctaLabel: "Choose a new password",
    };
  }
  return {
    subject: "Réinitialisation de votre mot de passe — HESYD ONE",
    title: "Réinitialisation du mot de passe",
    bodyHtml: `<p>Vous avez demandé la réinitialisation du mot de passe associé à l'adresse ${email}.</p><p>Ce lien est valable 1 heure et à usage unique. Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail — votre mot de passe actuel reste inchangé.</p>`,
    ctaLabel: "Choisir un nouveau mot de passe",
  };
}

function construire(modele: ModeleEmail, link: string) {
  return {
    subject: modele.subject,
    html: systemEmailHtml(modele.title, modele.bodyHtml, { label: modele.ctaLabel, url: link }),
    text: `${modele.title} — ${link}`,
  };
}

export function emailVerification(locale: Locale, email: string, link: string) {
  return construire(verification(locale, email), link);
}

export function emailReinitialisation(locale: Locale, email: string, link: string) {
  return construire(reinitialisation(locale, email), link);
}
