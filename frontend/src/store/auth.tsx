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
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  setup: (username: string, password: string, displayName: string) => Promise<void>;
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
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [setupRequired, setSetupRequired] = useState(false);
  const [sambaAdminEnabled, setSambaAdminEnabled] = useState(false);
  const [thumbnailsEnabled, setThumbnailsEnabled] = useState(true);
  const [authProvider, setAuthProvider] = useState("app");

  const applyMe = useCallback((me: MeResponse) => {
    setCsrfToken(me.csrf_token);
    setSambaAdminEnabled(me.samba_admin_enabled);
    setThumbnailsEnabled(me.thumbnails_enabled);
    setAuthProvider(me.auth_provider);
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

  return (
    <AuthCtx.Provider
      value={{
        user, loading, setupRequired, sambaAdminEnabled, thumbnailsEnabled,
        authProvider, login, logout, setup, refresh,
      }}
    >
      {children}
    </AuthCtx.Provider>
  );
}
