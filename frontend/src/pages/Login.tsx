import { FormEvent, useState } from "react";
import { HardDrive, Lock, UserCheck } from "lucide-react";
import { ApiError } from "../api/client";
import { useAuth } from "../store/auth";
import { Button, Field, Input } from "../components/ui";

export default function Login() {
  const { login, setup, setupWithSystemAccount, setupRequired, authProvider,
    pamAvailable } = useAuth();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // When PAM is the configured provider, the wizard can bootstrap from an
  // existing Linux/Samba account instead of creating a portal-only one.
  const useSystemAccount = setupRequired && authProvider === "pam" && pamAvailable;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (setupRequired && !useSystemAccount && password !== confirm) {
      setError("Passwords do not match");
      return;
    }
    setBusy(true);
    try {
      if (setupRequired) {
        if (useSystemAccount) await setupWithSystemAccount(username, password);
        else await setup(username, password, displayName);
      } else {
        await login(username, password);
      }
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="safe-top-fallback flex min-h-full items-center justify-center bg-gradient-to-br from-slate-100 via-slate-50 to-accent-50 p-4 dark:from-slate-950 dark:via-slate-950 dark:to-accent-950/30">
      <div className="card w-full max-w-sm p-8 shadow-pop animate-slide-up">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-600 text-white shadow-lg">
            <HardDrive size={24} />
          </div>
          <h1 className="text-lg font-semibold">Pi NAS Portal</h1>
          <p className="text-xs text-slate-400">
            {setupRequired
              ? useSystemAccount
                ? "Sign in with your existing Pi account to finish setup"
                : "Create the administrator account to finish setup"
              : "Sign in to your private cloud"}
          </p>
        </div>
        {useSystemAccount && (
          <div className="mb-4 flex items-start gap-2 rounded-lg bg-accent-50 px-3 py-2.5 text-xs text-accent-800 dark:bg-accent-950/50 dark:text-accent-300">
            <UserCheck size={15} className="mt-0.5 shrink-0" />
            <span>
              Use the same username and password you use for this Pi and your
              Samba shares (e.g. <b>pi</b>). It becomes the portal administrator —
              nothing on the system is changed.
            </span>
          </div>
        )}
        <form onSubmit={submit} className="space-y-4">
          <Field label={useSystemAccount ? "Pi username" : "Username"}>
            <Input autoFocus autoComplete="username" value={username}
              onChange={(e) => setUsername(e.target.value)} required />
          </Field>
          {setupRequired && !useSystemAccount && (
            <Field label="Display name (optional)">
              <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            </Field>
          )}
          <Field label="Password">
            <Input type="password"
              autoComplete={setupRequired && !useSystemAccount ? "new-password" : "current-password"}
              value={password} onChange={(e) => setPassword(e.target.value)} required />
          </Field>
          {setupRequired && !useSystemAccount && (
            <Field label="Confirm password">
              <Input type="password" autoComplete="new-password" value={confirm}
                onChange={(e) => setConfirm(e.target.value)} required />
            </Field>
          )}
          {error && (
            <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-600 dark:bg-rose-500/10 dark:text-rose-400">
              {error}
            </div>
          )}
          <Button type="submit" className="w-full" loading={busy}>
            <Lock size={14} />
            {setupRequired
              ? useSystemAccount ? "Continue with my Pi account" : "Create administrator"
              : "Sign in"}
          </Button>
        </form>
        <p className="mt-5 text-center text-[10px] leading-relaxed text-slate-400">
          Access is restricted to authorized users. All sign-in attempts are rate-limited and logged.
        </p>
      </div>
    </div>
  );
}
