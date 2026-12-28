import type { ReactElement } from "react";
import { render, type RenderOptions } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AuthProvider } from "../auth/AuthContext";

interface RenderWithProvidersOptions extends Omit<RenderOptions, "wrapper"> {
  initialEntries?: string[];
  routePath?: string;
}

export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: Infinity,
      },
      mutations: {
        retry: false,
      },
    },
  });
}

export function renderWithProviders(
  ui: ReactElement,
  {
    initialEntries = ["/"],
    routePath,
    ...options
  }: RenderWithProvidersOptions = {},
) {
  const queryClient = createTestQueryClient();
  const content = routePath ? (
    <Routes>
      <Route path={routePath} element={ui} />
      <Route path="*" element={<div data-testid="fallback-route" />} />
    </Routes>
  ) : (
    ui
  );

  return {
    queryClient,
    ...render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <MemoryRouter initialEntries={initialEntries}>{content}</MemoryRouter>
        </AuthProvider>
      </QueryClientProvider>,
      options,
    ),
  };
}
