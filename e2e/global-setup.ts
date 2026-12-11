import { spawn, spawnSync, type ChildProcess } from "child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { createConnection } from "net";
import { createServer, type Server } from "http";
import path from "path";

/**
 * Harnais E2E HESYD ONE — préparation RÉELLE de l'environnement :
 *
 * 1. PostgreSQL dédié aux tests :
 *    - soit fourni via E2E_DATABASE_URL (CI : service conteneur, base déjà
 *      créée par le job) ;
 *    - sinon PostgreSQL embarqué (@embedded-postgres/linux-x64 — devDeps),
 *      cluster neuf sous .e2e/pg à chaque exécution (état déterministe),
 *      ICU 60 extraite localement si absente du système.
 * 2. `prisma migrate deploy` (baseline 0_init_postgres) — aucune commande
 *    destructive : le cluster de test est jetable et recréé.
 * 3. Seed du catalogue d'offres (TRIAL/STANDARD/ENTREPRISE).
 * 4. Démarrage du serveur de production standalone (`.next/standalone/server.js`)
 *    avec les variables honnêtes de l'environnement de test (aucun secret
 *    d'intégration — états NON_CONFIGURE réels).
 * 5. Attente de /api/health — « operational » — avant de rendre la main.
 *
 * Les informations de runtime (URL de base, DSN, secret cron) sont écrites
 * dans .e2e/runtime.json pour les specs (e2e/helpers.ts).
 */

type E2ERuntime = {
  baseURL: string;
  controlUrl: string; // DSN PostgreSQL (contrôles directs des tests)
  cronSecret: string;
  resendStubUrl: string; // récepteur local des e-mails transactionnels (aucun identifiant externe)
  aiChatDisponible: boolean; // D38 : sonde réelle — pilotte les attentes dépendantes de la classification
};

const runtimeFile = path.join(process.cwd(), ".e2e", "runtime.json");

const PG_PORT = Number(process.env.E2E_PG_PORT ?? 5433);
const APP_PORT = Number(process.env.E2E_PORT ?? 3100);
const RESEND_STUB_PORT = Number(process.env.E2E_RESEND_PORT ?? 3199);
const DB_NAME = "hesyd_e2e";
const DB_USER = "postgres";
const EMBEDDED_NATIVE = "node_modules/@embedded-postgres/linux-x64/native/bin";
const EMBEDDED_DATA = path.join(process.cwd(), ".e2e", "pg");
// ICU 60 requise par les binaires embarqués — souvent absente des systèmes récents.
const ICU_LIBS = path.join(process.cwd(), ".e2e", "icu60");

let server: ChildProcess | null = null;
let startedEmbedded = false;
let icuLibsUsed: string | null = null;

function log(msg: string) {
  console.log(`[e2e:setup] ${msg}`);
}

async function waitTcp(port: number, label: string, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const s = createConnection({ port, host: "127.0.0.1" }, () => {
        s.destroy();
        resolve(true);
      });
      s.on("error", () => resolve(false));
    });
    if (ok) return;
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`timeout_${label}`);
}

async function waitHttp(url: string, timeoutMs = 90_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      const body = await res.text();
      if (res.ok) return body;
      last = `HTTP ${res.status}`;
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`serveur_injoignable:${url}:${last}`);
}

