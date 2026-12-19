import { MahjongTile } from './MahjongTile';
import { seatName } from './room-mode';
import type { PlayerGameView, PublicScoreLine, RoomRuleSetId } from '@nanjing-mahjong/shared-types';

export function WinningHand({ hand }: { hand: NonNullable<PublicScoreLine['winningHand']> }) {
  return (
    <section className="winning-hand" aria-label="胡牌牌面">
      <div className="winning-rack">
        <div className="winning-group">
          {hand.concealed.map((tile, index) => (
            <MahjongTile key={index} tile={tile} small />
          ))}
        </div>
        <div className="winning-tile">
          <span>胡张</span>
          <MahjongTile tile={hand.winningTile} small highlight />
        </div>
      </div>
      {hand.melds.length > 0 && (
        <div className="winning-rack">
          <span className="rack-label">副露</span>
          {hand.melds.map((meld, i) => (
            <div className="winning-group meld-group" key={i}>
              {meld.tiles.map((tile, index) => (
                <MahjongTile key={index} tile={tile} small />
              ))}
            </div>
          ))}
        </div>
      )}
      {hand.flowers.length > 0 && (
        <div className="winning-rack">
          <span className="rack-label">花牌</span>
          <div className="winning-group">
            {hand.flowers.map((tile, index) => (
              <MahjongTile key={index} tile={tile} small />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export function ScoreDetails({
  score,
  players,
  readable,
  showHand = false,
  showWinningHand = true,
  ruleSetId = 'nanjing-open',
}: {
  score: PublicScoreLine;
  players: (PlayerGameView | null)[];
  readable: (value: string) => string;
  showHand?: boolean;
  showWinningHand?: boolean;
  ruleSetId?: RoomRuleSetId;
}) {
  const calculation = score.calculation;
  return (
    <article className="score-detail">
      <div className="score-detail-heading">
        <strong>
          {calculation?.winner !== undefined ? `${seatName(players[calculation.winner])} · ` : ''}
          {readable(score.reason)}
        </strong>
        {showHand && <span>第 {score.hand} 手</span>}
      </div>
      {score.responsibility && (
        <p className="score-factors">
          {seatName(players[score.responsibility.trigger])}触发本次结算， 由
          {seatName(players[score.responsibility.payer])}承包
          {ruleSetId === 'nanjing-open-duo' ? '一' : '三'}份付款。
        </p>
      )}
      {showWinningHand && score.winningHand && <WinningHand hand={score.winningHand} />}
      {!!score.codes?.length && (
        <div className="winning-rack">
          <span className="rack-label">抓码</span>
          <div className="winning-group">
            {score.codes.map((tile, i) => (
              <MahjongTile key={i} tile={tile} small highlight={tile.hit} />
            ))}
          </div>
        </div>
      )}
      {calculation ? (
        <div className="score-calculation">
          <div className="score-terms">
            {calculation.terms.map((term, i) => (
              <div key={i}>
                <span>{term.label}</span>
                <b>+{term.points}</b>
              </div>
            ))}
          </div>
          <div className="score-equation">
            <code>{calculation.formula}</code>
            <span>每笔 {calculation.perPayment} 分</span>
          </div>
          {calculation.factors.length > 0 && (
            <p className="score-factors">
              {calculation.factors.map((f) => `${f.label} ×${f.value}`).join(' · ')}
            </p>
          )}
          <div className="score-total">
            <span>本项合计</span>
            <strong>
              {calculation.total} <small>分</small>
            </strong>
            <span>{calculation.payments} 笔付款</span>
          </div>
        </div>
      ) : (
        <p className="score-legacy">本条记录仅保存了付款金额</p>
      )}
      <ul className="score-payments">
        {score.transfers.map((transfer, i) => (
          <li key={i}>
            <span>{seatName(players[transfer.from])}</span>
            <i aria-label="支付给">→</i>
            <span>{seatName(players[transfer.to])}</span>
            <b>
              {transfer.amount}
              <small> 分</small>
            </b>
          </li>
        ))}
      </ul>
    </article>
  );
}
