import type { CSSProperties } from 'react';
import type { PublicScoreLine, PublicTableTile } from '@nanjing-mahjong/shared-types';
import { MahjongTile } from './MahjongTile';
import jinlingArt from './assets/jinling-table.svg?url&no-inline';
import './hongzhong.css';

export function HorseTiles({
  codes,
  reveal = false,
}: {
  codes: NonNullable<PublicScoreLine['codes']>;
  reveal?: boolean;
}) {
  const hits = codes.filter((tile) => tile.hit).length;
  return (
    <div
      className={reveal ? 'horse-reveal' : 'horse-summary'}
      role={reveal ? 'status' : 'group'}
      aria-label="抓马"
    >
      <strong className="horse-title">抓马</strong>
      <div className="horse-row">
        {codes.map((tile, index) => (
          <span
            className="horse-card"
            key={index}
            style={{ '--offset': (codes.length - 1) / 2 - index } as CSSProperties}
          >
            {reveal && (
              <svg className="horse-back" aria-hidden="true" viewBox="-10 -10 20 20">
                <use href={`${jinlingArt}#blossom`} />
              </svg>
            )}
            <MahjongTile tile={tile} small={!reveal} highlight={tile.hit} />
            {tile.hit && <b className="horse-hit">中</b>}
          </span>
        ))}
      </div>
      <strong className="horse-total">
        中 {hits} 张{codes.length === 6 && hits === 0 && <small>按 6 马计分</small>}
      </strong>
    </div>
  );
}

export function HongWaits({ tiles, discard }: { tiles: PublicTableTile[]; discard?: string }) {
  // Long waits may include every face. Group ranks by suit to keep the action area clear.
  const grouped = new Map<string, string>();
  if (tiles.length > 7) {
    for (const { label } of tiles) {
      const suit = label.slice(-1);
      grouped.set(suit, (grouped.get(suit) ?? '') + label.slice(0, -1));
    }
  }
  return (
    <div className="hong-waits" role="status">
      <strong>{discard ? `打 ${discard} 听` : '听牌'}</strong>
      {grouped.size ? (
        <div className="wait-suits">
          {[...grouped].map(([suit, ranks]) => (
            <span key={suit}>
              {ranks}
              {suit}
            </span>
          ))}
        </div>
      ) : (
        tiles.map((tile) => <MahjongTile key={tile.label} tile={tile} small />)
      )}
    </div>
  );
}