/** ICU 60 manquante → extraction locale du .deb Ubuntu (une seule fois, sans root). */
async function ensureIcuLibs(): Promise<string | null> {
  const marker = path.join(ICU_LIBS, "libicuuc.so.60");
  if (existsSync(marker)) return ICU_LIBS;
  const probe = spawnSync(path.join(EMBEDDED_NATIVE, "initdb"), ["--help"], { encoding: "utf8" });
  if (probe.status === 0) return null; // ICU système suffisante
  mkdirSync(ICU_LIBS, { recursive: true });
  const deb = path.join(ICU_LIBS, "libicu60.deb");
  const urls = [
    "http://archive.ubuntu.com/ubuntu/pool/main/i/icu/libicu60_60.2-3ubuntu3_amd64.deb",
    "http://security.ubuntu.com/ubuntu/pool/main/i/icu/libicu60_60.2-3ubuntu3.1_amd64.deb",
  ];
  let ok = false;
  for (const u of urls) {
    const r = await fetch(u);
    if (!r.ok) continue;
    writeFileSync(deb, Buffer.from(await r.arrayBuffer()));
    ok = true;
    break;
  }
  if (!ok) throw new Error("telechargement_icu60_impossible");
  const x = spawnSync("dpkg-deb", ["-x", deb, path.join(ICU_LIBS, "tmp")], { encoding: "utf8" });
  if (x.status !== 0) throw new Error(`extraction_icu60_echouee:${x.stderr}`);
  const extracted = path.join(ICU_LIBS, "tmp", "usr", "lib", "x86_64-linux-gnu");
  for (const f of [
    "libicuuc.so.60",
    "libicui18n.so.60",
    "libicudata.so.60",
    "libicutu.so.60",
    "libicuio.so.60",
    "libicutest.so.60",
  ]) {
    const from = path.join(extracted, f);
    if (existsSync(from)) spawnSync("cp", [from, path.join(ICU_LIBS, f)]);
  }
  rmSync(path.join(ICU_LIBS, "tmp"), { recursive: true, force: true });
  return existsSync(marker) ? ICU_LIBS : null;
}

function startEmbeddedPostgres() {
  const env = { ...process.env, ...(icuLibsUsed ? { LD_LIBRARY_PATH: icuLibsUsed } : {}) };
  rmSync(EMBEDDED_DATA, { recursive: true, force: true });
  mkdirSync(path.dirname(EMBEDDED_DATA), { recursive: true });
  const init = spawnSync(path.join(EMBEDDED_NATIVE, "initdb"), [
    "-D",
    EMBEDDED_DATA,
    "--auth=trust",
    "-E",
    "UTF8",
    "--no-locale",
    "-U",
    DB_USER,
  ], { stdio: "inherit", env });
  if (init.status !== 0) throw new Error("initdb_echoue");
  const ctl = spawnSync(
    path.join(EMBEDDED_NATIVE, "pg_ctl"),
    [
      "-D",
      EMBEDDED_DATA,
      "-o",
      `-p ${PG_PORT} -c shared_buffers=64MB -c max_connections=60`,
      "-l",
      path.join(process.cwd(), ".e2e", "pg.log"),
      "start",
    ],
    { stdio: "inherit", env },
  );
  if (ctl.status !== 0) throw new Error("pg_ctl_start_echoue");
  startedEmbedded = true;
}

