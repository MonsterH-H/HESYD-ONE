"use client";

/**
 * Note typographique (audit UI — échelle registre) : le badge d'espace du
 * header (« OPÉRATEUR / PLATEFORME », sur-titre majuscule espacé, non
 * interactif) utilise volontairement un micro-label de 10,5 px hors échelle.
 */

import { useEffect, useCallback, useRef, useState } from "react";
import { useAppStore, type ViewId, type AdminTab } from "@/store/app";
import { useI18n } from "@/lib/i18n";
import { OverviewView } from "@/components/views/overview-view";
import { ClientsView } from "@/components/views/clients-view";
import { GroupsView } from "@/components/views/groups-view";
import { FilesView } from "@/components/views/files-view";
import { InboxView } from "@/components/views/inbox-view";
import { AssistantView } from "@/components/views/assistant-view";
import { DeliverablesView } from "@/components/views/deliverables-view";
import { FinancesView } from "@/components/views/finances-view";
import { AutomationsView } from "@/components/views/automations-view";
import { ApprovalsView } from "@/components/views/approvals-view";
import { ImportsView } from "@/components/views/imports-view";
import { AdminView } from "@/components/views/admin-view";
import { PlatformView } from "@/components/views/platform-view";
import { CommandPalette } from "@/components/app/command-palette";
import { OnboardingWizard } from "@/components/onboarding-wizard";
import { NotificationsMenu } from "@/components/app/notifications-menu";
import { ProfileDialog } from "@/components/app/profile-dialog";
import { HesydMark } from "@/components/app/hesyd-mark";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ThemeToggle } from "@/components/app/theme-toggle";
import { refreshCredits } from "@/store/app";
import { Badge } from "@/components/ui/badge";
import {
  LayoutDashboard, FolderKanban, MessagesSquare, FileStack, Inbox, Sparkles,
  FileOutput, CalendarClock, Stamp, UploadCloud, Users, Blocks, BadgeEuro,
  ScrollText, Settings2, LogOut, FileText, ShieldCheck, Building2, BrainCircuit, Wallet,
  Menu, MoreHorizontal,
} from "lucide-react";

type NavItem = { id: ViewId; key: string; icon: React.ComponentType<{ className?: string }>; tab?: AdminTab };

/** Espace documents — vue quotidienne, tous les rôles. */
const DOC_NAV: NavItem[] = [
  { id: "overview", key: "nav.overview", icon: LayoutDashboard },
  { id: "clients", key: "nav.clients", icon: FolderKanban },
  { id: "groups", key: "nav.groups", icon: MessagesSquare },
  { id: "files", key: "nav.files", icon: FileStack },
  { id: "inbox", key: "nav.inbox", icon: Inbox },
  { id: "assistant", key: "nav.assistant", icon: Sparkles },
  { id: "deliverables", key: "nav.deliverables", icon: FileOutput },
  { id: "finances", key: "nav.finances", icon: Wallet },
  { id: "automations", key: "nav.automations", icon: CalendarClock },
  { id: "approvals", key: "nav.approvals", icon: Stamp },
  { id: "imports", key: "nav.imports", icon: UploadCloud },
];

/** Console opérateur — réservée aux rôles PROPRIÉTAIRE / ADMINISTRATEUR. */
const ADMIN_NAV: NavItem[] = [
  { id: "admin", key: "admin.team", icon: Users, tab: "team" },
  { id: "admin", key: "admin.integrations", icon: Blocks, tab: "integrations" },
  { id: "admin", key: "admin.subscription", icon: BadgeEuro, tab: "subscription" },
  { id: "admin", key: "admin.audit", icon: ScrollText, tab: "logs" },
  { id: "admin", key: "admin.security", icon: BrainCircuit, tab: "security" },
  { id: "admin", key: "admin.settings", icon: Settings2, tab: "settings" },
];

/** Destinations essentielles de la barre inférieure mobile (mission UX §5.2) :
 *  quatre vues du quotidien + « Plus » qui ouvre le panneau complet. */
