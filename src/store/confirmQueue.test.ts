import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/database', () => ({
  addDeletedCaseId: vi.fn(),
  db: { settings: { get: async () => undefined, put: async () => undefined }, cases: { toArray: async () => [] } },
}));

import { useGenogramStore } from './genogramStore';

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('showConfirm:同時要問好幾件事時排隊', () => {
  it('第二個等第一個答完才出現,兩個都拿得到答案', async () => {
    const { showConfirm } = useGenogramStore.getState();
    const first = showConfirm('A');
    const second = showConfirm('B');
    await flush();
    expect(useGenogramStore.getState().confirmState?.message).toBe('A');
    useGenogramStore.getState().confirmState!.onYes();
    await expect(first).resolves.toBe(true);
    await flush();
    expect(useGenogramStore.getState().confirmState?.message).toBe('B');
    useGenogramStore.getState().confirmState!.onNo();
    await expect(second).resolves.toBe(false);
    await flush();
    expect(useGenogramStore.getState().confirmState).toBeNull();
  });
});
