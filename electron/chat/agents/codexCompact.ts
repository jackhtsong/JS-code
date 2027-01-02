import type { ChildProcessWithoutNullStreams } from 'child_process';
import type { ChatEvent, ChatSendOptions } from '../types';

/** One local App Server per compaction. Closing stdin ends the server after the turn. */
export function compactCodex(
  proc: ChildProcessWithoutNullStreams,
  { id, cwd, model }: ChatSendOptions,
  threadId: string,
  emit: (event: ChatEvent) => void
): (line: string) => void {
  let finished = false;
  let requestId = 0;
  let pending: string;
  let compacting = false;
  const timer = setTimeout(() => finish('Codex timed out while compacting this chat.'), 180_000);
  const finish = (error?: string) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    proc.stdin.end();
    const stop = setTimeout(() => proc.kill('SIGKILL'), 3000);
    proc.once('close', () => clearTimeout(stop));
    if (error) emit({ id, type: 'error', message: error });
    else emit({ id, type: 'assistant_delta', text: 'Conversation compacted.' });
    emit({ id, type: 'turn_done' });
  };
  proc.once('close', () => clearTimeout(timer));
  proc.stdin.on('error', (err) => finish(err.message));

  const send = (message: object) => proc.stdin.write(JSON.stringify(message) + '\n');
  const request = (method: string, params: object) => {
    pending = method;
    send({ id: ++requestId, method, params });
  };
  request('initialize', { clientInfo: { name: 'js_code', title: 'JS Code', version: '1.0.0' } });

  return (line) => {
    if (finished) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.method) {
      if (msg.id != null) {
        send({ id: msg.id, error: { code: -32601, message: 'Unsupported during compaction' } });
        return;
      }
      if (!compacting || msg.params?.threadId !== threadId) return;
      if (msg.method === 'error' && !msg.params.willRetry) {
        finish(msg.params.error?.message || 'Codex could not compact this chat.');
      }
      if (msg.method === 'turn/completed') {
        const turn = msg.params.turn;
        finish(turn?.status === 'completed' ? undefined : turn?.error?.message || 'Compaction interrupted.');
      }
      return;
    }
    if (msg.id !== requestId) return;
    if (msg.error) return finish(msg.error.message || 'Codex App Server request failed.');
    switch (pending) {
      case 'initialize':
        send({ method: 'initialized' });
        request('account/read', { refreshToken: false });
        break;
      case 'account/read':
        if (msg.result?.account?.type !== 'chatgpt') {
          return finish('Sign in to Codex with ChatGPT to use /compact without an API key.');
        }
        request('thread/resume', {
          threadId,
          cwd,
          model: model || undefined,
          modelProvider: 'openai',
          sandbox: 'read-only',
          approvalPolicy: 'never',
          excludeTurns: true,
        });
        break;
      case 'thread/resume':
        if (msg.result?.thread?.id !== threadId) return finish('Codex could not resume this chat.');
        compacting = true;
        // The RPC acknowledgement only confirms scheduling. Wait for turn/completed.
        request('thread/compact/start', { threadId });
        break;
    }
  };
}
