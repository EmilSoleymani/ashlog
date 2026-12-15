import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { isSignedOut } from "./lib/api.ts";
import { startTheme } from "./lib/theme.ts";
import { makeRouter } from "./router.tsx";
import "./index.css";

/**
 * Any 401 means the browser session ended (signed out elsewhere, token revoked
 * or expired): drop cached data and return to sign-in, then come back here.
 */
function onError(err: unknown) {
  const { pathname, href } = router.state.location;
  if (!isSignedOut(err) || pathname === "/sign-in") return;
  queryClient.clear();
  void router.navigate({ to: "/sign-in", search: { redirect: href } });
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000 } },
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
});
const router = makeRouter(queryClient);

startTheme();

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
