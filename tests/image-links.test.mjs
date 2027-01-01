import test from 'node:test';
import assert from 'node:assert/strict';
import { createImageLinkProvider } from '../src/modules/terminal/imageLinks.ts';

const WIDE = /\p{Emoji_Presentation}|[\u3000-\u9fff\uff00-\uff60]/u;

// Rows are strings, or { wrapped: text } for a row xterm wrapped itself.
function fakeTerm(rows, cols) {
  const lines = rows.map((row) => {
    const cells = [];
    for (const char of row.wrapped ?? row) {
      const width = WIDE.test(char) ? 2 : 1;
      cells.push([char === '\0' ? '' : char, width]);
      if (width === 2) cells.push(['', 0]);
    }
    assert.ok(cells.length <= cols, 'row fits');
    while (cells.length < cols) cells.push(['', 1]);
    return {
      isWrapped: row.wrapped !== undefined,
      length: cols,
      getCell: (x) => cells[x] && { getChars: () => cells[x][0], getWidth: () => cells[x][1] },
    };
  });
  return { cols, hasSelection: () => false, buffer: { active: { length: lines.length, getLine: (y) => lines[y] } } };
}

function linksAt(rows, y = 1, cols = 120) {
  const opened = [];
  const provider = createImageLinkProvider(fakeTerm(rows, cols), {
    cwd: () => '/repo/app',
    homeDir: () => '/Users/me',
    open: (path) => opened.push(path),
  });
  let links;
  provider.provideLinks(y, (found) => (links = found ?? []));
  links.forEach((link) => link.activate({ button: 0 }, link.text));
  return links.map((link, i) => ({ path: opened[i], text: link.text, range: link.range }));
}

const paths = (...args) => linksAt(...args).map((link) => link.path);
const cases = (table) => {
  for (const [line, ...expected] of table) assert.deepEqual(paths([line]), expected, line);
};

test('resolves absolute, home and relative paths', () => {
  cases([
    ['/tmp/a.png', '/tmp/a.png'],
    ['~/Desktop/a.PNG', '/Users/me/Desktop/a.PNG'],
    ['./out/a.png', '/repo/app/out/a.png'],
    ['../a.jpg', '/repo/a.jpg'],
    ['saved evidence/a.png and b.webp', '/repo/app/evidence/a.png', '/repo/app/b.webp'],
    ['/tmp/a.txt image/png .png'],
  ]);
});

test('drops punctuation, brackets and prefixes around a path', () => {
  cases([
    ['See /tmp/a.png.', '/tmp/a.png'],
    ['(see /tmp/a.png), [b.png]; **c.png**', '/tmp/a.png', '/repo/app/b.png', '/repo/app/c.png'],
    ['a.png,b.png', '/repo/app/a.png', '/repo/app/b.png'],
    ['/tmp/a,b.png', '/tmp/a,b.png'],
    ['/tmp/a(1).png', '/tmp/a(1).png'],
    ['--out=a.png', '/repo/app/a.png'],
    ['⏺ Read(evidence/a.png)', '/repo/app/evidence/a.png'],
    ['│ /tmp/a.png │', '/tmp/a.png'],
  ]);
});

test('reads quoted, escaped and markdown paths with spaces', () => {
  cases([
    ['"/tmp/my shot.png"', '/tmp/my shot.png'],
    ["'evidence/my shot.png'", '/repo/app/evidence/my shot.png'],
    ['`~/My Shots/a.png`', '/Users/me/My Shots/a.png'],
    ['/tmp/my\\ shot\\ \\(1\\).png', '/tmp/my shot (1).png'],
    ['"Screenshot 2026-12-31 at 3.04.05\u202fPM.png"', '/repo/app/Screenshot 2026-12-31 at 3.04.05\u202fPM.png'],
    ['Read(~/Desktop/Screenshot 2026-12-31 at 3.04.05 PM.png)', '/Users/me/Desktop/Screenshot 2026-12-31 at 3.04.05 PM.png'],
    ['![my shot](evidence/a.png)', '/repo/app/evidence/a.png'],
    ['[a.png](/tmp/a.png)', '/tmp/a.png'],
    ['{"path":"/tmp/a.png"}', '/tmp/a.png'],
    ["don't lose it's.png", "/repo/app/it's.png"],
  ]);
});

test('gives no link when the start of a name is unclear', () => {
  cases([
    ['Screenshot 2026-12-31 at 3.04.05 PM.png'],
    ['Screenshot 2026-12-31 at 15.04.05.png'],
    ['"my shot.png"'],
    ['shot-*.png $HOME/a.png .../a.png {a,b}.png'],
    ['a.png.bak a.png_old a.png/b'],
    ['user@host:/tmp/a.png'],
  ]);
});

