export const title = 'Terminal and Chat Conversation Lifecycle';

export const colors = {
  terminal: 'blue',
  chat: 'teal',
  closed: 'tan',
};

export function group(v) {
  return v.paneMode;
}

export function state(v) {
  if (v.paneMode === 'closed') {
    return v.activePty !== 0 ? 'Closed (orphan terminal)' : 'Closed';
  }
  const convCount = Array.isArray(v.convProcs) ? v.convProcs.length : 0;
  const suffix = convCount > 1 ? ' [2 procs on chat]' : '';
  if (v.paneMode === 'terminal') {
    if (v.activePty !== 0 && v.ptyLaunchedForMount && v.activePtyRun !== v.restartCount) {
      return `Terminal (stale run active)${suffix}`;
    }
    if (v.activePty !== 0) {
      return `Terminal running${suffix}`;
    }
    return `Terminal starting${suffix}`;
  }
  if (v.activePty !== 0) {
    return `Chat (orphan terminal)${suffix}`;
  }
  if (v.activeChat !== 0 && !v.activeChatAborted && !v.activeChatSawDone) {
    return v.activeChatTurn === v.uiTurn
      ? `Chat streaming${suffix}`
      : `Chat (stale turn running)${suffix}`;
  }
  if (v.uiStreaming) {
    return `Chat waiting${suffix}`;
  }
  return `Chat idle${suffix}`;
}

export function step(action, from, to) {
  switch (action) {
    case 'StartTerminalLaunch':
      return 'terminal starts launching';
    case 'FinishLaunchChatWait':
      return from.liveChats.length > 0
        ? 'terminal launch times out waiting for chat'
        : 'chat process exits before terminal launch';
    case 'LaunchFinishesChatWait':
      return 'chat process exits before terminal launch';
    case 'LaunchChatWaitTimesOut':
      return 'terminal launch times out waiting for chat';
    case 'FinishLaunchPtyWait':
      return from.livePtys.includes(from.trackedPtyExit)
        ? 'relaunch times out waiting for old terminal'
        : 'old terminal exits before relaunch';
    case 'LaunchFinishesPtyWait':
      return 'old terminal exits before relaunch';
    case 'LaunchPtyWaitTimesOut':
      return 'relaunch times out waiting for old terminal';
    case 'PtyManagerSpawns':
      return from.creatingToken === 0 || (to.ptyLaunchedForMount && to.activePtyRun !== to.restartCount)
        ? 'delayed terminal finishes spawning after cancel'
        : 'terminal process starts';
    case 'PtyReportsSession':
      return 'terminal reports a conversation';
    case 'PtyProcessExits':
      return 'terminal process exits';
    case 'UserSendsChatMessage':
      return 'you send a chat message';
    case 'ChatSendFinishesChatWait':
      return 'previous chat exits';
    case 'ChatSendChatWaitTimesOut':
      return 'chat waits too long, sends SIGTERM';
    case 'ChatSendTermWaitTimesOut':
      return 'chat SIGTERM wait times out';
    case 'FinishChatPtyWait':
      return from.livePtys.includes(from.trackedPtyExit)
        ? 'chat turn times out waiting for terminal'
        : 'terminal exits before chat turn';
    case 'ChatSendFinishesPtyWait':
      return 'terminal exits before chat turn';
    case 'ChatSendPtyWaitTimesOut':
      return 'chat turn times out waiting for terminal';
    case 'ChatManagerSpawns':
      return to.activeChat !== from.activeChat ? 'chat CLI process starts' : 'cancelled chat send stops';
    case 'ChatEmitsSession':
      return 'chat reports a conversation';
    case 'ChatEmitsTurnDone':
      return 'chat finishes replying (saving)';
    case 'ChatProcessCloses':
      return 'chat CLI process exits';
    case 'UserAbortsChat':
      return 'you stop the chat reply';
    case 'SwitchTerminalToChat':
      return 'you switch from Terminal to Chat';
    case 'SwitchChatToTerminal':
      return 'you switch from Chat to Terminal';
    case 'RestartPane':
      return 'you restart the pane';
    case 'ClosePane':
      return 'you close the pane';
    case 'Quiescent':
      return null;
    default:
      return action;
  }
}
