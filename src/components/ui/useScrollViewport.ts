"use client";

import { useEffect, useState, type RefObject } from "react";

export interface ScrollViewport {
  width: number;
  height: number;
  scrollTop: number;
  scrollLeft: number;
}

/** Size and scroll position of a scrolled element, updated on resize and scroll. */
export function useScrollViewport(ref: RefObject<HTMLElement | null>): ScrollViewport {
  const [viewport, setViewport] = useState<ScrollViewport>({ width: 0, height: 0, scrollTop: 0, scrollLeft: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () =>
      setViewport((v) =>
        v.width === el.clientWidth && v.height === el.clientHeight && v.scrollTop === el.scrollTop && v.scrollLeft === el.scrollLeft
          ? v
          : { width: el.clientWidth, height: el.clientHeight, scrollTop: el.scrollTop, scrollLeft: el.scrollLeft },
      );
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [ref]);
  return viewport;
}
