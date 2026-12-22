import { useEffect } from "react";
import { Outlet, createRootRouteWithContext } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { Toaster, TooltipLayer } from "@selfchat/ui";
import { MotionConfig } from "motion/react";
import { useAppState } from "../core/queries";
import type { Theme } from "../core/api";
import { handleBackButton, handleEdgeSwipe } from "../lib/back-button";
import { focusWhenShown } from "../lib/in-front";
import { watchNetwork } from "../core/network-watch";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Root,
});

function applyTheme(theme: Theme) {
  const resolve = () =>
    theme === "system" ? (matchMedia("(prefers-color-scheme: light)").matches ? "paper" : "graphite") : theme;
  document.documentElement.dataset.theme = resolve();
  if (theme !== "system") return;
  const mq = matchMedia("(prefers-color-scheme: light)");
  const on = () => (document.documentElement.dataset.theme = resolve());
  mq.addEventListener("change", on);
  return () => mq.removeEventListener("change", on);
}

function Root() {
  const theme = useAppState().data?.settings.theme ?? "system";
  useEffect(() => applyTheme(theme), [theme]);

  // The web view has its own right-click menu (Back, Reload…): never show
  // it. Places with something to offer open the app's own menu instead;
  // text fields and selectable text keep the system's text menu. In a dev
  // build, Shift + right-click still opens it, for Inspect Element.
  useEffect(() => {
    const block = (e: MouseEvent) => {
      if (import.meta.env.DEV && e.shiftKey) return;
      if (!(e.target as HTMLElement).closest("input, textarea, [data-selectable]")) e.preventDefault();
    };
    window.addEventListener("contextmenu", block);
    return () => window.removeEventListener("contextmenu", block);
  }, []);

  // Android's back button closes what's on top, then goes back a screen.
  useEffect(() => handleBackButton(), []);
  useEffect(() => focusWhenShown(), []);
  // Swiping in from the left edge goes back too, on touch screens.
  useEffect(() => handleEdgeSwipe(), []);
  // Another network, or back from sleep: connections are checked at once.
  useEffect(() => watchNetwork(), []);

  return (
    // Movement follows the system's reduced-motion setting everywhere.
    <MotionConfig reducedMotion="user">
      <Outlet />
      <TooltipLayer />
      <Toaster />
    </MotionConfig>
  );
}
