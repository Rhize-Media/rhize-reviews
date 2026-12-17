'use client';

import {useEffect, useRef, useState, type ReactNode} from 'react';

export interface ReviewCarouselProps {
  /** One direct HTML element per card, in reading order. */
  children: ReactNode;
  /** Use the site's CSS modules instead of importing the optional starter styles. */
  classNames?: Partial<Record<'root' | 'controls' | 'button' | 'viewport', string>>;
  autoScroll?: boolean;
  label?: string;
  previousLabel?: string;
  nextLabel?: string;
}

export function ReviewCarousel({
  children,
  classNames = {},
  autoScroll = true,
  label = 'Google reviews',
  previousLabel = 'Previous review',
  nextLabel = 'Next review',
}: ReviewCarouselProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const resumeTimer = useRef<number | undefined>(undefined);
  const [hovered, setHovered] = useState(false);
  const [visible, setVisible] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const [reduced, setReduced] = useState(true);
  const playing = autoScroll && visible && overflow && !reduced && !keyboardFocus && !interacting && !hovered;

  useEffect(() => {
    const list = viewport.current!;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const preference = () => setReduced(motion.matches);
    preference();
    motion.addEventListener('change', preference);
    const size = new ResizeObserver(() => setOverflow(list.scrollHeight > list.clientHeight + 1));
    size.observe(list);
    // The viewport can stay at max-height while cards resize or load.
    for (const card of list.children) size.observe(card);
    const view = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? false));
    view.observe(list);
    return () => {
      view.disconnect();
      size.disconnect();
      motion.removeEventListener('change', preference);
    };
  }, [children]);

  useEffect(() => () => window.clearTimeout(resumeTimer.current), []);

  // Move the native scroller so each quote and source link occurs just once in the HTML.
  useEffect(() => {
    if (!playing) return;
    const list = viewport.current!;
    let frame: number;
    let rewinding = false;
    let position = list.scrollTop;
    let last = performance.now();
    function advance(now: number) {
      if (now > last) {
        const end = list.scrollHeight - list.clientHeight;
        if (position >= end) {
          rewinding = true;
          list.scrollTo({top: 0, behavior: 'smooth'});
          position = 0;
          last = now + 2600;
        } else {
          rewinding = false;
          position = Math.min(end, position + Math.min(now - last, 80) * 0.022);
          list.scrollTop = position;
          last = now + (position === end ? 2600 : 0);
        }
      }
      frame = requestAnimationFrame(advance);
    }
    frame = requestAnimationFrame(advance);
    return () => {
      cancelAnimationFrame(frame);
      // Stop a smooth rewind as soon as a reader pauses over the list.
      if (rewinding) list.scrollTo({top: list.scrollTop, behavior: 'instant'});
    };
  }, [playing]);

  function pauseWhileReading() {
    window.clearTimeout(resumeTimer.current);
    setInteracting(true);
    resumeTimer.current = window.setTimeout(() => setInteracting(false), 1600);
  }

  function move(direction: number) {
    pauseWhileReading();
    const list = viewport.current!;
    const cards = Array.from(list.children, card => (card as HTMLElement).offsetTop);
    const end = list.scrollHeight - list.clientHeight;
    const top = direction > 0
      ? list.scrollTop >= end - 1 ? 0 : cards.find(y => y > list.scrollTop + 1) ?? end
      : list.scrollTop <= 1 ? end : cards.reverse().find(y => y < list.scrollTop - 1) ?? 0;
    list.scrollTo({top, behavior: reduced ? 'instant' : 'smooth'});
  }

  return <div data-rhize-carousel="" className={classNames.root}
    onPointerEnter={event => {if (event.pointerType === 'mouse' && window.matchMedia('(any-hover: hover)').matches) setHovered(true);}}
    onPointerLeave={() => setHovered(false)}
    onFocus={event => setKeyboardFocus(event.target.matches(':focus-visible'))}
    onBlur={() => setKeyboardFocus(false)}
    onPointerDown={() => setKeyboardFocus(false)}
    onTouchStart={() => {
      window.clearTimeout(resumeTimer.current);
      setInteracting(true);
    }}
    onTouchEnd={pauseWhileReading} onTouchCancel={pauseWhileReading}>
    {overflow && <div data-rhize-controls="" className={classNames.controls}>
      {[-1, 1].map(direction =>
        <button type="button" key={direction} className={classNames.button} aria-label={direction < 0 ? previousLabel : nextLabel}
          onClick={() => move(direction)}>
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
            <path d={direction < 0 ? 'M3 13 10 6 17 13' : 'M3 7 10 14 17 7'}/>
          </svg>
        </button>)}
    </div>}
    <div ref={viewport} data-rhize-viewport="" className={classNames.viewport} data-playing={playing} role="region" aria-label={label}
      tabIndex={0} onWheel={pauseWhileReading}>
      {children}
    </div>
  </div>;
}
