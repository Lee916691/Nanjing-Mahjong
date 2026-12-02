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

The authoritative `advance` loop handles bot decisions after the deal and after every human command. A bot skips the opening Di Hu prompt, chooses Hu, then ming-gang, peng or pass when offered a reaction, and takes a legal self-draw win or selects a discard using the V1.0.1 evaluation shared with the headless benchmark. All actions go through the regular game-core reducer and the shared event and scoring path. The loop has a bounded guard and stops when the owner must act or a hand or match has finished. The server preconfirms the three bot seats in hand review. The owner can confirm immediately, and the existing online review timer is the fallback. Friend rooms keep their original progression and readiness behavior.

Cloud writes and Node storage keep decisions and receipts atomic. An invalid option or seat layout is rejected. Existing room archives still load without the optional practice field, and practice requires no database migration. Verify recovery, idempotent commands, private hands and authorization, time limits, review, and all 16 effective dealer turns.

In practice, a bot's draw or claim is published before its discard or self-draw win. The server saves a 900 ms deadline for each new bot turn and publishes one turn at a time through the existing authoritative polling or timer path. Bot reactions are immediate, and human decisions always interrupt automatic progression. A disconnected room takes no actions. On reconnect an overdue bot may finish its current turn, with a fresh 900 ms for the next bot. Existing deadlines are honored and require no migration. Friend games keep their timing. Tests check the state immediately before and at the deadline, the spacing of successive bots, and complete practice progression using an advanced test clock.

### 四人练习弃牌 AI V1.0

以下为可重放的 V1.0 基准。当前练习采用 V1.0.1，结构听牌时先按合法未知实体排序。新策略、命令和评估协议见[算法复审与评估](ai-benchmark.md)。

原先按邻牌与同牌张数打分，无法比较整手牌的完成距离。服务端从核心取得当前可弃实体（报地胡后仅限本次摸入实体），在自摸检查后调用 `game-core/src/ai`。策略只接收本人手牌、副露、花和本人的地胡声明，公开副露、可见普通牌计数、墙长及公开数量。对手手牌只取长度，牌墙只取长度。异常时使用核心允许的第一张实体；实际弃牌继续由 reducer 验证。观察和评估均属临时数据，沿用现有 UI、存档、联机、计分和练习节奏。

- 依次编码万、条、筒各九张为 0～26，东南西北为 27～30。对暗手计数向量 H 和合法目标暗手 T，距离为 Σ max(0, Tᵢ − Hᵢ) − 1。标准向听取所有「四减已有副露组数」组面子加一将的最小距离。同花顺子限起点一至七，风牌仅可作刻或将，目标与本人固定副露合计每种至多四张。按花色记忆化 DFS 搜索；完成为 −1，听牌为 0。
- 无副露的 13/14 张牌七对向听为 6 − Σ floor(Hᵢ / 2)，四张算两对，有副露时取无穷。综合向听取两者最小。龙七对的成胡时点和牌型由规则引擎认定。
- 对每个合法弃牌面模拟弃一张，同面等价实体按手牌顺序选。遍历 31 面，加入一张能降低综合向听且仍有未知实体者为有效进张。等价地，某个最优目标还缺该面即能缩短距离。未知张数为四减本人手牌、全桌副露与未认领弃牌中的已知张数，模拟弃出的牌仍可见。有效种数为面数，总张数为未知张数之和。未亮花仍在墙中，按墙内普通张数占全部未知普通张数的比例估计每面的墙内期望张数；未知普通牌均匀分布是估计假设。
- 结构听牌用 `getWinningTileFaces` 枚举；逐面以普通墙头自摸和本人的声明等上下文调用四人规则的 `evaluateHu`，返回非空才计入合法听口。合法听口另标记未知张数；即使公开耗尽也保留其规则资格，排序只计仍有未知实体的合法听口。这里评估弃牌后的自然听口，特殊动作机会与实际胡牌仍走现有流程。
- 排序依次取最低综合向听、最多有效实体、最多有效牌种、最多合法听口，再比较七对、对对胡及清混一色的发展潜力和合法听口中的门清等牌型；完全相同沿用手牌顺序。门清取决于既有副露，一次普通弃牌不能改变它。
- 验收用确定牌例验证编码、胡/听/多向听、四同张、固定副露、风牌与花色边界、有效种数和张数、认领去重、四硬花门槛及各豁免、地胡声明与合法实体、候选排序。交换隐藏实体或打乱墙序应得到相同观察和弃牌。服务端测试覆盖实际弃牌、异常回退、900 毫秒节奏及完整一将。联机与规则回归使用原测试套件。
