import type { Genogram } from '../types/genogram';

export type YearDisplay = 'ad' | 'roc';

/** 判斷地區用的環境資訊(拆出來方便測試) */
export type LocaleEnv = { languages: readonly string[]; timeZone: string };

export function localeEnv(): LocaleEnv {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  let timeZone = '';
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
  } catch {
    timeZone = '';
  }
  return { languages: nav?.languages?.length ? nav.languages : [nav?.language ?? ''], timeZone };
}

/** 台灣地區:瀏覽器語言是台灣繁中(zh-TW / zh-Hant),或電腦時區在台北 */
export function isTaiwan(env: LocaleEnv): boolean {
  if (env.timeZone === 'Asia/Taipei') return true;
  return env.languages.some((l) => /^zh-(tw|hant)/i.test(l));
}

/**
 * 使用者還沒在設定頁選過時的預設:
 * 台灣地區 → 民國;舊個案有人勾過民國年 → 民國;其他 → 西元。
 */
export function decideYearDisplay(cases: readonly Genogram[], env: LocaleEnv): YearDisplay {
  if (isTaiwan(env)) return 'roc';
  return cases.some((c) => c.persons?.some((p) => p.useLocalYear === true)) ? 'roc' : 'ad';
}
