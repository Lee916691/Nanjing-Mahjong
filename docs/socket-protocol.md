# Socket Protocol

> The following is the original Socket.IO protocol baseline; the current Sites path uses HTTP
> commands with NDJSON streaming and polling fallback. The implemented two-player extension is specified
> in [two-player design](two-player-mode.md), section 5.2: optional validated `ruleSetId` on create
> only, required mode and total effective turns in the per-player view, and fixed room mode.
> Existing identity, action-token, private-response and idempotency boundaries remain required.
> These fields are implemented. Mode-incompatible archives return ROOM_MODE_ARCHIVE_INCOMPATIBLE
> (HTTP 503, or a final error frame on an already-open stream). Invalid create modes return BAD_REQUEST.

## Identity

POST /api/session creates or restores a random HttpOnly SameSite=Strict cookie. The response contains only the current room ID. Socket.IO authenticates this cookie; a replacement connection takes over the seat. Clients never send a player index or authoritative game state.

## Commands

Events: room:create, room:join, room:leave, room:ready, room:start, room:end, room:rematch, game:action.

Each request has a unique commandId. Room commands carry roomId and, when relevant, name or ready. game:action carries only a server-issued token identifying an offered action. Runtime validation rejects unknown fields. Acknowledgements contain commandId, ok, roomId/revision on success or error.code/error.message.

The final ready command starts the match when all seats are online and ready. Reconnection can also start an eligible waiting room. The host-only room:start command remains available for older clients and checks the same conditions.

Both transports reject the retired `practice` command field with `BAD_REQUEST`. Recovered legacy rooms use the standard four-player room view and existing session recovery.

Retry an unacknowledged command with the same commandId. A committed receipt is persistent and replayed without applying the action twice. Failed transactions do not receive a success acknowledgement.

## Views

room:state is a complete per-player RoomView. Only the recipient gets hand and action choices. Tile walls, hidden hands, listening sets, private response queues, session identifiers and internal results never cross the boundary.

When a hand exists, `RoomView.remainingFlowers` is the number of physical flower tiles still in its wall, including the dragons. Only the count is public, never the wall contents or order. Clients omit the label for older views without the field; zero is a known count.

During the discard phase, an optional `PlayerGameView.hasDrawnTile: true` indicates that an opponent has a newly drawn ordinary tile, including after a replacement draw. The flag is absent after initial dealing, after a claim without a draw, and outside the discard phase. It separates one card back in the UI. The tile identifier remains private in `drawnTileId`. Clients treat a missing flag as a single regular row of backs.

The shared table event `special-rule-confirmed` can carry `rule: 'three-pure'` in both room modes. The server emits it when the third same-category meld is confirmed and publishes only the event identifiers, hand, rule, and seat. See the [table feedback design](table-feedback-design.md#5-数据流兼容和错误处理).

Action tokens bind room, hand/action epoch, recipient seat and exact intent. An epoch is retained while collecting independent reaction choices. Players with only pass available are handled internally. Once all decisions are collected, the engine receives them in its required order and resolves priorities.

Declined Di Hu decisions are sent only to the deciding player and the next eligible player while collection continues. Partial reactions are saved and acknowledged only to their owner; they do not increment or broadcast a public room revision. Availability is recomputed after progression.

## Connection and errors

room:left clears the current view. session:replaced stops the old browser connection. A missing player pauses the room and next-hand countdown. Reconnection receives a fresh complete view.

Common errors: BAD_REQUEST, ROOM_NOT_FOUND, ROOM_FULL, FORBIDDEN, NOT_READY, STALE_ACTION, PAUSED, RATE_LIMIT, OPERATION_FAILED. Clients display a message and do not apply speculative game state.

## 四人房人机命令

Socket.IO 与 Cloud `POST /api/command` 使用相同事件和参数。命令须携带现有的 `roomId` 及 `commandId`。`room:add-bot` 接收整数 `seat`（0～3）及可选 `botVersion`，`room:remove-bot` 只接收 `seat`，`room:fill-bots` 接收可选 `botVersion`。省略版本时选择当前默认公开策略。命令回执、重复命令指纹、刷新及公开房间版本沿用既有合同。非房主返回 `FORBIDDEN`，非法参数或策略返回 `BAD_REQUEST`，不支持人机管理的房型或阶段返回 `INVALID_STATE`，已满或席位不匹配使用 `ROOM_FULL` 或 `SEAT_UNAVAILABLE`。

好友房安全视图的人机席新增 `botVersion`（策略版本 ID），`name` 为公开版本名，`ready` 恒为真，`connected` 为真表示该席可参与牌局。恢复的旧练习档使用同一视图。人机没有会话或在线连接，暗手保护跟真人对手相同。Node `POST /api/session` 增加 `transport: "socket.io"`，Cloud 保留原会话响应。

第二阶段公开 `1.0.1` 和 `1.3.1`，席位的 `name` 按「雨雀V版本号」显示。等待中的四人房房主可从 `botOptions` 获取当前新增选项。缺省 `botVersion` 仍新增 `1.0.1`。设置 `YUQUE_V131_NEW_BOTS=off` 后新增 `1.3.1` 返回 `BAD_REQUEST`，已提交命令的回执、既有绑定和旧档恢复继续有效。独立的碰后弃牌计划属于服务端房间存档，不进入客户端视图。

正式站设置 `YUQUE_V131_NEW_BOTS=only` 时，`botOptions` 仅有 `1.3.1`。省略版本的新增和补齐选用列表首项，显式新增 `1.0.1` 返回 `BAD_REQUEST`。已保存的席位与幂等回执沿用原契约。

收集回应时，共享桌可能先计算顺序较后的雨雀座位，而裁判仍指向首位。向离线策略适配器传入同一合法回应窗口的只读副本，将待回应座位设为该雨雀，供其既有单席反事实模拟校验。所有真实回应仍按原裁判顺序提交，局面及其他玩家的私有选择不变。验收至少包含后序位被叫到的明杠或防守碰牌模拟。
