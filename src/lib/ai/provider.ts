// Fournisseur de modèle IA — contrat unique pour tout le backend HESYD ONE.
//
// Décision d'architecture (A6 / mission finalisation, directive commanditaire
// 2026-12 : « en production le module utilisé est FOUNDRY et non Z.AI » ;
// convention d'environnement du commanditaire 2026-12-11) :
// - Fournisseur de production : Azure AI Foundry. DEUX conventions d'env lues,
//   au choix du commanditaire :
//   1) « v1 » (AI Foundry, ressource *.services.ai.azure.com — convention du
//      commanditaire) : AZURE_ENDPOINT = URL COMPLÈTE des chat completions
//      (ex. https://<ressource>.services.ai.azure.com/openai/v1/chat/completions
//      — l'origine seule est normalisée), AZURE_MODEL = nom de modèle (ex.
//      gpt-5.3-codex) passé DANS LE CORPS, AZURE_AI_API_KEY = clé (en-têtes
//      api-key ET Bearer). ASR optionnel : AZURE_ASR_MODEL (ex. whisper) →
//      /openai/v1/audio/transcriptions.
//   2) « classique » (Azure OpenAI, ressource *.openai.azure.com) :
//      AZURE_AI_FOUNDRY_ENDPOINT (origine) + AZURE_AI_FOUNDRY_DEPLOYMENT (nom
//      du DÉPLOIEMENT, pas du modèle) + AZURE_AI_FOUNDRY_API_KEY : POST
//      {endpoint}/openai/deployments/{deployment}/chat/completions?api-version=…
//      avec en-tête `api-key` (contrat learn.microsoft.com vérifié).
// - Production = FOUNDRY UNIQUEMENT : sur Vercel (VERCEL=1), si Azure n'est pas
//   configuré, l'erreur `azure_foundry_non_configure_production` est levée — le
//   repli GLM/Z.AI n'est JAMAIS disponible en production (directive absolue).
// - Runtime sandbox : GLM via z-ai-web-dev-sdk (repli réel, disponible), HORS
//   production uniquement. Le repli est EXPLICITE : chaque appel journalise en
//   console serveur le fournisseur réellement utilisé ; le modèle réellement
//   employé est persisté dans les tâches de l'agent (AgentTask.modelVersion).
//   Jamais de substitution silencieuse présentée comme Azure.
// - ASR (transcription audio) : même règle — Whisper Azure en production
//   (v1 : AZURE_ASR_MODEL ; classique : AZURE_AI_FOUNDRY_ASR_DEPLOYMENT) ;
//   repli Z.AI hors production uniquement.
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

/** Cible de chat résolue — null si Azure n'est pas configuré. */
type AzureChatTarget = {
  /** URL COMPLÈTE du chat completions (v1) ou du chemin deployments (classique). */
  url: string;
  /** v1 : nom de modèle du corps ; classique : nom du déploiement (dans l'URL). */
  model: string;
  apiKey: string;
  /** Convention « v1 » (services.ai.azure.com) — API OpenAI-compatible. */
  v1: boolean;
};

/** Cible ASR résolue — null si le Whisper Azure n'est pas configuré. */
type AzureAsrTarget = { url: string; model: string; apiKey: string; v1: boolean };

