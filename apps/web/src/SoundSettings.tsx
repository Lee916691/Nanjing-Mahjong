import { useEffect, useId, useRef, useState } from 'react';
import type { SoundMode } from './table-feedback';

const choices = [
  ['xiaoxiao', '晓晓'],
  ['xuejie', '学姐'],
  ['pika', 'Pika'],
  ['mute', '静音'],
] as const;

export function SoundSettings({
  mode,
  onChange,
}: {
  mode: SoundMode;
  onChange: (mode: SoundMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const settings = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const optionsId = useId();

  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (event.target instanceof Node && !settings.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return (
    <div
      className="sound-settings"
      ref={settings}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (!open || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-expanded={open}
        aria-controls={open ? optionsId : undefined}
        onClick={() => setOpen(!open)}
      >
        音效设置
      </button>
      {open && (
        <div className="sound-settings-options" id={optionsId} role="group" aria-label="音效选项">
          {choices.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={mode === value}
              onClick={() => {
                onChange(value);
                close();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
