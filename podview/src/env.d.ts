/// <reference types="vite/client" />

declare const __PODVIEW_BUILD__: string;
/** The file of the page's later code (src/panel/later.ts), next to the bundle. Only the panel build has one. */
declare const __PODVIEW_LATER__: string;
/** The files the loader asks for ahead (build/panel-loader.mjs). Only the loader's own build has them. */
declare const __PODVIEW_AHEAD__: readonly string[];