function resolveAzureChatTarget(): AzureChatTarget | null {
  const apiKey = process.env.AZURE_AI_API_KEY || process.env.AZURE_AI_FOUNDRY_API_KEY;
  if (!apiKey) return null;

  // Convention « v1 » du commanditaire : AZURE_ENDPOINT = URL complète (ou
  // origine seule, normalisée) des chat completions, AZURE_MODEL dans le corps.
  const endpointV1 = process.env.AZURE_ENDPOINT;
  const modelV1 = process.env.AZURE_MODEL;
  if (endpointV1 && modelV1) {
    const url = /\/chat\/completions\/?$/.test(endpointV1)
      ? endpointV1
      : `${endpointV1.replace(/\/+$/, "")}/openai/v1/chat/completions`;
    return { url, model: modelV1, apiKey, v1: true };
  }

  // Convention « classique » : origine + DÉPLOIEMENT dans le chemin de l'URL.
  const base = process.env.AZURE_AI_FOUNDRY_ENDPOINT;
  const deployment = process.env.AZURE_AI_FOUNDRY_DEPLOYMENT;
  if (base && deployment) {
    const apiVersion = process.env.AZURE_AI_FOUNDRY_API_VERSION || "2024-10-21";
    const url = `${base.replace(/\/+$/, "")}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
    return { url, model: deployment, apiKey, v1: false };
  }

  return null;
}

function resolveAzureAsrTarget(): AzureAsrTarget | null {
  const apiKey = process.env.AZURE_AI_API_KEY || process.env.AZURE_AI_FOUNDRY_API_KEY;
  if (!apiKey) return null;

  // Convention « v1 » : URL audio/transcriptions DÉRIVÉE de AZURE_ENDPOINT,
  // modèle Whisper nommé par AZURE_ASR_MODEL (distinct du modèle chat).
  const endpointV1 = process.env.AZURE_ENDPOINT;
  if (endpointV1) {
    const model = process.env.AZURE_ASR_MODEL;
    if (!model) return null;
    const url = /\/chat\/completions\/?$/.test(endpointV1)
      ? endpointV1.replace(/chat\/completions\/?$/, "audio/transcriptions")
      : `${endpointV1.replace(/\/+$/, "")}/openai/v1/audio/transcriptions`;
    return { url, model, apiKey, v1: true };
  }

  // Convention « classique » : déploiement Whisper DÉDIÉ dans le chemin.
  const base = process.env.AZURE_AI_FOUNDRY_ENDPOINT;
  const deployment = process.env.AZURE_AI_FOUNDRY_ASR_DEPLOYMENT;
  if (base && deployment) {
    const apiVersion = process.env.AZURE_AI_FOUNDRY_API_VERSION || "2024-10-21";
    const url = `${base.replace(/\/+$/, "")}/openai/deployments/${encodeURIComponent(deployment)}/audio/transcriptions?api-version=${encodeURIComponent(apiVersion)}`;
    return { url, model: deployment, apiKey, v1: false };
  }

  return null;
}

export function azureFoundryConfigured(): boolean {
  return resolveAzureChatTarget() !== null;
}

/** Modèle Whisper dédié à la transcription (ASR) — distinct du modèle chat. */
export function azureAsrConfigured(): boolean {
  return resolveAzureAsrTarget() !== null;
}

/**
 * Runtime de production réellement déployé (Vercel). NODE_ENV seul est insuffisant :
 * le harnais E2E exécute aussi le build de production, avec un repli sandbox explicite.
 */
export function vercelProduction(): boolean {
  return process.env.VERCEL === "1" || process.env.VERCEL === "true";
}

/** Modèle réellement employé (v1 : AZURE_MODEL ; classique : nom du déploiement). */
export function azureFoundryDeployment(): string | null {
  return resolveAzureChatTarget()?.model ?? null;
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
  const target = resolveAzureChatTarget();
  if (!target) throw new Error("azure_foundry_non_configure_production");

  // Format de messages conforme à l'API OpenAI/Azure — texte uniquement.
  // v1 (convention du commanditaire) : `model` dans le corps, budget en
  // `max_completion_tokens` (génération GPT-5+), en-têtes api-key ET Bearer.
  // Classique : déploiement dans l'URL, `max_tokens`, en-tête api-key seul.
  const headers: Record<string, string> = target.v1
    ? { "Content-Type": "application/json", "api-key": target.apiKey, Authorization: `Bearer ${target.apiKey}` }
    : { "Content-Type": "application/json", "api-key": target.apiKey };

  let corps: Record<string, unknown> = target.v1
    ? {
        model: target.model,
        messages,
        temperature: opts?.temperature ?? 0.2,
        max_completion_tokens: opts?.maxTokens ?? 2048,
        ...(opts?.jsonMode ? { response_format: { type: "json_object" } } : {}),
      }
    : {
        messages,
        temperature: opts?.temperature ?? 0.2,
        max_tokens: opts?.maxTokens ?? 2048,
        ...(opts?.jsonMode ? { response_format: { type: "json_object" } } : {}),
      };

  // Robustesse honnête : si le serveur REFUSE un paramètre (400 documenté —
  // ex. « 'max_tokens' is not supported … Use 'max_completion_tokens' »), le
  // corps est ajusté au plus deux fois (direction déduite de la clé réellement
  // présente) ; en cas d'échec persistant, l'erreur réelle est propagée telle
  // quelle — jamais de réponse fabriquée.
  for (let tentative = 0; tentative < 3; tentative++) {
    const res = await fetch(target.url, { method: "POST", headers, body: JSON.stringify(corps) });
    if (res.ok) {
      const json = (await res.json()) as {
        model?: string;
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const content = json.choices?.[0]?.message?.content ?? "";
      if (!content) throw new Error("azure_foundry_reponse_vide");
      console.log(`[ai] fournisseur=AZURE_AI_FOUNDRY model=${json.model || target.model}`);
      return {
        content,
        provider: "AZURE_AI_FOUNDRY",
        model: json.model || target.model,
        usage: { promptTokens: json.usage?.prompt_tokens, completionTokens: json.usage?.completion_tokens },
      };
    }
    const detail = await res.text();
    if (res.status === 400) {
      const ajuste = ajusterCorpsSiParametreRefuse(corps, detail);
      if (ajuste) {
        corps = ajuste;
        continue;
      }
    }
    throw new Error(`azure_foundry_http_${res.status}: ${detail.slice(0, 300)}`);
  }
  throw new Error("azure_foundry_http_400_recurrent");
}

/**
 * Ajustement du corps quand le serveur refuse un paramètre (message 400 citant
 * le nom) — direction déduite de la CLÉ réellement présente dans le corps.
 * Retourne null si aucun paramètre cité n'est présent (erreur propagée).
 */
function ajusterCorpsSiParametreRefuse(
  corps: Record<string, unknown>,
  detail: string,
): Record<string, unknown> | null {
  const d = detail.toLowerCase();
  const cite = (p: string) => d.includes(p.toLowerCase());
  const ajuste: Record<string, unknown> = { ...corps };
  let modifie = false;

  if ("max_completion_tokens" in ajuste && cite("max_completion_tokens")) {
    ajuste.max_tokens = ajuste.max_completion_tokens;
    delete ajuste.max_completion_tokens;
    modifie = true;
  } else if ("max_tokens" in ajuste && cite("max_tokens")) {
    ajuste.max_completion_tokens = ajuste.max_tokens;
    delete ajuste.max_tokens;
    modifie = true;
  }
  if ("temperature" in ajuste && cite("temperature")) {
    delete ajuste.temperature;
    modifie = true;
  }
  if ("response_format" in ajuste && cite("response_format")) {
    delete ajuste.response_format;
    modifie = true;
  }
  return modifie ? ajuste : null;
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
// Contrat unique, même règle que le chat : production = Whisper Azure
// (v1 : AZURE_ASR_MODEL → /openai/v1/audio/transcriptions ; classique :
// déploiement dédié /openai/deployments/{asr}/audio/transcriptions) ;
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
  const target = resolveAzureAsrTarget();
  if (!target) throw new Error("asr_azure_non_configure_production");
  const ext = ASR_EXT_PAR_MIME[mime.split(";")[0].trim()];
  if (!ext) throw new Error(`format_audio_non_transcribable:${mime}`);
  // Whisper (contrat Azure, v1 comme classique) : multipart `file` — le NOM
  // porte l'extension du format. v1 : le modèle est nommé dans le multipart.
  const form = new FormData();
  if (target.v1) form.append("model", target.model);
  form.append("file", new File([new Uint8Array(data)], `voice.${ext}`, { type: mime.split(";")[0] }));
  const headers: Record<string, string> = target.v1
    ? { "api-key": target.apiKey, Authorization: `Bearer ${target.apiKey}` }
    : { "api-key": target.apiKey };
  const res = await fetch(target.url, { method: "POST", headers, body: form });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error(`azure_asr_http_${res.status}: ${detail}`);
  }
  const json = (await res.json()) as { text?: string };
  const text = json.text?.trim() ?? "";
  if (!text) throw new Error("azure_asr_reponse_vide");
  console.log(`[ai:asr] fournisseur=AZURE_AI_FOUNDRY model=${target.model}`);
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
