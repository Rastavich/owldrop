// Light/dark theme. The choice is per browser, not in the app config: a phone
// on the LAN and the desktop window can differ. index.html applies the same
// rule before first paint; keep the storage key and logic there in step.
import { createStore, useStore } from './store';

export type ThemeChoice = 'system' | 'light' | 'dark';

const KEY = 'owldrop-theme';
const prefersLight = window.matchMedia('(prefers-color-scheme: light)');

function readChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch {
    // Storage blocked: follow the system.
  }
  return 'system';
}

function resolve(choice: ThemeChoice): 'light' | 'dark' {
  if (choice !== 'system') return choice;
  return prefersLight.matches ? 'light' : 'dark';
}

function stateFor(choice: ThemeChoice) {
  return { choice, theme: resolve(choice) };
}

const themeStore = createStore(stateFor(readChoice()));

function apply(choice: ThemeChoice) {
  const next = stateFor(choice);
  document.documentElement.dataset.theme = next.theme;
  themeStore.set(next);
}

export function setTheme(choice: ThemeChoice) {
  try {
    if (choice === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // Storage blocked: the choice lasts until the page closes.
  }
  apply(choice);
}

prefersLight.addEventListener('change', () => apply(themeStore.get().choice));
// Another tab changed it (key is null when storage was cleared).
window.addEventListener('storage', (e) => {
  if (e.key === KEY || e.key === null) apply(readChoice());
});

export const useThemeChoice = () => useStore(themeStore, (s) => s.choice);
export const useTheme = () => useStore(themeStore, (s) => s.theme);
