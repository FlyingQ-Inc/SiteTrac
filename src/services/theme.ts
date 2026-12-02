export type ThemeMode = 'dark' | 'light';

const THEME_STORAGE_KEY = 'sitetrac_theme_v1';
const listeners = new Set<(mode: ThemeMode) => void>();

export function getTheme(): ThemeMode {
  try {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_STORAGE_KEY) : null;
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage failures
  }
  return 'dark';
}

export function applyThemeToDom(mode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (mode === 'light') {
    root.classList.remove('dark');
    root.classList.add('theme-light');
  } else {
    root.classList.remove('theme-light');
    root.classList.add('dark');
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', mode === 'light' ? '#f4f2ec' : '#141518');
  }
}

export function setTheme(mode: ThemeMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage failures
  }
  applyThemeToDom(mode);
  for (const listener of listeners) {
    try {
      listener(mode);
    } catch {
      // Ignore listener errors
    }
  }
}

export function toggleTheme(): ThemeMode {
  const next: ThemeMode = getTheme() === 'dark' ? 'light' : 'dark';
  setTheme(next);
  return next;
}

export function subscribeTheme(listener: (mode: ThemeMode) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
