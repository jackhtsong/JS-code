#!/usr/bin/env node
// Drives an isolated JS Code instance over the Chrome DevTools Protocol. No dependencies: needs Node 22+
// (built-in WebSocket) and the repo's own node_modules. Run with no arguments for usage.
import { spawn, execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const RUNS = path.join(REPO, '.verification-cache', 'verify-js-code'); // gitignored
const USAGE = `usage: jsc.mjs <command> [args] [--run <id>]
  launch [--no-build]             build, seed a fixture project, start an isolated app, wait until usable
  doctor                          read-only: is this instance ours, current, isolated and usable?
  stop                            kill this run's processes, delete its scratch state, keep evidence
  info [key]                      print this run's details as JSON, or one of them (project, evidence, userData)

  click <locator> [--right|--double] [--dialog accept|dismiss] [--in <css>] [--nth <n>]
                                  [--hover <css>]  first hover this element, for controls that only show on hover
  hover <locator>
  type <text>                     insert text at the current focus
  press <combo> [--dialog ...]    e.g. Enter, Escape, Meta+s, Meta+Shift+n
  wait <locator> [--contains <s>] [--gone] [--timeout <ms>]
  text <locator>                  print innerText
  term [--contains <s>] [--nth <n>]  print a visible terminal's output so far, waiting for <s> if given
  count <locator>                 print the number of visible matches
  attr <locator> <name>           print an attribute (or input "value")
  shot <name>                     evidence/<name>.png and evidence/<name>.txt (accessibility text)
  eval <js>                       observe only; never use it to change app state

locator: title=Exact | title^=Prefix | text=Exact | label=aria-label | placeholder=Exact | css=selector
         text= matches the innermost visible element. Add --in <css> to scope, --nth <n> to pick (0-based).`;

const die = (msg) => {
  console.error(`jsc: ${msg}`);
  process.exit(1);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const argv = process.argv.slice(2);
const flags = {};
const args = [];
const BOOLEAN = new Set(['no-build', 'right', 'double', 'gone']);
const VALUED = new Set(['run', 'dialog', 'in', 'nth', 'contains', 'timeout', 'hover']);
for (let i = 0; i < argv.length; i++) {
  const name = argv[i].startsWith('--') ? argv[i].slice(2) : null;
  if (name && BOOLEAN.has(name)) flags[name] = true;
  else if (name && VALUED.has(name)) {
    if (argv[i + 1] === undefined) die(`--${name} needs a value`);
    flags[name] = argv[++i];
  }
  else args.push(argv[i]);
}
const command = args.shift();
if (flags.dialog && !['accept', 'dismiss'].includes(flags.dialog)) die('--dialog takes accept or dismiss');

// ---- runs -----------------------------------------------------------------

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sh = (cmd, argList) => {
  try {
    return execFileSync(cmd, argList, { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};
/** True only if the pid is still the app this run started: pids get reused. */
const isOurs = (run) => isAlive(run.pid) && sh('ps', ['-p', String(run.pid), '-o', 'command=']).includes(run.userData);
const descendants = (pid) =>
  sh('pgrep', ['-P', String(pid)])
    .split('\n')
    .filter(Boolean)
    .map(Number)
    .flatMap((child) => [child, ...descendants(child)]);

function loadRun() {
  const all = fs.existsSync(RUNS)
    ? fs
        .readdirSync(RUNS)
        .map((id) => path.join(RUNS, id, 'run.json'))
        .filter((f) => fs.existsSync(f))
        .map((f) => JSON.parse(fs.readFileSync(f, 'utf8')))
    : [];
  const wanted = flags.run || process.env.JSC_RUN;
  if (wanted) return all.find((r) => r.id === wanted) ?? die(`no active run "${wanted}"`);
  if (all.length === 0) die('no active run; start one with: jsc.mjs launch');
  if (all.length > 1) die(`several active runs, pass --run <id>: ${all.map((r) => r.id).join(', ')}`);
  return all[0];
}

// ---- fixture --------------------------------------------------------------

const FILES = {
  'README.md': '# Fixture\n',
  'src/index.ts': "import { greet } from './greet';\n\nconsole.log(greet('world'));\n",
  'src/greet.ts': "import { shout } from './format';\n\nexport function greet(name: string): string {\n  return shout(`hello ${name}`);\n}\n",
  'src/format.ts': 'export function shout(text: string): string {\n  return text.toUpperCase();\n}\n',
  'src/orphan.ts': 'export function neverUsed(): number {\n  return 1;\n}\n',
  'src/cycleA.ts': "import { b } from './cycleB';\n\nexport const a = (): number => b();\n",
  'src/cycleB.ts': "import { a } from './cycleA';\n\nexport const b = (): number => a();\n",
};

function seed(state) {
  const home = path.join(state, 'home');
  const project = path.join(home, 'fixture');
  const write = (file, content, mode) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, { mode });
  };
  // At startup the usage bar reads the Claude token from the macOS keychain and runs `agy usage`.
  // These stubs keep a verification run away from the user's accounts.
  const bin = path.join(state, 'bin');
  write(path.join(bin, 'security'), '#!/bin/sh\nexit 44\n', 0o755);
  write(path.join(home, '.local/bin/agy'), '#!/bin/sh\necho "agy is stubbed in verification runs" >&2\nexit 1\n', 0o755);
  // A stray click on a launch button must not start a real agent either.
  for (const cli of ['claude', 'codex', 'agy']) write(path.join(bin, cli), `#!/bin/sh\necho "${cli} is stubbed in verification runs"\nexit 1\n`, 0o755);
  // Without a .zshrc, zsh opens its new-user wizard instead of a prompt.
  write(path.join(home, '.zshrc'), `export PATH="${bin}:$PATH"\nPROMPT='verify$ '\n`);
  write(path.join(home, '.gitconfig'), '[user]\n\tname = Verify\n\temail = verify@example.invalid\n[init]\n\tdefaultBranch = main\n');

  for (const [name, content] of Object.entries(FILES)) write(path.join(project, name), content);
  const git = (...a) => execFileSync('git', a, { cwd: project, env: { PATH: process.env.PATH, HOME: home }, stdio: 'pipe' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'fixture');
  // One modified and one untracked file, for Git status and diffs.
  write(path.join(project, 'src/format.ts'), FILES['src/format.ts'].replace('text.toUpperCase()', '`${text.toUpperCase()}!`'));
  write(path.join(project, 'notes.md'), 'untracked note\n');

  const userData = path.join(state, 'user-data');
  // The folder picker is a native dialog, so the project starts out pinned.
  write(path.join(userData, 'js-code-settings.json'), JSON.stringify({ pinnedRoots: [project] }, null, 2));
  fs.mkdirSync(path.join(state, 'tmp'), { recursive: true });
  return { home, project, userData, bin };
}

// ---- CDP ------------------------------------------------------------------

async function connect(run) {
  const targets = await fetch(`http://127.0.0.1:${run.port}/json/list`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json());
  const page = targets.find((t) => t.type === 'page');
  if (!page) throw new Error('the app has no window');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('could not open the DevTools socket'));
  });
  let seq = 0;
  const pending = new Map();
  const dialogs = [];
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${method} timed out; a native dialog may be open. Run stop, then launch again`));
      }, 15000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    } else if (msg.method === 'Page.javascriptDialogOpening') {
      dialogs.push(msg.params.message);
      // An unexpected dialog is dismissed so it cannot wedge the app, then reported as a failure.
      send('Page.handleJavaScriptDialog', { accept: flags.dialog === 'accept' }).catch(() => {});
    }
  };
  await send('Page.enable');
  // Behave as focused even when the user is working in another window.
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { send, evaluate, dialogs, close: () => ws.close() };
}

/** Runs in the page: finds visible elements for a locator and applies `fn` to them. */
function inPage(locator, scope, body) {
  const m = /^(title|text|label|placeholder|css)(\^?=)([\s\S]*)$/.exec(locator ?? '');
  if (!m) die(`bad locator "${locator}"\n${USAGE}`);
  return `(() => {
    const [kind, op, value] = ${JSON.stringify([m[1], m[2], m[3]])};
    const root = ${JSON.stringify(scope ?? null)} ? [...document.querySelectorAll(${JSON.stringify(scope ?? '')})] : [document];
    const same = (s) => s != null && (op === '^=' ? s.trim().startsWith(value) : s.trim() === value);
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const attr = { title: 'title', label: 'aria-label', placeholder: 'placeholder' }[kind];
    const pick = (r) => kind === 'css' ? [...r.querySelectorAll(value)]
      : attr ? [...r.querySelectorAll('[' + attr + ']')].filter((el) => same(el.getAttribute(attr)))
      : [...r.querySelectorAll('*')].filter((el) => same(el.innerText)).filter((el, _, all) => !all.some((o) => o !== el && el.contains(o)));
    const els = [...new Set(root.flatMap(pick))].filter(visible);
    ${body}
  })()`;
}

const KEYS = {
  Enter: ['Enter', 13, '\r'], Escape: ['Escape', 27], Tab: ['Tab', 9], Backspace: ['Backspace', 8], Delete: ['Delete', 46],
  Space: ['Space', 32, ' '], ArrowLeft: ['ArrowLeft', 37], ArrowUp: ['ArrowUp', 38], ArrowRight: ['ArrowRight', 39],
  ArrowDown: ['ArrowDown', 40], Home: ['Home', 36], End: ['End', 35], ',': ['Comma', 188, ','],
};

async function press(cdp, combo) {
  const parts = combo.split('+');
  const name = parts.pop();
  const bits = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, shift: 8 };
  const modifiers = parts.reduce((sum, p) => sum | (bits[p.toLowerCase()] ?? die(`unknown modifier "${p}"`)), 0);
  let key = name === 'Space' ? ' ' : name;
  let [code, vk, text] = KEYS[name] ?? [];
  if (!code) {
    if (!/^[a-z0-9]$/i.test(name)) die(`unknown key "${name}"`);
    key = modifiers & 8 ? name.toUpperCase() : name.toLowerCase();
    code = /\d/.test(name) ? `Digit${name}` : `Key${name.toUpperCase()}`;
    vk = name.toUpperCase().charCodeAt(0);
    text = key;
  }
  const base = { modifiers, key, code, windowsVirtualKeyCode: vk };
  const typed = text && !(modifiers & 7) ? { type: 'keyDown', text } : { type: 'rawKeyDown' };
  // macOS resolves Cmd+A in a text field through the Edit menu, which synthetic keys never reach.
  const commands = modifiers === 4 && key === 'a' ? ['selectAll'] : [];
  await cdp.send('Input.dispatchKeyEvent', { ...base, ...typed, commands });
  await cdp.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
}

/** Hovers `--hover` and clicks in one go. The user's real mouse can end a hover, so a lost one is retried. */
async function click(cdp, locator) {
  for (let attempt = 1; ; attempt++) {
    try {
      if (flags.hover) await pointer(cdp, `css=${flags.hover}`, { click: false, scope: null, nth: undefined });
      return await pointer(cdp, locator, { click: true, timeout: flags.hover ? 1000 : undefined });
    } catch (err) {
      // Every one of these errors is thrown before the button is pressed, so nothing is clicked twice.
      if (!flags.hover || attempt === 5 || !err.beforePress) throw err;
    }
  }
}

const beforePress = (message) => Object.assign(new Error(message), { beforePress: true });

async function pointer(cdp, locator, { click, scope = flags.in, nth: wanted = flags.nth, timeout }) {
  const nth = Number(wanted ?? 0);
  const find = () =>
    cdp.evaluate(
      inPage(
        locator,
        scope,
        `const el = els[${nth}];
         if (!el) return { count: els.length };
         el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
         const r = el.getBoundingClientRect();
         const x = r.left + r.width / 2, y = r.top + r.height / 2;
         const top = document.elementFromPoint(x, y);
         const inner = top?.closest('button');
         const stolen = !!inner && inner !== el && el.contains(inner);
         return { count: els.length, x, y, disabled: !!el.disabled, hit: !!top && !stolen && (el.contains(top) || top.contains(el)),
           cover: top ? top.tagName.toLowerCase() + '.' + [...top.classList].join('.') : 'nothing' };`
      )
    );
  const deadline = Date.now() + Number(timeout ?? flags.timeout ?? 5000);
  let at = await find();
  let last;
  // Wait for the element to exist and hold still: panes animate into place.
  while (Date.now() < deadline && (at.x === undefined || !at.hit || !last || last.x !== at.x || last.y !== at.y)) {
    last = at;
    await sleep(100);
    at = await find();
  }
  if (at.x === undefined) throw beforePress(`"${locator}" not found (${at.count} visible matches)`);
  if (wanted === undefined && at.count > 1) throw beforePress(`"${locator}" is ambiguous: ${at.count} matches. Add --in or --nth`);
  // Some controls appear, or grow into place, only while the pointer is over their row.
  const mouse = (type, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, ...extra });
  await mouse('mouseMoved');
  if (!click) return;
  // Hovering a sidebar row reveals launch buttons under its center: look again before pressing.
  await sleep(200);
  at = await find();
  if (at.x === undefined) throw beforePress(`"${locator}" went away on hover`);
  if (!at.hit) throw beforePress(`"${locator}" is covered by ${at.cover}; click something inside it instead`);
  if (at.disabled) throw beforePress(`"${locator}" is disabled`);
  const button = flags.right ? 'right' : 'left';
  for (let n = 1; n <= (flags.double ? 2 : 1); n++) {
    await mouse('mousePressed', { button, clickCount: n });
    await mouse('mouseReleased', { button, clickCount: n });
  }
}

/** Terminal output without colors, titles and cursor movement. */
const plain = (raw) =>
  raw
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
    .replace(/\x1b[[(][0-9;?>=]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[=>78]/g, '')
    .replace(/\r+\n/g, '\n')
    .replace(/[\x00-\x08\r]/g, '');

async function shot(cdp, run, name) {
  if (!/^[\w.-]+$/.test(name ?? '')) die('shot needs a simple file name');
  const file = path.join(run.evidence, name);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`${file}.png`, Buffer.from(data, 'base64'));
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const lines = [];
  const walk = (node, depth) => {
    const role = node.role?.value;
    const label = node.name?.value?.trim();
    const shown = !node.ignored && role !== 'InlineTextBox' && (label || node.value?.value);
    if (shown) lines.push(`${'  '.repeat(depth)}${role} "${label ?? ''}"${node.value?.value ? ` = ${node.value.value}` : ''}`);
    for (const id of node.childIds ?? []) if (byId.has(id)) walk(byId.get(id), depth + (shown ? 1 : 0));
  };
  if (nodes[0]) walk(nodes[0], 0);
  fs.writeFileSync(`${file}.txt`, lines.join('\n') + '\n');
  console.log(`${file}.png\n${file}.txt`);
}

// ---- commands -------------------------------------------------------------

function newestMtime(dir) {
  return Math.max(
    ...fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => fs.statSync(path.join(e.parentPath, e.name)).mtimeMs)
  );
}

async function doctor(run) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  check('process is the one this run started', isOurs(run), `pid ${run.pid}`);
  const built = Math.min(...['dist/index.html', 'dist-electron/main.js'].map((f) => fs.statSync(path.join(REPO, f)).mtimeMs));
  const source = Math.max(...['src', 'electron'].map((d) => newestMtime(path.join(REPO, d))));
  check('build is newer than the source', built >= source, 'if not: stop, then launch');
  check('app started after the build', run.startedAt >= built, 'if not: stop, then launch');
  let cdp;
  try {
    cdp = await connect(run);
    const page = await cdp.evaluate(
      `(async () => ({ url: location.href, home: await window.jscode.getHomeDir(), brand: !!document.querySelector('.app-brand'),
        roots: (await window.jscode.getSettings()).pinnedRoots, modal: !!document.querySelector('.modal-backdrop') }))()`
    );
    check("page is this checkout's build", page.url.startsWith(pathToFileURL(path.join(REPO, 'dist/index.html')).href), page.url);
    check('home folder is the scratch one', page.home === run.home, page.home);
    check('interface is drawn', page.brand, '');
    check('fixture project is pinned', page.roots.includes(run.project), page.roots.join(', '));
    check('no modal is left open', !page.modal, 'if one is: click text=Cancel');
  } catch (err) {
    check('window answers', false, err.message);
  } finally {
    cdp?.close();
  }
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
  return checks.every((c) => c.ok);
}

async function stop(run) {
  if (isOurs(run)) {
    const pids = [run.pid, ...descendants(run.pid)];
    // SIGTERM would open the native "Quit JS Code?" prompt while a terminal is running.
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone with its parent
      }
    }
    for (let i = 0; i < 50 && pids.some(isAlive); i++) await sleep(100);
    const left = pids.filter(isAlive);
    if (left.length) die(`still running: ${left.join(', ')}; scratch state kept at ${run.state}`);
  }
  fs.rmSync(run.state, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  fs.rmSync(path.join(RUNS, run.id, 'run.json'), { force: true });
  console.log(`stopped ${run.id}\nevidence kept: ${run.evidence}`);
  for (const f of fs.readdirSync(run.evidence)) console.log(`  ${f}`);
}

async function launch() {
  if (!flags['no-build']) execFileSync('npm', ['run', 'build'], { cwd: REPO, stdio: ['ignore', 'ignore', 'inherit'] });
  const id = flags.run || `${new Date().toISOString().replace(/\D/g, '').slice(2, 14)}-${process.pid}`;
  if (!/^[\w-]+$/.test(id)) die('--run takes letters, digits, - and _');
  if (fs.existsSync(path.join(RUNS, id))) die(`run "${id}" already exists`);
  const evidence = path.join(RUNS, id, 'evidence');
  fs.mkdirSync(evidence, { recursive: true });
  const state = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jscv-')));
  const run = { id, repo: REPO, state, evidence, ...seed(state) };

  // Only what the app needs: no API keys, CLAUDE_CONFIG_DIR, GH_TOKEN or ELECTRON_RUN_AS_NODE from the caller.
  const env = {
    HOME: run.home, TMPDIR: path.join(state, 'tmp'), PATH: `${run.bin}:${process.env.PATH}`, SHELL: '/bin/zsh',
    USER: process.env.USER, LOGNAME: process.env.LOGNAME, LANG: process.env.LANG || 'en_US.UTF-8',
  };
  const electron = path.join(REPO, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  const log = fs.openSync(path.join(evidence, 'app.log'), 'a');
  const child = spawn(
    electron,
    [
      REPO, `--user-data-dir=${run.userData}`, '--remote-debugging-port=0', '--use-mock-keychain',
      // Keep drawing while the window is behind others.
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
    ],
    { cwd: REPO, env, detached: true, stdio: ['ignore', log, log] }
  );
  child.unref();
  run.pid = child.pid;
  run.startedAt = Date.now();
  const save = () => fs.writeFileSync(path.join(RUNS, id, 'run.json'), JSON.stringify(run, null, 2));
  save();

  let problem = 'the app did not start';
  for (const deadline = Date.now() + 30000; Date.now() < deadline && isAlive(run.pid); await sleep(250)) {
    let cdp;
    try {
      run.port = Number(fs.readFileSync(path.join(run.userData, 'DevToolsActivePort'), 'utf8').split('\n')[0]);
      cdp = await connect(run);
      // Usable means the pinned project is drawn and its Git status has loaded, not just that a page answers.
      const ready = await cdp.evaluate(`!!document.querySelector('.root-row .tree-git-dot')`);
      if (ready) {
        // Terminals draw to a WebGL canvas, so listen to the same output stream the terminal gets.
        await cdp.evaluate(`window.__jscOutput = {}; window.jscode.onPtyData(({ id, data }) => {
          window.__jscOutput[id] = ((window.__jscOutput[id] ?? '') + data).slice(-200000); }); true`);
        save();
        console.log(JSON.stringify(run, null, 2));
        return;
      }
      problem = 'the pinned project never appeared in the sidebar';
    } catch (err) {
      problem = err.message;
    } finally {
      cdp?.close();
    }
  }
  console.error(`jsc: launch failed: ${problem}. See ${path.join(evidence, 'app.log')}`);
  await stop(run);
  process.exit(1);
}

async function drive(run) {
  if (!isOurs(run)) throw new Error('the app is not running; run stop, then launch');
  const cdp = await connect(run);
  try {
    const [first, second] = args;
    if (command === 'click') await click(cdp, first);
    else if (command === 'hover') await pointer(cdp, first, { click: false });
    else if (command === 'type') await cdp.send('Input.insertText', { text: first ?? '' });
    else if (command === 'press') await press(cdp, first ?? '');
    else if (command === 'shot') await shot(cdp, run, first);
    else if (command === 'eval') console.log(JSON.stringify(await cdp.evaluate(first), null, 2));
    else if (command === 'count') console.log(await cdp.evaluate(inPage(first, flags.in, 'return els.length;')));
    else if (command === 'term') {
      const read = `(() => { const panes = [...document.querySelectorAll('.terminal-pane:not(.hidden-pane)')].filter((p) => p.querySelector('.xterm'));
        const pane = panes[${Number(flags.nth ?? 0)}]; return pane ? { count: panes.length, raw: window.__jscOutput?.[pane.dataset.paneId] ?? '' } : null; })()`;
      const timeout = Number(flags.timeout ?? 5000);
      const deadline = Date.now() + timeout;
      for (;;) {
        const found = await cdp.evaluate(read);
        if (found?.count > 1 && flags.nth === undefined) throw new Error(`${found.count} terminals are visible; add --nth`);
        const output = found && plain(found.raw);
        if (output !== null && output.includes(flags.contains ?? '')) {
          console.log(output);
          break;
        }
        if (Date.now() > deadline) throw new Error(found ? `waited ${timeout} ms for "${flags.contains}" in:\n${output}` : 'no visible terminal');
        await sleep(100);
      }
    } else if (command === 'text' || command === 'attr') {
      const read = command === 'text' ? 'el.innerText' : `(${JSON.stringify(second)} === 'value' ? el.value : el.getAttribute(${JSON.stringify(second)}))`;
      const value = await cdp.evaluate(inPage(first, flags.in, `const el = els[${Number(flags.nth ?? 0)}]; return el ? { v: ${read} } : null;`));
      if (!value) throw new Error(`"${first}" not found`);
      console.log(value.v);
    } else if (command === 'wait') {
      const probe = inPage(first, flags.in, `return els.some((el) => ${JSON.stringify(flags.contains ?? '')} === '' || el.innerText.includes(${JSON.stringify(flags.contains ?? '')}));`);
      const timeout = Number(flags.timeout ?? 5000);
      const deadline = Date.now() + timeout;
      while ((await cdp.evaluate(probe)) === Boolean(flags.gone)) {
        if (Date.now() > deadline) throw new Error(`waited ${timeout} ms for "${first}"${flags.contains ? ` containing "${flags.contains}"` : ''}${flags.gone ? ' to go away' : ''}`);
        await sleep(100);
      }
    } else die(`unknown command "${command}"\n${USAGE}`);
    await sleep(150); // let React settle, and let a dialog arrive
    for (const message of cdp.dialogs) console.log(`dialog ${flags.dialog === 'accept' ? 'accepted' : 'dismissed'}: ${message}`);
    if (cdp.dialogs.length && !flags.dialog) throw new Error('unexpected dialog (dismissed)');
    if (!cdp.dialogs.length && flags.dialog) throw new Error('expected a dialog, none opened');
  } finally {
    cdp.close();
  }
}

if (!command) {
  console.log(USAGE);
  process.exit(0);
}
if (process.platform !== 'darwin') die('this harness supports macOS only');
try {
  if (command === 'launch') await launch();
  else {
    const run = loadRun();
    if (command === 'doctor') process.exitCode = (await doctor(run)) ? 0 : 1;
    else if (command === 'stop') await stop(run);
    else if (command === 'info') console.log(args[0] ? run[args[0]] ?? die(`no "${args[0]}" in this run`) : JSON.stringify(run, null, 2));
    else await drive(run);
  }
} catch (err) {
  die(err.message);
}
