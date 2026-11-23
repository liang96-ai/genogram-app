import { describe, expect, it } from 'vitest';
import { formatAgeLabel, parseAgeInput } from './ageInput';

describe('parseAgeInput', () => {
  it.each([
    ['45', { age: 45 }],
    ['45歲', { age: 45 }],
    ['45 y', { age: 45 }],
    ['45yrs', { age: 45 }],
    ['０', { age: 0 }],
    ['120', { age: 120 }],
    ['４５', { age: 45 }],
    ['  45  ', { age: 45 }],
  ])('一般數字 %s', (raw, want) => expect(parseAgeInput(raw)).toEqual(want));

  it.each(['40幾', '40多', '40多歲', '40幾歲', '40+', '40＋', '４０＋', '40 幾', '40餘'])(
    'plus %s',
    (raw) => expect(parseAgeInput(raw)).toEqual({ age: 40, approx: 'plus' }),
  );

  it.each(['約45', '大約45', '~45', '～45', '45左右', '約45歲', '45歲左右', '45上下', '大概45'])(
    '約略也顯示成 + :%s',
    (raw) => expect(parseAgeInput(raw)).toEqual({ age: 45, approx: 'plus' }),
  );

  it.each(['?', '？', '不詳', '未知', '不明'])('unknown %s', (raw) =>
    expect(parseAgeInput(raw)).toEqual({ approx: 'unknown' }),
  );

  it('空字串或全空白 = 清除', () => {
    expect(parseAgeInput('')).toEqual({});
    expect(parseAgeInput('   ')).toEqual({});
  });

  it('中文數字', () => {
    expect(parseAgeInput('四十幾')).toEqual({ age: 40, approx: 'plus' });
    expect(parseAgeInput('四十五')).toEqual({ age: 45 });
    expect(parseAgeInput('十')).toEqual({ age: 10 });
    expect(parseAgeInput('十五歲')).toEqual({ age: 15 });
    expect(parseAgeInput('二十')).toEqual({ age: 20 });
    expect(parseAgeInput('約六十')).toEqual({ age: 60, approx: 'plus' });
    expect(parseAgeInput('一百零五')).toEqual({ age: 105 });
    expect(parseAgeInput('一百三十')).toBeNull(); // 130 超過上限
  });

  it.each(['abc', '200', '121', '-5', '4.5', '40幾幾', '幾', '約', '45歲半', '4５a', '十十'])(
    '拒絕 %s',
    (raw) => expect(parseAgeInput(raw)).toBeNull(),
  );
});

describe('formatAgeLabel', () => {
  it('各種標記', () => {
    expect(formatAgeLabel(40, 'plus')).toBe('40+');
    expect(formatAgeLabel(undefined, 'unknown')).toBe('?');
    expect(formatAgeLabel(45)).toBe('45');
    expect(formatAgeLabel(0)).toBe('0');
    expect(formatAgeLabel(undefined)).toBe('');
    expect(formatAgeLabel(null)).toBe('');
  });
});
