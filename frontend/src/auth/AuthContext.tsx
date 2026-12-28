import {
  createContext,
  useCallback,
  useContext,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, getMe, logout as apiLogout } from "../api/client";
import { queryKeys } from "../api/queryKeys";
import type { UserProfile } from "../api/types";
import { clearPendingGitHubIntent } from "../features/auth/githubLinkIntent";

interface AuthContextValue {
  user: UserProfile | null;
  isLoading: boolean;
  error: Error | null;
  logout: () => Promise<void>;
  refetchUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();

  const { data, isLoading, error, refetch } = useQuery<UserProfile | null, Error>({
    queryKey: queryKeys.me,
    queryFn: async () => {
      try {
        return await getMe();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          return null;
        }
        throw err;
      }
    },
    retry: false,
    staleTime: 30_000,
  });

  const logout = useCallback(async () => {
    await apiLogout();
    clearPendingGitHubIntent();
    queryClient.setQueryData(queryKeys.me, null);
    queryClient.removeQueries({
      predicate: (query) => query.queryKey[0] !== "me",
    });
  }, [queryClient]);

  const refetchUser = useCallback(async () => {
    await refetch();
  }, [refetch]);

  return (
    <AuthContext.Provider
      value={{
        user: data ?? null,
        isLoading,
        error: error ?? null,
        logout,
        refetchUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
