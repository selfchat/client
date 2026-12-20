/**
 * The games people stream in the browser preview: pictures of real, free
 * games whose licences allow it (see mock-pictures/CREDITS.md). Used by the
 * sample gaming community (mock-communities.ts) and for pictures of the app
 * on the website.
 */

type Draw = (ctx: CanvasRenderingContext2D, t: number) => void;

export const GAME_SIZE: [number, number] = [1600, 900];
const [W, H] = GAME_SIZE;

function picture(url: URL): Draw {
  let image: HTMLImageElement | null = null;
  return (ctx) => {
    if (!image) {
      image = new Image();
      image.src = url.href;
    }
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    if (image.complete && image.naturalWidth) ctx.drawImage(image, 0, 0, W, H);
  };
}

/** The preview's games by title, for someone streaming one. */
export const GAME_SCENES: Record<string, Draw> = {
  VoxeLibre: picture(new URL("./mock-pictures/voxelibre-world.webp", import.meta.url)),
  SuperTuxKart: picture(new URL("./mock-pictures/supertuxkart.webp", import.meta.url)),
};
