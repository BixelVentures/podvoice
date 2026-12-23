// The Home Assistant panel build: one ES module and its stylesheet in the integration
// (custom_components/podvoice/frontend/), served by HA itself (panel.py) under a digest of every file, plus the
// small loader HA loads first (podview-loader.js, src/panel/loader.ts). The icons, the images the screens name and
// the files the stylesheet references are copied next to it.
import {copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import react, {reactCompilerPreset} from '@vitejs/plugin-react';
import {defineConfig} from 'vite';
import type {Plugin} from 'vite';
import {panelLoader} from './build/panel-loader.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const publicDir = path.join(root, 'public');
const outDir = fileURLToPath(new URL('../custom_components/podvoice/frontend', import.meta.url));

const addonVersion = /^version: "(\d+\.\d+\.\d+)"$/m.exec(
  readFileSync(new URL('../podvoice/config.yaml', import.meta.url), 'utf8'),
)?.[1];
if (!addonVersion) throw Error('Missing version in podvoice/config.yaml');

function copy(relative: string) {
  const target = path.join(outDir, relative);
  mkdirSync(path.dirname(target), {recursive: true});
  copyFileSync(path.join(publicDir, relative), target);
}

// The icons the screens name (assets/icons/*.svg) and every public file the stylesheet links.
const panelAssets: Plugin = {
  name: 'podview-panel-assets',
  apply: 'build',
  writeBundle(_options, bundle) {
    for (const name of readdirSync(path.join(publicDir, 'assets/icons'))) {
      if (name.endsWith('.svg') || name === 'LICENSE' || name === 'PHOSPHOR-LICENSE') copy(`assets/icons/${name}`);
    }
    // Ro's photo (podview/src/panel/Rest.tsx) and the radio stations' logos (screens/Radio.tsx).
    copy('ambient.webp');
    // The pinned illustration an answer can carry (podvoice/gatekeeper/podview_presentation.py).
    copy('assets/bicycle-drivetrain-illustration.webp');
    // The iPhone shortcut Opskrifter offers (the setup page the wall's QR opens links it: custom_components/podvoice/
    // recipe_setup.py) and the timer bell (TimerAlarm.tsx).
    copy('assets/opskrifter-til-podview.shortcut');
    copy('assets/audio/timer-bell.wav');
    // The hand finder of the hidden try-out page (src/panel/hand/model.ts), fetched only when its camera is turned on.
    for (const name of readdirSync(path.join(publicDir, 'assets/haand'))) copy(`assets/haand/${name}`);
    for (const name of readdirSync(path.join(publicDir, 'assets'))) {
      if (/^radio-[a-z0-9-]+\.svg$/.test(name)) copy(`assets/${name}`);
    }
    for (const file of Object.values(bundle)) {
      if (file.type !== 'asset' || !file.fileName.endsWith('.css')) continue;
      // Lib mode writes the stylesheet's public URLs as ../assets/; the stylesheet sits next to them.
      const target = path.join(outDir, file.fileName);
      const css = readFileSync(target, 'utf8').replaceAll('url(../assets/', 'url(./assets/');
      writeFileSync(target, css);
      for (const [, url] of css.matchAll(/url\(\s*['"]?\.\/(assets\/[^)'"?#\s]+)/g)) if (url) copy(url);
    }
  },
};

// The modules only a lazily loaded screen (or the kit gallery) uses; any other module is part of the start chunk.
const LAZY_ONLY = [
  /[\\/]src[\\/]panel[\\/]screens[\\/](FindMusic|Radio|Robot|robot-cleaning|robot-base|Vehicle)\.tsx$/,
  /[\\/]src[\\/]panel[\\/]screens[\\/](House|house-model|house-camera|house-paint|house-stage|house-walls)\.tsx?$/,
  /[\\/]src[\\/]lib[\\/]ha[\\/]house\.ts$/,
  /[\\/]src[\\/]panel[\\/]screens[\\/](Recipes|RecipeAdd|recipe-add)\.tsx?$/,
  /[\\/]src[\\/]ui[\\/]gallery[\\/]/,
  /[\\/]src[\\/]panel[\\/]hand[\\/]/,
  /[\\/]src[\\/]ui[\\/](Shelf|Radio|QrCode)\.tsx$/,
  // The QR code's library (»Genvej til iPhone«): only in the Recipes chunk.
  /[\\/]node_modules[\\/]qrcode-generator[\\/]/,
];
const startModule = (id: string) => !/[\\/]src[\\/]entries[\\/]/.test(id) && !LAZY_ONLY.some(lazy => lazy.test(id));

export default defineConfig({
  root,
  base: './',
  publicDir,
  define: {
    __PODVIEW_BUILD__: JSON.stringify(addonVersion),
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  plugins: [
    // Only Motion's shared frame batcher gets a replaceable paint request. The HA host,
    // React and other requestAnimationFrame users keep the browser's original scheduler.
    {
      name: 'podview-motion-frame',
      transform(code, id) {
        if (!id.endsWith('/motion-dom/dist/es/frameloop/frame.mjs')) return;
        const driver = JSON.stringify(path.join(root, 'src/lib/motion/panel-frame.ts'));
        return 'import {requestMotionFrame as requestAnimationFrame} from ' + driver + ';\n' + code;
      },
    },
    react(),
    babel({presets: [reactCompilerPreset()]}),
    tailwindcss(),
    panelAssets,
    panelLoader({entry: path.join(root, 'src/entries/loader.ts'), outDir}),
  ],
  build: {
    outDir,
    emptyOutDir: true,
    copyPublicDir: false,
    target: 'safari16',
    cssCodeSplit: false,
    minify: true,
    cssMinify: true,
    modulePreload: {polyfill: false},
    lib: {
      entry: path.join(root, 'src/entries/panel.ts'),
      formats: ['es'],
      fileName: () => 'podview-panel.js',
      cssFileName: 'podview-panel',
    },
    // Lib mode keeps an ES module's whitespace by default; the panel is an app, not a library. The screens in their
    // own chunks (src/panel/screen-chunks.ts) and the kit gallery load when they are first built; everything the page
    // needs at its start is one chunk next to the entry, so a wall's cold start fetches two files, not a dozen.
    // The browser runs the final bundle directly. Keep licenses, omit bundler annotations such as @__PURE__.
    rolldownOptions: {output: {
      minify: true,
      comments: {annotation: false},
      codeSplitting: {groups: [{name: 'podview-start', test: startModule}]},
    }},
  },
});
