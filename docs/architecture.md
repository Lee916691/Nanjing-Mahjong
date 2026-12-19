# MVP 架构说明

## 四人红中房

红中原始分从 1000 改为 0。game-core 逐把累计，Node 与 Worker 共用 table.ts 校验。HZ1 旧存档先校验四家安全整数合计 4000，再每家减 1000 并升级 HZ2。HZ2 仅接收总分 0，允许负分。无效存档走现有拒绝路径。测试旧档重复恢复、异常总分、候场与再开。

私有听牌提示复用 game-core 红中牌型计算和可见张数，仅由本席手牌、公开副露与牌河推导。服务端只在本人视图返回当前听口或各合法弃牌的预览，不写进存档、事件或动作签名。测试与裁判逐牌比对并检查他席视图和隐藏牌独立性。Web 使用本把公开计分记录中的 codes 和现有胡牌事件播放抓马，复用去重和恢复逻辑。无数据时跳过，动画不提交动作、不延长服务端倒计时。

红中雨雀1.0.0 由 game-core 的红中策略模块决策。共享牌桌只在本席有合法操作时调用。观察值包括本席手牌、副露数量、各牌未知张数、牌墙长度、响应牌面与裁判可选操作。未知张数从每种四张扣除手牌、所有副露和牌河，已被碰杠的牌只扣一次。策略不读取牌墙内容、其他手牌或未决响应。沿用数牌分门计算和听风的预计巡数，红中单列。比较最低向听的候选时枚举下一次有效进张和可提速的碰，再估算下一步进张或胡牌的等待时间。碰须进向且预计更快。杠按移走成杠牌后的手牌比较，保留补摸机会，保护活听。等效选择稳定返回裁判提供的动作。

红中房新增人机和新将使用版本 `1.0.0`。旧红中存档中的 `2.0` 是原简易策略的历史标识，已开始的将用原策略打完，再开使用新版本。Node 和 Worker 按玩法检查新增版本，错配返回 `BAD_REQUEST`，无效存档按既有玩法错误处理。复用房间存档、动作签名、计时和前端人机展示。两种玩法的判胡、结算及南京策略沿用既有实现。

创建命令可选 `hongzhong`，省略时采用原南京玩法。Node 和 Cloud 只在创建时接受玩法。红中在南京牌组中属于花牌，两种玩法因此分别保存红中局面和南京 match。game-core 按红中规则独立发牌、判胡、裁决响应和产生分数。table.ts 复用席位、带签名的操作、真人在线校验、人机定时、结算与公共事件。人机依据本席手牌与合法操作决策。红中存档随原房间 JSON 保存，恢复时检查版本、席位、牌和分数，错配拒绝加载。旧南京存档按原路径处理。

客户端只接收本人手牌和可用操作、公开牌及已结算的胡牌和码牌。沿用房间版本和命令回执处理并发，失效操作拒绝执行。验收使用规则单测、两类服务端的共用牌桌测试、Cloud 命令和浏览器对局，核对存档往返、隐藏信息、多人响应、分数守恒和原玩法回归。

> 当前Sites运行路径为HTTP命令、NDJSON/轮询及D1，早期Socket.IO/SQLite描述作为历史保留。
> 2026-12-13 起仅开放四人房；第 20 节的双人实现暂时停用。

## 四人好友房人机

Node Socket.IO 与 Cloudflare HTTP 共用 `apps/server/src/table.ts` 的座位管理、准备判断、牌桌推进及安全投影。真人席保留会话、昵称、准备与加入时间，人机席只保存策略版本 ID，由房间号与席号确定席位身份。房主移交仅筛选真人。最后一名真人离开可退出状态的混合房时随回执清理房间。进行中离开继续视作暂离，允许重连恢复。Node 混合房和 Cloud 房间均按 30 分钟真人操作期限过期，Node 定时清理，Cloud 沿用到期后首次访问清理。心跳只维护连接租期，人机自动动作只更新牌局。

Cloud 继续以 D1 为权威。管理命令沿用房间版本 CAS 和事务回执。Cloud 在产生未来人机行牌的提交后，通过 Worker `waitUntil` 在后台等待到期并执行一段有限时长的人机推进，工作时长限制在一个真人心跳租期（6 秒）内。每步重新读取已保存房间及真人租期，到期才读取和尝试写入。若请求在提交后中断或后台工作提前结束，已有同步流在相同截止时间后按 CAS 补推进，无额外轮询协议。后台与前台竞争只会有一个版本写入成功。复用房号时用已有房间密钥校验房间实例，每次混合房的在线推进写入均以真人有效租期作为提交条件。纯真人房继续走原同步和结算路径。旧练习档在共享牌桌层归一为四人房后使用混合房调度及在线校验。

