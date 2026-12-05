import { lazy, Suspense } from "react";
import { Plug } from "lucide-react";
import { AdminOnly } from "../components/AdminGate";

const TerminalInner = lazy(() => import("./TerminalInner"));

export default function TerminalPage() {
  return (
    <AdminOnly>
      <Suspense fallback={
        <div className="flex h-full items-center justify-center gap-2 text-sm text-slate-400">
          <Plug size={16} className="animate-pulse" /> Loading terminal…
        </div>
      }>
        <TerminalInner />
      </Suspense>
    </AdminOnly>
  );
}
