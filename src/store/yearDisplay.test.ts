import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Genogram } from '../types/genogram';
import { decideYearDisplay, isTaiwan, type LocaleEnv } from '../services/yearDisplay';

// 假資料庫:只實作 loadYearDisplay 用到的 settings / cases
const mem = vi.hoisted(() => ({
  settings: new Map<string, unknown>(),
  cases: [] as unknown[],
  env: { languages: ['en-US'], timeZone: 'America/New_York' } as { languages: string[]; timeZone: string },
}));
vi.mock('../services/yearDisplay', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/yearDisplay')>()),
  localeEnv: () => mem.env,
}));
vi.mock('../services/database', () => ({
  addDeletedCaseId: vi.fn(),
  db: {
    settings: {
      get: async (k: string) => (mem.settings.has(k) ? { key: k, value: mem.settings.get(k) } : undefined),
      put: async (r: { key: string; value: unknown }) => void mem.settings.set(r.key, r.value),
    },
    cases: { toArray: vi.fn(async () => mem.cases) },
  },
}));

import { createEmptyCase, useGenogramStore } from './genogramStore';
import { db } from '../services/database';

const caseWith = (flags: Array<boolean | undefined>): Genogram => {
  const c = createEmptyCase('x');
  c.persons = flags.map((f, i) => ({ id: `p${i}`, useLocalYear: f }) as Genogram['persons'][number]);
  return c;
};

const US: LocaleEnv = { languages: ['en-US'], timeZone: 'America/New_York' };
const TW: LocaleEnv = { languages: ['zh-TW', 'en'], timeZone: 'Asia/Taipei' };

beforeEach(() => {
  mem.settings.clear();
  mem.cases = [];
  mem.env = { languages: ['en-US'], timeZone: 'America/New_York' };
  useGenogramStore.setState({ yearDisplay: 'ad' });
});

describe('decideYearDisplay', () => {
  it('台灣地區 → 民國', () => {
    expect(decideYearDisplay([], TW)).toBe('roc');
  });
  it('非台灣且沒有人勾民國年 → 西元', () => {
    expect(decideYearDisplay([caseWith([undefined, false])], US)).toBe('ad');
    expect(decideYearDisplay([], US)).toBe('ad');
  });
  it('非台灣但舊個案有人勾過 → 民國', () => {
    expect(decideYearDisplay([caseWith([false]), caseWith([undefined, true])], US)).toBe('roc');
  });
});

describe('isTaiwan', () => {
  it('語言 zh-TW / zh-Hant 或時區台北都算', () => {
    expect(isTaiwan({ languages: ['zh-TW'], timeZone: 'UTC' })).toBe(true);
    expect(isTaiwan({ languages: ['zh-Hant-TW'], timeZone: 'UTC' })).toBe(true);
    expect(isTaiwan({ languages: ['en-US'], timeZone: 'Asia/Taipei' })).toBe(true);
  });
  it('簡中、香港時區、英文都不算', () => {
    expect(isTaiwan({ languages: ['zh-CN'], timeZone: 'Asia/Shanghai' })).toBe(false);
    expect(isTaiwan({ languages: ['en-GB'], timeZone: 'Europe/London' })).toBe(false);
  });
});

describe('loadYearDisplay', () => {
  it('沒選過、台灣地區 → 民國,而且不寫回(下次照樣依地區決定)', async () => {
    mem.env = { ...TW, languages: [...TW.languages] };
    await useGenogramStore.getState().loadYearDisplay();
    expect(useGenogramStore.getState().yearDisplay).toBe('roc');
    expect(mem.settings.has('yearDisplayChoice')).toBe(false);
  });
  it('沒選過、台灣地區 → 不必把所有個案讀一遍', async () => {
    mem.env = { ...TW, languages: [...TW.languages] };
    vi.mocked(db.cases.toArray).mockClear();
    await useGenogramStore.getState().loadYearDisplay();
    expect(db.cases.toArray).not.toHaveBeenCalled();
  });
  it('沒選過、非台灣、舊個案有人勾 → 民國', async () => {
    mem.cases = [caseWith([true])];
    await useGenogramStore.getState().loadYearDisplay();
    expect(useGenogramStore.getState().yearDisplay).toBe('roc');
  });
  it('沒選過、非台灣、沒人勾 → 西元', async () => {
    mem.cases = [caseWith([undefined])];
    await useGenogramStore.getState().loadYearDisplay();
    expect(useGenogramStore.getState().yearDisplay).toBe('ad');
  });
  it('親手選過就照選的(台灣也能選西元)', async () => {
    mem.env = { ...TW, languages: [...TW.languages] };
    mem.settings.set('yearDisplayChoice', 'ad');
    await useGenogramStore.getState().loadYearDisplay();
    expect(useGenogramStore.getState().yearDisplay).toBe('ad');
  });
  it('setYearDisplay 寫進設定', () => {
    useGenogramStore.getState().setYearDisplay('roc');
    expect(useGenogramStore.getState().yearDisplay).toBe('roc');
    expect(mem.settings.get('yearDisplayChoice')).toBe('roc');
  });
});