站点沿用现有 Worker 和 D1 绑定。真人主动命令与现有连接心跳继续分别负责操作和在线信息。Cloud 的暂离回执在房间事务提交时一并清除在线租期。在途同步或命令不得续期已经显式清零的租期，由会话重新连接恢复。普通网络中断后仍沿用原租期恢复，暂离和重连均保留座位与会话权限。用 Cloud 测试模拟暂离后旧轮询到达，再验证旁观的同桌真人看到暂停，后台人机等待重连后继续。人机等待真人响应、结算或掉线时不安排人机弃牌任务。Node 复用现有服务端计时器和 SQLite 提交；两端新手清除上一手结算钟的计时基准。Web 从会话端点公布的传输方式连接 Node 或 Cloud。

Web 的添加和补齐只提交席位意图。Node 与 Worker 共用 `table.ts`，通过 `game-core/ai/public-strategies.ts` 固定新增策略为 V2.0，并在新将开始时更新候场人机席的 `botVersion`。正在进行的旧将及其计划仍按存档版本执行。V2.0 与离线 `AI_V2_0` 共用经过评测的 V1.5.1 候选决策入口；`AI_V1_5_1` 保留原报告标识，并使用相同决策。旧将的 `1.5` 仍绑定 `yuque15Turns()`。AI 依旧只使用本席观察和公开信息作选择，服务端裁判验证所有真实动作。碰后计划按候选席保存在原房间 JSON，实际碰成立后跨下一次 D1 CAS 或 SQLite 保存继续使用。公开视图使用「雨雀」，保留版本 ID 和仅含 `2.0` 的 `botOptions` 兼容字段，房间内部计划只存在服务端。数据库结构沿用原版。

## 1. 架构目标

MVP 架构服务于一个明确目标：支持 4 个好友通过分享链接进入同一房间，并完整打完一将南京麻将敞开头。

架构必须保证：

- 服务端权威；
- 客户端只展示安全视图并提交操作意图；
- 规则逻辑集中在可测试的共享规则引擎；
- 当前只实现 `nanjing-open`，但 RuleSet / variant 边界可扩展；
- 房间、对局、一局和状态概念清晰分层。

## 2. 包与应用职责

### 2.1 `apps/web`

`apps/web` 是浏览器端应用。

职责：

