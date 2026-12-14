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

四人 V1.0.17：弃牌候选奖罚在无胡裁决时确认；墙空时只允许胡（含特殊胡）或过，无人胡则流局。末张花杠先结算再流局。放弃抢补杠胡与放弃点炮胡同样记过手，至本人合法弃牌解除。

At a hand boundary, completeCurrentHand settles and determines dealer/effective-turn progression exactly once. A non-final result is shown for 15 active seconds, then prepareNextHand and dealing begin. Pauses stop this countdown. Completion of the sixteenth effective dealer turn is decided by Match, not by the host.

Every accepted command is processed synchronously per server process, saved in a SQLite transaction with its receipt, then published. An in-memory room is replaced only after the transaction commits. After process restart all restored seats are offline until their sessions reconnect.

Premature termination preserves settled scores and is explicitly labelled ended. Rematch clears readiness, scores and old action epochs before another start.

### 四人好友房人机推进

单人练习和混合对局共用四人房的权威推进循环。每个新出现的人机出牌机会保存独立的约 900 毫秒截止时间，届时执行该座位绑定策略的合法动作。雨雀V1.0.1 响应按胡、明杠、碰、过选择并放弃地胡。雨雀V1.3.1 采用内部评估的碰杠、防守、弃牌和地胡入口；规则引擎统一收集和裁决。只有实际获碰、对应席位和实体匹配的弃牌计划才保留到弃牌。普通响应及发牌继续走已有公开事件、音效、转账和局面发布路径。暂停时停止自动推进，重连恢复后继续处理有效截止时间；结算、提前结束、新手及再来一将清除上一机会。单手结算预确认所有人机，保留真人确认与在线倒计时。

在整将模拟和定向牌例中检查合法动作、人机响应与真人竞争、等待阶段、连续动作、结算与守恒、断线恢复和陈旧任务。策略仍只接收 `AiObservation` 或自己的合法选项，发给真人的安全视图只含公开信息及本人私有数据。

从候场进入新一将时，旧人机席随同一次开局提交统一采用 V1.4.2。继续旧将、重连和单局结算后的下一手仍按该将已绑定版本执行。

人机连续弃牌的计时夹具使用两手合法张数且互不触发碰杠的牌，覆盖 V1.4.2 的实际求值。完整一将的测试按整将模拟设置超时，保留 900 毫秒的产品节奏断言。

#### 旧练习存档

SQLite 与 D1 读取时先按原格式校验 `practice: true`、房主、席位与版本，再保留真人所在东位并在内存中转换为普通四人房。已保存的 `botVersion` 原样保留。没有版本的 `practice-bot-1` 至 `practice-bot-3` 占位符沿用第一阶段固定的 V1.0.1 恢复语义，与移除入口前的实际恢复行为一致。更早的版本曾使用 LegacyAI，但旧档未记录策略来源，无法仅凭占位符辨别，继续使用既有解释。历史策略仍可通过本地评估运行。

转换保持房间号、规则、会话、座位、累计分、当前手、响应、已确认座位和已提交的人机截止时间 `practiceTurnAt`。继续使用原有安全视图和会话校验，正在进行的房间拒绝新会话入座。已有会话重连后接续时钟和行动。经现有事务保存时写普通房格式。无需数据库迁移，无归属真人的旧终态档保留历史标记，不会因此在读取时删除。

### 四人练习弃牌 AI V1.0

以下为可重放的历史 V1.0 基准。该策略结构听牌时先按合法未知实体排序。内部策略和评估协议见[算法复审与评估](ai-benchmark.md)。

原先按邻牌与同牌张数打分，无法比较整手牌的完成距离。服务端从核心取得当前可弃实体（报地胡后仅限本次摸入实体），在自摸检查后调用 `game-core/src/ai`。策略只接收本人手牌、副露、花和本人的地胡声明，公开副露、可见普通牌计数、墙长及公开数量。对手手牌只取长度，牌墙只取长度。异常时使用核心允许的第一张实体；实际弃牌继续由 reducer 验证。观察和评估均属临时数据，沿用现有 UI、存档、联机、计分和练习节奏。

- 依次编码万、条、筒各九张为 0～26，东南西北为 27～30。对暗手计数向量 H 和合法目标暗手 T，距离为 Σ max(0, Tᵢ − Hᵢ) − 1。标准向听取所有「四减已有副露组数」组面子加一将的最小距离。同花顺子限起点一至七，风牌仅可作刻或将，目标与本人固定副露合计每种至多四张。按花色记忆化 DFS 搜索；完成为 −1，听牌为 0。
- 无副露的 13/14 张牌七对向听为 6 − Σ floor(Hᵢ / 2)，四张算两对，有副露时取无穷。综合向听取两者最小。龙七对的成胡时点和牌型由规则引擎认定。
- 对每个合法弃牌面模拟弃一张，同面等价实体按手牌顺序选。遍历 31 面，加入一张能降低综合向听且仍有未知实体者为有效进张。等价地，某个最优目标还缺该面即能缩短距离。未知张数为四减本人手牌、全桌副露与未认领弃牌中的已知张数，模拟弃出的牌仍可见。有效种数为面数，总张数为未知张数之和。未亮花仍在墙中，按墙内普通张数占全部未知普通张数的比例估计每面的墙内期望张数；未知普通牌均匀分布是估计假设。
- 结构听牌用 `getWinningTileFaces` 枚举；逐面以普通墙头自摸和本人的声明等上下文调用四人规则的 `evaluateHu`，返回非空才计入合法听口。合法听口另标记未知张数；即使公开耗尽也保留其规则资格，排序只计仍有未知实体的合法听口。这里评估弃牌后的自然听口，特殊动作机会与实际胡牌仍走现有流程。
- 排序依次取最低综合向听、最多有效实体、最多有效牌种、最多合法听口，再比较七对、对对胡及清混一色的发展潜力和合法听口中的门清等牌型；完全相同沿用手牌顺序。门清取决于既有副露，一次普通弃牌不能改变它。
- 验收用确定牌例验证编码、胡/听/多向听、四同张、固定副露、风牌与花色边界、有效种数和张数、认领去重、四硬花门槛及各豁免、地胡声明与合法实体、候选排序。交换隐藏实体或打乱墙序应得到相同观察和弃牌。服务端测试覆盖实际弃牌、异常回退、900 毫秒节奏及完整一将。联机与规则回归使用原测试套件。
