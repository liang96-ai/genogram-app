import { describe, expect, it } from 'vitest';
import { contentBounds } from './contentBounds';
import { HOUSEHOLD_PADDING } from './householdShape';
import { personZone } from '../components/Canvas/forkGeometry';
import { UNIT_HALF_H, UNIT_HALF_W } from '../components/Canvas/unitBox';
import { createEmptyCase, useGenogramStore } from '../store/genogramStore';
import type { Genogram, NetworkUnit, Person } from '../types/genogram';

const P = (id: string, x: number, y: number, shape = 'square') =>
  ({ id, position: { x, y }, shape }) as unknown as Person;
const U = (id: string, x: number, y: number) =>
  ({ id, position: { x, y }, name: id, isActive: true }) as NetworkUnit;

describe('內容外框', () => {
  it('什麼都沒有 → null', () => {
    expect(contentBounds({ persons: [] })).toBeNull();
  });

  it('人物外框含姓名文字區(下緣 = personZone 底)', () => {
    const p = P('a', 100, 200);
    const b = contentBounds({ persons: [p] })!;
    expect(b.maxY).toBe(personZone(p).maxY);
    expect(b.minY).toBe(personZone(p).minY);
    expect(b.minX).toBeLessThan(personZone(p).minX);
    expect(b.maxX).toBeGreaterThan(personZone(p).maxX);
  });

  it('網絡單位用盒子尺寸', () => {
    const b = contentBounds({ persons: [], networkUnits: [U('u', 500, 500)] })!;
    expect(b.minX).toBe(500 - UNIT_HALF_W);
    expect(b.maxX).toBe(500 + UNIT_HALF_W);
    expect(b.minY).toBe(500 - UNIT_HALF_H);
  });

  it('生態圈頂點與同住圈(自訂形狀、自動形狀)都算進去', () => {
    const persons = [P('a', 0, 0), P('b', 120, 0)];
    const eco = contentBounds({
      persons,
      ecosystems: [{ id: 'e', points: [{ x: -500, y: -40 }, { x: 0, y: -400 }, { x: 10, y: 10 }] }],
    })!;
    expect(eco.minX).toBe(-500);
    expect(eco.minY).toBe(-400);

    const custom = contentBounds({
      persons,
      households: [
        {
          id: 'h',
          memberIds: ['a', 'b'],
          visual: { style: 'dashed-circle' },
          points: [{ x: 0, y: 0 }, { x: 900, y: 0 }, { x: 900, y: 700 }, { x: 0, y: 700 }],
        },
      ],
    })!;
    expect(custom.maxX).toBe(900);
    expect(custom.maxY).toBe(700);

    // 自動形狀 = 成員符號+文字區外框 + 內距(對齊 8px 格),上緣比人物符號頂再高
    const auto = contentBounds({
      persons,
      households: [{ id: 'h', memberIds: ['a', 'b'], visual: { style: 'dashed-circle' } }],
    })!;
    expect(auto.minY).toBeLessThanOrEqual(personZone(persons[0]).minY - HOUSEHOLD_PADDING);
    expect(auto.minY).toBeGreaterThan(personZone(persons[0]).minY - HOUSEHOLD_PADDING - 8);
  });
});

describe('適應視窗 / 開檔置中 用同一份外框', () => {
  const seed = (c: Genogram) =>
    useGenogramStore.setState({ currentCase: c, viewPan: { x: 0, y: 0 }, viewZoom: 1 });

  it('fitView 把同住圈與生態圈一起放進視窗,只縮小不放大', () => {
    const c = createEmptyCase('外框');
    c.persons = [P('a', 0, 0), P('b', 120, 0)];
    c.ecosystems = [{ id: 'e', points: [{ x: -1000, y: -200 }, { x: 1000, y: -200 }, { x: 1000, y: 200 }] }];
    seed(c);
    useGenogramStore.getState().fitView(1000, 800);
    const { viewZoom, viewPan } = useGenogramStore.getState();
    const b = contentBounds(c)!;
    expect(viewZoom).toBeCloseTo((1000 - 120) / (b.maxX - b.minX), 9);
    // 內容中心落在視窗中心
    expect(viewPan.x + ((b.minX + b.maxX) / 2) * viewZoom).toBeCloseTo(500, 9);
    expect(viewPan.y + ((b.minY + b.maxY) / 2) * viewZoom).toBeCloseTo(400, 9);

    // 內容很小 → 不放大超過 100%
    c.ecosystems = [];
    seed(c);
    useGenogramStore.getState().fitView(1000, 800);
    expect(useGenogramStore.getState().viewZoom).toBe(1);
  });

  it('centerViewOnContent 保留縮放、置中到同一個外框中心', () => {
    const c = createEmptyCase('置中');
    c.persons = [P('a', 0, 0)];
    c.households = [
      {
        id: 'h',
        memberIds: ['a'],
        visual: { style: 'dashed-circle' },
        points: [{ x: -40, y: -40 }, { x: 800, y: -40 }, { x: 800, y: 600 }, { x: -40, y: 600 }],
      },
    ];
    useGenogramStore.setState({ currentCase: c, viewPan: { x: 0, y: 0 }, viewZoom: 0.5 });
    useGenogramStore.getState().centerViewOnContent(1000, 800);
    const { viewZoom, viewPan } = useGenogramStore.getState();
    const b = contentBounds(c)!;
    expect(viewZoom).toBe(0.5);
    expect(viewPan.x + ((b.minX + b.maxX) / 2) * 0.5).toBeCloseTo(500, 9);
    expect(viewPan.y + ((b.minY + b.maxY) / 2) * 0.5).toBeCloseTo(400, 9);
  });
});
