import type { NextConfig } from "next";

const isVercel = Boolean(process.env.VERCEL);
const isProd = process.env.NODE_ENV === "production";

const nextConfig: NextConfig = {
  // Sortie standalone pour l'exécution locale/conteneur (bun .next/standalone/server.js).
  // Sur Vercel, la sortie standalone n'est PAS utilisée (build managé) —
  // l'activation conditionnelle évite les frictions de déploiement.
  ...(isVercel ? {} : { output: "standalone" }),
  // La sécurité de type est exigée en production : plus d'ignorance des
  // erreurs TS au build (tsc --noEmit exécuté à 0 erreur avant chaque livraison).
  typescript: {
    ignoreBuildErrors: false,
  },
  reactStrictMode: false,
  agentRules: false,
  serverExternalPackages: ["pdfkit", "mammoth", "pdf-parse", "exceljs", "docx", "z-ai-web-dev-sdk", "uploadthing"],
  // Worker pdfjs-dist chargé dynamiquement (pdf-parse) : INVISIBLE au traçage
  // statique de fichiers de sortie — sans cette inclusion explicite, l'extraction
  // PDF échoue en exécution standalone ET dans les lambdas Vercel (tout dépôt
  // PDF basculait en A_VERIFIER — défaut découvert par les tests E2E de la
  // mission finalisation 2026-12, jamais par le build seul).
  outputFileTracingIncludes: {
    "/api/files/upload": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
    "/api/files/retry-reception": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
    "/api/webhook/whatsapp": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
  },
  // En-têtes de sécurité applicatifs (audit P3 + mission Vercel 2026-12) :
  // - HSTS ajouté en production (derrière Vercel, TLS terminé par la plateforme) ;
  // - CSP resserrée : 'unsafe-eval' supprimé en production (requis uniquement
  //   en dev par React DevTools/HMR). 'unsafe-inline' demeure (bootstrap Next
  //   sans infrastructure de nonces) — risque résiduel documenté (AUDIT §18).
  // - La CSP autorise les styles inline (design tokens) et les images d'avatar
  //   Google (lh3.googleusercontent.com) + les redirections de téléchargement
  //   signées UploadThing (utfs.io) via navigation (form-action/img-src).
  async headers() {
    const csp = [
      "default-src 'self'",
      `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https://lh3.googleusercontent.com https://utfs.io https://*.utfs.io",
      "font-src 'self' data:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; ");
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=()" },
          { key: "Content-Security-Policy", value: csp },
          ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }] : []),
        ],
      },
    ];
  },
  // La SPA vit sur « / » : les chemins des liens à jeton (e-mail, réinitialisation)
  // servent la même page — la détection se fait côté client via window.location.
  async rewrites() {
    return [
      { source: "/reinitialisation", destination: "/" },
      { source: "/verification-email", destination: "/" },
    ];
  },
};

export default nextConfig;
