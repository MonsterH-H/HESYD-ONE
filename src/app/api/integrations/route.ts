import { db } from "@/lib/db";
import { requireAuth, requireRole } from "@/lib/auth";
import { handle } from "@/lib/api";
import { driveConfigured, buildAuthorizeUrl } from "@/lib/storage/drive";
import { whatsappConfigured } from "@/lib/connectors/whatsapp";
import { polarConfigured } from "@/lib/connectors/polar";
import { n8nConfigured, N8N_REPRISE_WORKFLOW } from "@/lib/connectors/n8n";
import { uploadThingConfigured } from "@/lib/storage/uploadthing";
import { storageBackendInfo } from "@/lib/storage/objects";
import { safeIntegrationConfig, safeJsonParse } from "@/lib/helpers";
import { canonicalBaseUrl } from "@/lib/canonical-url";
import { logAudit } from "@/lib/audit";
import { randomBytes } from "crypto";

/** États réels des intégrations — jamais un succès inventé. */
export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    const connections = await db.integrationConnection.findMany({ where: { organizationId: auth.organization.id } });
    // Aucun secret ni état OAuth exposé aux membres (audit P1) : le configJson
    // est filtré via safeIntegrationConfig (GOOGLE_DRIVE → champs sûrs uniquement).
    const safeConnections = connections.map((c) => ({
      ...c,
      configJson: JSON.stringify(safeIntegrationConfig(c.connector, c.configJson)),
    }));
    const stockage = storageBackendInfo();
    const env = {
      GOOGLE_DRIVE: driveConfigured(),
      WHATSAPP_CLOUD: whatsappConfigured(),
      POLAR: polarConfigured(),
      N8N: n8nConfigured(),
      // D24 : UploadThing = stockage central ; STORAGE_LOCAL = repli dev assumé.
      UPLOADTHING: uploadThingConfigured(),
      STORAGE_LOCAL: stockage.backend === "LOCAL",
    };
    const webhookUrl = `${canonicalBaseUrl()}/api/webhook/whatsapp`;
    return {
      connections: safeConnections,
      env,
      whatsappSetup: env.WHATSAPP_CLOUD
        ? { webhookUrl, verifyToken: "configuré côté serveur" }
        : { variablesRequises: ["WHATSAPP_TOKEN", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_PHONE_NUMBER_ID"], webhookUrl },
      driveSetup: env.GOOGLE_DRIVE
        ? { authorizeUrl: "/api/integrations/drive/authorize" }
        : { variablesRequises: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "APP_URL", "DRIVE_ENCRYPTION_KEY"] },
      storageSetup: uploadThingConfigured()
        ? { backend: "UPLOADTHING", acl: "privée", telechargement: "URL signée 15 min via /api/files/[id]/download" }
        : {
            backend: "LOCAL",
            avertissement: "repli développement — configurez UPLOADTHING_TOKEN pour la production",
            variablesRequises: ["UPLOADTHING_TOKEN"],
          },
      n8n: env.N8N ? { workflow: N8N_REPRISE_WORKFLOW } : { variablesRequises: ["N8N_BASE_URL", "N8N_SHARED_SECRET"] },
    };
  });
}

/** Démarrage du flux OAuth Google réel (redirection vers Google) — rôle administrateur requis. */
export async function POST(req: Request) {
  return handle(async () => {
    const auth = await requireRole("ADMINISTRATEUR");
    if (!driveConfigured()) throw new Error("identifiants_requis_variables_google_absentes");
    // Aucune destruction de connexion existante (audit P2) : le refresh token
    // chiffré est conservé et remplacé uniquement au callback réussi.
    const existing = await db.integrationConnection.findFirst({
      where: { organizationId: auth.organization.id, connector: "GOOGLE_DRIVE" },
    });
    const previous = safeJsonParse<{ refreshTokenEnc?: string }>(existing?.configJson ?? "", {});
    const state = randomBytes(16).toString("hex");
    await db.integrationConnection.updateMany({
      where: { organizationId: auth.organization.id, connector: "GOOGLE_DRIVE" },
      data: {
        status: "EN_ATTENTE_AUTH",
        configJson: JSON.stringify({ state, organizationId: auth.organization.id, ...(previous.refreshTokenEnc ? { refreshTokenEnc: previous.refreshTokenEnc } : {}) }),
      },
    });
    await logAudit({ organizationId: auth.organization.id, userId: auth.user.id, action: "DRIVE_AUTH_DEMARREE", entityType: "IntegrationConnection" });
    return { authorizeUrl: buildAuthorizeUrl(state) };
  });
}
