import { ReactNode, useEffect, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  Activity, BarChart3, ChevronLeft, FolderOpen, FolderGit2, Folders, HardDrive,
  Heart, History, Home, Image, Info, KeyRound, ListOrdered, Lock, LogOut, Menu,
  Moon, Network, Palette, ScrollText, Search, Server, Settings, Share2, Shield,
  Sun, SunMoon, TerminalSquare, User as UserIcon, Users, X,
} from "lucide-react";
import { useAuth } from "../store/auth";
import { useTheme, Theme } from "../store/theme";
import { Dropdown } from "./ui";

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  admin?: boolean;
  end?: boolean;
}

interface NavSection {
  title: string;
  items: NavItem[];
}

const SECTIONS: NavSection[] = [
  {
    title: "Personal",
    items: [
      { to: "/", label: "Dashboard", icon: <Home size={17} />, end: true },
      { to: "/files", label: "My Files", icon: <FolderOpen size={17} /> },
      { to: "/photos", label: "Photos & Videos", icon: <Image size={17} /> },
      { to: "/favorites", label: "Favorites", icon: <Heart size={17} /> },
      { to: "/recent", label: "Recent Files", icon: <History size={17} /> },
      { to: "/shared", label: "Shared Folders", icon: <Share2 size={17} /> },
    ],
  },
  {
    title: "Storage",
    items: [
      { to: "/storage/disks", label: "Disks & Volumes", icon: <HardDrive size={17} /> },
      { to: "/storage/analyzer", label: "Storage Analyzer", icon: <BarChart3 size={17} /> },
      { to: "/storage/largest-files", label: "Largest Files", icon: <ListOrdered size={17} /> },
      { to: "/storage/largest-folders", label: "Largest Folders", icon: <Folders size={17} /> },
    ],
  },
  {
    title: "Administration",
    items: [
      { to: "/admin/shares", label: "Samba Shares", icon: <FolderGit2 size={17} />, admin: true },
      { to: "/admin/users", label: "Users & Groups", icon: <Users size={17} />, admin: true },
      { to: "/admin/permissions", label: "Permissions", icon: <KeyRound size={17} />, admin: true },
      { to: "/admin/samba-config", label: "Samba Configuration", icon: <Server size={17} />, admin: true },
      { to: "/admin/connections", label: "Active Connections", icon: <Network size={17} />, admin: true },
      { to: "/admin/system", label: "System & Logs", icon: <ScrollText size={17} />, admin: true },
    ],
  },
  {
    title: "Settings",
    items: [
      { to: "/settings/appearance", label: "Appearance", icon: <Palette size={17} /> },
      { to: "/settings/application", label: "Application", icon: <Settings size={17} /> },
      { to: "/settings/security", label: "Security", icon: <Shield size={17} /> },
      { to: "/settings/scanning", label: "Storage Scans", icon: <Activity size={17} /> },
      { to: "/settings/about", label: "About", icon: <Info size={17} /> },
    ],
  },
  {
    title: "Tools",
    items: [
      { to: "/admin/terminal", label: "Terminal", icon: <TerminalSquare size={17} />, admin: true },
    ],
  },
];

