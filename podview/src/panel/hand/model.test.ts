// The hand finder's files are Google's, changed in one place: they must never call home.
import {createHash} from 'node:crypto';
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {expect, it} from 'vitest';

const folder = path.resolve(import.meta.dirname, '../../../public/assets/haand');

const text = (name: string) => readFileSync(path.join(folder, name), 'utf8');

it('holds no address it could send to: the package\'s own usage logging is taken out', () => {
  expect(text('vision.js').match(/(https?|wss?):\/\/[^\s"'`]+/g) ?? []).toEqual([]);
  // The other file names pages of documentation in its comments, and no Google server.
  expect(text('vision-wasm.js')).not.toMatch(/googleapis|gstatic|odml/);
  for (const name of ['vision.js', 'vision-wasm.js']) expect(text(name)).not.toMatch(/sendBeacon|odml|WebSocket\(/);
});

it('the two packed files are the ones SOURCE.txt names, and their licence is with them', () => {
  for (const name of ['vision.wasm.bin', 'hand.task.bin']) {
    const unpacked = gunzipSync(readFileSync(path.join(folder, name)));
    expect(text('SOURCE.txt')).toContain(createHash('sha256').update(unpacked).digest('hex'));
  }
  expect(readdirSync(folder)).toEqual(expect.arrayContaining(['LICENSE.txt', 'NOTICE.txt.gz']));
});
