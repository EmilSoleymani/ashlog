import { useSyncExternalStore } from "react";
import { stored } from "./stored.ts";

export type Theme = "light" | "dark";

/** The person's pick from the toggle; none means follow the OS. */
const picked = stored<Theme>("ashlog-theme", ["light", "dark"]);
const osDark = () => globalThis.matchMedia?.("(prefers-color-scheme: dark)");

export function currentTheme(): Theme {
  return picked.get() ?? (osDark()?.matches ? "dark" : "light");
}

function apply() {
  const theme = currentTheme();
  document.documentElement.classList.toggle("dark", theme === "dark");
  document.documentElement.style.colorScheme = theme;
}

function subscribe(listener: () => void) {
  const media = osDark();
  media?.addEventListener("change", listener);
  const unsubscribe = picked.subscribe(listener);
  return () => {
    media?.removeEventListener("change", listener);
    unsubscribe();
  };
}

/** Applies the theme now and whenever the OS setting or the pick changes. */
export function startTheme() {
  apply();
  subscribe(apply);
}

export function toggleTheme() {
  picked.set(currentTheme() === "dark" ? "light" : "dark");
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme, () => "light");
}
