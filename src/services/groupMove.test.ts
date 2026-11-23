import { describe, expect, it } from 'vitest';
import { appliedOffset, circlesToCarry, shiftPoints } from './groupMove';
import type { Ecosystem, Household, NetworkUnit, Person } from '../types/genogram';

const P = (id: string, x: number, y: number) =>
  ({ id, position: { x, y }, shape: 'square' }) as unknown as Person;
const U = (id: string, x: number, y: number) =>
  ({ id, position: { x, y }, name: id, isActive: true }) as NetworkUnit;
const box = (x1: number, y1: number, x2: number, y2: number) => [
  { x: x1, y: y1 },
  { x: x2, y: y1 },
  { x: x2, y: y2 },
  { x: x1, y: y2 },
];
const HH = (id: string, memberIds: string[], points?: { x: number; y: number }[]): Household => ({
  id,
  memberIds,
  points,
  visual: { style: 'dashed-circle' },
});
const ECO = (id: string, points: { x: number; y: number }[]): Ecosystem => ({ id, points });

const persons = [P('a', 100, 100), P('b', 200, 100), P('c', 600, 600)];
const units = [U('u1', 150, 300), U('u2', 900, 900)];

describe('群組移動要帶走哪些圈', () => {
  it('同住圈:有自訂形狀且成員全在移動集合 → 帶走;少一個成員 → 不帶', () => {
    const c = {
      persons,
      networkUnits: units,
      households: [
        HH('h1', ['a', 'b'], box(60, 60, 240, 140)),
        HH('h2', ['a', 'c'], box(60, 60, 640, 640)),
      ],
      ecosystems: [],
    };
    const r = circlesToCarry(c, ['a', 'b'], []);
    expect(r.households.map((h) => h.id)).toEqual(['h1']);
    expect(r.households[0].points).toEqual(box(60, 60, 240, 140));
  });

  it('同住圈:沒有自訂形狀(自動包住成員)→ 不需要帶,會自己跟著', () => {
    const c = { persons, networkUnits: units, households: [HH('h1', ['a', 'b'])], ecosystems: [] };
    expect(circlesToCarry(c, ['a', 'b'], []).households).toEqual([]);
  });

  it('生態圈:圈內的人與單位全在移動集合 → 帶走', () => {
    const c = {
      persons,
      networkUnits: units,
      households: [],
      ecosystems: [ECO('e1', box(50, 50, 250, 350))], // 圈住 a、b、u1
    };
    expect(circlesToCarry(c, ['a', 'b'], ['u1']).ecosystems.map((e) => e.id)).toEqual(['e1']);
  });

  it('生態圈:圈內有沒被移動的單位或人 → 不帶', () => {
    const c = {
      persons,
      networkUnits: units,
      households: [],
      ecosystems: [ECO('e1', box(50, 50, 250, 350))],
    };
    expect(circlesToCarry(c, ['a', 'b'], []).ecosystems).toEqual([]);
    expect(circlesToCarry(c, ['a', 'c'], ['u1']).ecosystems).toEqual([]);
  });

  it('生態圈:圈內什麼都沒有 → 不帶(空圈不會被別人拖走)', () => {
    const c = {
      persons,
      networkUnits: units,
      households: [],
      ecosystems: [ECO('empty', box(1000, 1000, 1200, 1200))],
    };
    expect(circlesToCarry(c, ['a', 'b', 'c'], ['u1', 'u2']).ecosystems).toEqual([]);
  });

  it('只移一個東西(單獨拖一個人)→ 不帶任何圈,人可以被拖出圈外', () => {
    const c = {
      persons,
      networkUnits: units,
      households: [HH('h1', ['c'], box(560, 560, 640, 640))],
      ecosystems: [ECO('e1', box(560, 560, 640, 640))],
    };
    expect(circlesToCarry(c, ['c'], [])).toEqual({ households: [], ecosystems: [] });
  });

  it('shiftPoints 位移每個頂點,不改原陣列', () => {
    const orig = box(0, 0, 10, 10);
    expect(shiftPoints(orig, 60, -120)).toEqual(box(60, -120, 70, -110));
    expect(orig).toEqual(box(0, 0, 10, 10));
  });
});

describe('放手 snap 後的實際位移量', () => {
  it('以第一個人「現在 − 原始」為準;沒有人就看單位;都找不到 = 0', () => {
    const c = { persons: [P('a', 180, 120)], networkUnits: [U('u1', 240, 360)] };
    expect(appliedOffset(c, [{ id: 'a', x: 120, y: 120 }], [])).toEqual([60, 0]);
    expect(appliedOffset(c, [], [{ id: 'u1', x: 300, y: 300 }])).toEqual([-60, 60]);
    expect(appliedOffset(c, [{ id: 'zz', x: 0, y: 0 }], [])).toEqual([0, 0]);
    expect(appliedOffset(null, [{ id: 'a', x: 0, y: 0 }], [])).toEqual([0, 0]);
  });
});
