import * as fs from 'fs';
import * as path from 'path';
import type { AgentTurnOptions, ChatEvent, LiveIo, LiveTurn } from '../types';
import { clipPreview } from './editPreview';
import { RpcClient, type RpcMessage } from './rpc';

type Json = Record<string, unknown>;

const snake = (text: unknown) => String(text ?? '').replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** An App Server item in the shape `codex exec --json` gives it, so both go through one parser. */
function execItem(item: Json): Json | undefined {
  const refused = item.status === 'declined' || item.status === 'failed';
  switch (item.type) {
    case 'agentMessage':
      return { ...item, type: 'agent_message' };
    case 'reasoning':
      return { ...item, type: 'reasoning', text: Array.isArray(item.summary) ? item.summary.join('\n\n') : '' };
    case 'commandExecution':
      return {
        ...item,
        type: 'command_execution',
        exit_code: item.exitCode ?? (refused ? 1 : 0),
        aggregated_output: item.aggregatedOutput ?? (item.status === 'declined' ? 'Denied' : ''),
      };
    case 'fileChange':
      return { ...item, type: 'file_change', status: refused ? 'failed' : item.status };
    case 'mcpToolCall':
      return { ...item, type: 'mcp_tool_call', error: item.error ?? undefined, result: item.result ?? undefined };
    case 'webSearch':
      return { ...item, type: 'web_search' };
    case 'collabAgentToolCall':
      return {
        ...item,
        type: 'collab_tool_call',
        tool: snake(item.tool),
        status: snake(item.status),
        sender_thread_id: item.senderThreadId,
        receiver_thread_ids: item.receiverThreadIds,
        agents_states: Object.fromEntries(
          Object.entries((item.agentsStates ?? {}) as Record<string, { status?: unknown } | null>).map(
            ([thread, state]) => [thread, { status: snake(state?.status) }]
          )
        ),
      };
    default:
      return undefined;
  }
}

function insideGitRepo(dir: string): boolean {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, '.git'))) return true;
    if (at === path.dirname(at)) return false;
  }
}

function describePermissions(permissions: Json): string {
  const files = permissions.fileSystem as
    | { read?: string[] | null; write?: string[] | null; entries?: { access: string; path: Json }[] | null }
    | null
    | undefined;
  const lines = [
    ...(files?.read ?? []).map((p) => `Read ${p}`),
    ...(files?.write ?? []).map((p) => `Write ${p}`),
    ...(files?.entries ?? []).map((e) => `${e.access}: ${String(e.path.path ?? e.path.pattern ?? JSON.stringify(e.path.value))}`),
  ];
  if ((permissions.network as { enabled?: boolean } | null | undefined)?.enabled) lines.push('Use the network');
  return lines.join('\n');
}

