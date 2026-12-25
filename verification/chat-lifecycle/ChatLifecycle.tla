---- MODULE ChatLifecycle ----
(*
  Models one JS Code pane sharing a single CLI conversation (claude or agy, fixed cwd)
  between Terminal mode and Chat mode.

  Covered source files (synced at commit 1d792b7aeee4c7d8f65288d0d71607a5ba6e63e2):
    - electron/ipc/pty.ts        (registerPtyIpc: pty:create, pty:kill, runs, creating)
    - electron/ptyManager.ts     (PtyManager: create, kill, onExit, waitForExit, extraEnv)
    - electron/agentChats.ts     (AgentChats: launch, suspend, forget, resumeForChat, waitForChatExit)
    - electron/chat/chatManager.ts (ChatManager: endPrevious, resumeId, send, abort, kill)
    - src/modules/terminal/index.tsx (switchViewMode, restartTerminal, onClose, onExit)
    - src/modules/chat/ChatPane.tsx  (handleSend, handleAbort, turn_done/exit handling)
*)
EXTENDS Naturals, FiniteSets

CONSTANTS MaxOps, MaxRestarts

OpIds == 1..MaxOps
OptIds == 0..MaxOps
Runs == 0..MaxRestarts

OpStates == {
  "idle",
  "pty_wait_chat",
  "pty_wait_exit",
  "pty_wait_env",
  "chat_wait_chat",
  "chat_wait_chat_term",
  "chat_wait_pty",
  "chat_wait_resume",
  "done"
}

