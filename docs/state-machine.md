# Room and Match State Machine

> Implemented extension, 2026-10-19: the text below retains the original four-player baseline.
> The two-player mode uses two online ready members, two confirmations to skip the
> 15-second hand review, and eight effective dealer turns with final-turn continuation at turn eight.
> Mode stays fixed across rematches; disconnection pauses and never changes the mode or player count.
> See [two-player design](two-player-mode.md) and authoritative rules chapter 29 in
> [the rules specification](nanjing-mahjong-rules.md). Automated tests pass; natural human play remains pending.

Room waiting → playing → completed (normal) or ended (host termination). completed/ended → waiting through host rematch. The server automatically starts once all seats in the selected mode are occupied, online, and ready. A ready command or connectivity recovery can trigger this transition.

While playing, any disconnected member causes a derived paused state. Seats and pending decisions remain stored. All four online resumes; no timeout passes or AI actions.

Game-core owns hand transitions: initial dealing/replacement → Di Hu decisions → discard/draw/reaction stages → ended. The server advances draws and resolved reactions automatically. It never exposes START_GAME, DRAW_TILE or RESOLVE_REACTION_WINDOW as client commands.

At a hand boundary, completeCurrentHand settles and determines dealer/effective-turn progression exactly once. A non-final result is shown for 15 active seconds, then prepareNextHand and dealing begin. Pauses stop this countdown. Completion of the sixteenth effective dealer turn is decided by Match, not by the host.

Every accepted command is processed synchronously per server process, saved in a SQLite transaction with its receipt, then published. An in-memory room is replaced only after the transaction commits. After process restart all restored seats are offline until their sessions reconnect.

Premature termination preserves settled scores and is explicitly labelled ended. Rematch clears readiness, scores and old action epochs before another start.

## Four-seat practice

A practice room has one authenticated owner and three reserved server-controlled seats. Creation starts the regular four-player rules in the same saved command. Bot identities are internal, are marked online for progression and never enter the authenticated session store. Only the owner can attach to the room. Losing the owner connection pauses the same way as in a friend room, and refresh restores the saved hand. Completed or ended practice rooms can be left or restarted with the same seat layout.

The authoritative `advance` loop handles bot decisions after the deal and after every human command. A bot skips the opening Di Hu prompt, chooses Hu, then ming-gang, peng or pass when offered a reaction, and takes a legal self-draw win or discards an ordinary tile from its own hand. The discard heuristic favors keeping groups and nearby suited tiles. This reduces repeated wall exhaustion, which retains the dealer under the four-player rules. Other game-state changes still go through the regular game-core reducer and the shared event and scoring path. The loop has a bounded guard and stops when the owner must act or a hand or match has finished. The server preconfirms the three bot seats in hand review. The owner can confirm immediately, and the existing online review timer is the fallback. Friend rooms keep their original progression and readiness behavior.

Cloud writes and Node storage keep decisions and receipts atomic. An invalid option or seat layout is rejected. Existing room archives still load without the optional practice field, and practice requires no database migration. Verify recovery, idempotent commands, private hands and authorization, time limits, review, and all 16 effective dealer turns.

In practice, a bot's draw or claim is published before its discard or self-draw win. The server saves a 900 ms deadline for each new bot turn and publishes one turn at a time through the existing authoritative polling or timer path. Bot reactions are immediate, and human decisions always interrupt automatic progression. A disconnected room takes no actions. On reconnect an overdue bot may finish its current turn, with a fresh 900 ms for the next bot. Existing deadlines are honored and require no migration. Friend games keep their timing. Tests check the state immediately before and at the deadline, the spacing of successive bots, and complete practice progression using an advanced test clock.
