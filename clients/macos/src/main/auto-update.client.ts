import { autoUpdater } from "electron-updater";
import { z } from "zod";

import {
  checkForUpdates as checkConfiguredFeed,
  configureAutoUpdate,
  installAutoUpdate as installConfiguredFeed,
} from "@vellumai/electron-desktop/auto-update";

import { handle } from "./ipc";
import log from "./logger";

export type {
  UpdateState,
  UpdateStatus,
} from "@vellumai/electron-desktop/auto-update";

declare const __VELLUM_ENVIRONMENT__: string;
declare const __VELLUM_UPDATE_FEED_URL__: string;

/**
 * The update feed is chosen at build time (VELLUM_UPDATE_FEED_URL, see
 * scripts/private-build-config.ts). A build without one never checks,
 * downloads or installs anything.
 */
const FEED_URL: string =
  typeof __VELLUM_UPDATE_FEED_URL__ === "string"
    ? __VELLUM_UPDATE_FEED_URL__
    : "";

export const updatesEnabled = FEED_URL !== "";

if (updatesEnabled) {
  configureAutoUpdate({
    updater: autoUpdater,
    ipc: { handle },
    logger: log,
    environment:
      typeof __VELLUM_ENVIRONMENT__ === "string"
        ? __VELLUM_ENVIRONMENT__
        : "production",
    feedUrl: FEED_URL,
  });
}

export const checkForUpdates = (): void => {
  if (updatesEnabled) checkConfiguredFeed();
};

export const installAutoUpdate = (): void => {
  if (updatesEnabled) {
    installConfiguredFeed();
    return;
  }
  handle("vellum:update:getState", z.tuple([]), () => ({
    status: "idle" as const,
  }));
  handle("vellum:update:check", z.tuple([]), () => {});
  handle("vellum:update:install", z.tuple([]), () => {});
};
