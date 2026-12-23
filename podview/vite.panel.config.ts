// The Home Assistant panel build: one ES module and its stylesheet in the integration
// (custom_components/podvoice/frontend/), served by HA itself (panel.py) under a digest of every file, plus the
// small loader HA loads first (podview-loader.js, src/panel/loader.ts). The icons, the images the screens name and
// the files the stylesheet references are copied next to it.
import {copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {brotliCompressSync} from 'node:zlib';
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
    // The iPhone shortcut, signed on a Mac (scripts/build-recipe-shortcut.sh); recipe_setup.py serves it, and without
    // it the wall offers no »Opsæt iPhone«.
    if (existsSync(path.join(publicDir, 'assets/gem-i-podview.shortcut'))) copy('assets/gem-i-podview.shortcut');
    // The timer bell (TimerAlarm.tsx).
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

// PodView's own modules do nothing when they are only imported, so one that nobody uses is left out. Without this the
// kit's index (src/ui/index.ts) would pull every component into the start.
const pure = (id: string) => /[\\/]podview[\\/]src[\\/](ui|lib|screens|panel)[\\/].*\.tsx?$/.test(id);

// The chunk of what the page does not need at its start (src/panel/later.ts), by its file name for screen-chunks.ts.
const LATER = '__podview-later__';
const laterFile: Plugin = {
  name: 'podview-later-file',
  apply: 'build',
  generateBundle(_options, bundle) {
    const chunks = Object.values(bundle).filter(file => file.type === 'chunk');
    const later = chunks.find(chunk => chunk.name === 'podview-later');
    const user = chunks.find(chunk => chunk.code.includes(LATER));
    if (!later || !user) throw Error('The later chunk has no file');
    user.code = user.code.replace(LATER, `./${later.fileName}`);
  },
};

// Home Assistant sends »<file>.br« by itself when it lies beside the file and the browser takes it (over https): the
// first load after an update is then 560 KB over the wall's wifi, not 2.1 MB. The bytes are the same on Node 22 and 24.
const compressed: Plugin = {
  name: 'podview-compressed',
  apply: 'build',
  closeBundle() {
    for (const name of readdirSync(outDir)) {
      if (!/\.(js|css)$/.test(name)) continue;
      const file = path.join(outDir, name);
      const bytes = readFileSync(file);
      if (bytes.length > 10_000) writeFileSync(`${file}.br`, brotliCompressSync(bytes));
    }
  },
};

export default defineConfig({
  root,
  base: './',
  publicDir,
  define: {
    __PODVIEW_BUILD__: JSON.stringify(addonVersion),
    __PODVIEW_LATER__: JSON.stringify(LATER),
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
    laterFile,
    panelLoader({entry: path.join(root, 'src/entries/loader.ts'), outDir}),
    compressed,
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
    // Lib mode keeps an ES module's whitespace by default; the panel is an app, not a library. What the entry imports
    // is one chunk (`$initial`) and everything only the later code uses is another (src/panel/later.ts): the
    // loader asks for them together (build/panel-loader.mjs). A new module lands by who imports it; nothing is listed
    // here.
    // The browser runs the final bundle directly. Keep licenses, omit bundler annotations such as @__PURE__.
    rolldownOptions: {treeshake: {moduleSideEffects: id => pure(id) ? false : undefined}, output: {
      minify: true,
      comments: {annotation: false},
      // The later chunk keeps its exports' names: a retry imports it directly (laterFile).
      minifyInternalExports: false,
      codeSplitting: {groups: [
        {name: 'podview-start', tags: ['$initial']},
        // The kit gallery and the hidden try-out page for hands stay on their own: no home opens them.
        {name: 'podview-later', test: id => !/[\\/](ui[\\/]gallery|panel[\\/]hand)[\\/]/.test(id)},
      ]},
    }},
  },
});
