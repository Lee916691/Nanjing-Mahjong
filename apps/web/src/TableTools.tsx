import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { TableHistory } from './TableHistory';
import type { TableHistoryState } from './table-history';

export function TableTools({
  connected,
  history,
  trigger,
  children,
}: {
  connected: boolean;
  history: TableHistoryState | null;
  trigger: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const tools = useRef<HTMLDivElement>(null);
  const records = useRef<HTMLDetailsElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (event.target instanceof Node && !tools.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);
  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }
  return (
    <>
      <span
        className={`connection${connected ? ' online' : ''}`}
        role="status"
        title={connected ? '已连接' : '正在重连'}
      >
        <span className="table-sr">{connected ? '已连接' : '正在重连并恢复房间状态'}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M4 20v-4m8 4V10m8 10V4" />
        </svg>
      </span>
      <TableHistory history={history} detailsRef={records} compact />
      <div
        ref={tools}
        className="table-menu"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.preventDefault();
            close();
          }
        }}
      >
        <button
          type="button"
          ref={trigger}
          aria-label="牌桌菜单"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => {
            if (records.current) records.current.open = false;
            setOpen(!open);
          }}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 5h16M4 12h16M4 19h16" />
          </svg>
        </button>
        {open && (
          <div
            className="table-menu-panel"
            id={id}
            onClick={(e) => {
              const target = (e.target as HTMLElement).closest('button');
              if (target?.parentElement === e.currentTarget) close();
            }}
          >
            {children}
          </div>
        )}
      </div>
    </>
  );
}
