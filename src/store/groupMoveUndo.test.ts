// 群組移動帶圈:圈跟著位移,整次移動(含圈)= 一格復原
import { beforeEach, describe, expect, it } from 'vitest';
import { createEmptyCase, useGenogramStore } from './genogramStore';
import { circlesToCarry } from '../services/groupMove';
import type { Person } from '../types/genogram';

const S = () => useGenogramStore.getState();
const P = (id: string, x: number, y: number) =>
  ({ id, position: { x, y }, shape: 'square' }) as unknown as Person;
const box = (x1: number, y1: number, x2: number, y2: number) => [
  { x: x1, y: y1 },
  { x: x2, y: y1 },
  { x: x2, y: y2 },
  { x: x1, y: y2 },
];

beforeEach(() => {
  const c = createEmptyCase('帶圈');
  c.persons = [P('a', 120, 120), P('b', 240, 120)];
  c.households = [{ id: 'h', memberIds: ['a', 'b'], visual: { style: 'dashed-circle' }, points: box(80, 80, 280, 160) }];
  c.ecosystems = [{ id: 'e', points: box(60, 60, 300, 200) }];
  useGenogramStore.setState({ currentCase: c, history: { past: [], future: [] } });
});

describe('placeCarriedCircles', () => {
  it('頂點 = 原始頂點 + 位移(多次呼叫不累加);(0,0) 回原位', () => {
    const carried = circlesToCarry(S().currentCase!, ['a', 'b'], []);
    expect(carried.households.map((h) => h.id)).toEqual(['h']);
    expect(carried.ecosystems.map((e) => e.id)).toEqual(['e']);
    S().placeCarriedCircles(carried, 30, 10);
    S().placeCarriedCircles(carried, 60, 0);
    expect(S().currentCase!.households![0].points).toEqual(box(140, 80, 340, 160));
    expect(S().currentCase!.ecosystems![0].points).toEqual(box(120, 60, 360, 200));
    S().placeCarriedCircles(carried, 0, 0);
    expect(S().currentCase!.households![0].points).toEqual(box(80, 80, 280, 160));
    expect(S().history.past.length).toBe(0); // 拖曳中不推歷史
  });

  it('人+圈一起移,收尾 commitMoveHistory 只記一格,復原一次全部回去', () => {
    const before = S().currentCase!;
    const carried = circlesToCarry(before, ['a', 'b'], []);
    S().movePerson('a', 180, 120);
    S().movePerson('b', 300, 120);
    S().placeCarriedCircles(carried, 60, 0);
    S().commitMoveHistory(before);
    expect(S().history.past.length).toBe(1);
    S().undo();
    const c = S().currentCase!;
    expect(c.persons.map((p) => p.position)).toEqual([{ x: 120, y: 120 }, { x: 240, y: 120 }]);
    expect(c.households![0].points).toEqual(box(80, 80, 280, 160));
    expect(c.ecosystems![0].points).toEqual(box(60, 60, 300, 200));
  });
});
