/**
 * The photo viewer: opens a message's pictures full screen with PhotoSwipe
 * (https://photoswipe.com). A picture zooms out of its place in the chat and
 * back; pinch, double-click or the wheel zoom in; swipe or the arrow keys
 * go to the message's next picture; Esc or a click outside closes it.
 *
 * PhotoSwipe animates opening and closing itself (the zoom from the
 * picture's place can't be done with our Motion presets), and skips the
 * animation when the system asks for reduced motion. Its look comes from
 * `photo-viewer.css`, in our tokens.
 */
import PhotoSwipe, { type SlideData } from "photoswipe";
import "photoswipe/style.css";
import "./photo-viewer.css";

export interface Photo {
  src: string;
  /** The picture's size in pixels, when known; read from the shown picture otherwise. */
  width?: number | null;
  height?: number | null;
  alt: string;
  /** Where the picture shows in the chat, to zoom out of and back into. */
  element?: HTMLElement | null;
}

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The picture's size: the one the message says, or the shown picture's own. */
function sizeOf(p: Photo): { width: number; height: number } {
  if (p.width && p.height) return { width: p.width, height: p.height };
  const img = p.element instanceof HTMLImageElement ? p.element : p.element?.querySelector("img");
  if (img?.naturalWidth) return { width: img.naturalWidth, height: img.naturalHeight };
  return { width: 1600, height: 1200 };
}

const SAVE_ICON =
  '<svg aria-hidden="true" class="pswp__icn" viewBox="0 0 24 24" width="24" height="24"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 15V3m0 12-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>';

const LINK_ICON =
  '<svg aria-hidden="true" class="pswp__icn" viewBox="0 0 24 24" width="24" height="24"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>';

/**
 * Opens `photos` at `index`. `onSave` saves the picture shown (the Save
 * button); `onOpenLink` opens where it came from in the browser (a picture
 * link); `onClose` runs once the viewer has closed.
 */
export function openPhotos(
  photos: Photo[],
  index: number,
  { onSave, onOpenLink, onClose }: { onSave?: (index: number) => void; onOpenLink?: () => void; onClose?: () => void } = {},
) {
  const dataSource: SlideData[] = photos.map((p) => ({ src: p.src, msrc: p.src, alt: p.alt, element: p.element ?? undefined, ...sizeOf(p) }));
  const pswp = new PhotoSwipe({
    dataSource,
    index,
    bgOpacity: 0.92,
    showHideAnimationType: reducedMotion() ? "none" : "zoom",
    showAnimationDuration: 220,
    hideAnimationDuration: 200,
    wheelToZoom: true,
    padding: { top: 56, bottom: 56, left: 24, right: 24 },
    closeTitle: "Close (Esc)",
    zoomTitle: "Zoom",
    arrowPrevTitle: "Previous picture",
    arrowNextTitle: "Next picture",
    errorMsg: "This picture couldn't be opened.",
    indexIndicatorSep: " of ",
  });
  // The zoom starts from the picture as it shows in the chat.
  pswp.addFilter("thumbEl", (thumb, data) => {
    const el = data.element as HTMLElement | undefined;
    // PhotoSwipe's type says an element, though it copes without one.
    return ((el instanceof HTMLImageElement ? el : el?.querySelector("img")) ?? thumb) as HTMLElement;
  });
  if (onSave) {
    pswp.on("uiRegister", () => {
      pswp.ui?.registerElement({
        name: "save",
        title: "Save",
        ariaLabel: "Save",
        order: 9,
        isButton: true,
        html: SAVE_ICON,
        onClick: () => onSave(pswp.currIndex),
      });
    });
  }
  if (onOpenLink) {
    pswp.on("uiRegister", () => {
      pswp.ui?.registerElement({
        name: "link",
        title: "Open in browser",
        ariaLabel: "Open in browser",
        order: 8,
        isButton: true,
        html: LINK_ICON,
        onClick: () => {
          pswp.close();
          onOpenLink();
        },
      });
    });
  }
  if (onClose) pswp.on("destroy", onClose);
  pswp.init();
  return pswp;
}
