import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  azureAsrConfigured,
  azureFoundryConfigured,
  azureFoundryDeployment,
  chatComplete,
  transcribeAudio,
  vercelProduction,
} from "@/lib/ai/provider";

// Convention v1 RÉELLE du commanditaire (URL complète + modèle dans le corps).
const V1_ENDPOINT =
  "https://ai-slide-generator-resource.services.ai.azure.com/openai/v1/chat/completions";

// Toutes les variables Azure + le discriminant de production manipulées ici.
const VARS = [
  "AZURE_ENDPOINT",
  "AZURE_MODEL",
  "AZURE_AI_API_KEY",
  "AZURE_ASR_MODEL",
  "AZURE_AI_FOUNDRY_ENDPOINT",
  "AZURE_AI_FOUNDRY_DEPLOYMENT",
  "AZURE_AI_FOUNDRY_API_KEY",
  "AZURE_AI_FOUNDRY_ASR_DEPLOYMENT",
  "VERCEL",
] as const;

describe("provider IA — conventions Azure du commanditaire", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const sauve: Record<string, string | undefined> = {};

  beforeEach(() => {
    VARS.forEach((v) => {
      sauve[v] = process.env[v];
      delete process.env[v];
    });
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    VARS.forEach((v) => {
      if (sauve[v] === undefined) delete process.env[v];
      else process.env[v] = sauve[v];
    });
    vi.unstubAllGlobals();
  });

  const reponseOk = (contenu: string) => ({
    ok: true,
    status: 200,
    json: async () => ({
      model: "gpt-5.3-codex",
      choices: [{ message: { content: contenu } }],
      usage: { prompt_tokens: 1, completion_tokens: 2 },
    }),
    text: async () => "inutilisé",
  });

  it("v1 : URL complète du commanditaire utilisée telle quelle, modèle dans le corps, api-key ET Bearer", async () => {
    process.env.AZURE_ENDPOINT = V1_ENDPOINT;
    process.env.AZURE_MODEL = "gpt-5.3-codex";
    process.env.AZURE_AI_API_KEY = "cle-test";
    fetchMock.mockResolvedValueOnce(reponseOk("réponse réelle"));
    const r = await chatComplete([{ role: "user", content: "bonjour" }]);
    expect(r.provider).toBe("AZURE_AI_FOUNDRY");
    expect(r.model).toBe("gpt-5.3-codex");
    expect(r.content).toBe("réponse réelle");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(V1_ENDPOINT);
    expect(init.headers["api-key"]).toBe("cle-test");
    expect(init.headers.Authorization).toBe("Bearer cle-test");
    const corps = JSON.parse(init.body);
    expect(corps.model).toBe("gpt-5.3-codex");
    expect(corps.max_completion_tokens).toBe(2048);
    expect(corps.max_tokens).toBeUndefined();
  });

  it("v1 : origine seule normalisée en /openai/v1/chat/completions", async () => {
    process.env.AZURE_ENDPOINT = "https://res.services.ai.azure.com/";
    process.env.AZURE_MODEL = "gpt-5.3-codex";
    process.env.AZURE_AI_API_KEY = "cle";
    fetchMock.mockResolvedValueOnce(reponseOk("ok"));
    await chatComplete([{ role: "user", content: "q" }]);
    expect(fetchMock.mock.calls[0][0]).toBe("https://res.services.ai.azure.com/openai/v1/chat/completions");
  });

  it("classique : chemin deployments, max_tokens, api-key seul (pas de Bearer)", async () => {
    process.env.AZURE_AI_FOUNDRY_ENDPOINT = "https://res.openai.azure.com";
    process.env.AZURE_AI_FOUNDRY_DEPLOYMENT = "mon-deploiement";
    process.env.AZURE_AI_FOUNDRY_API_KEY = "cle2";
    fetchMock.mockResolvedValueOnce(reponseOk("ok"));
    const r = await chatComplete([{ role: "user", content: "q" }]);
    expect(r.provider).toBe("AZURE_AI_FOUNDRY");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("/openai/deployments/mon-deploiement/chat/completions?api-version=");
    expect(init.headers.Authorization).toBeUndefined();
    expect(init.headers["api-key"]).toBe("cle2");
    const corps = JSON.parse(init.body);
    expect(corps.model).toBeUndefined();
    expect(corps.max_tokens).toBe(2048);
  });

  it("400 refusant 'max_tokens' → relance unique adaptée en max_completion_tokens", async () => {
    process.env.AZURE_AI_FOUNDRY_ENDPOINT = "https://res.openai.azure.com";
    process.env.AZURE_AI_FOUNDRY_DEPLOYMENT = "dep";
    process.env.AZURE_AI_FOUNDRY_API_KEY = "cle2";
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({}),
      text: async () =>
        "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
    });
    fetchMock.mockResolvedValueOnce(reponseOk("ok"));
    const r = await chatComplete([{ role: "user", content: "q" }]);
    expect(r.content).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).max_completion_tokens).toBe(2048);
  });

  it("400 persistant sans paramètre cité → l'erreur réelle est propagée", async () => {
    process.env.AZURE_ENDPOINT = V1_ENDPOINT;
    process.env.AZURE_MODEL = "gpt-5.3-codex";
    process.env.AZURE_AI_API_KEY = "cle";
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({}),
      text: async () => "Unknown model identifier",
    });
    await expect(chatComplete([{ role: "user", content: "q" }])).rejects.toThrow(
      "azure_foundry_http_400: Unknown model identifier",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("production Vercel sans Azure → erreur franche, jamais de repli Z.AI", async () => {
    process.env.VERCEL = "1";
    await expect(chatComplete([{ role: "user", content: "q" }])).rejects.toThrow(
      "azure_foundry_non_configure_production",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ASR v1 : /openai/v1/audio/transcriptions dérivé de l'endpoint chat + modèle multipart", async () => {
    process.env.AZURE_ENDPOINT = V1_ENDPOINT;
    process.env.AZURE_MODEL = "gpt-5.3-codex";
    process.env.AZURE_AI_API_KEY = "cle";
    process.env.AZURE_ASR_MODEL = "whisper";
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ text: "bonjour transcrit" }),
      text: async () => "inutilisé",
    });
    const texte = await transcribeAudio(Buffer.from("audio"), "audio/ogg");
    expect(texte).toBe("bonjour transcrit");
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://ai-slide-generator-resource.services.ai.azure.com/openai/v1/audio/transcriptions",
    );
    expect((init.body as FormData).get("model")).toBe("whisper");
    expect(init.headers["api-key"]).toBe("cle");
    expect(init.headers.Authorization).toBe("Bearer cle");
  });

  it("production Vercel sans AZURE_ASR_MODEL → erreur franche asr", async () => {
    process.env.AZURE_ENDPOINT = V1_ENDPOINT;
    process.env.AZURE_MODEL = "gpt-5.3-codex";
    process.env.AZURE_AI_API_KEY = "cle";
    process.env.VERCEL = "1";
    await expect(transcribeAudio(Buffer.from("x"), "audio/ogg")).rejects.toThrow(
      "asr_azure_non_configure_production",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("probes cohérentes : azureFoundryDeployment expose le modèle v1, ASR distinct", () => {
    process.env.AZURE_ENDPOINT = V1_ENDPOINT;
    process.env.AZURE_MODEL = "gpt-5.3-codex";
    process.env.AZURE_AI_API_KEY = "cle";
    expect(azureFoundryConfigured()).toBe(true);
    expect(azureFoundryDeployment()).toBe("gpt-5.3-codex");
    expect(azureAsrConfigured()).toBe(false); // sans AZURE_ASR_MODEL : ASR non configuré
    expect(vercelProduction()).toBe(false);
  });
});
