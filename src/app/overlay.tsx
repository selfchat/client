/**
 * The in-game overlay's own page (overlay.html): a small see-through window
 * over your game (src-tauri/src/overlay.rs). Kept apart from the app so it
 * opens fast and uses little memory. It only shows; nothing can be clicked.
 */
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MotionConfig } from "motion/react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import "@fontsource-variable/inter";
import "./styles.css";

import { OverlayPeople } from "./components/overlay-people";
import type { OverlayView } from "./core/bindings";
import type { Talking } from "./lib/overlay";

// The app's own background would hide the game.
for (const el of [document.documentElement, document.body]) el.style.background = "transparent";

const NOBODY: Talking = { me: false, them: false, talking: [] };

function Overlay() {
  const [view, setView] = useState<OverlayView | null>(null);
  const [talking, setTalking] = useState(NOBODY);
  useEffect(() => {
    const stops = [listen<OverlayView>("overlay-view", (e) => setView(e.payload)), listen<Talking>("overlay-talking", (e) => setTalking(e.payload))];
    // Asked for once it's listening, so no change is missed in between.
    void Promise.all(stops).then(async () => {
      const first = await invoke<OverlayView | null>("overlay_view");
      setView((v) => v ?? first);
    });
    return () => stops.forEach((s) => void s.then((stop) => stop()));
  }, []);
  return view && <OverlayPeople view={view} talking={talking} className="h-screen p-4" />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MotionConfig reducedMotion="user">
      <Overlay />
    </MotionConfig>
  </StrictMode>,
);
