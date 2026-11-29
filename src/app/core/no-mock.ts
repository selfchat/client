/**
 * What app builds get instead of the browser preview's stand-in core
 * (mock.ts and its sample data; see vite.config.ts): the app always talks
 * to the real core, so the preview's fake data and logic aren't shipped,
 * loaded or kept in memory.
 */
import type { CoreApi } from "./api";

export const mockApi = new Proxy({} as CoreApi, {
  get() {
    throw new Error("The browser preview's core isn't part of the app.");
  },
});

export const sampleCommunities = () => [];