const MOBILE_BAR: NavItem[] = [
  { id: "overview", key: "nav.bar.overview", icon: LayoutDashboard },
  { id: "files", key: "nav.bar.files", icon: FileStack },
  { id: "inbox", key: "nav.bar.inbox", icon: Inbox },
  { id: "assistant", key: "nav.bar.assistant", icon: Sparkles },
];

/**
 * Bloc crédits — nombre + jauge sur le quota RÉEL du plan (audit UI P1).
 * Partagé barre latérale (jauge 6 px) / navigation mobile (jauge fine 4 px).
 * ARIA complet : bornes 0..total, valeur restante, libellé et équivalent
 * textuel (title « N crédits ») — jamais de jauge mensongère sans plan connu.
 */
function BlocCredits({ fine = false }: { fine?: boolean }) {
  const session = useAppStore((s) => s.session);
  const { t } = useI18n();
  const credits = session?.credits ?? 0;
  const total = session?.planMonthlyCredits ?? 0;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[12px]">
        <span className="text-muted-foreground">{t("common.credits")}</span>
        <span className="tnum font-display font-semibold">{credits}</span>
      </div>
      {total > 0 && (
        <div
          className={`rounded-full bg-secondary overflow-hidden ${fine ? "h-1" : "h-1.5"}`}
          role="progressbar"
          aria-label={t("overview.stat.credits")}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={credits}
          title={`${credits} ${t("common.credits")}`}
        >
          <div
            className="h-full rounded-full bg-cachet transition-[width] duration-300"
            style={{ width: `${Math.max(2, Math.min(100, (credits / total) * 100))}%` }}
          />
        </div>
      )}
    </div>
  );
}