- 渲染房间、麻将桌、玩家手牌、安全公共区、分数和结算结果。
- 通过 Socket.IO 与 `apps/server` 通信。
- 根据服务端下发的安全视图展示可用操作。
- 将玩家点击转化为 `GameAction` 意图提交给服务端。
- 在应用根部适配触屏安全视口，将同一套横屏页面等比缩放并在竖置时侧转。尺寸与方向是浏览器本地状态，安全视图与命令数据流独立。见[手机游戏体验需求第 12～13 节](mobile-game-experience.md#12-全站共用横屏布局2026-11-23)。四人牌桌使用安全视口内的全宽画面；主屏幕独立启动和全屏能力检测仅影响客户端展示，仍通过原有会话接口恢复，不在启动地址传递凭据。

禁止：

- 保存权威 `GameState`。
- 自行判断动作是否合法。
- 自行判断是否胡牌。
- 自行计算权威分数。
- 查看或推导其他玩家手牌。

### 2.2 `apps/server`

`apps/server` 是联机对局的权威状态持有者。

职责：

- 管理 Room 生命周期。
- 管理玩家连接、座位、准备状态和房主权限。
- 持有权威 Room / Match / GameState。
- 校验所有客户端提交的 `GameAction`。
- 调用 `packages/game-core` 推进游戏状态。
- 为每名玩家生成安全视图。
- 通过 Socket.IO 广播公共状态和玩家私有状态。

服务端是唯一权威裁判。任何客户端提交的动作都只是意图，必须由服务端验证后才能改变状态。

### 2.3 `packages/game-core`

`packages/game-core` 保存通用麻将规则引擎和南京麻将敞开头规则实现。

职责：

- 建模牌、牌墙、玩家、手牌、副露、花牌、弃牌、局状态和一将状态。
- 实现 RuleSet / variant 边界。
- 实现 `nanjing-open` 的规则判定和状态推进。
- 提供纯函数或可测试 API 给 `apps/server` 调用。

禁止：

- 依赖 Web UI。
- 依赖 Socket.IO。
- 持有网络连接或房间连接状态。

### 2.4 `packages/shared-types`

`packages/shared-types` 保存前后端共享类型。

职责：

- 定义 Socket.IO payload 类型。
- 定义客户端可提交的 action intent 类型。
- 定义服务端下发的公共视图和玩家私有视图类型。
- 定义错误 payload 和基础房间状态类型。

共享类型不能成为规则实现位置。规则判定仍属于 `packages/game-core`。

## 3. Server Authoritative 原则

MVP 必须遵守：

1. `apps/server` 是权威对局状态持有者。
2. 所有 `GameAction` 必须由服务端验证。
3. 服务端维护真实 `GameState`。
4. 客户端只接收服务端广播后的安全视图。
5. 客户端不能看到其他玩家手牌。
6. 客户端不能通过本地状态推进、修正或覆盖服务端状态。

推荐动作流：

```text
client click
→ apps/web submits GameAction intent
→ apps/server validates room, player, seat, turn and rule legality
→ apps/server calls packages/game-core
→ apps/server stores authoritative next state
→ apps/server emits safe views to clients
→ apps/web renders received view
```

## 4. RuleSet / Variant

规则引擎应支持 variant：

- 当前 MVP variant：`nanjing-open`
- 未来可能扩展：`nanjing-jinyuanzi`
- 未来可能扩展：其他麻将玩法

设计原则：

- 当前只实现 `nanjing-open`。
- 不为了未来玩法提前实现复杂功能。
- RuleSet 接口要避免把南京敞开头规则写死在 engine、server 或 UI 中。
- RuleSet 输出应能覆盖动作合法性、状态推进、胡牌判定、计分、单局结束、一将推进和安全视图所需信息。

## 5. Room / Match / Hand / GameState

### 5.1 Room

Room 是联机对局容器。

Room 应包含：

- 唯一 `roomId`；
- 4 个 player slots；
- 房主信息；
- 每名玩家的连接状态；
- 每名玩家的准备状态；
- 当前 `MatchState`；
- 房间生命周期状态。

满座且全员在线准备后，服务端自动开始游戏。房主保留提前结束或解散房间的权限。提前结束或解散属于管理能力，不能作为正常完成一将的替代方案。

### 5.2 Match

Match 表示一将牌。

Match 应包含：

- `matchStatus`；
- `totalEffectiveDealerTurns = 16`；
- `effectiveDealerTurns`；
- 当前圈数；
- 当前庄家；
- 当前是否处于第16局；
- 第16局特殊续庄状态；
- `cumulativeScores`；
- 当前 `HandState`。

一将牌必须由系统按规则自动推进，并在满足16个有效庄次和第16局特殊续庄结束条件后自动结束。

### 5.3 Hand

Hand 表示一局。

Hand 从发牌开始，到胡牌、流局、包子强制结束或其他规则定义的局结束条件为止。

Hand 应包含：

- `handStatus`；
- `dealerSeat`；
- `currentSeat`；
- 牌墙头尾；
- 每名玩家手牌、副露、花牌、弃牌；
- 当前响应窗口；
- 局内罚分、杠、承包、包子、过手和地胡等状态；
- 本局结算结果。

### 5.4 GameState

`GameState` 是服务端权威规则状态，可根据实现阶段拆分为 `MatchState` 和 `HandState`。

无论内部命名如何，必须能区分并记录：

- `matchStatus`；
- `handStatus`；
- `currentHandIndex` 或 `effectiveDealerTurns`；
- `totalEffectiveDealerTurns = 16`；
- `dealerSeat`；
- `currentSeat`；
- `cumulativeScores`。

## 6. 客户端安全视图

服务端必须为每名玩家生成独立安全视图。

玩家可见：

- 自己的手牌；
- 自己的可操作项；
- 所有公开花牌；
- 所有副露；
- 所有弃牌；
- 当前庄家；
- 当前行动位；
- 当前一将进度；
- 公共分数和结算结果。

玩家不可见：

- 其他玩家手牌；
- 其他玩家未公开的可胡信息；
- 服务端内部裁判状态中不应公开的私有推导信息。

## 7. Socket 同步边界

Socket.IO 只负责传输事件，不负责裁判规则。

事件设计应围绕：

- 房间创建；
- 房间加入；
- 玩家入座；
- 玩家准备；
- 开始一将；
- 提交 `GameAction`；
- 接收房间公共状态；
- 接收玩家私有视图；
- 接收错误和拒绝原因；
- 接收结算和一将结束信息。

所有事件 payload 应尽量定义在 `packages/shared-types` 中。

## 8. 当前实现提示

当前仓库中 `apps/server` 仍只有健康检查和最小 `server:hello` 事件；`packages/game-core` 已有部分牌、牌墙、补花和基础回合推进能力。后续实现应按照 `docs/mvp-roadmap.md` 分阶段推进，不应在本架构文档归位步骤中写功能代码。

## 9. Match 实时计分边界

- Game reducer 只推进纯 `GameState` 并产生 `pendingScoringEvents`，不直接修改 `cumulativeScores`。RuleSet 在事件发生时根据当时的规则上下文确定实际 `ScoreTransfer`，事件保存不可变的转账快照。
- Match 层通过 `settlePendingScoringEvents` 消费事件；settlement 只校验并执行 `transfers`，不理解明杠、花杠或其他麻将金额规则。整批验证成功后更新累计分并清空队列。
- `startCurrentHand` 结算初始事件；`applyGameActionToMatch` 在同一次 Match action 中结算运行时事件；即使 GameState 已 ended，已有事件仍须结算。
- `applyGameActionToMatch` 是未来服务端推进权威 MatchState 的统一入口。房间和 WebSocket 业务不得直接调用纯 Game reducer 更新权威状态。
- 当前敞开头 RuleSet 生成实际 20 分转账。未来进园子可按事件发生时的规则状态生成 10 或 20 分快照；未来胡牌也可新增携带 `transfers` 的 scoring event，通用 settlement 无需改变。
- 当前 MVP 不保留 `eventId`、settled ledger 或完整回放日志。

## 10. 暗杠纵向边界

- 暗杠是玩家在自己的出牌阶段主动提交的 `DECLARE_AN_GANG` 动作；Game reducer 校验所选牌面后，从暗手中确定性选取四张实体牌并创建 `an-gang` Meld。
- 暗杠成立后复用统一的牌墙尾部补牌与连续补花流程；开杠前空墙时动作 no-op，补花链耗尽时保留已经成立的暗杠和较早实时事件并结束本局。
- RuleSet 在暗杠成立时通过 `getAnGangScoreTransfers` 生成 `ScoreTransfer` 快照；Game reducer 只创建 `an-gang-created` pending event，不直接修改累计分数。
- `applyGameActionToMatch` 通过通用 settlement 在同一动作内结算暗杠及尾补产生的花杠事件。Settlement 只校验并执行事件中的 transfers，不写死暗杠金额，也不访问 RuleSet、Meld 或手牌重算。
- 未来进园子可通过扩展暗杠事件发生时的 RuleSet context 和 transfer 输出改变付款规则，无需修改通用 settlement。

## 11. 胡牌与响应窗口边界

- `ReactionWindow` 是按 `source` 区分的联合类型：弃牌使用 `source: 'discard'` 并保存弃牌来源，补杠声明使用 `source: 'bu-gang'` 并只保存一份 `PendingBuGangIntent`。所有响应提交和解析逻辑必须先按来源收窄。
  - 弃牌窗口可以同时暴露胡、碰、明杠和过；解析时胡高于碰/明杠，并按 `responderOrder` 一次收集全部合法胡牌响应，实现一炮多响。补杠窗口只暴露胡和过。
  - Reducer 在打开弃牌或补杠响应窗口时，从权威 `GameState` 为每名 responder 构造最小只读 `ReactionAvailabilityContext`。该 source-discriminated context 只包含 responder 手牌、副露、花牌、过手胡状态、目标牌、来源玩家和胡牌判定所需的扁平副露事实；`RuleSet.getAvailableReactions` 不接收 `GameState`、完整玩家数组或响应窗口。
  - 弃牌 context 的 `canDrawFromWallTail` 由 Reducer 直接按当时权威 `state.wall.length > 0` 计算，不持久化也不由客户端提供。RuleSet 只基于 context 判定响应 availability；`GameState` 所有权仍在 Reducer，`ScoreTransfer` 与通用 settlement 职责不变。
- 通用 `evaluateHuStructure` 只负责普通四面子一将、七对、龙七对和既有 Meld 对结构数量的影响；普通结构显式保存 `existingMeldCount`，使结果校验可以确认已有副露与暗手面子合计为四组，而不重跑拆牌算法。通用层不计算南京规则资格或金额。
- `hu.ts` 同时提供集中式纯运行时校验，完整校验普通牌实体、Meld metadata、HuStructure、HuPattern、HuEvaluation、HandResult 和 Hu scoring event；Match completion 与 settlement 复用同一套边界校验。
- `nanjing-open` RuleSet 在胡牌发生时计算门清、对对胡、全球独钓、混一色、清一色、无花果、压绝、花数与硬花资格，并生成最终 `ScoreTransfer` 快照。Settlement 只校验和执行快照，不重算胡牌公式、比下胡或付款关系。
- 玩家放弃一次真实弃牌胡机会（四人也包括抢补杠胡）后记录独立的过手胡状态；该状态持续到玩家自己弃牌，期间同时禁止后续点炮胡和抢补杠胡。摸牌本身不提前解除。
- 局结束写入 typed `HandResult`。胡牌结果只保存共同 winning tile、付款者和有序 winners/evaluation；流局结果保存耗尽原因。金额账本只存在于 pending scoring events 的 transfers 中。

## 12. 补杠事务边界

- 玩家每次通过运行期真实摸牌或补花/杠后尾补得到普通牌时，Reducer 只针对当时已经存在且牌面唯一的合法 Peng 写入 `BuGangDrawProvenance { targetMeldId, tileId }`。Peng 创建不回扫旧手牌；弃牌、暗手消费、补杠成立及抢补杠胡都会按实体牌清理来源记录。
- `DECLARE_BU_GANG` 只提交玩家和原 Peng 的 `meldId`。Reducer 通过 provenance 锁定碰后由本人摸入的具体第四张实体牌，建立 `PendingBuGangIntent`，但声明阶段不移牌、不升级 Meld、不计分、不尾补；availability、声明、全 Pass finalize 与抢杠解析复用同一来源验证。
- 抢补杠窗口全 Pass 后，Reducer 再次验证 intent，将原 Peng 在原位置升级为 BuGang：保留 `meldId`、前三张顺序、`claimedTileId` 和 `fromPlayerIndex`，末尾追加第四张，且不增加 `nextMeldSequence`。
- 正式补杠成立时，RuleSet 生成由原点碰者向补杠者支付实际 20 分的 transfer 快照；随后复用明杠/暗杠的牌墙尾部补牌、连续补花和末张花杠结算路径。
- 抢补杠胡时第四张只从声明者暗手移除一次，原 Peng 保持不变；不产生补杠事件、不收补杠分、不尾补。声明者独自向每名赢家支付其单份胡牌分三份，并按敞开头比下胡生成最终快照。当声明者是当前承包受益者，合法抢补杠仍立即结束和结算；不重定向抢胡付款、不计承包结算次数，清除已结束手牌的承包。原承包与当前补杠声明者不匹配的异常状态保留既有取消保护。
- `GameState.handProgressFacts` 保存结算队列清空后的 typed 局内事实。成功暗杠、成功直接明杠/补杠和实际成立的花杠在正式 gameplay 事件处累计；杠开、包子结算、自摸、两类罚分和四风归齐也有独立计数字段。V1.0.11起自摸及成功暗杠、明杠/补杠的次数不再参与第16局续庄判断，但保留字段、累计与合法性校验以兼容存档；新手牌全部归零，声明失败不计入。
- `applyGameActionToMatch` 在同一次动作中结算胡牌、补杠和尾补花杠事件。`completeCurrentHand` 只接受已经 ended、具有完整合法 typed result 且局内事实合法的 hand，并从 result 与可信 facts 推导庄家推进；抢补杠、一炮多响、庄家胡和流局仍不过庄，第16有效庄家轮次再按两种罚分、四风归齐、花杠和大牌五类额外条件决定续庄。
- 当前可达状态下的自摸入口复用同一 Hu evaluator、Hu evaluation、`PendingHuScoringEvent`、`HandResult` 和 transfer settlement。未来进园子只需改变 RuleSet 事件时输出；当前阶段仍没有 UI 或网络响应计时器。

## 13. 当前可达状态下的自摸闭环

- Phase 13A 建立的自摸闭环已由 Phase 14A 扩展到地胡；Phase 14C-T1 实现杠后承包的非胡实时收入付款重定向，Phase 14C-T2 实现合法花开/杠开承包胡闭环；其他包子仍留待后续阶段，当前也不实现 UI、server 或 timer。
- `GameState` 同一时间最多保存一份 `SelfDrawProvenance`。它绑定当前候选玩家、具体普通牌实体 ID 和 `initial-dealer`、`wall-head`、`flower-replacement`、`ming-gang-tail`、`an-gang-tail`、`bu-gang-tail` 之一，不保存摸牌历史，也不复用补杠来源证明。
- 初始庄家来源在完整发牌与初始补花结束后建立。无初始补花时绑定庄家发牌过程中最后取得的普通牌；有初始补花时绑定庄家补花流程最终补入的普通牌。该来源只用于首次弃牌前的天胡候选。
- 普通墙头或杠尾直接取得普通牌时记录直接来源。只要先取得花牌，最终普通牌就记录为 `flower-replacement`；该 variant 同时记录本次真实补花链是否新创建了未去重的 flower-kong event。
- RuleSet 按来源互斥分类：直接杠尾为杠开；补花链未形成新花杠为花开；形成新花杠为杠开；初始庄家优先分类为天胡。花开与杠开不会同时出现在 evaluation 中。
- `getAvailableSelfDrawHu` 与 `DECLARE_SELF_DRAW_HU` 共用同一候选验证边界。验证按 provenance 的实体 ID 从暗手只读副本中精确移除一次，将剩余牌作为 `concealedTiles`、该实体作为 `winningTile` 送入 evaluator，避免把已经在手中的自摸牌计算两次。
- `SelfDrawWinHandResult` 只有一个 `winner`，不伪造 `payerPlayerIndex` 或 `winners` 数组。一个 `PendingSelfDrawHuScoringEvent` 保存 RuleSet 生成的全部付款 transfers；普通自摸由三家分别付款，天胡由三家各付1000。Settlement 仍只验证并执行 transfer 快照，不理解自摸公式或重建付款人。
- 自摸 action 原子结束本局、清除 provenance、更新 `selfDrawCount`，杠开时同时更新 `gangKaiCount`。Match 在同一次 action 中结算事件；`completeCurrentHand` 从 typed result 与局内 facts 处理庄家自摸、闲家过庄、杠开不过庄和第16有效庄家轮次的大牌及其他续庄条件。闲家普通自摸仅平胡或门清平胡时不再独立续庄；花开、地胡自摸等按大牌判断，付款保持不变。
- 摸到牌墙最后一张普通牌后，本局继续保持 `waiting-for-discard`，玩家可以自摸或弃牌。四人墙空弃牌只开放胡（含特殊胡）或过；无人胡则流局。补花链耗尽先结算末张花杠再流局。

### 四人 V1.0.17 边界修订与验收（2026-12-14）

原先首个拆法、提前入账以及把特殊胡等同实际碰杠会造成漏胡、误付款或错误续庄。按规则第6、8、14、17～23章，核心枚举合法自然胡结构，仅按牌型分择优，再检查并列最优拆法是否均满足单听加花条件，特殊胡独立于实际碰杠资格，抢杠放弃记过手；房间与人机共用权威选项，Web 仅展示确认后的公开事件。D1、SQLite 沿用房间 JSON，不接受客户端金额、候选或听口，不公开内部窗口。非法动作原子拒绝。历史账目、天胡、真实报听限制、责任优先级和双人不变。

验收：核心牌例覆盖多解与软花、末张胡过和花杠、特殊胡加地胡、风牌三清正反例、弃牌奖罚遇多响/碰杠/全过、承包及第16局；服务端验证旧窗口恢复、无提前播报和重复支付。运行工作区测试、Cloud 合约、类型、Lint、格式与构建。

## 14. 三项特殊弃牌实时结算边界

- 跟打一圈、同一玩家打出四张相同牌和四风归齐都由合法 `DISCARD_TILE` 自动检测，不新增声明 action、响应类型或客户端计分输入。
- Reducer 在 `GameState.specialDiscardTracking` 中只保存当前跟打候选和四名玩家各自尚未完成的风牌集合。新手牌统一重置；非法 action、损坏 tracking 和已经结束的手牌不会推进这些状态。
- 跟打候选保存发起玩家、目标普通牌面、预期下一名玩家和已跟人数。只有正式解析成立且实际跳过正常下一家的 Peng / MingGang 才取消候选；expected player 的 Peng / MingGang、AnGang、BuGang、补花和全 Pass 不取消。
- 四张相同弃牌直接复用玩家不可删除的 `DiscardRecord` 历史，以同一牌面、四个合法且互异的实体 ID 和本次新追加的第四张记录为触发依据；被 Peng / MingGang 标记领取的旧弃牌仍参与统计。
- 每项触发都通过一个 source-discriminated `RuleSet.getSpecialDiscardScoreTransfers` context 生成新的不可变 `ScoreTransfer[]` 快照。RuleSet 只接收玩家索引、牌面或完成风等最小只读事实，不接收 GameState、MatchState 或客户端金额。
- 同一弃牌触发多项规则时，pending event 按规则章节稳定追加：跟打一圈、四张相同、四风归齐。Match settlement 仍只校验 typed metadata 并通用执行 transfers，不识别玩法公式、不调用 RuleSet、不重算金额。
- 四人弃牌奖罚候选不得在有人可响应时提前公开或入账。仅在内部弃牌窗口保留待确认标记和弃牌前承包依据，保留原跟打及风序列供复核；无可选响应可直接确认。正式裁决有胡则丢弃，否则按弃牌事实重新生成并先于碰杠或流局确认，事实与入账同步。旧窗口无标记不补算。
- Phase 14C-T1 已在这些事件的最终快照边界接入杠后承包付款重定向。

## 15. 听牌纯查询与地胡报听边界

- `getWinningTileFaces` 是无状态、无副作用的 31 个普通牌面听牌查询。输入只包含暗手与已有 Meld；合法非听返回空数组，损坏实体、重复 ID、非法数量或 Meld 返回 `null`。内部候选牌实体只在函数局部构造，不进入 `GameState`、事件或任何客户端视图。
- 初始发牌和所有玩家初始补花完成后，Reducer 为三名闲家计算资格。仅听牌者按庄家下家起的座次进入 `di-hu-decision` 队列；全部决定完成前庄家仍是当前主动玩家，但不能出牌或天胡。决定 Action 只提交 `declare` 或 `pass`，听牌面快照始终由服务端从权威手牌重算。
- 完整 `GameState.diHuDeclarations` 中的声明与 `winningTileFaces` 是服务端内部裁判状态。未来安全视图只能公开已经声明的玩家；未听者、pass 玩家和任何 wait faces 都必须隐藏。当前阶段不实现 server 安全视图，也不把 `eligiblePlayerIndices` 或 `passedPlayerIndices` 持久化。
- 报听玩家只能弃 `SelfDrawProvenance` 指向的当前具体实体；声明在合法摸切、过手胡和合法等听口杠后保留。Peng 与 BuGang 禁止；MingGang 和 AnGang 必须以杠后重新计算的听牌面与声明快照完全相等为条件，并在 availability 与 action 解析时双重校验。
- 地胡沿用 `discard`、`self-draw`、`rob-bu-gang` 三种既有胡牌来源，只作为稳定排序的 `HuPattern`。Reducer 向 RuleSet 传入当前赢家的最小声明摘要和庄家索引；RuleSet 验证赢家非庄家、和牌面命中快照（四人三嘴、三清特殊胡免查牌面命中）后加 30 单份分，再沿用敞开头倍数与既有付款拓扑。天胡与地胡互斥。
- 声明 Action 不产生 scoring event。胡牌继续生成携带最终 transfers 的 `hu-resolved` 事件，通用 Match settlement 不重算地胡金额；Match 仅在事务边界拒绝庄家伪造的地胡 metadata。`prepareNextHand` 通过新一轮发牌重新创建决定状态，不继承上一手队列、声明或听牌面。

## 16. 杠后承包非胡实时结算边界

- `GameState.gangPackage` 是 `none | active` 的单一权威状态，同一时刻至多一项 active 承包，不保存金额、转账、倒计时、事件 ID、历史或剩余回合数。active 状态只保存付款人、受益者、`ming-gang | bu-gang` 来源和建立它的真实公开杠 Meld ID。
- 直接明杠只在响应窗口正式解析并原子创建 Meld 与计分事件后建立承包；补杠只在抢杠窗口全 Pass、原 Peng 正式升级并原子创建事件后建立。被抢补杠不建立承包，暗杠和花杠也不建立承包；已有 active 承包始终保留，不被后续杠替换或嵌套。
- 承包经过杠尾补牌、连续补花、暗杠、补杠、花杠及 Match settlement 保持有效，直到受益者首次合法弃牌 action 完成。非法弃牌原引用 no-op；结束弃牌时保留该次奖罚的原承包依据，并把活动状态清为 none。仅在确认无人胡牌后按该依据生成不可变 transfer 快照。新手牌统一重置为 none。
- RuleSet 继续只根据最小规则 context 生成基础 `ScoreTransfer[]`，不读取 `GameState` 或承包生命周期。Reducer 的局部纯重定向步骤在非 Hu scoring event 最终创建边界逐条处理，只把收款人为受益者的 transfer 付款人改为承包人。
- 重定向保持 amount、receiver、事件 source、metadata、transfer 数量和顺序不变，不聚合重复付款人与收款人方向；受益者对外付款和其他 receiver 的收入不变。运行时 validator 精确拒绝多余/缺失字段、非法玩家索引、同一付款人与受益者、未知来源、空或错误 Meld 引用以及来源付款人不一致，损坏状态或 RuleSet transfer 使相关 action 事务性 no-op。
- Match settlement 完全不读取 `gangPackage`，只验证并批量应用最终 transfer 快照；重复 payer/receiver transfer 是合法的独立份额。直接明杠、暗杠、补杠、花杠和特殊弃牌等非 Hu 实时收入不增加 `packageSettlementCount`。
- T1 的非 Hu 重定向边界保持不变；承包有效期间不存在普通 `wall-head` 自摸：未在杠尾或补花链胡牌就必须先弃牌结束承包。

## 17. 杠后承包花开 / 杠开胡牌边界

- T2 只接受 active package 受益者的合法 `hua-kai` 或 `gang-kai` 自摸；两者必须互斥且与 `SelfDrawProvenance` 一致。普通墙头、初始庄家、非受益者、点炮、抢补杠及损坏来源均拒绝，不降级为普通胡牌。
- V1.0.16 起，Reducer 验证承包并只向 RuleSet 传入实际付款人索引；RuleSet 不读取 `gangPackage`。普通自摸仍校验三家各一笔，杠后承包胡则校验一笔承包人向胡家的付款，不能先取整再改付款人。胡牌来源与 HandResult 保持不变。
- 成功创建承包胡结果和事件时，Reducer 原子增加一次 `packageSettlementCount`；`selfDrawCount` 继续独立增加一次，只有杠开增加 `gangKaiCount`。多个 continuation 事实仍由既有 Match 决策函数统一作一次庄家推进决定，不按事实或 transfer 条数重复推进。
- `hu-resolved` 保存最终 transfer 快照后，Reducer 立即结束手牌并把 active package 清为 none。Match settlement 完全不读取 package，只校验并消费快照；点炮和抢补杠不适用该重定向。下一手统一重置 package、package settlement 与其他局内事实。
- 非 Hu 实时收入仍走 T1 边界且不增加 `packageSettlementCount`。本节记录当时的实现阶段；当前三嘴、三清和全球实现见下节。

## 18. V1.0.9 三嘴与联机衔接

- Reducer 为四名玩家分别保存 `tracking | active | invalid`。正式碰、直接明杠和暗杠推进状态；补杠及花杠不新增嘴。下一手重新创建三嘴状态。
- active 后第四次碰／直接明杠机会改为同一响应窗口中的 `hu`；新摸牌形成暗杠候选改为 `DECLARE_SELF_DRAW_HU`。不建立该次副露，不计该次杠分，不消耗补牌。弃牌特殊胡可 Pass 并记录过手胡；特殊自摸通过合法弃牌放弃，不记录过手胡。active 保持到本手结束。
- 特殊终局使用 `three-mouth-forced` 结构和 `ThreeMouthHuResolution`，保存真实触发者、来源与承包责任人。RuleSet 生成真实附加牌型、软花明细和承包三份的一笔付款；Match 校验后消费快照，结算不重复计数。多赢家逐人确定付款责任。
- 自然胡仍使用真实普通结构。active 不过滤合法普通胡；`packages.ts` 仅对自然对对胡应用三嘴承包，排除抢补杠，并跳过已经具有特殊胡快照的事件。三嘴优先于三清、全球和杠后承包。
- V1.0.15：三清同类第四碰或明杠在弃牌响应时转换为胡/过；先判三嘴，再按点牌者支付三清特殊胡。`hu-resolved` 保存 `three-pure-forced` 结构和 `three-pure` 包子类型，不重复走自然胡转换。`forceFourthMeld` 仅为 V1.0.8 整将兼容保留。全球架牌追踪不变。
- 服务端沿用签名动作令牌，无新增客户端动作。安全视图不公开三嘴内部状态；终局计分记录公开触发者、实际付款者及三份合计付款，网页显示对应说明。
- V1.0.8 存档加载时添加内部 `legacyThreeMouth` 标记，原整将继续使用自动第四次碰杠结算；保持响应窗口、分数和回执。新开一将不带标记，采用当前版本。SQLite 与 D1 的所有房间读取入口均接入版本兼容，不清空数据。

### 胡牌实付与计分说明（V1.0.16）

- 按[规则第12.7节](nanjing-mahjong-rules.md#127-胡牌收付向上取整v1016)，南京规则层共用单份公式和向上取整函数。普通胡、抢补杠、特殊胡、自然胡转包子及旧流程强制包子都按最终责任计算；自然胡转包子从最终 evaluation 重算，不复用已取整的普通胡金额。非胡实时转账不变。
- 每位赢家的每个实际付款人只有一笔胡牌 transfer，四人承包三份和抢补杠均在取整前乘3。Match 只校验并执行快照。`score-explanation.ts` 核对原公式和取整后金额，`formula` 只显示取整前的计算结果，`perPayment`、`payments` 和 `total` 来自实际付款，分差及累计分沿用转账快照；Node 和 Worker 保存同一快照，Web 只展示。无新协议字段，不修改已保存的分数和说明。

## 19. V1.0.10 七对计分纠正

- 普通七对加分统一来自 `PATTERN_POINTS['seven-pairs'] = 40`，点炮、自摸、抢补杠、地胡叠加与网页逐项说明共用该表；龙七对保持100且不叠加普通七对。
- V1.0.10修订时，V1.0.9房间加载升级版本标记，手牌、已收集响应、累计分数、历史付款和计分说明快照不重算。V1.0.11对V1.0.9/V1.0.10沿用只升级标记的读取方式，下一次未完成手牌的庄家推进使用规则第26章的新判断。V1.0.8只保留三嘴流程兼容，更新后新生成的七对结算同样使用40。

## 20. 双人模式架构增量（2026-10-19，已实现）

四人开房边界见[产品需求第 17 节](product-requirements.md)。Node Socket.IO 与 Worker HTTP 接受省略模式、`nanjing-open` 或 `hongzhong`。双人模式继续下架。

规则依据为[规则规范第29章](nanjing-mahjong-rules.md)，实施契约与验收以
[双人模式设计](two-player-mode.md)为准。上文固定四人/16庄/三份的内容继续描述原模式，
不能直接用作新增双人模式的校验条件。

- 复用当前`cloud/worker.ts`、`cloud/commands.ts`与`apps/server/src/table.ts`权威逻辑、
  D1房间JSON和HTTP/NDJSON传输；保留原Node路径回归，不迁移传输或数据库架构。
- 在已有RuleSet注册处新增`nanjing-open-duo`，人数2、总有效庄次8；原`nanjing-open`
  仍默认人数4、16庄。房间、Match和Hand使用一致`ruleSetId`，人数不能由在线情况推断。
- 人数、座位、结果和付款拓扑按模式严格校验；双人无虚拟玩家，四人校验不得因支持双人而放宽。
- 所有普通胡、三嘴特殊胡、自然胡转包子和第四副露强制结算路径，均须在最终evaluation中
  按规则归一化一次自摸软花，并由RuleSet产生最终付款；settlement与前端不另算南京分数。
- 自摸软花不是HuPattern，不扩大胡牌资格、不构成大牌或独立续庄；Match继续消费权威结果及事实。
- 自V1.0.13起，双人复用第14节的风牌弃牌序列、实时转账与公开事件，按唯一对手生成一条四风归齐付款，并将成立事实用于第8庄续庄。
- 模式进入创建命令、安全视图及新格式存档；旧四人档仍按原规则恢复，历史不重算，格式升级、
  回执与状态写入仍原子完成，模式损坏拒绝而不回退。
- 客户端仅展示两席/八庄/一份付款与权威软花明细，沿用私有视图、事件、通知、历史和反馈机制。

共享存档使用格式2，Node全库容器标记为`2:room-modes`，Cloud封装仍为1；旧四人档在下一次
正常保存时升级，历史付款不重算。具体字段、错误码、自动化证据和未完成人工项见主设计。
