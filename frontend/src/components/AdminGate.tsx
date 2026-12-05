import { ReactNode } from "react";
import { Lock } from "lucide-react";
import { useAuth } from "../store/auth";

/** Shows a notice when Samba administration is disabled server-side.
 *  Read-only content (children) still renders; mutating controls should
 *  check `sambaAdminEnabled` themselves and disable accordingly. */
export function AdminDisabledBanner() {
  const { sambaAdminEnabled } = useAuth();
  if (sambaAdminEnabled) return null;
  return (
    <div className="flex items-start gap-3 rounded-xl border border-amber-300/60 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
      <Lock size={16} className="mt-0.5 shrink-0" />
      <div>
        <b>Administration is disabled.</b> This portal is running in its default
        read-only mode for Samba. To enable share, user and service management, set{" "}
        <code className="rounded bg-amber-100 px-1 dark:bg-amber-500/20">
          PINAS_SAMBA_ADMIN_ENABLED=true
        </code>{" "}
        in the server configuration and restart the portal service. Your Samba server
        is never modified unless you opt in.
      </div>
    </div>
  );
}

export function AdminOnly({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  if (!user?.is_admin) {
    return (
      <div className="p-8 text-center text-sm text-slate-400">
        This section requires an administrator account.
      </div>
    );
  }
  return <>{children}</>;
}