VARIABLES
  (* Renderer state *)
  paneMode,            (* "terminal" | "chat" | "closed" *)
  restartCount,        (* 0..MaxRestarts *)
  ptyLaunchedForMount, (* TRUE after TerminalPane's effect fires pty:create for this mount/restart *)
  uiTurn,              (* ChatPane's turnRef.current (0 = null) *)
  uiStreaming,         (* ChatPane's streaming flag *)

  (* Main process state and cancellation tokens *)
  savedSession,        (* TRUE once AgentChats holds a resumable sessionId for this pane *)
  creatingToken,       (* electron/ipc/pty.ts: creating.get(id) *)
  launchToken,         (* electron/agentChats.ts: launches.get(id) *)
  sendToken,           (* electron/chat/chatManager.ts: sends.get(id) *)
  activePty,           (* electron/ptyManager.ts: sessions.get(id) *)
  activePtyRun,        (* run passed when activePty was created *)
  trackedPtyExit,      (* electron/ptyManager.ts: exits.get(id), last spawned pty *)
  activeChat,          (* electron/chat/chatManager.ts: active.get(id) *)
  activeChatTurn,      (* turn belonging to activeChat *)
  activeChatSawDone,   (* activeChat.sawTurnDone *)
  activeChatAborted,   (* activeChat.aborted *)

  (* Ground-truth OS processes *)
  livePtys,            (* set of PTY operation IDs still running *)
  liveChats,           (* set of chat CLI operation IDs still running *)
  convProcs,           (* subset of livePtys \cup liveChats that opened the shared conversation *)

  (* In-flight async operations *)
  nextId,
  opState,
  opRun,               (* restartCount for PTY launches, turn for chat sends *)
  opResumes            (* TRUE when this op resumes savedSession *)

vars == <<
  paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming,
  savedSession, creatingToken, launchToken, sendToken,
  activePty, activePtyRun, trackedPtyExit,
  activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
  livePtys, liveChats, convProcs,
  nextId, opState, opRun, opResumes
>>

TypeOK ==
  /\ paneMode \in {"terminal", "chat", "closed"}
  /\ restartCount \in Runs
  /\ ptyLaunchedForMount \in BOOLEAN
  /\ uiTurn \in OptIds
  /\ uiStreaming \in BOOLEAN
  /\ savedSession \in BOOLEAN
  /\ creatingToken \in OptIds
  /\ launchToken \in OptIds
  /\ sendToken \in OptIds
  /\ activePty \in OptIds
  /\ activePtyRun \in OptIds
  /\ trackedPtyExit \in OptIds
  /\ activeChat \in OptIds
  /\ activeChatTurn \in OptIds
  /\ activeChatSawDone \in BOOLEAN
  /\ activeChatAborted \in BOOLEAN
  /\ livePtys \subseteq OpIds
  /\ liveChats \subseteq OpIds
  /\ convProcs \subseteq (livePtys \cup liveChats)
  /\ nextId \in 1..(MaxOps + 1)
  /\ opState \in [OpIds -> OpStates]
  /\ opRun \in [OpIds -> OptIds]
  /\ opResumes \in [OpIds -> BOOLEAN]

Init ==
  /\ paneMode = "terminal"
  /\ restartCount = 0
  /\ ptyLaunchedForMount = FALSE
  /\ uiTurn = 0
  /\ uiStreaming = FALSE
  /\ savedSession = FALSE
  /\ creatingToken = 0
  /\ launchToken = 0
  /\ sendToken = 0
  /\ activePty = 0
  /\ activePtyRun = 0
  /\ trackedPtyExit = 0
  /\ activeChat = 0
  /\ activeChatTurn = 0
  /\ activeChatSawDone = FALSE
  /\ activeChatAborted = FALSE
  /\ livePtys = {}
  /\ liveChats = {}
  /\ convProcs = {}
  /\ nextId = 1
  /\ opState = [i \in OpIds |-> "idle"]
  /\ opRun = [i \in OpIds |-> 0]
  /\ opResumes = [i \in OpIds |-> FALSE]

(* Helper: synchronous ptyManager.kill(id) (electron/ptyManager.ts:138-153).
   Removes activePty from sessions; the OS process may keep running briefly until PtyProcessExits. *)
KillActivePty ==
  /\ activePty' = 0
  /\ activePtyRun' = 0

(* Helper: synchronous interrupt(entry) in chatManager.ts:196-202. *)
InterruptActiveChat ==
  IF activeChat # 0 /\ ~activeChatSawDone /\ ~activeChatAborted
  THEN activeChatAborted' = TRUE
  ELSE UNCHANGED activeChatAborted

(* -----------------------------------------------------------------------
   Terminal launch path
   ----------------------------------------------------------------------- *)

(* TerminalPane.tsx:419-443 -> electron/ipc/pty.ts:69-87 -> electron/agentChats.ts:108-147
   Calls ptyManager.kill(id), sets creating[id] and launches[id].
   If liveChats is non-empty, waits at agentChats.waitForChatExit(id, 5000);
   else if savedSession, waits at exited() (ptyManager.waitForExit(id, 3000));
   else proceeds directly to await ptyManager.extraEnv. *)
StartTerminalLaunch ==
  /\ paneMode = "terminal"
  /\ ~ptyLaunchedForMount
  /\ nextId <= MaxOps
  /\ LET id == nextId IN
     /\ ptyLaunchedForMount' = TRUE
     /\ creatingToken' = id
     /\ launchToken' = id
     /\ KillActivePty
     /\ nextId' = nextId + 1
     /\ opRun' = [opRun EXCEPT ![id] = restartCount]
     /\ IF liveChats # {}
        THEN /\ opState' = [opState EXCEPT ![id] = "pty_wait_chat"]
             /\ opResumes' = [opResumes EXCEPT ![id] = FALSE]
        ELSE IF savedSession
             THEN /\ opState' = [opState EXCEPT ![id] = "pty_wait_exit"]
                  /\ opResumes' = [opResumes EXCEPT ![id] = TRUE]
             ELSE /\ opState' = [opState EXCEPT ![id] = "pty_wait_env"]
                  /\ opResumes' = [opResumes EXCEPT ![id] = FALSE]
  /\ UNCHANGED <<
       paneMode, restartCount, uiTurn, uiStreaming, savedSession,
       sendToken, trackedPtyExit, activeChat, activeChatTurn,
       activeChatSawDone, activeChatAborted, livePtys, liveChats, convProcs
     >>

(* electron/agentChats.ts:111-125: waitForChatExit resolves (either chats exited or 5s timeout).
   Notice line 111 ignores the boolean return value of waitForChatExit. *)
FinishLaunchChatWait(id, timedOut) ==
  /\ opState[id] = "pty_wait_chat"
  /\ (timedOut => liveChats # {})
  /\ (~timedOut => liveChats = {})
  /\ IF launchToken # id
     THEN (* Line 112: cancelled, returns command; pty.ts:86 checks creatingToken *)
          /\ IF creatingToken = id
             THEN opState' = [opState EXCEPT ![id] = "pty_wait_env"]
             ELSE opState' = [opState EXCEPT ![id] = "done"]
          /\ UNCHANGED opResumes
     ELSE IF savedSession
          THEN /\ opState' = [opState EXCEPT ![id] = "pty_wait_exit"]
               /\ opResumes' = [opResumes EXCEPT ![id] = TRUE]
          ELSE /\ opState' = [opState EXCEPT ![id] = "pty_wait_env"]
               /\ opResumes' = [opResumes EXCEPT ![id] = FALSE]
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming, savedSession,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       livePtys, liveChats, convProcs, nextId, opRun
     >>

LaunchFinishesChatWait(id) == FinishLaunchChatWait(id, FALSE)
LaunchChatWaitTimesOut(id) == FinishLaunchChatWait(id, TRUE)

(* electron/agentChats.ts:122-147 -> electron/ipc/pty.ts:86-87:
   exited() (waitForExit(id, 3000)) resolves or times out. On timeout (gone = false),
   agentChats.ts keeps resumeId and proceeds to ptyManager.create. *)
FinishLaunchPtyWait(id, timedOut) ==
  /\ opState[id] = "pty_wait_exit"
  /\ (timedOut => trackedPtyExit \in livePtys)
  /\ (~timedOut => trackedPtyExit \notin livePtys)
  /\ IF launchToken # id \/ creatingToken # id
     THEN opState' = [opState EXCEPT ![id] = "done"]
     ELSE opState' = [opState EXCEPT ![id] = "pty_wait_env"]
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming, savedSession,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       livePtys, liveChats, convProcs, nextId, opRun, opResumes
     >>

LaunchFinishesPtyWait(id) == FinishLaunchPtyWait(id, FALSE)
LaunchPtyWaitTimesOut(id) == FinishLaunchPtyWait(id, TRUE)

(* electron/ptyManager.ts:40-96:
   Resumes after `await this.extraEnv`. Does NOT re-check creatingToken.
   Calls pty.spawn and sets sessions.set(id, ptyProcess) and exits.set(id, ...). *)
PtyManagerSpawns(id) ==
  /\ opState[id] = "pty_wait_env"
  /\ opState' = [opState EXCEPT ![id] = "done"]
  /\ activePty' = id
  /\ activePtyRun' = opRun[id]
  /\ trackedPtyExit' = id
  /\ livePtys' = livePtys \cup {id}
  /\ convProcs' = IF opResumes[id] THEN convProcs \cup {id} ELSE convProcs
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming, savedSession,
       creatingToken, launchToken, sendToken,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       liveChats, nextId, opRun, opResumes
     >>

(* electron/agentChats.ts:234-256: live PTY reports a sessionId via hook/title command. *)
PtyReportsSession ==
  /\ activePty # 0
  /\ activePty \in livePtys
  /\ ~(savedSession /\ activePty \in convProcs)
  /\ savedSession' = TRUE
  /\ convProcs' = convProcs \cup {activePty}
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       livePtys, liveChats, nextId, opState, opRun, opResumes
     >>

(* electron/ptyManager.ts:96-103: OS PTY process exits.
   If it is still sessions.get(id), removes it from sessions. *)
PtyProcessExits(p) ==
  /\ p \in livePtys
  /\ livePtys' = livePtys \ {p}
  /\ convProcs' = convProcs \ {p}
  /\ IF activePty = p
     THEN /\ activePty' = 0
          /\ activePtyRun' = 0
     ELSE UNCHANGED <<activePty, activePtyRun>>
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming, savedSession,
       creatingToken, launchToken, sendToken, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       liveChats, nextId, opState, opRun, opResumes
     >>

(* -----------------------------------------------------------------------
   Chat send path
   ----------------------------------------------------------------------- *)

(* ChatPane.tsx:257-286 -> electron/chat/chatManager.ts:40-65:
   Assigns turn = id, sets uiStreaming = TRUE, sets sendToken = id.
   Interrupts activeChat if it hasn't finished its turn.
   Waits for chat exit (waitForChatExit(id, 3000)) then pty exit (waitForPtyExit(id, 3000)). *)
UserSendsChatMessage ==
  /\ paneMode = "chat"
  /\ ~uiStreaming
  /\ nextId <= MaxOps
  /\ LET id == nextId IN
     /\ uiTurn' = id
     /\ uiStreaming' = TRUE
     /\ sendToken' = id
     /\ InterruptActiveChat
     /\ nextId' = nextId + 1
     /\ opRun' = [opRun EXCEPT ![id] = id]
     /\ opResumes' = [opResumes EXCEPT ![id] = savedSession]
     /\ opState' = [opState EXCEPT ![id] =
          IF liveChats # {} THEN "chat_wait_chat" ELSE "chat_wait_pty"]
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, savedSession,
       creatingToken, launchToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       livePtys, liveChats, convProcs
     >>

(* electron/chat/chatManager.ts:43-47: first waitForChatExit(id, 3000) resolves with true. *)
ChatSendFinishesChatWait(id) ==
  /\ opState[id] = "chat_wait_chat"
  /\ liveChats = {}
  /\ opState' = [opState EXCEPT ![id] = "chat_wait_pty"]
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming, savedSession,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       livePtys, liveChats, convProcs, nextId, opRun, opResumes
     >>

(* electron/chat/chatManager.ts:43-45: first waitForChatExit times out; sends SIGTERM and waits 1s. *)
ChatSendChatWaitTimesOut(id) ==
  /\ opState[id] = "chat_wait_chat"
  /\ liveChats # {}
  /\ opState' = [opState EXCEPT ![id] = "chat_wait_chat_term"]
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming, savedSession,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       livePtys, liveChats, convProcs, nextId, opRun, opResumes
     >>

(* electron/chat/chatManager.ts:45-47: second waitForChatExit(id, 1000) returns (ignoring false)
   and proceeds to waitForPtyExit(id, 3000). *)
ChatSendTermWaitTimesOut(id) ==
  /\ opState[id] = "chat_wait_chat_term"
  /\ opState' = [opState EXCEPT ![id] = "chat_wait_pty"]
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming, savedSession,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       livePtys, liveChats, convProcs, nextId, opRun, opResumes
     >>

(* electron/chat/chatManager.ts:47-65: waitForPtyExit(id, 3000) finishes or times out.
   Line 47 ignores the boolean return value of waitForPtyExit.
   Line 63 checks sends.get(id) !== token before awaiting resumeId. *)
FinishChatPtyWait(id, timedOut) ==
  /\ opState[id] = "chat_wait_pty"
  /\ (timedOut => trackedPtyExit \in livePtys)
  /\ (~timedOut => trackedPtyExit \notin livePtys)
  /\ IF sendToken # id
     THEN opState' = [opState EXCEPT ![id] = "done"]
     ELSE opState' = [opState EXCEPT ![id] = "chat_wait_resume"]
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming, savedSession,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       livePtys, liveChats, convProcs, nextId, opRun, opResumes
     >>

ChatSendFinishesPtyWait(id) == FinishChatPtyWait(id, FALSE)
ChatSendPtyWaitTimesOut(id) == FinishChatPtyWait(id, TRUE)

(* electron/chat/chatManager.ts:64-119:
   Checks `if (this.sends.get(opts.id) !== token) return { ok: true };` on line 65,
   then spawns the chat CLI process synchronously. *)
ChatManagerSpawns(id) ==
  /\ opState[id] = "chat_wait_resume"
  /\ opState' = [opState EXCEPT ![id] = "done"]
  /\ IF sendToken # id
     THEN UNCHANGED <<activeChat, activeChatTurn, activeChatSawDone, activeChatAborted, liveChats, convProcs>>
     ELSE /\ activeChat' = id
          /\ activeChatTurn' = opRun[id]
          /\ activeChatSawDone' = FALSE
          /\ activeChatAborted' = FALSE
          /\ liveChats' = liveChats \cup {id}
          /\ convProcs' = IF opResumes[id] THEN convProcs \cup {id} ELSE convProcs
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming, savedSession,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       livePtys, nextId, opRun, opResumes
     >>

(* electron/chat/chatManager.ts:127-134: active chat process emits session ID. *)
ChatEmitsSession ==
  /\ activeChat # 0
  /\ activeChat \in liveChats
  /\ ~(savedSession /\ activeChat \in convProcs)
  /\ savedSession' = TRUE
  /\ convProcs' = convProcs \cup {activeChat}
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, uiStreaming,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone, activeChatAborted,
       livePtys, liveChats, nextId, opState, opRun, opResumes
     >>

(* electron/chat/chatManager.ts:136-139 -> ChatPane.tsx:144,230-233:
   Active chat emits turn_done while still running to save its transcript. *)
ChatEmitsTurnDone ==
  /\ activeChat # 0
  /\ activeChat \in liveChats
  /\ ~activeChatSawDone
  /\ activeChatSawDone' = TRUE
  /\ IF paneMode = "chat" /\ activeChatTurn = uiTurn
     THEN uiStreaming' = FALSE
     ELSE UNCHANGED uiStreaming
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, savedSession,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatAborted,
       livePtys, liveChats, convProcs, nextId, opState, opRun, opResumes
     >>

(* electron/chat/chatManager.ts:165-186: OS chat CLI process closes. *)
ChatProcessCloses(p) ==
  /\ p \in liveChats
  /\ liveChats' = liveChats \ {p}
  /\ convProcs' = convProcs \ {p}
  /\ IF activeChat = p
     THEN /\ IF paneMode = "chat" /\ activeChatTurn = uiTurn
             THEN uiStreaming' = FALSE
             ELSE UNCHANGED uiStreaming
          /\ activeChat' = 0
          /\ activeChatTurn' = 0
          /\ activeChatSawDone' = FALSE
          /\ activeChatAborted' = FALSE
     ELSE UNCHANGED <<uiStreaming, activeChat, activeChatTurn, activeChatSawDone, activeChatAborted>>
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, uiTurn, savedSession,
       creatingToken, launchToken, sendToken, activePty, activePtyRun, trackedPtyExit,
       livePtys, nextId, opState, opRun, opResumes
     >>

(* ChatPane.tsx:298-303 -> electron/chat/chatManager.ts:204-208 *)
UserAbortsChat ==
  /\ paneMode = "chat"
  /\ uiStreaming
  /\ uiTurn' = 0
  /\ uiStreaming' = FALSE
  /\ sendToken' = 0
  /\ InterruptActiveChat
  /\ UNCHANGED <<
       paneMode, restartCount, ptyLaunchedForMount, savedSession,
       creatingToken, launchToken, activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone,
       livePtys, liveChats, convProcs, nextId, opState, opRun, opResumes
     >>

(* -----------------------------------------------------------------------
   Mode switches, restart, close
   ----------------------------------------------------------------------- *)

(* src/modules/terminal/index.tsx:318-346 -> electron/ipc/pty.ts:108-116 (keepChat = true) *)
SwitchTerminalToChat ==
  /\ paneMode = "terminal"
  /\ paneMode' = "chat"
  /\ ptyLaunchedForMount' = FALSE
  /\ creatingToken' = 0
  /\ launchToken' = 0
  /\ KillActivePty
  /\ UNCHANGED <<
       restartCount, uiTurn, uiStreaming, savedSession,
       sendToken, trackedPtyExit, activeChat, activeChatTurn,
       activeChatSawDone, activeChatAborted, livePtys, liveChats, convProcs,
       nextId, opState, opRun, opResumes
     >>

(* src/modules/terminal/index.tsx:318-346 -> electron/chat/chatManager.ts:204-208 *)
SwitchChatToTerminal ==
  /\ paneMode = "chat"
  /\ paneMode' = "terminal"
  /\ ptyLaunchedForMount' = FALSE
  /\ uiTurn' = 0
  /\ uiStreaming' = FALSE
  /\ sendToken' = 0
  /\ InterruptActiveChat
  /\ UNCHANGED <<
       restartCount, savedSession, creatingToken, launchToken,
       activePty, activePtyRun, trackedPtyExit,
       activeChat, activeChatTurn, activeChatSawDone,
       livePtys, liveChats, convProcs, nextId, opState, opRun, opResumes
     >>

(* src/modules/terminal/index.tsx:145-166,386-389: restart terminal or start new chat conversation *)
RestartPane ==
  /\ paneMode \in {"terminal", "chat"}
  /\ restartCount < MaxRestarts
  /\ restartCount' = restartCount + 1
  /\ IF paneMode = "terminal"
     THEN /\ ptyLaunchedForMount' = FALSE
          /\ UNCHANGED <<uiTurn, uiStreaming, savedSession, sendToken, activeChat, activeChatTurn, activeChatSawDone, activeChatAborted>>
     ELSE /\ uiTurn' = 0
          /\ uiStreaming' = FALSE
          /\ savedSession' = FALSE
          /\ sendToken' = 0
          /\ activeChat' = 0
          /\ activeChatTurn' = 0
          /\ activeChatSawDone' = FALSE
          /\ activeChatAborted' = FALSE
          /\ UNCHANGED ptyLaunchedForMount
  /\ UNCHANGED <<
       paneMode, creatingToken, launchToken, activePty, activePtyRun, trackedPtyExit,
       livePtys, liveChats, convProcs, nextId, opState, opRun, opResumes
     >>

(* src/modules/terminal/index.tsx:360-363: close pane (pty.kill + chat.kill) *)
ClosePane ==
  /\ paneMode \in {"terminal", "chat"}
  /\ paneMode' = "closed"
  /\ ptyLaunchedForMount' = FALSE
  /\ uiTurn' = 0
  /\ uiStreaming' = FALSE
  /\ savedSession' = FALSE
  /\ creatingToken' = 0
  /\ launchToken' = 0
  /\ sendToken' = 0
  /\ KillActivePty
  /\ activeChat' = 0
  /\ activeChatTurn' = 0
  /\ activeChatSawDone' = FALSE
  /\ activeChatAborted' = FALSE
  /\ UNCHANGED <<
       restartCount, trackedPtyExit, livePtys, liveChats, convProcs,
       nextId, opState, opRun, opResumes
     >>

(* Valid quiescent end state (prevents spurious deadlock reports in TLC). *)
Quiescent ==
  /\ livePtys = {}
  /\ liveChats = {}
  /\ \A i \in OpIds : opState[i] \in {"idle", "done"}
  /\ (paneMode = "closed" \/ (nextId > MaxOps /\ (paneMode = "chat" \/ ptyLaunchedForMount)))
  /\ UNCHANGED vars

Next ==
  \/ StartTerminalLaunch
  \/ \E id \in OpIds : LaunchFinishesChatWait(id)
  \/ \E id \in OpIds : LaunchChatWaitTimesOut(id)
  \/ \E id \in OpIds : LaunchFinishesPtyWait(id)
  \/ \E id \in OpIds : LaunchPtyWaitTimesOut(id)
  \/ \E id \in OpIds : PtyManagerSpawns(id)
  \/ PtyReportsSession
  \/ \E p \in OpIds : PtyProcessExits(p)
  \/ UserSendsChatMessage
  \/ \E id \in OpIds : ChatSendFinishesChatWait(id)
  \/ \E id \in OpIds : ChatSendChatWaitTimesOut(id)
  \/ \E id \in OpIds : ChatSendTermWaitTimesOut(id)
  \/ \E id \in OpIds : ChatSendFinishesPtyWait(id)
  \/ \E id \in OpIds : ChatSendPtyWaitTimesOut(id)
  \/ \E id \in OpIds : ChatManagerSpawns(id)
  \/ ChatEmitsSession
  \/ ChatEmitsTurnDone
  \/ \E p \in OpIds : ChatProcessCloses(p)
  \/ UserAbortsChat
  \/ SwitchTerminalToChat
  \/ SwitchChatToTerminal
  \/ RestartPane
  \/ ClosePane
  \/ Quiescent

Spec == Init /\ [][Next]_vars

(* -----------------------------------------------------------------------
   Invariants
   ----------------------------------------------------------------------- *)

NoOrphanedPty ==
  activePty # 0 => paneMode = "terminal"

NoConcurrentConversationProcesses ==
  Cardinality(convProcs) <= 1

NoStaleRunActive ==
  (activePty # 0 /\ ptyLaunchedForMount) => activePtyRun = restartCount

NoStaleSendSpawns ==
  (activeChat # 0 /\ ~activeChatAborted /\ ~activeChatSawDone)
    => (paneMode = "chat" /\ activeChatTurn = uiTurn)

====