test('finds the path inside a quoted command', () => {
  cases([['`open /tmp/a.png`', '/tmp/a.png'], ['"/usr/bin/open /tmp/a.png"', '/tmp/a.png']]);
});

test('leaves web URLs alone and decodes file URLs', () => {
  cases([
    ['https://x.com/a.png http://localhost:3000/b.png'],
    ['[shot](https://x.com/a.png) www.x.com/a.png example.com/a.png //cdn.x/a.png'],
    ['file:///tmp/my%20shot.png', '/tmp/my shot.png'],
    ['file:///tmp/%zz.png file://server/a.png'],
  ]);
});

test('ranges count cells, not string indexes', () => {
  const [link] = linksAt(['📸 完了 a.png ok']);
  assert.deepEqual(link.range, { start: { x: 9, y: 1 }, end: { x: 13, y: 1 } });
  const [wide] = linksAt(['/tmp/図.png']);
  assert.deepEqual(wide.range, { start: { x: 1, y: 1 }, end: { x: 11, y: 1 } });
});

test('joins rows that xterm wrapped, from any of them', () => {
  const rows = ['see /tmp/a', { wrapped: 'bcdefghijk' }, { wrapped: 'l.png done' }];
  for (const y of [1, 2, 3]) {
    const [link] = linksAt(rows, y, 10);
    assert.equal(link.path, '/tmp/abcdefghijkl.png');
    assert.deepEqual(link.range, { start: { x: 5, y: 1 }, end: { x: 5, y: 3 } });
  }
  assert.deepEqual(paths(['/tmp/abcd\0', { wrapped: '図.png' }], 2, 10), ['/tmp/abcd図.png']);
});

test('only a plain left click opens the image', () => {
  const clicks = (button, selected) => {
    let opened = 0;
    const term = { ...fakeTerm(['/tmp/a.png'], 20), hasSelection: () => selected };
    createImageLinkProvider(term, { cwd: () => '/', homeDir: () => '/', open: () => opened++ }).provideLinks(
      1,
      ([link]) => link.activate({ button }, link.text)
    );
    return opened;
  };
  assert.deepEqual([clicks(0, false), clicks(0, true), clicks(2, false)], [1, 0, 0]);
});

test('offers only links that touch the hovered row', () => {
  const rows = ['a.png bbbb', { wrapped: 'bbbb c.png' }];
  assert.deepEqual(paths(rows, 1, 10), ['/repo/app/a.png']);
  assert.deepEqual(paths(rows, 2, 10), ['/repo/app/c.png']);
});

test('joins a path an agent wrapped with an indent', () => {
  const rows = ['⏺ /tmp/abc', '  defghijk', '  l.png ok'];
  assert.deepEqual(paths(rows.slice(0, 2), 1, 10), []);
  const full = ['- /tmp/abc', '  defghijk', '  l.png ok'];
  for (const y of [1, 2, 3]) {
    const [link] = linksAt(full, y, 10);
    assert.equal(link.path, '/tmp/abcdefghijkl.png');
    assert.deepEqual(link.range, { start: { x: 3, y: 1 }, end: { x: 7, y: 3 } });
  }
});

test('does not join rows when it is ambiguous', () => {
  assert.deepEqual(paths(['- /tmp/ab', '  c.png'], 2, 10), ['/repo/app/c.png']);
  assert.deepEqual(paths(['- /tmp/abc', 'd.png'], 2, 10), []);
  assert.deepEqual(paths(['word hello', '  a/b.png'], 2, 10), []);
  assert.deepEqual(paths(['- /tmp/abc', '  /d.png'], 2, 10), []);
  assert.deepEqual(paths(['word hello', '  ~/b.png'], 2, 10), ['/Users/me/b.png']);
  const two = ['- /t/a.png', '  b.png'];
  assert.deepEqual(paths(two, 1, 10), ['/t/a.png']);
  assert.deepEqual(paths(two, 2, 10), ['/repo/app/b.png']);
  assert.deepEqual(paths(['https://x.co/a', '  b/c.png'], 2, 14), []);
});

test('long wrapped lines stay cheap and give no cut-off path', () => {
  const row = (text) => ({ wrapped: text });
  for (const unit of ['a.png', '"a b ', '([{', '.png.', "' (", '\\ x', '/a b.png"']) {
    const text = unit.repeat(40000);
    const rows = Array.from({ length: 1000 }, (_, i) => row(text.slice(i * 100, i * 100 + 100)));
    const started = performance.now();
    linksAt(rows, 500, 100);
    assert.ok(performance.now() - started < 200, unit);
  }
  const long = Array.from({ length: 200 }, () => row('x'.repeat(100)));
  long[150] = row('x'.repeat(96) + '.png');
  assert.deepEqual(paths(long, 140, 100), []);
});