function ThemeIcon({ theme }: { theme: Theme }) {
  if (theme === "dark") return <Moon size={17} />;
  if (theme === "light") return <Sun size={17} />;
  return <SunMoon size={17} />;
}

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout, sambaAdminEnabled } = useAuth();
  const { theme, setTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [search, setSearch] = useState("");

  useEffect(() => setMobileOpen(false), [location.pathname]);

  const cycleTheme = () =>
    setTheme(theme === "light" ? "dark" : theme === "dark" ? "system" : "light");

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (search.trim()) navigate(`/files?search=${encodeURIComponent(search.trim())}`);
  };

  const visibleSections = SECTIONS.map((s) => ({
    ...s,
    items: s.items.filter((i) => !i.admin || user?.is_admin),
  })).filter((s) => s.items.length > 0);

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center gap-2.5 border-b border-slate-200 px-4 dark:border-slate-800">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-600 text-white">
          <HardDrive size={17} />
        </div>
        {!collapsed && (
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">Pi NAS Portal</div>
            <div className="truncate text-[10px] uppercase tracking-wider text-slate-400">
              Private Cloud
            </div>
          </div>
        )}
        <button className="ml-auto hidden text-slate-400 hover:text-slate-600 lg:block dark:hover:text-slate-200"
          onClick={() => setCollapsed((c) => !c)} aria-label="Collapse sidebar">
          <ChevronLeft size={16} className={`transition-transform ${collapsed ? "rotate-180" : ""}`} />
        </button>
        <button className="ml-auto text-slate-400 lg:hidden" onClick={() => setMobileOpen(false)}
          aria-label="Close menu">
          <X size={18} />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-3">
        {visibleSections.map((section) => (
          <div key={section.title} className="mb-4">
            {!collapsed && (
              <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                {section.title}
              </div>
            )}
            {section.items.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.end}
                title={collapsed ? item.label : undefined}
                className={({ isActive }) =>
                  `mb-0.5 flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm transition
                   ${isActive
                     ? "bg-accent-600/10 font-medium text-accent-600 dark:bg-accent-500/15 dark:text-accent-300"
                     : "text-slate-600 hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-slate-800/70"}`
                }>
                <span className="shrink-0">{item.icon}</span>
                {!collapsed && <span className="truncate">{item.label}</span>}
                {!collapsed && item.admin && !sambaAdminEnabled && (
                  <Lock size={11} className="ml-auto shrink-0 text-slate-300 dark:text-slate-600" />
                )}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>

      {!collapsed && (
        <div className="border-t border-slate-200 p-3 text-[10px] text-slate-400 dark:border-slate-800">
          Samba admin: {sambaAdminEnabled ? "enabled" : "read-only"}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex h-full">
      {/* Desktop sidebar */}
      <aside className={`hidden shrink-0 border-r border-slate-200 bg-white transition-all
        dark:border-slate-800 dark:bg-slate-900 lg:block ${collapsed ? "w-[68px]" : "w-60"}`}>
        {sidebar}
      </aside>
      {/* Mobile sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-slate-950/50" onClick={() => setMobileOpen(false)} />
          <aside className="absolute left-0 top-0 h-full w-64 bg-white shadow-pop dark:bg-slate-900 animate-fade-in">
            {sidebar}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar (padded below the device notch/status bar) */}
        <header className="safe-top-fallback flex min-h-14 shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-3 sm:px-4 dark:border-slate-800 dark:bg-slate-900">
          <button className="text-slate-500 lg:hidden" onClick={() => setMobileOpen(true)}
            aria-label="Open menu">
            <Menu size={19} />
          </button>
          <form onSubmit={submitSearch} className="relative min-w-0 max-w-md flex-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Search files…" enterKeyHint="search"
              className="input py-1.5 pl-9 text-sm" />
          </form>
          <div className="ml-auto flex items-center gap-1.5">
            <button onClick={cycleTheme} title={`Theme: ${theme}`}
              className="rounded-lg p-2 text-slate-500 hover:bg-slate-200/60 dark:text-slate-300 dark:hover:bg-slate-800">
              <ThemeIcon theme={theme} />
            </button>
            <Dropdown
              trigger={
                <button className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-200/60 dark:hover:bg-slate-800">
                  <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent-600/15 text-xs font-semibold text-accent-600 dark:text-accent-300">
                    {(user?.display_name || user?.username || "?").slice(0, 2).toUpperCase()}
                  </span>
                  <span className="hidden text-sm font-medium sm:block">
                    {user?.display_name || user?.username}
                  </span>
                </button>
              }
              items={[
                { label: user?.is_admin ? "Administrator" : "Standard user",
                  icon: <UserIcon size={15} />, disabled: true },
                { divider: true, label: "" },
                { label: "Security settings", icon: <Shield size={15} />,
                  onClick: () => navigate("/settings/security") },
                { label: "Sign out", icon: <LogOut size={15} />, danger: true,
                  onClick: () => void logout() },
              ]}
            />
          </div>
        </header>

        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</main>
      </div>
    </div>
  );
}
