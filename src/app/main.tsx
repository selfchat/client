import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createRouter } from "@tanstack/react-router";

import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./styles.css";

import { routeTree } from "./routeTree.gen";
import { applyTextSize, textSize } from "./lib/text-size";

applyTextSize(textSize());
// Before the first paint, so a light computer doesn't flash dark while
// settings load (the default theme follows the system).
if (matchMedia("(prefers-color-scheme: light)").matches) document.documentElement.dataset.theme = "paper";

const queryClient = new QueryClient({
  defaultOptions: {
    // Data comes from the local core, so there is no network to retry.
    queries: { retry: false, refetchOnWindowFocus: false, staleTime: 5_000 },
  },
});

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