function stopEmbeddedPostgres() {
  if (!startedEmbedded) return;
  const env = { ...process.env, ...(icuLibsUsed ? { LD_LIBRARY_PATH: icuLibsUsed } : {}) };
  const ctl = spawnSync(path.join(EMBEDDED_NATIVE, "pg_ctl"), ["-D", EMBEDDED_DATA, "stop"], { stdio: "inherit", env });
  if (ctl.status !== 0) {
    // Arrêt forcé si nécessaire — le cluster de test est jetable.
    spawnSync(path.join(EMBEDDED_NATIVE, "pg_ctl"), ["-D", EMBEDDED_DATA, "stop", "-m", "immediate"], { env });
  }
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv) {
  const res = spawnSync(cmd, args, { stdio: "inherit", env });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(" ")} echoue (code ${res.status})`);
}

// ——— Récepteur local des e-mails transactionnels (mission auth 2026-12) ———
// RESEND_BASE_URL pointe l'application vers ce récepteur : le connecteur
// Resend est « configuré » (verificationApplicable() = true) et les envois
// RÉELS du serveur de production sont enregistrés (objet JSON complet) dans
// .e2e/emails.json — aucune divulgation, aucun identifiant externe, aucune
// simulation : c'est le vrai code applicatif qui effectue les POST /emails.
let resendStub: Server | null = null;
const emailsFile = path.join(process.cwd(), ".e2e", "emails.json");

function startResendStub() {
  writeFileSync(emailsFile, "[]");
  resendStub = createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.startsWith("/emails")) {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString("latin1")));
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body || "{}") as { to?: string[] | string; subject?: string; html?: string };
        const to = Array.isArray(parsed.to) ? parsed.to.join(",") : String(parsed.to ?? "");
        const subject = String(parsed.subject ?? "");
        const html = String(parsed.html ?? "");
        if (!to || !subject) throw new Error("champs_manquants");
        const emails = JSON.parse(readFileSync(emailsFile, "utf8")) as unknown[];
        emails.push({ to, subject, html, at: new Date().toISOString() });
        writeFileSync(emailsFile, JSON.stringify(emails, null, 2));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: `stub-${emails.length}` }));
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "requete_invalide" }));
      }
    });
  });
  resendStub.listen(RESEND_STUB_PORT, "127.0.0.1");
}

export async function stopServerAndDb() {
  if (resendStub) {
    resendStub.close();
    resendStub = null;
  }
  if (server) {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 600));
    server.kill("SIGKILL");
    server = null;
  }
  stopEmbeddedPostgres();
  log("environnement arrêté");
}

export default async function globalSetup() {
  mkdirSync(path.join(process.cwd(), ".e2e"), { recursive: true });

  // 1 — Base de données dédiée
  let dbUrl: string;
  if (process.env.E2E_DATABASE_URL) {
    dbUrl = process.env.E2E_DATABASE_URL;
    log("base externe fournie (E2E_DATABASE_URL — la base doit exister)");
  } else {
    icuLibsUsed = await ensureIcuLibs();
    startEmbeddedPostgres();
    await waitTcp(PG_PORT, "postgres");
    const adminUrl = `postgresql://${DB_USER}@127.0.0.1:${PG_PORT}/postgres`;
    const { PrismaClient } = await import("@prisma/client");
    const admin = new PrismaClient({ datasourceUrl: adminUrl });
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${DB_NAME}" WITH TEMPLATE template0`);
    await admin.$disconnect();
    dbUrl = `postgresql://${DB_USER}@127.0.0.1:${PG_PORT}/${DB_NAME}`;
    log(`base ${DB_NAME} recréée (cluster embarqué)`);
  }

  // 2 — Migrations versionnées (aucune destruction : cluster de test neuf)
  const migrateEnv = { ...process.env, DATABASE_URL: dbUrl, DIRECT_URL: dbUrl };
  run("node", ["node_modules/prisma/build/index.js", "migrate", "deploy", "--schema", "prisma/schema.prisma"], migrateEnv);
  log("migrations appliquées (migrate deploy)");

  // 3 — Seed du catalogue d'offres (TRIAL / STANDARD / ENTREPRISE)
  run("node", ["e2e/seed-plans.mjs"], migrateEnv);

  // 3.5 — Récepteur local des e-mails transactionnels (aucun identifiant externe)
  startResendStub();
  await waitTcp(RESEND_STUB_PORT, "resend-stub");
  const resendStubUrl = `http://127.0.0.1:${RESEND_STUB_PORT}`;
  log(`récepteur e-mail prêt : ${resendStubUrl}`);

  // 4 — Serveur de production standalone
  const serverEntry = path.join(process.cwd(), ".next", "standalone", "server.js");
  if (!existsSync(serverEntry)) {
    throw new Error("build_absent: lancez `bun run build` avant les tests E2E");
  }
  const cronSecret = process.env.E2E_CRON_SECRET ?? "e2e-cron-secret-local";
  const baseURL = `http://127.0.0.1:${APP_PORT}`;
  server = spawn(process.execPath, [serverEntry], {
    cwd: path.join(process.cwd(), ".next", "standalone"),
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOSTNAME: "127.0.0.1",
      PORT: String(APP_PORT),
      DATABASE_URL: dbUrl,
      DIRECT_URL: dbUrl,
      // Origine canonique NON LOCALE (amont f6d87e7 : une APP_URL locale est
      // rejetée en production) — les liens e-mail sont bâties sur cette
      // origine canonique comme en production réelle ; le navigateur des
      // scénarios navigue ensuite par chemin relatif sur baseURL.
      APP_URL: "https://hesyd-e2e.test",
      PUBLIC_BASE_URL: "https://hesyd-e2e.test",
      CRON_SECRET: cronSecret,
      HESYD_STORAGE: "local", // repli développement explicite (HESYD_STORAGE, D24)
      DRIVE_ENCRYPTION_KEY: "e2e".repeat(32), // 64 hex — AES-256-GCM des secrets TOTP/Drive
      // D36 (audit §21) : secret de signature des liens fourni par
      // l'environnement — comme en production Vercel (LINK_SECRET), jamais
      // écrit sur le FS (lecture seule) ; valeur de test fixe et honnête.
      LINK_SECRET: "e2e-link-secret-local-0123456789abcdef",
      // Mission auth (2026-12) : connecteur Resend « configuré » vers le
      // récepteur local — la politique de vérification e-mail stricte
      // s'applique réellement (inscriptions sans session, connexion
      // verrouillée, e-mails réellement émis par le code de production).
      RESEND_API_KEY: "e2e-local-stub",
      RESEND_BASE_URL: resendStubUrl,
      RESEND_FROM: "HESYD ONE <notifications@hesyd-e2e.test>",
    },
    stdio: "inherit",
  });

  // 5 — Santé réelle avant de rendre la main
  const body = await waitHttp(`${baseURL}/api/health`);
  log(`serveur prêt : ${body}`);

  // 6 — Sonde IA honnête (D38) : l'étape INDEX du pipeline (et la
  // classification) n'existe que si un fournisseur répond VRAIMENT.
  // Sandbox : GLM via le SDK répond. CI publique : aucun identifiant — la
  // sonde échoue honnêtement et les scénarios adaptent leurs attentes à
  // la chaîne RÉELLE (sans INDEX). Jamais de succès simulé.
  const aiChatDisponible = await sonderChat();
  log(`sonde IA : ${aiChatDisponible ? "fournisseur répond (INDEX attendu)" : "ABSENT (attentes adaptées à la chaîne sans INDEX)"}`);
  writeFileSync(
    runtimeFile,
    JSON.stringify({ baseURL, controlUrl: dbUrl, cronSecret, resendStubUrl, aiChatDisponible } satisfies E2ERuntime, null, 2),
  );
}

