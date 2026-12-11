// Fournisseur de modèle IA — contrat unique pour tout le backend HESYD ONE.
//
// Décision d'architecture (A6 / mission finalisation, directive commanditaire
// 2026-12 : « en production le module utilisé est FOUNDRY et non Z.AI ») :
// - Fournisseur de production : Azure AI Foundry (Azure OpenAI inférence data plane).
//   Contrat officiel vérifié (learn.microsoft.com, Azure OpenAI REST API reference) :
//   POST {endpoint}/openai/deployments/{deployment}/chat/completions?api-version={YYYY-MM-DD}
//   avec en-tête `api-key` (authentification par clé) ou Bearer Entra (non utilisé ici).
// - Production = FOUNDRY UNIQUEMENT : sur Vercel (VERCEL=1), si Azure n'est pas
//   configuré, l'erreur `azure_foundry_non_configure_production` est levée — le
//   repli GLM/Z.AI n'est JAMAIS disponible en production (directive absolue).
// - Runtime sandbox : GLM via z-ai-web-dev-sdk (repli réel, disponible), HORS
//   production uniquement. Le repli est EXPLICITE : chaque appel journalise en
//   console serveur le fournisseur réellement utilisé ; le modèle réellement
//   employé est persisté dans les tâches de l'agent (AgentTask.modelVersion).
//   Jamais de substitution silencieuse présentée comme Azure.
// - ASR (transcription audio) : même règle — déploiement Whisper Azure
//   (AZURE_AI_FOUNDRY_ASR_DEPLOYMENT) en production ; repli Z.AI hors
//   production uniquement.
//
// Aucune réponse n'est jamais fabriquée ici : en cas d'échec du fournisseur
// disponible, l'erreur est levée et les statuts métier restent honnêtes
// (ECHEC/BLOQUE).

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

// Note d'architecture (contrôle final) : l'option multimodale « vision » qui
// existait ici a été SUPPRIMÉE. Aucun appelant ne l'utilisait et elle
// constituait un vecteur latent de moteur vision concurrent de Google
// Document AI, qui reste l'unique moteur OCR/extraction (directive du
// commanditaire). Le fournisseur IA (Azure AI Foundry / repli GLM) traite
// exclusivement du texte.

export type ChatResult = {
  content: string;
  provider: "AZURE_AI_FOUNDRY" | "GLM";
  model: string;
  usage?: { promptTokens?: number; completionTokens?: number };
};

export function azureFoundryConfigured(): boolean {
  return Boolean(
    process.env.AZURE_AI_FOUNDRY_ENDPOINT &&
      process.env.AZURE_AI_FOUNDRY_API_KEY &&
      process.env.AZURE_AI_FOUNDRY_DEPLOYMENT,
  );
}

/** Déploiement Whisper dédié à la transcription (ASR) — distinct du déploiement chat. */
export function azureAsrConfigured(): boolean {
  return azureFoundryConfigured() && Boolean(process.env.AZURE_AI_FOUNDRY_ASR_DEPLOYMENT);
}

/**
 * Runtime de production réellement déployé (Vercel). NODE_ENV seul est insuffisant :
 * le harnais E2E exécute aussi le build de production, avec un repli sandbox explicite.
 */
export function vercelProduction(): boolean {
  return process.env.VERCEL === "1" || process.env.VERCEL === "true";
}

export function azureFoundryDeployment(): string | null {
  return azureFoundryConfigured() ? (process.env.AZURE_AI_FOUNDRY_DEPLOYMENT as string) : null;
}

/**
 * Requête chat réelle : Azure AI Foundry si configuré ; sinon GLM (repli
 * explicite, hors production uniquement — en production Vercel, l'absence de
 * configuration Azure est une ERREUR franche, jamais un repli Z.AI).
 * Traitement TEXTE uniquement.
 */
export async function chatComplete(
  messages: ChatMessage[],
  opts?: { temperature?: number; maxTokens?: number; jsonMode?: boolean },
): Promise<ChatResult> {
  if (azureFoundryConfigured()) {
    return chatViaAzure(messages, opts);
  }
  if (vercelProduction()) {
    throw new Error("azure_foundry_non_configure_production");
  }
  return chatViaGlm(messages, opts);
}

