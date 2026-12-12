import { create } from 'zustand';

export type Theme = 'system' | 'light' | 'dark';
export type Language = 'en' | 'ar';

interface Prefs {
  theme: Theme;
  language: Language;
  lastProject: string | null;
  set: (patch: Partial<Pick<Prefs, 'theme' | 'language' | 'lastProject'>>) => void;
}

const KEY = 'warsha.prefs';

function stored(): Partial<Prefs> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>;
  } catch {
    // Damaged preferences fall back to the defaults.
    return {};
  }
}

function apply(theme: Theme, language: Language): void {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
  root.lang = language;
  root.dir = language === 'ar' ? 'rtl' : 'ltr';
}

const initial = stored();

export const usePrefs = create<Prefs>((set, get) => ({
  theme: initial.theme ?? 'system',
  language: initial.language ?? (navigator.language.startsWith('ar') ? 'ar' : 'en'),
  lastProject: initial.lastProject ?? null,
  set: (patch) => {
    set(patch);
    const { theme, language, lastProject } = get();
    localStorage.setItem(KEY, JSON.stringify({ theme, language, lastProject }));
    apply(theme, language);
  },
}));

apply(usePrefs.getState().theme, usePrefs.getState().language);

/** True when the page is drawn dark, whichever way that was chosen. */
export function isDark(theme: Theme): boolean {
  return theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme:dark)').matches);
}
