// Browsers can block the storage. The app then works without saved settings.
export function tryStorage<T>(access: () => T): T | null {
  try {
    return access();
  } catch (error) {
    console.warn('Saved settings are unavailable:', error);
    return null;
  }
}
