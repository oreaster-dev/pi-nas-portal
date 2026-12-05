import { createContext, useCallback, useContext, useEffect, useState, ReactNode } from "react";
import { api, setCsrfToken } from "../api/client";

export interface User {
  username: string;
  display_name: string;
  is_admin: boolean;
  auth_source: string;
}

interface AuthState {
  user: User | null;
  loading: boolean;
  setupRequired: boolean;
  sambaAdminEnabled: boolean;
  thumbnailsEnabled: boolean;
  authProvider: string;
  pamAvailable: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setup: (username: string, password: string, displayName: string) => Promise<void>;
  setupWithSystemAccount: (username: string, password: string) => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthCtx = createContext<AuthState>(null as unknown as AuthState);
export const useAuth = () => useContext(AuthCtx);

interface MeResponse {
  user: User;
  csrf_token: string;
  samba_admin_enabled: boolean;
  thumbnails_enabled: boolean;
  auth_provider: string;
  setup_required: boolean;
  pam_available: boolean;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [sambaAdminEnabled, setSambaAdminEnabled] = useState(false);
  const [thumbnailsEnabled, setThumbnailsEnabled] = useState(true);
  const [authProvider, setAuthProvider] = useState("app");
  const [pamAvailable, setPamAvailable] = useState(false);

  const applyMe = useCallback((me: MeResponse) => {
    setCsrfToken(me.csrf_token);
    setSambaAdminEnabled(me.samba_admin_enabled);
    setThumbnailsEnabled(me.thumbnails_enabled);
    setAuthProvider(me.auth_provider);
    setPamAvailable(!!me.pam_available);
    if (me.setup_required) {
      setSetupRequired(true);
      setUser(null);
    } else {
      setSetupRequired(false);
      setUser(me.user);
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      const me = await api.get<MeResponse>("/api/auth/me");
      applyMe(me);
    } catch {
      setUser(null);
      setCsrfToken("");
    }
  }, [applyMe]);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  const login = useCallback(
    async (username: string, password: string) => {
      const me = await api.post<MeResponse>("/api/auth/login", { username, password });
      applyMe({ ...me, setup_required: false });
    },
    [applyMe]
  );

  const setup = useCallback(
    async (username: string, password: string, displayName: string) => {
      await api.post("/api/auth/setup", {
        username, password, display_name: displayName,
      });
      await refresh();
    },
    [refresh]
  );

  const logout = useCallback(async () => {
    try {
      await api.post("/api/auth/logout");
    } finally {
      setUser(null);
      setCsrfToken("");
    }
  }, []);

  const setupWithSystemAccount = useCallback(
    async (username: string, password: string) => {
      await api.post("/api/auth/setup/pam", { username, password });
      await refresh();
    },
    [refresh]
  );

  return (
    <AuthCtx.Provider
      value={{
        user, loading, setupRequired, sambaAdminEnabled, thumbnailsEnabled,
        authProvider, pamAvailable, login, logout, setup, setupWithSystemAccount, refresh,
      }}
    >
      {children}
    </AuthCtx.Provider>
  );
}
