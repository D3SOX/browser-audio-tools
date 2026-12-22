import { useEffect, useState } from 'react';
import type { Operation } from '../operations';

const getKey = (operation: Operation) => `settings:${operation}`;

// Browsers can block the storage. The tools then work without saved settings.
function tryStorage<T>(access: () => T): T | null {
  try {
    return access();
  } catch (error) {
    console.warn('Saved settings are unavailable:', error);
    return null;
  }
}

/** The settings that were changed since the last reset */
const readChanges = (operation: Operation): Record<string, unknown> =>
  tryStorage(() => ({
    // The spread turns anything that isn't an object into an empty one.
    ...JSON.parse(localStorage.getItem(getKey(operation)) ?? '{}'),
  })) ?? {};

/** Options of a tool that are remembered until the tool is reset. */
export function useSettings<T extends object>(
  operation: Operation,
  defaults: T,
) {
  const [settings, setSettings] = useState(defaults);

  // The server-rendered markup shows the defaults, so only read them after
  // hydration.
  useEffect(() => {
    const changes = readChanges(operation);
    // Skips settings that no longer exist.
    const known = Object.keys(defaults).filter((key) => key in changes);
    if (known.length === 0) return;
    setSettings({
      ...defaults,
      ...Object.fromEntries(known.map((key) => [key, changes[key]])),
    });
  }, [operation, defaults]);

  const updateSettings = (update: Partial<T>) => {
    setSettings((prev) => ({ ...prev, ...update }));
    // Only adds the update, so an old tab doesn't bring back other settings
    // that were reset in a new one.
    const changes = { ...readChanges(operation), ...update };
    tryStorage(() =>
      localStorage.setItem(getKey(operation), JSON.stringify(changes)),
    );
  };

  return [settings, updateSettings] as const;
}

export const clearSettings = (operation: Operation) =>
  tryStorage(() => localStorage.removeItem(getKey(operation)));
