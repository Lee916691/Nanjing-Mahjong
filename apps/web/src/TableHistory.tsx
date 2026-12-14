import type { Ref } from 'react';
import type { TableHistoryState } from './table-history';

export function TableHistory({
  history,
  compact = false,
  detailsRef,
}: {
  history: TableHistoryState | null;
  compact?: boolean;
  detailsRef?: Ref<HTMLDetailsElement>;
}) {
  const records = history?.records ?? [];
  return (
    <details ref={detailsRef} className="table-history">
      <summary title={compact ? '牌桌历史' : undefined}>
        {compact && (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 10a9 9 0 1 1 1.3 7M3 4v6h6m3-3v5l4 2" />
          </svg>
        )}
        <span className={compact ? 'table-sr' : undefined}>
          牌桌历史 · 最近 {records.length} 条
        </span>
      </summary>
      <div className="table-history-body">
        <p>当前一将 · 服务端仅保留最近 100 条事件，并非完整牌谱</p>
        <div className="table-history-scroll" tabIndex={0} aria-label="最近公开牌桌记录">
          {records.length ? (
            <ol>
              {records.map((record) => (
                <li key={record.id} data-event-id={record.id}>
                  {record.text}
                </li>
              ))}
            </ol>
          ) : (
            <p>暂无公开记录</p>
          )}
        </div>
      </div>
    </details>
  );
}
