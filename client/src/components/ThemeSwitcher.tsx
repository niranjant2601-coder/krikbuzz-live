import { Monitor, Moon, Sun } from 'lucide-react';
import type { ThemePreference } from '../hooks/useTheme.js';

interface ThemeSwitcherProps {
  theme: ThemePreference;
  onChange: (next: ThemePreference) => void;
}

const ORDER: readonly ThemePreference[] = ['light', 'dark', 'system'];
const LABELS: Record<ThemePreference, string> = {
  light: 'Light theme',
  dark: 'Dark theme',
  system: 'System theme'
};

export function ThemeSwitcher({ theme, onChange }: ThemeSwitcherProps) {
  const nextTheme = ORDER[(ORDER.indexOf(theme) + 1) % ORDER.length];
  const Icon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;

  return (
    <button
      type="button"
      onClick={() => onChange(nextTheme)}
      aria-label={`Theme: ${LABELS[theme]}. Switch to ${LABELS[nextTheme]}.`}
      title={`${LABELS[theme]} (click for ${LABELS[nextTheme]})`}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-700 bg-navy-850 px-2.5 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300"
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="hidden md:inline capitalize">{theme}</span>
    </button>
  );
}