async function chatViaAzure(
  messages: ChatMessage[],
  opts?: { temperature?: number; maxTokens?: number; jsonMode?: boolean },
): Promise<ChatResult> {
  const endpoint = (process.env.AZURE_AI_FOUNDRY_ENDPOINT as string).replace(/\/+$/, "");
  const deployment = process.env.AZURE_AI_FOUNDRY_DEPLOYMENT as string;
  const apiVersion = process.env.AZURE_AI_FOUNDRY_API_VERSION || "2024-10-21";
  const url = `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;

  // Format de messages conforme à l'API OpenAI/Azure — texte uniquement.
  const bodyMessages = messages;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "api-key": process.env.AZURE_AI_FOUNDRY_API_KEY as string },
    body: JSON.stringify({
      messages: bodyMessages,
      temperature: opts?.temperature ?? 0.2,
      max_tokens: opts?.maxTokens ?? 2048,
      ...(opts?.jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error(`azure_foundry_http_${res.status}: ${detail}`);
  }
  const json = (await res.json()) as {
    model?: string;
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const content = json.choices?.[0]?.message?.content ?? "";
  if (!content) throw new Error("azure_foundry_reponse_vide");
  console.log(`[ai] fournisseur=AZURE_AI_FOUNDRY model=${json.model || deployment}`);
  return {
    content,
    provider: "AZURE_AI_FOUNDRY",
    model: json.model || deployment,
    usage: { promptTokens: json.usage?.prompt_tokens, completionTokens: json.usage?.completion_tokens },
  };
}

async function chatViaGlm(
  messages: ChatMessage[],
  opts?: { temperature?: number; maxTokens?: number; jsonMode?: boolean },
): Promise<ChatResult> {
  const { default: ZAI } = await import("z-ai-web-dev-sdk");
  const zai = await ZAI.create();
  const completion = await zai.chat.completions.create({
    messages: messages as never,
    thinking: { type: "disabled" },
  });
  const content = completion.choices[0]?.message?.content ?? "";
  if (!content) throw new Error("glm_reponse_vide");
  console.log("[ai] fournisseur=GLM (repli explicite — Azure AI Foundry non configuré)");
  return {
    content,
    provider: "GLM",
    model: "glm",
    usage: { promptTokens: completion.usage?.prompt_tokens, completionTokens: completion.usage?.completion_tokens },
  };
}

// ————————————————— Transcription audio (ASR) —————————————————
// Contrat unique, même règle que le chat : production = Azure AI Foundry
// (déploiement Whisper, /openai/deployments/{asr}/audio/transcriptions) ;
// repli Z.AI hors production uniquement ; jamais de transcription fabriquée.

/** Extension de fichier déduite du MIME réel — Whisper déduit le format du NOM de fichier. */
const ASR_EXT_PAR_MIME: Record<string, string> = {
  "audio/ogg": "ogg",
  "application/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mpga": "mp3",
  "audio/mp4": "mp4",
  "video/mp4": "mp4",
  "audio/m4a": "m4a",
  "audio/aac": "aac",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
  "video/webm": "webm",
  "audio/flac": "flac",
};

/**
 * Transcription réelle : Azure Whisper si configuré, sinon Z.AI (repli hors
 * production). En production Vercel sans déploiement ASR → erreur franche
 * `asr_azure_non_configure_production` (aucun repli Z.AI — directive absolue).
 */
export async function transcribeAudio(data: Buffer, mime: string): Promise<string> {
  if (azureAsrConfigured()) {
    return transcribeViaAzure(data, mime);
  }
  if (vercelProduction()) {
    throw new Error("asr_azure_non_configure_production");
  }
  return transcribeViaZai(data);
}

async function transcribeViaAzure(data: Buffer, mime: string): Promise<string> {
  const ext = ASR_EXT_PAR_MIME[mime.split(";")[0].trim()];
  if (!ext) throw new Error(`format_audio_non_transcribable:${mime}`);
  const endpoint = (process.env.AZURE_AI_FOUNDRY_ENDPOINT as string).replace(/\/+$/, "");
  const deployment = process.env.AZURE_AI_FOUNDRY_ASR_DEPLOYMENT as string;
  const apiVersion = process.env.AZURE_AI_FOUNDRY_API_VERSION || "2024-10-21";
  const url = `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/audio/transcriptions?api-version=${encodeURIComponent(apiVersion)}`;
  // Whisper (contrat Azure) : multipart `file` — le NOM porte l'extension du format.
  const form = new FormData();
  form.append("file", new File([new Uint8Array(data)], `voice.${ext}`, { type: mime.split(";")[0] }));
  const res = await fetch(url, {
    method: "POST",
    headers: { "api-key": process.env.AZURE_AI_FOUNDRY_API_KEY as string },
    body: form,
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error(`azure_asr_http_${res.status}: ${detail}`);
  }
  const json = (await res.json()) as { text?: string };
  const text = json.text?.trim() ?? "";
  if (!text) throw new Error("azure_asr_reponse_vide");
  console.log(`[ai:asr] fournisseur=AZURE_AI_FOUNDRY deployment=${deployment}`);
  return text;
}

async function transcribeViaZai(data: Buffer): Promise<string> {
  const { default: ZAI } = await import("z-ai-web-dev-sdk");
  const zai = await ZAI.create();
  const res = await zai.audio.asr.create({ file_base64: data.toString("base64") });
  const text = res.text?.trim() ?? "";
  if (!text) throw new Error("transcription_vide");
  console.log("[ai:asr] fournisseur=ZAI_ASR (repli explicite — Azure ASR non configuré, hors production)");
  return text;
}
