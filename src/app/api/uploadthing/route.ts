import type { NextRequest } from "next/server";
import { createRouteHandler } from "uploadthing/next";
import { ourFileRouter } from "./core";
import { uploadThingConfigured } from "@/lib/storage/uploadthing";

/**
 * Route du routeur UploadThing (dépôt direct D41).
 *
 * Garde honnête préalable : sans UPLOADTHING_TOKEN, la route répond
 * 503 { error: "stockage_non_configure" } — aucune présignature n'est
 * possible et RIEN n'est simulé. Le client retombe alors sur le multipart
 * (développement/E2E, stockage local explicite).
 *
 * Construction paresseuse : le routeur n'est instancié qu'avec un token réel
 * (jamais d'échec à l'import en environnement vierge).
 */
type Handlers = { GET: (req: NextRequest) => Promise<Response>; POST: (req: NextRequest) => Promise<Response> };

let handlers: Handlers | null = null;

function route(): Handlers | null {
  if (!uploadThingConfigured()) return null;
  handlers ??= createRouteHandler({ router: ourFileRouter });
  return handlers;
}

function refusHonnnete(): Response {
  return Response.json({ error: "stockage_non_configure" }, { status: 503 });
}

export async function GET(req: NextRequest) {
  const h = route();
  return h ? h.GET(req) : refusHonnnete();
}

export async function POST(req: NextRequest) {
  const h = route();
  return h ? h.POST(req) : refusHonnnete();
}
