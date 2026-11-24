import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';

export function AppViewport({ children }: { children: ReactNode }) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = viewportRef.current!;
    const screen = screenRef.current!;
    const touch = matchMedia('(pointer: coarse), (hover: none)');
    const resize = () => {
      const portrait = innerWidth < innerHeight;
      viewport.classList.toggle('app-viewport--touch', touch.matches);
      viewport.classList.toggle('app-viewport--landscape', touch.matches || !portrait);
      viewport.classList.toggle('app-viewport--rotated', touch.matches && portrait);
      if (!touch.matches) {
        screen.removeAttribute('style');
        return;
      }

      const style = getComputedStyle(viewport);
      const width =
        viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height =
        viewport.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      if (width <= 0 || height <= 0) return;

      const [landscapeWidth, landscapeHeight] = portrait ? [height, width] : [width, height];
      const scale = Math.min(landscapeWidth / 1366, landscapeHeight / 768, 1);
      screen.style.setProperty('--screen-width', `${landscapeWidth / scale}px`);
      screen.style.setProperty('--screen-height', `${landscapeHeight / scale}px`);
      screen.style.setProperty('--screen-scale', String(scale));
      screen.style.setProperty('--rotation-offset', `${width}px`);
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    window.addEventListener('resize', resize);
    touch.addEventListener('change', resize);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
      touch.removeEventListener('change', resize);
    };
  }, []);

  return (
    <div className="app-viewport" ref={viewportRef}>
      <div className="app-screen" ref={screenRef}>
        <div className="app-scroll">{children}</div>
      </div>
    </div>
  );
}
