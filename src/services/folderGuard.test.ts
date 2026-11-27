import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decideFolderWrite,
  emptyFolderState,
  readAllWithLimits,
  recordRead,
  recordScan,
  recordWrite,
  withTimeout,
  type FolderRead,
} from './folderGuard';

const never = <T,>() => new Promise<T>(() => undefined);
const found = (at: string): FolderRead<string> => ({ kind: 'found', case: at, at });

describe('withTimeout', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('準時回來 → 照常拿到結果', async () => {
    await expect(withTimeout(Promise.resolve(7), 1000)).resolves.toEqual({ ok: true, value: 7 });
  });
  it('一直不回來 → 時間到回 ok:false', async () => {
    const p = withTimeout(never<number>(), 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(p).resolves.toEqual({ ok: false });
  });
  it('逾時之後原本的讀取才失敗 → 不會冒出未處理的錯誤', async () => {
    let fail!: (e: Error) => void;
    const slow = new Promise<number>((_, reject) => (fail = reject));
    const p = withTimeout(slow, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(p).resolves.toEqual({ ok: false });
    fail(new Error('late'));
    await vi.advanceTimersByTimeAsync(0); // 沒有 unhandled rejection 就會順利走完
  });
  it('時間內失敗 → 照樣拋出', async () => {
    await expect(withTimeout(Promise.reject(new Error('x')), 1000)).rejects.toThrow('x');
  });
});

describe('readAllWithLimits:讀資料夾不會卡住', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const opts = { perItemMs: 5000, maxConsecutiveTimeouts: 3 };

  it('中間一個檔永遠讀不到 → 跳過它,其他照常讀完', async () => {
    const read = (id: string) => (id === 'b' ? never<FolderRead<string>>() : Promise.resolve(found(id)));
    const p = readAllWithLimits(['a', 'b', 'c'], read, opts);
    await vi.advanceTimersByTimeAsync(5000);
    const { results, unread } = await p;
    expect([...results.keys()]).toEqual(['a', 'c']);
    expect(unread).toEqual(['b']);
  });
  it('連續 3 個讀不到 → 停止,剩下的都算沒讀到,最多等 15 秒', async () => {
    const read = vi.fn(() => never<FolderRead<string>>());
    const p = readAllWithLimits(['a', 'b', 'c', 'd', 'e'], read, opts);
    await vi.advanceTimersByTimeAsync(15000);
    const { results, unread } = await p;
    expect(results.size).toBe(0);
    expect(unread).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(read).toHaveBeenCalledTimes(3);
  });
  it('讀檔很快就失敗(error)→ 算沒讀到,但不算進連續逾時', async () => {
    const read = (id: string) =>
      Promise.resolve<FolderRead<string>>(id === 'e' ? found(id) : { kind: 'error' });
    const { results, unread } = await readAllWithLimits(['a', 'b', 'c', 'd', 'e'], read, opts);
    expect(unread).toEqual(['a', 'b', 'c', 'd']);
    expect([...results.keys()]).toEqual(['e']);
  });
  it('讀取函式直接拋錯 → 當成壞檔,不會中斷整個掃描', async () => {
    const read = (id: string) => (id === 'a' ? Promise.reject(new Error('boom')) : Promise.resolve(found(id)));
    const { results } = await readAllWithLimits(['a', 'b'], read, opts);
    expect(results.get('a')).toEqual({ kind: 'unreadable' });
    expect(results.get('b')?.kind).toBe('found');
  });
});

describe('decideFolderWrite:不覆蓋資料夾裡較新的版本', () => {
  const T1 = '2026-11-01T10:00:00.000Z';
  const T2 = '2026-11-02T10:00:00.000Z';
  const T3 = '2026-11-03T10:00:00.000Z';

  it('掃描沒讀到(逾時)的個案 → 寫之前要先讀', () => {
    const st = emptyFolderState();
    recordScan(st, ['a', 'b'], true, new Map([['a', found(T1)]]));
    expect(decideFolderWrite(st, 'b', T2)).toBe('read-first');
  });
  it('資料夾沒列完 → 沒看過的 id 都要先讀(可能存在)', () => {
    const st = emptyFolderState();
    recordScan(st, ['a'], false, new Map([['a', found(T1)]]));
    expect(decideFolderWrite(st, 'zzz', T2)).toBe('read-first');
  });
  it('還沒掃描過 → 先讀', () => {
    expect(decideFolderWrite(emptyFolderState(), 'a', T2)).toBe('read-first');
  });
  it('列完了也沒看到 → 資料夾裡沒有,可以寫', () => {
    const st = emptyFolderState();
    recordScan(st, ['a'], true, new Map([['a', found(T1)]]));
    expect(decideFolderWrite(st, 'new', T2)).toBe('write');
  });
  it('資料夾那份比開檔時新(別台改過)→ conflict', () => {
    const st = emptyFolderState();
    recordScan(st, ['a'], true, new Map([['a', found(T3)]]));
    expect(decideFolderWrite(st, 'a', T2)).toBe('conflict');
  });
  it('資料夾那份不比開檔時新 → 可以寫', () => {
    const st = emptyFolderState();
    recordScan(st, ['a'], true, new Map([['a', found(T1)]]));
    expect(decideFolderWrite(st, 'a', T2)).toBe('write');
  });
  it('這台這次寫進去的 → 之後再存不算衝突', () => {
    const st = emptyFolderState();
    recordScan(st, ['a'], true, new Map([['a', found(T1)]]));
    recordWrite(st, 'a', T3);
    expect(decideFolderWrite(st, 'a', T2)).toBe('write');
  });
  it('補讀:讀到較新 → conflict;不存在 → write;讀檔失敗 → 還是要先讀', () => {
    const st = emptyFolderState();
    recordScan(st, ['a', 'b', 'c'], true, new Map());
    recordRead(st, 'a', found(T3));
    recordRead(st, 'b', { kind: 'missing' });
    recordRead(st, 'c', { kind: 'error' });
    expect(decideFolderWrite(st, 'a', T2)).toBe('conflict');
    expect(decideFolderWrite(st, 'b', T2)).toBe('write');
    expect(decideFolderWrite(st, 'c', T2)).toBe('read-first');
  });
  it('壞檔(不是 JSON)跟以前一樣可以被覆寫', () => {
    const st = emptyFolderState();
    recordScan(st, ['a'], true, new Map([['a', { kind: 'unreadable' } as FolderRead<string>]]));
    expect(decideFolderWrite(st, 'a', T2)).toBe('write');
  });
});

describe('recordScan:掃描結果不蓋掉掃描期間知道的', () => {
  it('掃描途中這台寫過的個案,掃描結束後仍算「我們寫的」', () => {
    const st = emptyFolderState();
    recordWrite(st, 'a', '2026-11-05T00:00:00.000Z');
    recordScan(st, ['a'], true, new Map([['a', found('2026-11-04T00:00:00.000Z')]]));
    expect(decideFolderWrite(st, 'a', '2026-11-01T00:00:00.000Z')).toBe('write');
  });
});
