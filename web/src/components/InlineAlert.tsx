import { useEffect, useRef, type ReactNode } from "react";
import { AlertIcon } from "./Icons";

/**
 * An error shown right below the control that caused it, so it's seen where the person is looking:
 * scrolled into view if it isn't, and announced to screen readers (role="alert").
 * Give it a new `key` for each new error so the same message shown twice is announced twice.
 */
export function InlineAlert({ children, testId }: { children: ReactNode; testId?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Only scrolls when it's (partly) off screen; scrollIntoView is missing in jsdom.
    const reveal = () => ref.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    reveal();
    // The page can still be settling (a step coming back after the busy screen, a cover or catalog
    // note loading above it), which would push the message out of view again: follow it for a moment.
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(document.body);
    const stop = window.setTimeout(() => observer.disconnect(), 1500);
    return () => {
      observer.disconnect();
      window.clearTimeout(stop);
    };
  }, []);
  return (
    <div ref={ref} className="alert" role="alert" data-testid={testId}>
      <AlertIcon size={18} />
      <span>{children}</span>
    </div>
  );
}

let lastAlertId = 0;
/** A fresh id for each new message, to use as its InlineAlert's `key`. */
export function alertId(): number {
  return ++lastAlertId;
}