/**
 * Sonde CHAT réelle, mêmes règles que src/lib/ai/provider.ts : Azure si
 * configuré (production), sinon tentative GLM via le SDK — en sandbox le SDK
 * répond, en CI publique sans identifiant il échoue honnêtement (false).
 * Les DEUX conventions d'environnement sont reconnues, comme le provider :
 * v1 du commanditaire (AZURE_ENDPOINT + AZURE_MODEL + AZURE_AI_API_KEY) ou
 * classique (AZURE_AI_FOUNDRY_ENDPOINT + _API_KEY + _DEPLOYMENT).
 */
async function sonderChat(): Promise<boolean> {
  const azureV1 =
    process.env.AZURE_ENDPOINT &&
    process.env.AZURE_MODEL &&
    (process.env.AZURE_AI_API_KEY || process.env.AZURE_AI_FOUNDRY_API_KEY);
  const azureClassique =
    process.env.AZURE_AI_FOUNDRY_ENDPOINT &&
    process.env.AZURE_AI_FOUNDRY_API_KEY &&
    process.env.AZURE_AI_FOUNDRY_DEPLOYMENT;
  if (azureV1 || azureClassique) {
    return true;
  }
  try {
    const { default: ZAI } = await import("z-ai-web-dev-sdk");
    const zai = await ZAI.create();
    const completion = await zai.chat.completions.create({
      messages: [{ role: "user", content: "Réponds exactement: OK" }],
      thinking: { type: "disabled" },
    });
    return Boolean((completion.choices[0]?.message?.content ?? "").trim());
  } catch {
    return false;
  }
}
