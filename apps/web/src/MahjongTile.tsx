import type { MouseEvent } from 'react';
import type { PublicTableTile, TileView } from '@nanjing-mahjong/shared-types';
import { tileGlyphs } from './assets/tile-glyphs';
import { bambooGlyphs } from './assets/bamboo-glyphs';
import { classicGlyphs } from './assets/classic-glyphs';

const ink = { navy: '#294657', jade: '#246a4b', red: '#ad453c' };
function Face({ tile }: { tile: PublicTableTile }) {
  const rank = Number(/^([1-9])[万条筒]$/.exec(tile.label)?.[1] ?? 0);
  const family = tile.family;
  const artwork: Partial<Record<keyof typeof ink, string>> | undefined =
    family === 'tiao' && rank
      ? bambooGlyphs[rank]
      : classicGlyphs[rank ? `${family}-${rank}` : tile.label];
  const fallback = tileGlyphs[tile.label === '将' ? '將' : tile.label];
  return (
    <svg viewBox="0 0 100 136" className="tile-face" aria-hidden="true" focusable="false">
      {artwork ? (
        (Object.keys(ink) as (keyof typeof ink)[]).map((color) =>
          color in artwork ? <path key={color} d={artwork[color]} fill={ink[color]} /> : null,
        )
      ) : fallback ? (
        <svg x="11" y="29" width="78" height="78" viewBox="0 0 100 100">
          <path d={fallback} fill={ink.navy} />
        </svg>
      ) : (
        <text x="50" y="90" textAnchor="middle" fontSize="60" fill={ink.navy}>
          {tile.label}
        </text>
      )}
    </svg>
  );
}
export function MahjongTile({
  tile,
  small = false,
  selected = false,
  highlight = false,
  latest = false,
  drawn = false,
  ready = false,
  onClick,
  onHover,
  disabled = false,
  feedbackId,
}: {
  tile: PublicTableTile | TileView;
  small?: boolean;
  selected?: boolean;
  highlight?: boolean;
  latest?: boolean;
  drawn?: boolean;
  ready?: boolean;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
  onHover?: (label: string | null) => void;
  disabled?: boolean;
  feedbackId?: number;
}) {
  const className = [
    'tile',
    small ? 'small' : '',
    selected ? 'selected' : '',
    highlight ? 'matching' : '',
    latest ? 'latest' : '',
    drawn ? 'drawn' : '',
    feedbackId === undefined ? '' : 'feedback-target',
    tile.family,
  ]
    .filter(Boolean)
    .join(' ');
  if (!onClick)
    return (
      <span
        className={className}
        role="img"
        aria-label={tile.label}
        aria-description={latest ? '最新弃牌' : undefined}
        title={tile.label}
        data-face={tile.label}
        data-feedback-id={feedbackId}
      >
        <Face tile={tile} />
      </span>
    );
  return (
    <button
      type="button"
      className={className}
      aria-label={tile.label}
      aria-description={
        [drawn && '新摸的牌', ready && '打出后听牌'].filter(Boolean).join('，') || undefined
      }
      data-ready={ready || undefined}
      aria-pressed={selected}
      disabled={disabled}
      data-face={tile.label}
      onClick={onClick}
      onPointerEnter={() => onHover?.(tile.label)}
      onPointerLeave={() => onHover?.(null)}
      onFocus={() => onHover?.(tile.label)}
      onBlur={() => onHover?.(null)}
      title={disabled ? tile.label : `选择${tile.label}`}
    >
      <Face tile={tile} />
      {ready && (
        <span className="ready-mark" aria-hidden="true">
          听
        </span>
      )}
    </button>
  );
}
