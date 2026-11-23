import { describe, expect, it } from 'vitest';
import type { Line, Person } from '../types/genogram';
import { marriageOrderBadges, pickMarriageOrder } from './marriageOrder';

const person = (id: string, x: number): Person =>
  ({ id, name: id, position: { x, y: 0 } }) as unknown as Person;
const partner = (id: string, from: string, to: string, subType: Line['subType'] = 'marriage'): Line =>
  ({ id, fromPersonId: from, toPersonId: to, category: 'member', subType, visual: {} }) as unknown as Line;

describe('marriageOrderBadges:多段婚姻序號', () => {
  it('只有一段婚姻 → 不標', () => {
    const r = marriageOrderBadges([person('a', 0), person('b', 100)], [partner('m1', 'a', 'b')]);
    expect(r.size).toBe(0);
  });

  it('三段伴侶關係 → 依伴侶由左到右標 1、2、3(離婚、同居也算)', () => {
    const persons = [person('dad', 0), person('ex1', -200), person('ex2', 200), person('now', 400)];
    const lines = [
      partner('m-now', 'dad', 'now', 'marriage'),
      partner('m-ex1', 'ex1', 'dad', 'divorce'),
      partner('m-ex2', 'dad', 'ex2', 'cohabitation'),
    ];
    const r = marriageOrderBadges(persons, lines);
    expect(r.get('m-ex1')).toEqual({ personId: 'dad', n: 1 });
    expect(r.get('m-ex2')).toEqual({ personId: 'dad', n: 2 });
    expect(r.get('m-now')).toEqual({ personId: 'dad', n: 3 });
  });

  it('親子線、關係線不算伴侶關係', () => {
    const persons = [person('a', 0), person('b', 100), person('c', 200)];
    const lines = [partner('m1', 'a', 'b'), partner('bio', 'a', 'c', 'biological'), partner('rel', 'a', 'c', 'close')];
    expect(marriageOrderBadges(persons, lines).size).toBe(0);
  });

  it('兩人都有多段婚姻 → 標婚姻比較多的那位', () => {
    const persons = [person('a', 0), person('b', 100), person('x', -100), person('y', 200), person('z', 300)];
    const lines = [partner('ab', 'a', 'b'), partner('ax', 'a', 'x'), partner('by', 'b', 'y'), partner('bz', 'b', 'z')];
    const r = marriageOrderBadges(persons, lines);
    expect(r.get('ab')?.personId).toBe('b'); // b 有三段,a 只有兩段
    expect(r.get('ab')?.n).toBe(1);
  });
});

describe('marriageOrderBadges:手動序號(Line.order)', () => {
  const withOrder = (l: Line, order: number): Line => ({ ...l, order }) as Line;

  it('手動序號覆蓋自動結果', () => {
    const persons = [person('dad', 0), person('ex1', -200), person('now', 200)];
    const lines = [withOrder(partner('m1', 'ex1', 'dad', 'divorce'), 5), partner('m2', 'dad', 'now')];
    const r = marriageOrderBadges(persons, lines);
    expect(r.get('m1')).toEqual({ personId: 'dad', n: 5 });
    expect(r.get('m2')).toEqual({ personId: 'dad', n: 2 });
  });

  it('手動與自動混用、重號都顯示', () => {
    const persons = [person('dad', 0), person('a', -200), person('b', 200)];
    const lines = [withOrder(partner('m1', 'dad', 'a'), 2), withOrder(partner('m2', 'dad', 'b'), 2)];
    const r = marriageOrderBadges(persons, lines);
    expect(r.get('m1')?.n).toBe(2);
    expect(r.get('m2')?.n).toBe(2);
  });

  it('只有一段婚姻但設了序號 → 也顯示,掛 fromPersonId', () => {
    const r = marriageOrderBadges([person('a', 0), person('b', 100)], [withOrder(partner('m1', 'a', 'b'), 3)]);
    expect(r.get('m1')).toEqual({ personId: 'a', n: 3 });
  });

  it('不在自動結果的線,徽章掛婚姻較多的那位', () => {
    const persons = [person('a', 0), person('b', 100), person('c', 200)];
    // b 有兩段(b-a 自動標,b-c 手動);自動結果掛 b
    const lines = [partner('m1', 'a', 'b'), withOrder(partner('m2', 'c', 'b'), 4)];
    const r = marriageOrderBadges(persons, lines);
    expect(r.get('m2')?.personId).toBe('b');
  });
});

describe('pickMarriageOrder:選號撞到就往後推', () => {
  // 爸爸三段婚姻,伴侶由左到右 → 自動 1、2、3
  const persons = [person('dad', 0), person('a', -300), person('b', -100), person('c', 200)];
  const base = [partner('ma', 'dad', 'a', 'divorce'), partner('mb', 'dad', 'b', 'divorce'), partner('mc', 'dad', 'c')];
  const shown = (lines: Line[]) => {
    const r = marriageOrderBadges(persons, lines);
    return ['ma', 'mb', 'mc'].map((id) => r.get(id)?.n);
  };

  it('第 3 段改成 1 → 原本 1、2 依序變 2、3', () => {
    expect(shown(pickMarriageOrder(persons, base, 'mc', 1))).toEqual([2, 3, 1]);
  });
  it('第 3 段改成 2 → 只推撞到的那段,1 不動', () => {
    expect(shown(pickMarriageOrder(persons, base, 'mc', 2))).toEqual([1, 3, 2]);
  });
  it('第 1 段改成 3 → 撞到第 3 段,推成 4', () => {
    expect(shown(pickMarriageOrder(persons, base, 'ma', 3))).toEqual([3, 2, 4]);
  });
  it('選完號碼後全部固定,移動伴侶位置也不會再跳號', () => {
    const picked = pickMarriageOrder(persons, base, 'mc', 1);
    const moved = persons.map((p) => (p.id === 'c' ? { ...p, position: { x: -500, y: 0 } } : p));
    const r = marriageOrderBadges(moved, picked);
    expect(['ma', 'mb', 'mc'].map((id) => r.get(id)?.n)).toEqual([2, 3, 1]);
  });
  it('選「自動」→ 這個人所有婚姻回到由左到右', () => {
    const picked = pickMarriageOrder(persons, base, 'mc', 1);
    const back = pickMarriageOrder(persons, picked, 'mb', undefined);
    expect(back.every((l) => l.order == null)).toBe(true);
    expect(shown(back)).toEqual([1, 2, 3]);
  });
  it('舊檔本來就重號 → 選號時一併拆開', () => {
    const dup = base.map((l) => (l.id === 'mc' ? l : ({ ...l, order: 1 }) as Line));
    const r = shown(pickMarriageOrder(persons, dup, 'mc', 1));
    expect(new Set(r).size).toBe(3);
    expect(r[2]).toBe(1);
  });
  it('互動關係線只改自己,不連動', () => {
    const rel = partner('r1', 'dad', 'a', 'close');
    const out = pickMarriageOrder(persons, [...base, rel], 'r1', 2);
    expect(out.find((l) => l.id === 'r1')?.order).toBe(2);
    expect(out.filter((l) => l.id !== 'r1').every((l) => l.order == null)).toBe(true);
  });
});
