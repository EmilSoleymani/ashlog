import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import { isSignedOut } from "./lib/api.ts";
import { safeRedirect, sessionQuery } from "./lib/session.ts";
import { Home } from "./routes/home.tsx";
import { NotFound } from "./routes/not-found.tsx";
import { SignIn } from "./routes/sign-in.tsx";

export interface RouterContext {
  queryClient: QueryClient;
}

const SIGN_IN_PATH = "/sign-in";

/**
 * Every page but sign-in needs a browser session, unknown addresses included:
 * signed-out visitors go to sign-in and come back here afterwards.
 */
const rootRoute = createRootRouteWithContext<RouterContext>()({
  beforeLoad: async ({ context, location }) => {
    if (location.pathname === SIGN_IN_PATH) return;
    try {
      await context.queryClient.ensureQueryData(sessionQuery);
    } catch (err) {
      if (isSignedOut(err)) {
        throw redirect({ to: SIGN_IN_PATH, search: { redirect: location.href } });
      }
      throw err;
    }
  },
  component: Outlet,
  notFoundComponent: NotFound,
});

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: SIGN_IN_PATH,
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search.redirect === "string" ? { redirect: search.redirect } : {},
  beforeLoad: async ({ context, search }) => {
    // Already signed in: go straight on.
    const signedIn = await context.queryClient
      .ensureQueryData(sessionQuery)
      .then(() => true)
      .catch(() => false);
    if (signedIn) throw redirect({ href: safeRedirect(search.redirect) });
  },
  component: function SignInPage() {
    return <SignIn redirect={signInRoute.useSearch().redirect} />;
  },
});

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: Home });

const routeTree = rootRoute.addChildren([signInRoute, homeRoute]);

export function makeRouter(queryClient: QueryClient) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: "intent" });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