export function AppShell() {
  const session = useAppStore((s) => s.session);
  const view = useAppStore((s) => s.view);
  const space = useAppStore((s) => s.space);
  const adminTab = useAppStore((s) => s.adminTab);
  const setView = useAppStore((s) => s.setView);
  const setSpace = useAppStore((s) => s.setSpace);
  const setAdminTab = useAppStore((s) => s.setAdminTab);
  const setProfileOpen = useAppStore((s) => s.setProfileOpen);
  const logout = useAppStore((s) => s.logout);
  const setPaletteOpen = useAppStore((s) => s.setPaletteOpen);
  const setOnboardingOpen = useAppStore((s) => s.setOnboardingOpen);
  const refreshSession = useAppStore((s) => s.refreshSession);
  const onboardingOpen = useAppStore((s) => s.onboardingOpen);
  const { t } = useI18n();

  const onboardingDismissedRef = useRef(false);
  // Panneau de navigation mobile (mission UX §5.1) — Sheet latéral réel :
  // clic extérieur, Échap et piège de focus gérés par Radix Dialog.
  const [menuOpen, setMenuOpen] = useState(false);
  const checkOnboarding = useCallback(async () => {
    // L'assistant de démarrage n'ouvre que pour les rôles capables de réaliser
    // les étapes (audit UI P2 — un LECTEUR voyait 4 étapes vouées au 403).
    // Garde anti-réouverture : après fermeture explicite, il ne revient pas
    // tant que la page n'est pas rechargée (session refresh ne le rouvre pas).
    if (!session || !(session.role === "PROPRIETAIRE" || session.role === "ADMINISTRATEUR")) return;
    if (onboardingDismissedRef.current) return;
    try {
      const res = await fetch("/api/dashboard", { cache: "no-store" });
      const data = await res.json();
      const ob = data.onboarding as Record<string, boolean> | null;
      if (ob && !(ob.clientCreated && ob.groupCreated && ob.storageConnected && ob.firstDocArchived)) {
        setOnboardingOpen(true);
      }
    } catch {
      // État suivant : le tableau de bord affichera les étapes manquantes
    }
  }, [setOnboardingOpen, session]);

  useEffect(() => {
    checkOnboarding();
    const interval = setInterval(() => refreshCredits(), 60000);
    return () => clearInterval(interval);
  }, [checkOnboarding]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [setPaletteOpen]);

  const trialEnds = session?.organization.trialEndsAt ? new Date(session.organization.trialEndsAt) : null;
  const isTrial = session?.organization.status === "TRIAL";

  // Console opérateur : accessible uniquement aux rôles PROPRIÉTAIRE / ADMINISTRATEUR.
  const canAdmin = session?.role === "PROPRIETAIRE" || session?.role === "ADMINISTRATEUR";
  // Console plateforme : exploitant uniquement (au-dessus des organisations).
  const isPlatformAdmin = session?.isPlatformAdmin === true;
  const espaceActif: "documents" | "operator" | "platform" =
    space === "platform" && isPlatformAdmin ? "platform" : space === "operator" && canAdmin ? "operator" : "documents";
  const NAV = espaceActif === "operator" ? ADMIN_NAV : DOC_NAV;

  const titreActif =
    espaceActif === "platform"
      ? t("platform.title")
      : espaceActif === "operator" && view === "admin"
        ? t(ADMIN_NAV.find((n) => n.tab === adminTab)?.key ?? "admin.team")
        : t(DOC_NAV.find((n) => n.id === view)?.key ?? "nav.overview");

  // Titre d'onglet du navigateur par vue (SPA — résiduel §16.6) : reflète l'espace
  // et la vue actifs sans rechargement ; au démontage (déconnexion), retour au
  // titre des métadonnées du layout pour la landing/l'authentification.
  useEffect(() => {
    document.title = `${titreActif} — HESYD ONE`;
    return () => {
      document.title = "HESYD ONE — Agent documentaire";
    };
  }, [titreActif]);

  return (
    <div className="min-h-screen flex flex-col bg-background">
      <div className="flex flex-1">
        {/* Colonne de navigation — registre */}
        <nav aria-label={t("nav.mainNav")} className="hidden md:flex w-60 shrink-0 flex-col border-r bg-background sticky top-0 h-screen">
          <div className="px-5 py-5">
            <div className="flex items-center gap-2.5">
              <HesydMark className="h-8 w-8" />
              <div>
                <div className="font-display text-[15px] leading-tight font-semibold">HESYD ONE</div>
                <div className="text-[11px] text-muted-foreground tnum">{session?.organization.name}</div>
              </div>
            </div>
          </div>

          {/* Console plateforme — espace exploitant, au-dessus des organisations */}
          {isPlatformAdmin && (
            <div className="px-3 pb-3">
              <button
                onClick={() => setView("platform")}
                aria-current={espaceActif === "platform" ? "page" : undefined}
                className={`w-full flex items-center gap-2.5 rounded-md px-2.5 py-2.5 min-h-11 text-[13.5px] transition-colors ${
                  espaceActif === "platform"
                    ? "bg-secondary text-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground hover:bg-secondary/60"
                }`}
              >
                <Building2 className="h-4 w-4 shrink-0" />
                <span className="truncate">{t("nav.platform")}</span>
                {espaceActif === "platform" && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-cachet" aria-hidden="true" />}
              </button>
            </div>
          )}

          {isPlatformAdmin && <Separator />}

          {/* Les deux espaces — commutateur explicite (groupe exclusif, pas des
              onglets : le contenu n'est pas un tabpanel dédié) */}
          <div className="px-5 py-4">
            <div
              role="group"
              aria-label={t("space.switcher")}
              className="grid grid-cols-2 gap-0 rounded-md border border-bordure bg-papier-creuse p-0.5"
            >
              <button
                aria-pressed={espaceActif === "documents"}
                onClick={() => setSpace("documents")}
                className={`flex items-center justify-center gap-1.5 rounded-[4px] px-2 py-1.5 text-meta font-medium transition-colors ${
                  espaceActif === "documents" ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                {t("space.documents")}
              </button>
              {canAdmin && (
                <button
                  aria-pressed={espaceActif === "operator"}
                  onClick={() => setSpace("operator")}
                  className={`flex items-center justify-center gap-1.5 rounded-[4px] px-2 py-1.5 text-meta font-medium transition-colors ${
                    espaceActif === "operator" ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("space.operator")}
                </button>
              )}
            </div>
          </div>

          <Separator />
          <ul className="flex-1 py-2 scroll-fin overflow-y-auto">
            {NAV.map((item) => {
              const actif = item.tab
                ? view === "admin" && adminTab === item.tab
                : espaceActif === "documents" && view === item.id;
              return (
                <li key={item.key}>
                  <button
                    onClick={() => (item.tab ? setAdminTab(item.tab!) : setView(item.id))}
                    aria-current={actif ? "page" : undefined}
                    className={`w-full flex items-center gap-2.5 px-5 py-2.5 text-[13.5px] transition-colors ${
                      actif ? "bg-secondary text-foreground font-medium" : "text-muted-foreground hover:text-foreground hover:bg-secondary/60"
                    }`}
                  >
                    <item.icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{t(item.key)}</span>
                    {actif && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-cachet" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
          <Separator />
          <div className="p-4">
            <BlocCredits />
            <div className="flex items-center justify-between gap-2 mt-3">
              <button
                type="button"
                onClick={() => setProfileOpen(true)}
                className="flex min-w-0 items-center gap-2 rounded-md px-1 py-1 -mx-1 text-left hover:bg-secondary/60 transition-colors"
                aria-label={t("profile.open")}
                title={t("profile.open")}
              >
                {session?.user.avatarUrl ? (
                  <img
                    src={session.user.avatarUrl}
                    alt=""
                    className="h-6 w-6 rounded-full border border-bordure object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-bordure bg-papier-leve font-display text-[10px] uppercase"
                  >
                    {(session?.user.name ?? "?").slice(0, 1)}
                  </span>
                )}
                <span className="text-[12px] text-muted-foreground truncate">{session?.user.name}</span>
              </button>
              <Button variant="ghost" size="icon" onClick={logout} aria-label={t("common.logout")} title={t("common.logout")}>
                <LogOut className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </nav>

        {/* Contenu */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Fond opaque : design/system.md interdit le glassmorphism (le voile
              95 % + blur rendait le header irrégulier au scroll). */}
          <header className="sticky top-0 z-30 bg-background border-b">
            <div className="flex items-center gap-3 px-4 md:px-8 h-14">
              {/* Menu mobile (mission UX §5.1) — ouvre le panneau latéral complet. */}
              <Button
                variant="ghost"
                size="icon"
                className="md:hidden h-11 w-11 min-h-11 -ml-2"
                onClick={() => setMenuOpen(true)}
                aria-label={t("nav.menu")}
                aria-expanded={menuOpen}
              >
                <Menu className="h-5 w-5" aria-hidden="true" />
              </Button>
              <div className="flex items-center gap-2 min-w-0">
                {(espaceActif === "operator" || espaceActif === "platform") && (
                  <Badge variant="outline" className="hidden sm:inline-flex font-normal text-[10.5px] uppercase tracking-[0.08em] shrink-0">
                    {espaceActif === "platform" ? t("platform.badge") : t("space.operator.badge")}
                  </Badge>
                )}
                <h1 className="font-display text-section font-semibold truncate">{titreActif}</h1>
              </div>
              <div className="ml-auto flex items-center gap-1.5">
                {isTrial && trialEnds && (
                  <Badge variant="outline" className="hidden sm:inline-flex font-normal text-[11px] tnum">
                    {t("admin.trialBanner").replace("{date}", trialEnds.toLocaleDateString())}
                  </Badge>
                )}
                <Button variant="ghost" size="sm" className="h-8 text-[12px] text-muted-foreground" onClick={() => setPaletteOpen(true)}>
                  <kbd className="font-sans text-[11px]">{t("common.palette.hint")}</kbd>
                </Button>
                <NotificationsMenu />
                <ThemeToggle />
                {/* Profil accessible sur mobile (audit UI) — même ProfileDialog que
                    la barre latérale ; cible tactile 44 px. */}
                <button
                  type="button"
                  onClick={() => setProfileOpen(true)}
                  className="flex md:hidden h-11 w-11 min-h-11 items-center justify-center rounded-md transition-colors hover:bg-secondary/60"
                  aria-label={t("profile.open")}
                  title={t("profile.open")}
                >
                  {session?.user.avatarUrl ? (
                    <img
                      src={session.user.avatarUrl}
                      alt=""
                      className="h-8 w-8 rounded-full border border-bordure object-cover"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="flex h-8 w-8 items-center justify-center rounded-full border border-bordure bg-papier-leve font-display text-[10px] uppercase"
                    >
                      {(session?.user.name ?? "?").slice(0, 1)}
                    </span>
                  )}
                </button>
              </div>
            </div>
          </header>

          <main
            key={`${espaceActif}-${view}`}
            className="vue-entree flex-1 px-4 md:px-8 pt-6 pb-[calc(6rem+env(safe-area-inset-bottom))] md:pb-6 md:py-6 w-full max-w-[1400px]"
          >
            {espaceActif === "documents" && (
              <>
                {view === "overview" && <OverviewView />}
                {view === "clients" && <ClientsView />}
                {view === "groups" && <GroupsView />}
                {view === "files" && <FilesView />}
                {view === "inbox" && <InboxView />}
                {view === "assistant" && <AssistantView />}
                {view === "deliverables" && <DeliverablesView />}
                {view === "finances" && <FinancesView />}
                {view === "automations" && <AutomationsView />}
                {view === "approvals" && <ApprovalsView />}
                {view === "imports" && <ImportsView />}
              </>
            )}
            {espaceActif === "operator" && view === "admin" && <AdminView />}
            {espaceActif === "platform" && view === "platform" && <PlatformView />}
          </main>

          <footer className="mt-auto border-t px-4 md:px-8 py-3 text-meta text-muted-foreground flex flex-wrap gap-x-3 gap-y-1">
            <span className="font-display">HESYD ONE</span>
            <span aria-hidden="true">·</span>
            <span>{session?.organization.name}</span>
            <span aria-hidden="true">·</span>
            <span className="tnum">{t("landing.footer.line2")}</span>
          </footer>
        </div>
      </div>


      {/* ————— Navigation mobile (mission UX §5) ————— */}

      {/* Barre inférieure : quatre destinations essentielles + « Plus ».
          Cible tactile 44 px minimum, safe-area iOS respectée, aucun doublon
          d'actions avec le panneau (le panneau porte le reste des sections). */}
      <nav
        aria-label={t("nav.mainNav")}
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-background border-t"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <ul className="grid grid-cols-5">
          {MOBILE_BAR.map((item) => {
            const actif = espaceActif === "documents" && view === item.id;
            return (
              <li key={item.key} className="flex">
                <button
                  onClick={() => setView(item.id)}
                  aria-current={actif ? "page" : undefined}
                  className={`flex-1 flex flex-col items-center justify-center gap-1 min-h-14 py-1.5 text-meta ${
                    actif ? "text-foreground font-medium" : "text-muted-foreground"
                  }`}
                >
                  <item.icon className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
                  <span className="truncate max-w-full px-1">{t(item.key)}</span>
                  {actif && <span className="h-1 w-1 rounded-full bg-cachet" aria-hidden="true" />}
                </button>
              </li>
            );
          })}
          <li className="flex">
            <button
              onClick={() => setMenuOpen(true)}
              aria-expanded={menuOpen}
              aria-haspopup="dialog"
              className="flex-1 flex flex-col items-center justify-center gap-1 min-h-14 py-1.5 text-meta text-muted-foreground"
            >
              <MoreHorizontal className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
              <span className="truncate max-w-full px-1">{t("nav.more")}</span>
            </button>
          </li>
        </ul>
      </nav>

      {/* Panneau latéral mobile — remplace l'empilement d'en-têtes : espaces,
          crédits, sections complètes, profil et déconnexion. Sheet Radix :
          clic extérieur, Échap, piège de focus et verrou de défilement natifs. */}
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent side="left" className="w-[17.5rem] max-w-[85vw] p-0 gap-0 overflow-y-auto">
          <SheetHeader className="px-5 pt-5 pb-3 text-left">
            <SheetTitle className="flex items-center gap-2.5">
              <HesydMark className="h-8 w-8" />
              <span className="font-display text-[15px] leading-tight font-semibold">HESYD ONE</span>
            </SheetTitle>
            <p className="text-[11px] text-muted-foreground tnum truncate">{session?.organization.name}</p>
          </SheetHeader>
          <Separator />

          {/* Commutateur d'espaces (même groupe exclusif que la barre latérale) */}
          <div className="px-5 py-4">
            <div
              role="group"
              aria-label={t("space.switcher")}
              className="grid grid-cols-2 gap-0 rounded-md border border-bordure bg-papier-creuse p-0.5"
            >
              <button
                aria-pressed={espaceActif === "documents"}
                onClick={() => setSpace("documents")}
                className={`flex items-center justify-center gap-1.5 rounded-[4px] px-2 py-2 text-meta font-medium transition-colors ${
                  espaceActif === "documents" ? "bg-card shadow-sm" : "text-muted-foreground"
                }`}
              >
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                {t("space.documents")}
              </button>
              {canAdmin && (
                <button
                  aria-pressed={espaceActif === "operator"}
                  onClick={() => setSpace("operator")}
                  className={`flex items-center justify-center gap-1.5 rounded-[4px] px-2 py-2 text-meta font-medium transition-colors ${
                    espaceActif === "operator" ? "bg-card shadow-sm" : "text-muted-foreground"
                  }`}
                >
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {t("space.operator")}
                </button>
              )}
            </div>
            {isPlatformAdmin && (
              <button
                onClick={() => setView("platform")}
                aria-current={espaceActif === "platform" ? "page" : undefined}
                className={`mt-2.5 w-full flex items-center gap-2.5 rounded-md px-2.5 py-2.5 min-h-11 text-[13.5px] transition-colors ${
                  espaceActif === "platform"
                    ? "bg-secondary text-foreground font-medium"
                    : "text-muted-foreground hover:text-foreground hover:bg-secondary/60"
                }`}
              >
                <Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{t("nav.platform")}</span>
                {espaceActif === "platform" && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-cachet" aria-hidden="true" />}
              </button>
            )}
          </div>
          <Separator />

          {/* Crédits réels du plan (même bloc que la barre latérale) */}
          <div className="px-5 pt-4 pb-3">
            <BlocCredits />
          </div>
          <Separator />

          {/* Sections complètes — mêmes conventions aria-current que la barre latérale */}
          <nav aria-label={t("nav.sections")} className="py-2">
            <ul>
              {NAV.map((item) => {
                const actif = item.tab
                  ? view === "admin" && adminTab === item.tab
                  : espaceActif === "documents" && view === item.id;
                return (
                  <li key={item.key}>
                    <button
                      onClick={() => {
                        if (item.tab) setAdminTab(item.tab!);
                        else setView(item.id);
                        setMenuOpen(false);
                      }}
                      aria-current={actif ? "page" : undefined}
                      className={`w-full flex items-center gap-2.5 px-5 py-2.5 min-h-11 text-[13.5px] transition-colors ${
                        actif ? "bg-secondary text-foreground font-medium" : "text-muted-foreground hover:text-foreground hover:bg-secondary/60"
                      }`}
                    >
                      <item.icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span className="truncate">{t(item.key)}</span>
                      {actif && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-cachet" aria-hidden="true" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
          <Separator />

          {/* Profil + déconnexion (zone basse du panneau) */}
          <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setProfileOpen(true);
                }}
                className="flex min-w-0 items-center gap-2 rounded-md px-1 py-1 -mx-1 text-left hover:bg-secondary/60 transition-colors min-h-11"
                aria-label={t("profile.open")}
                title={t("profile.open")}
              >
                {session?.user.avatarUrl ? (
                  <img
                    src={session.user.avatarUrl}
                    alt=""
                    className="h-6 w-6 rounded-full border border-bordure object-cover"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-bordure bg-papier-leve font-display text-[10px] uppercase"
                  >
                    {(session?.user.name ?? "?").slice(0, 1)}
                  </span>
                )}
                <span className="text-[12px] text-muted-foreground truncate">{session?.user.name}</span>
              </button>
              <Button
                variant="ghost"
                size="icon"
                className="h-11 w-11 min-h-11"
                onClick={() => {
                  setMenuOpen(false);
                  void logout();
                }}
                aria-label={t("common.logout")}
                title={t("common.logout")}
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>

      <CommandPalette />
      <OnboardingWizard
        open={onboardingOpen}
        onOpenChange={(open) => {
          if (!open) onboardingDismissedRef.current = true;
          setOnboardingOpen(open);
        }}
      />
      <ProfileDialog />
    </div>
  );
}
