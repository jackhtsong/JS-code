import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { decodeOsc52, sanitizePaste } from '../src/modules/terminal/terminalClipboard.ts';

const require = createRequire(import.meta.url);
const base64 = (text) => Buffer.from(text).toString('base64');

test('paste: an end-of-paste code in the text cannot reach the shell', () => {
  assert.equal(sanitizePaste('safe\x1b[201~\nrm -rf x'), 'safe\u241b[201~\nrm -rf x');
  assert.equal(sanitizePaste('a\x9b201~b'), 'a\u241b201~b');
  assert.equal(sanitizePaste('tab\tline\r\né😀'), 'tab\tline\r\né😀');
});

test('OSC 52: a program can set the clipboard, but not read it', () => {
  assert.equal(decodeOsc52(`c;${base64('héllo 😀\n')}`), 'héllo 😀\n');
  assert.equal(decodeOsc52(`;${base64('x')}`), 'x');
  for (const refused of ['c;?', 'c;', 'c;***']) assert.equal(decodeOsc52(refused), null, refused);
});

test('copied files: every path is read from the property list', { skip: process.platform !== 'darwin' }, async () => {
  // What macOS 15 puts on the pasteboard for two files.
  let plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<array>
	<string>/tmp/a &amp; b &lt;1&gt;.txt</string>
	<string>/usr/bin</string>
</array>
</plist>`;
  const handlers = new Map();
  const electron = {
    clipboard: { read: (format) => (format === 'NSFilenamesPboardType' ? plist : '') },
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
  };
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
  };
  try {
    require('../dist-electron/ipc/clipboard.js').registerClipboardIpc();
  } finally {
    Module._load = load;
  }
  assert.deepEqual(await handlers.get('clipboard:readFiles')(), ['/tmp/a & b <1>.txt', '/usr/bin']);
  plist = '';
  assert.deepEqual(await handlers.get('clipboard:readFiles')(), []);
});
