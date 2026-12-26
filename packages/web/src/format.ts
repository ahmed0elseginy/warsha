import type { Usage } from '@warsha/contracts';
import i18n from 'i18next';

/** Western digits in both languages: this is a technical product, and code uses them. */
const locale = (): string => (i18n.language === 'ar' ? 'ar-u-nu-latn' : 'en');

export function timeOf(iso: string): string {
  return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}

export function dateOf(iso: string): string {
  return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short' }).format(new Date(iso));
}

export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  const format = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto', style: 'short' });
  const abs = Math.abs(seconds);
  if (abs < 60) return format.format(Math.min(seconds, 0), 'second');
  if (abs < 3600) return format.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return format.format(Math.round(seconds / 3600), 'hour');
  return format.format(Math.round(seconds / 86400), 'day');
}

export function tokens(n: number): string {
  return new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

/** Money when the engine reports it, tokens when it does not. */
export function usageText(usage: Usage): string {
  if (usage.costUsd !== null && usage.costUsd > 0) {
    return new Intl.NumberFormat(locale(), { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(usage.costUsd);
  }
  const total = usage.inputTokens + usage.outputTokens;
  return total > 0 ? tokens(total) : '';
}

/** The one thing a tool call was about: the command, the file, the question. */
export function toolSummary(_tool: string, input: string): string {
  try {
    const parsed = JSON.parse(input) as Record<string, unknown>;
    const main = parsed.command ?? parsed.file_path ?? parsed.filePath ?? parsed.file ?? parsed.path ?? parsed.question ?? parsed.pattern ?? parsed.url ?? parsed.title ?? parsed.outcome;
    if (typeof main === 'string') return main;
  } catch {
    // Not JSON: the input is shown as the engine gave it.
  }
  return input.length > 200 ? `${input.slice(0, 200)}…` : input;
}
