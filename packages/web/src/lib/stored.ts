import { useSyncExternalStore } from "react";

/**
 * A choice remembered per browser in localStorage (theme, sidebar, last board),
 * readable from React. Every hook reading the same key updates when it changes.
 */
export interface Stored<T extends string> {
  get: () => T | null;
  set: (value: T) => void;
  subscribe: (listener: () => void) => () => void;
}

/** `allowed` limits the values read back; without it any stored string is kept. */
export function stored<T extends string>(key: string, allowed?: readonly T[]): Stored<T> {
  const listeners = new Set<() => void>();
  return {
    get: () => {
      const value = globalThis.localStorage?.getItem(key);
      if (value == null || (allowed && !allowed.includes(value as T))) return null;
      return value as T;
    },
    set: (value) => {
      globalThis.localStorage?.setItem(key, value);
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function useStored<T extends string>(choice: Stored<T>): T | null {
  return useSyncExternalStore(choice.subscribe, choice.get, () => null);
}
