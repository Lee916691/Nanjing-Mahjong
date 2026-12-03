import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ActionChoice } from '@nanjing-mahjong/shared-types';

type Seal = 'peng' | 'gang' | 'hu' | 'pass';

function ActionSeal({
  kind,
  label,
  description,
  navigation = false,
  disabled,
  onClick,
}: {
  kind: Seal;
  label: string;
  description?: string;
  navigation?: boolean;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="action-seal"
      data-kind={kind}
      data-navigation={navigation || undefined}
      disabled={disabled}
      title={description}
      aria-description={description}
      onClick={onClick}
    >
      <span className="seal-face">
        <span className="seal-mark" aria-hidden="true">
          {kind === 'peng' || kind === 'gang'
            ? Array.from({ length: kind === 'peng' ? 3 : 4 }, (_, index) => <i key={index} />)
            : kind === 'hu'
              ? '✦'
              : label === '返回'
                ? '‹‹'
                : '››'}
        </span>
        <span className="seal-label">{label}</span>
      </span>
    </button>
  );
}

function tileName(choice: ActionChoice) {
  const face = choice.label.replace(/^(暗杠|补杠|明杠)\s*/, '');
  if (/^[东南西北]$/.test(face)) return face + '风';
  return face.replace(/^[1-9]/, (rank) => '一二三四五六七八九'[Number(rank) - 1]!);
}

export function TableActions({
  choices,
  enabled,
  act,
  children,
}: {
  choices: ActionChoice[];
  enabled: boolean;
  act: (choice: ActionChoice) => void;
  children: ReactNode;
}) {
  const [picking, setPicking] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  const focusAfterSwitch = useRef(false);
  const switchMenu = (open: boolean) => {
    focusAfterSwitch.current = true;
    setPicking(open);
  };
  useLayoutEffect(() => {
    if (!focusAfterSwitch.current) return;
    focusAfterSwitch.current = false;
    const target = picking
      ? group.current
      : group.current?.querySelector<HTMLButtonElement>('[data-kind="gang"]');
    target?.focus({ preventScroll: true });
  }, [picking]);

  const gangs = choices.filter((choice) =>
    ['an-gang', 'bu-gang', 'ming-gang'].includes(choice.kind),
  );
  const peng = choices.find((choice) => choice.kind === 'peng');
  const hu = choices.find((choice) => choice.kind === 'hu');
  const pass = choices.find((choice) => choice.kind === 'pass');
  const button = (choice: ActionChoice, kind: Seal, label: string) => (
    <ActionSeal
      key={choice.token}
      kind={kind}
      label={label}
      description={choice.label}
      disabled={!enabled}
      onClick={() => act(choice)}
    />
  );
  return (
    <>
      <div className="action-context">
        {picking ? (
          <span role="status" className="turn-banner">
            请选择杠牌
          </span>
        ) : (
          children
        )}
      </div>
      <div
        ref={group}
        className="seal-row"
        role="group"
        tabIndex={-1}
        aria-label={picking ? '杠牌目标' : '可选操作'}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && picking) {
            event.preventDefault();
            switchMenu(false);
          }
        }}
      >
        <div className="seal-options" key={picking ? 'targets' : 'actions'}>
          {picking ? (
            gangs.map((choice) => button(choice, 'gang', tileName(choice)))
          ) : (
            <>
              {peng && button(peng, 'peng', '碰')}
              {gangs.length > 0 && (
                <ActionSeal
                  kind="gang"
                  label="杠"
                  navigation={gangs.length > 1}
                  disabled={!enabled}
                  description={gangs.length === 1 ? gangs[0]!.label : '选择杠牌目标'}
                  onClick={() => (gangs.length === 1 ? act(gangs[0]!) : switchMenu(true))}
                />
              )}
              {hu && button(hu, 'hu', '胡')}
            </>
          )}
        </div>
        {picking ? (
          <ActionSeal
            kind="pass"
            label="返回"
            navigation
            disabled={!enabled}
            onClick={() => switchMenu(false)}
          />
        ) : (
          pass && button(pass, 'pass', '过')
        )}
      </div>
    </>
  );
}
