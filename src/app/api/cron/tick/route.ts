import { handle, json } from "@/lib/api";
import { tick } from "@/lib/scheduler";
import { timingSafeEqual } from "crypto";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Déclencheur Cron Vercel (décision D26 — mission Vercel 2026-12).
 *
 * Vercel Cron appelle cette route avec l'en-tête :
 *   Authorization: Bearer ${CRON_SECRET}
 * La comparaison est faite en TEMPS CONSTANT — sans secret configuré, la route
 * refuse honnêtement (403), aucun déclenchement non authentifié n'est possible.
 *
 * Le tick exécute : reprise des jobs RETRY_PROGRAMME (claim atomique), cycle de
 * vie des essais (rappels/expiration/purge), automatisations dues (idempotence
 * par slotKey). Voir vercel.json (crons) et docs/DEPLOIEMENT-VERCEL.md.
 *
 * Note plan Vercel : le plan Hobby limite les Cron Jobs à une exécution
 * quotidienne — le plan Pro autorise un déclenchement toutes les 10 minutes
 * (expression cron « toutes les 10 minutes »). Sans CRON_SECRET, le
 * scheduler in-process (60 s) reste actif dans les instances chaudes ; le
 * déclenchement authentifié reste le mécanisme canonique de reprise.
 */
function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(token);
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  return handle(async () => {
    if (!authorized(req)) return json({ error: "cron_non_autorise" }, 403);
    const result = await tick();
    return json({ ok: true, ...result, at: new Date().toISOString() });
  });
}

export async function POST(req: Request) {
  return GET(req);
}