/** One message over the local Codex App Server. `codex exec` has no way to ask. */
export function codexLiveTurn(
  opts: AgentTurnOptions,
  io: LiveIo,
  id: string,
  parseLine: (line: string, id: string) => ChatEvent[]
): LiveTurn {
  const rpc = new RpcClient(io.send);
  const asked = new Map<string, (allow: boolean) => void>();
  const changesOf = new Map<string, { path: string; diff?: string }[]>();
  let events: ChatEvent[] = [];
  let threadId = opts.sessionId;
  let turnId: string | undefined;

  const finish = (error?: string) => {
    if (error) events.push({ id, type: 'error', message: error });
    events.push({ id, type: 'turn_done' });
    io.end();
  };

  const open = () => {
    rpc.notify('initialized');
    const params = {
      cwd: opts.cwd,
      model: opts.model || undefined,
      // Without Git, edits can't be undone, so there every one of them asks.
      sandbox: opts.mode === 'workspace-write' && insideGitRepo(opts.cwd) ? 'workspace-write' : 'read-only',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      config: {
        ...(opts.extraDirs?.length ? { 'sandbox_workspace_write.writable_roots': opts.extraDirs } : {}),
        ...(opts.mcp?.url
          ? {
              'mcp_servers.jscode.url': opts.mcp.url,
              // The team plan has its own card.
              'mcp_servers.jscode.default_tools_approval_mode': 'approve',
            }
          : {}),
      },
    };
    const onThread = (result: Json) => {
      const thread = (result.thread as { id?: unknown } | undefined)?.id;
      if (typeof thread !== 'string') return finish('Codex did not start a conversation.');
      threadId = thread;
      events.push({ id, type: 'session', sessionId: thread });
      rpc.request(
        'turn/start',
        { threadId, input: [{ type: 'text', text: opts.prompt }], ...(opts.effort ? { effort: opts.effort } : {}) },
        (started) => {
          turnId = (started.turn as { id?: string } | undefined)?.id;
        },
        finish
      );
    };
    if (threadId) rpc.request('thread/resume', { threadId, excludeTurns: true, ...params }, onThread, finish);
    else rpc.request('thread/start', params, onThread, finish);
  };

  const ask = (msg: RpcMessage, title: string, detail: string, key: string, respond: (allow: boolean) => object) => {
    const rpcId = msg.id!;
    const requestId = String(rpcId);
    asked.set(requestId, (allow) => rpc.respond(rpcId, respond(allow)));
    const reason = typeof msg.params?.reason === 'string' ? msg.params.reason : '';
    events.push({
      id,
      type: 'permission_request',
      requestId,
      title,
      detail: [detail, reason].filter(Boolean).join('\n\n'),
      ...(key ? { rememberKey: key } : {}),
    });
  };
  const decision = (allow: boolean) => ({ decision: allow ? 'accept' : 'decline' });

  const onRequest = (msg: RpcMessage & { method: string }) => {
    const params = msg.params ?? {};
    switch (msg.method) {
      case 'item/commandExecution/requestApproval': {
        const host = (params.networkApprovalContext as { host?: string } | null | undefined)?.host;
        if (host) return ask(msg, 'Connect to this host?', host, JSON.stringify(['host', host]), decision);
        const command = typeof params.command === 'string' ? params.command : '';
        const key = command && params.kind !== 'writeStdin' ? JSON.stringify(['command', command, params.cwd]) : '';
        return ask(msg, 'Run this command?', command, key, decision);
      }
      case 'item/fileChange/requestApproval': {
        const changes = changesOf.get(String(params.itemId)) ?? [];
        const files = changes.map((c) => c.path).join('\n');
        const preview = clipPreview(changes.map((c) => [c.path, c.diff].filter(Boolean).join('\n\n')).join('\n\n'));
        if (typeof params.grantRoot === 'string' && params.grantRoot) {
          return ask(msg, 'Allow edits in this folder?', params.grantRoot, '', decision);
        }
        return ask(msg, changes.length === 1 ? 'Edit this file?' : 'Edit these files?', preview, files && JSON.stringify(['edit', files]), decision);
      }
      case 'item/permissions/requestApproval': {
        const wanted = (params.permissions ?? {}) as Json;
        const granted = Object.fromEntries(Object.entries(wanted).filter(([, value]) => value != null));
        return ask(msg, 'Give Codex this access?', describePermissions(wanted), '', (allow) => ({
          permissions: allow ? granted : {},
          scope: 'turn',
        }));
      }
      case 'mcpServer/elicitation/request': {
        const fields = (params.requestedSchema as { properties?: object } | undefined)?.properties ?? {};
        // A yes or no can be answered here; a form can't.
        if (params.mode !== 'form' || Object.keys(fields).length > 0) {
          return rpc.respond(msg.id!, { action: 'decline' });
        }
        return ask(msg, 'Allow this?', String(params.message ?? ''), '', (allow) =>
          allow ? { action: 'accept', content: {} } : { action: 'decline' }
        );
      }
      case 'item/tool/requestUserInput':
        return rpc.respond(msg.id!, { answers: {} });
      default:
        return rpc.refuse(msg.id!, 'Not supported by JS Code');
    }
  };

  const onNotification = ({ method, params = {} }: RpcMessage) => {
    if (method === 'serverRequest/resolved') {
      const requestId = String(params.requestId);
      if (asked.delete(requestId)) events.push({ id, type: 'permission_resolved', requestId });
      return;
    }
    if (method === 'item/started') {
      // Also those of subagents, which ask through the same connection.
      const item = params.item as Json;
      if (item?.type === 'fileChange' && Array.isArray(item.changes)) {
        changesOf.set(String(item.id), item.changes);
      }
    }
    if (params.threadId !== threadId) return;
    if (method === 'item/started' || method === 'item/completed') {
      const item = execItem((params.item ?? {}) as Json);
      if (item) events.push(...parseLine(JSON.stringify({ type: method.replace('/', '.'), item }), id));
    } else if (method === 'error' && !params.willRetry) {
      const message = (params.error as { message?: string } | undefined)?.message;
      events.push({ id, type: 'error', message: message || 'Codex turn failed' });
    } else if (method === 'turn/completed') {
      const turn = params.turn as { status?: string; error?: { message?: string } | null } | undefined;
      finish(turn?.status === 'failed' ? turn.error?.message || 'Codex turn failed' : undefined);
    }
  };

  const answer = (requestId: string, allow: boolean) => {
    const respond = asked.get(requestId);
    asked.delete(requestId);
    respond?.(allow);
  };

  return {
    start() {
      rpc.request(
        'initialize',
        { clientInfo: { name: 'js_code', title: 'JS Code', version: '1.0.0' } },
        open,
        finish
      );
    },
    parse(line) {
      events = [];
      const msg = rpc.receive(line);
      if (msg?.id != null) onRequest(msg);
      else if (msg) onNotification(msg);
      return events;
    },
    answer,
    stop() {
      for (const requestId of [...asked.keys()]) answer(requestId, false);
      if (threadId && turnId) rpc.request('turn/interrupt', { threadId, turnId }, () => {}, () => {});
      io.end();
    },
  };
}
