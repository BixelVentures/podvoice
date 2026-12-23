// Builds the panel's loader (src/entries/loader.ts) into podview-loader.js next to the bundle: one small ES module
// with no imports, which HA loads as the panel's module_url (custom_components/podvoice/panel.py). It is told the names
// of the bundle's own files, so it can ask for all of them at once.
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {buildSync} from 'esbuild';

export function panelLoader({entry, outDir}) {
  return {
    name: 'podview-panel-loader',
    apply: 'build',
    writeBundle(_options, bundle) {
      const files = Object.values(bundle);
      const ahead = files.filter(file => file.type === 'chunk' &&
        (file.isEntry || ['podview-start', 'podview-later', 'later'].includes(file.name)))
        .map(file => file.fileName).sort();
      const [output] = buildSync({
        entryPoints: [entry],
        bundle: true,
        format: 'esm',
        target: 'safari16',
        minify: true,
        legalComments: 'none',
        write: false,
        define: {__PODVIEW_AHEAD__: JSON.stringify(ahead)},
      }).outputFiles;
      writeFileSync(path.join(outDir, 'podview-loader.js'), output.text);
    },
  };
}
