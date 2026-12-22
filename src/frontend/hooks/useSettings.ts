import { useEffect, useState } from 'react';
import type { Operation } from '../operations';

const getKey = (operation: Operation) => `settings:${operation}`;

function readSettings<T extends object>(
  operation: Operation,
  defaults: T,
): T | null {
  try {
    const stored = JSON.parse(localStorage.getItem(getKey(operation)) ?? '');
    // Skips settings that no longer exist.
    return Object.fromEntries(
      Object.entries(defaults).map(([key, value]) => [
        key,
        stored[key] ?? value,
      ]),
    ) as T;
  } catch {
    return null;
  }
}

/** Options of a tool that are remembered until the tool is reset. */
export function useSettings<T extends object>(
  operation: Operation,
  defaults: T,
) {
  const [settings, setSettings] = useState(defaults);

  // The server-rendered markup shows the defaults, so only read them after
  // hydration.
  useEffect(() => {
    const stored = readSettings(operation, defaults);
    if (stored) setSettings(stored);
  }, [operation, defaults]);

  const updateSettings = (update: Partial<T>) => {
    const next = { ...settings, ...update };
    setSettings(next);
    localStorage.setItem(getKey(operation), JSON.stringify(next));
  };

  return [settings, updateSettings] as const;
}

export const clearSettings = (operation: Operation) =>
  localStorage.removeItem(getKey(operation));
