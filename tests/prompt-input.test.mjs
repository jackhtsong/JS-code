import test from 'node:test';
import assert from 'node:assert/strict';
import { findAgentInput, findShellInput } from '../src/modules/terminal/promptInput.ts';

const COLS = 40;
const RULE = '─'.repeat(COLS);

/** Rows as the terminal holds them. ~text~ is faint, a leading \ marks a wrapped row, and emoji take two columns. */
const screen = (...lines) =>
  lines.map((line) => {
    const row = { cells: [], faint: [], wrapped: line.startsWith('\\') };
    let faint = false;
    for (const char of row.wrapped ? line.slice(1) : line) {
      if (char === '~') {
        faint = !faint;
        continue;
      }
      row.cells.push(char);
      row.faint.push(faint);
      if (/\p{Emoji_Presentation}/u.test(char)) {
        row.cells.push('');
        row.faint.push(faint);
      }
    }
    while (row.cells.length < COLS) {
      row.cells.push(' ');
      row.faint.push(false);
    }
    return row;
  });

test('agent: only the text in the prompt box, not the chat above or the hints below', () => {
  const rows = screen('❯ an earlier message', '  a reply', RULE, '❯\u00a0fix the bug', RULE, '  auto mode on (shift+tab to cycle)', '');
  assert.deepEqual(findAgentInput(rows), { start: { row: 3, col: 2 }, end: { row: 3, col: 13 }, text: 'fix the bug' });
  assert.equal(findAgentInput(screen(RULE, '> hello', RULE, '? for shortcuts')).text, 'hello');
});

test('agent: every line of a long prompt, blank ones included', () => {
  const found = findAgentInput(screen(RULE, '❯ one', '', '  two 😀', '', RULE));
  assert.deepEqual(found, { start: { row: 1, col: 2 }, end: { row: 3, col: 8 }, text: 'one\n\ntwo 😀' });
});

test('agent: a placeholder is not typed text', () => {
  assert.equal(findAgentInput(screen(RULE, '❯ ~Try "how do I log an error?"~', RULE)), null);
  assert.equal(findAgentInput(screen('no prompt here')), null);
});

test('agent: a prompt without lines around it', () => {
  assert.equal(findAgentInput(screen('› earlier', '', '› now', '  more', '', '  ? for shortcuts')).text, 'now\nmore');
});

test('agent: a box with side borders', () => {
  const edge = (text) => `│ ${text}`.padEnd(COLS - 1) + '│';
  assert.equal(findAgentInput(screen('╭' + '─'.repeat(COLS - 2) + '╮', edge('> hi there'), '╰' + '─'.repeat(COLS - 2) + '╯')).text, 'hi there');
});

test('shell: the command, without the prompt or earlier commands', () => {
  const rows = screen('me@mac ~~~ % ls'.replaceAll('~', ''), 'a.txt', 'me@mac  % git status');
  const found = findShellInput(rows, 2, { before: 'me@mac  % ', after: '' });
  assert.deepEqual(found, { start: { row: 2, col: 10 }, end: { row: 2, col: 20 }, text: 'git status' });
});

test('shell: wrapped and multi-line commands, right-hand prompts and suggestions', () => {
  const start = { before: '$ ', after: '' };
  assert.equal(findShellInput(screen('$ ' + 'a'.repeat(COLS - 2), '\\bcd'), 1, start).text, 'a'.repeat(COLS - 2) + 'bcd');
  // zsh wraps by itself, here at a space.
  const words = 'word '.repeat(14).trimEnd();
  const typed = `$ ${words}`;
  assert.equal(findShellInput(screen(typed.slice(0, COLS), typed.slice(COLS)), 1, start).text, words);
  assert.equal(findShellInput(screen('$ echo "a', 'b"'), 1, start).text, 'echo "a\nb"');
  assert.equal(findShellInput(screen('$ git' + ' '.repeat(COLS - 10) + '12:30'), 0, { before: '$ ', after: '   12:30' }).text, 'git');
  const clock = { before: '$ ', after: ' '.repeat(20) + '12:30' };
  assert.equal(findShellInput(screen('$ git' + ' '.repeat(COLS - 11) + '12:30', 'a completion'), 0, clock).text, 'git');
  assert.equal(findShellInput(screen('$ ' + '😀'.repeat(19), 'ab'), 1, start).text, '😀'.repeat(19) + 'ab');
  assert.equal(findShellInput(screen('$ git~ status --short~'), 0, start).text, 'git');
  assert.equal(findShellInput(screen('$ '), 0, start), null);
  assert.equal(findShellInput(screen('something else'), 0, start), null);
});
