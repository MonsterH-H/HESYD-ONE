// Seed du catalogue d'offres pour la base de test E2E — mêmes valeurs que
// scripts/seed-plans.ts (source de vérité unique : cette copie sans bundler
// TypeScript tourne sous Node pur dans le harnais Playwright).
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();

const PLANS = [
  {
    code: "TRIAL",
    name: "Essai 14 jours",
    priceMonthlyCents: 0,
    maxUsers: 3,
    maxClients: 10,
    maxGroups: 20,
    monthlyDocuments: 200,
    monthlyCredits: 500,
    maxAutomations: 3,
    minIntervalMinutes: 60,
    groupCollection: false,
    dedicatedNumber: false,
  },
  {
    code: "STANDARD",
    name: "Standard",
    priceMonthlyCents: 8900,
    maxUsers: 10,
    maxClients: 50,
    maxGroups: 100,
    monthlyDocuments: 1500,
    monthlyCredits: 3000,
    maxAutomations: 10,
    minIntervalMinutes: 15,
    groupCollection: false,
    dedicatedNumber: false,
  },
  {
    code: "ENTREPRISE",
    name: "Entreprise",
    priceMonthlyCents: 29000,
    maxUsers: 50,
    maxClients: 500,
    maxGroups: 1000,
    monthlyDocuments: 10000,
    monthlyCredits: 20000,
    maxAutomations: 50,
    minIntervalMinutes: 5,
    groupCollection: true,
    dedicatedNumber: true,
  },
];

for (const plan of PLANS) {
  await db.plan.upsert({ where: { code: plan.code }, create: plan, update: {} });
}
console.log(`[e2e:seed] plans crees : ${PLANS.map((p) => p.code).join(" / ")}`);
await db.$disconnect();
