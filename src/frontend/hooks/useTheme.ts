import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Theme } from '../types';
import { tryStorage } from '../utils/storage';

const readStoredTheme = (): Theme | null => {
  if (typeof window === 'undefined') return null;
  const initial = (window as typeof window & { __INITIAL_THEME__?: Theme })
    .__INITIAL_THEME__;
  const stored = tryStorage(() =>
    localStorage.getItem('theme'),
  ) as Theme | null;
  return stored ?? initial ?? null;
};

export function useTheme() {
  const isBrowser = typeof window !== 'undefined';
  // Start from "system" to match the server-rendered markup and avoid a
  // hydration mismatch for the indicator position. We then sync to the stored
  // preference after mount.
  const [theme, setThemeState] = useState<Theme>('system');

  useEffect(() => {
    if (!isBrowser) return;
    const initial = readStoredTheme();
    setThemeState(initial ?? 'system');
  }, [isBrowser]);

  const resolvedTheme = useMemo(() => {
    if (!isBrowser) {
      return theme === 'dark' ? 'dark' : 'light';
    }
    if (theme === 'system') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
    }
    return theme;
  }, [theme, isBrowser]);

  useEffect(() => {
    if (!isBrowser) return;
    const root = document.documentElement;
    root.setAttribute('data-theme', resolvedTheme);
  }, [resolvedTheme, isBrowser]);

  useEffect(() => {
    if (!isBrowser || theme !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => {
      document.documentElement.setAttribute(
        'data-theme',
        mq.matches ? 'dark' : 'light',
      );
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [theme, isBrowser]);

  const setTheme = useCallback(
    (next: Theme) => {
      if (!isBrowser) {
        setThemeState(next);
        return;
      }
      const nextResolved =
        next === 'system'
          ? window.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light'
          : next;

      const applyTheme = () => {
        document.documentElement.setAttribute('data-theme', nextResolved);
        setThemeState(next);
        tryStorage(() => localStorage.setItem('theme', next));
      };

      // Skip the reveal when the visible theme stays the same (e.g. "system" to
      // "dark" on a dark system), for reduced motion, or without API support
      if (
        document.documentElement.getAttribute('data-theme') === nextResolved ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        !document.startViewTransition
      ) {
        applyTheme();
        return;
      }

      // The reveal animation is defined in CSS (styles.css).
      document.startViewTransition(applyTheme);
    },
    [isBrowser],
  );

  return { theme, resolvedTheme, setTheme };
}
