// 備份資料夾的讀取上限與「不覆蓋較新版本」規則(1.7.1)。
//
// 起因:資料夾放在 OneDrive / Google 雲端硬碟 / iCloud 時,檔案可能只在雲端,
// 讀一個檔要等它下載;以前啟動時把資料夾每個檔讀完才離開「載入中」,沒有時間上限,
// 有些電腦就一直卡在載入中。
//
// 加了時間上限之後,會有「這次沒讀到」的檔。規則:
//   沒讀到內容的檔,寫回之前一定先讀一次;
//   資料夾裡那份比這次編輯的起點新(別台電腦改過),就不覆蓋,交給呼叫端問使用者。
// 純函式與純狀態,不碰 File System Access API,方便單元測試。

/** 啟動時檢查資料夾權限的上限 */
export const PERMISSION_TIMEOUT_MS = 3000;
/** 列出資料夾內容的上限;逾時就用已列到的部分 */
export const LIST_TIMEOUT_MS = 10000;
/** 讀一個 case.json 的上限 */
export const READ_TIMEOUT_MS = 5000;
/** 連續這麼多個檔讀不到,就停止掃描(雲端硬碟大概整個沒下載),剩下的當成沒讀到 */
export const MAX_CONSECUTIVE_TIMEOUTS = 3;

export type Timed<T> = { ok: true; value: T } | { ok: false };

/** 等 p 最多 ms 毫秒。逾時回 { ok: false },不取消 p;p 之後才失敗也不會冒出未處理的錯誤 */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<Timed<T>> {
  const wrapped = p.then((value) => ({ ok: true as const, value }));
  wrapped.catch(() => undefined); // 逾時後才 reject 的話,不要變成未處理的錯誤
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Timed<T>>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false }), ms);
  });
  return Promise.race([wrapped, timeout]).finally(() => clearTimeout(timer));
}

/**
 * 讀一個資料夾個案的結果:
 *   found      讀到了(at = 資料夾那份的修改時間)
 *   missing    資料夾裡沒有這個個案
 *   unreadable 檔案在但內容壞掉(不是 JSON、版本太新…),跟以前一樣可以被覆寫
 *   error      讀檔本身失敗(權限、雲端下載失敗…)→ 不知道裡面是什麼,當成沒讀到
 */
export type FolderRead<G> =
  | { kind: 'found'; case: G; at?: string }
  | { kind: 'missing' }
  | { kind: 'unreadable' }
  | { kind: 'error' };

/**
 * 依序讀每個 id,每個最多等 perItemMs;連續 maxConsecutiveTimeouts 個逾時就停。
 * 一個一個讀(不並行),免得一次叫雲端硬碟下載一大堆檔案。
 */
export async function readAllWithLimits<G>(
  ids: readonly string[],
  read: (id: string) => Promise<FolderRead<G>>,
  opts: { perItemMs: number; maxConsecutiveTimeouts: number },
): Promise<{ results: Map<string, FolderRead<G>>; unread: string[] }> {
  const results = new Map<string, FolderRead<G>>();
  const unread: string[] = [];
  let streak = 0;
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (streak >= opts.maxConsecutiveTimeouts) {
      unread.push(...ids.slice(i));
      break;
    }
    let r: Timed<FolderRead<G>>;
    try {
      r = await withTimeout(read(id), opts.perItemMs);
    } catch {
      r = { ok: true, value: { kind: 'unreadable' } };
    }
    if (r.ok && r.value.kind === 'error') {
      unread.push(id); // 很快就失敗的不算進「連續逾時」
    } else if (r.ok) {
      results.set(id, r.value);
      streak = 0;
    } else {
      unread.push(id);
      streak += 1;
    }
  }
  return { results, unread };
}

// ==================== 資料夾裡各個案「我們知道的版本」 ====================

type Known = { at?: string; ours: boolean };

export type FolderState = {
  /** 這次有沒有把資料夾完整列完(沒列完 → 沒看過的 id 都可能存在) */
  listComplete: boolean;
  /** 列資料夾時看到的個案 id */
  listed: Set<string>;
  /** 讀過內容的個案:資料夾那份的修改時間、是不是這台這次寫進去的 */
  known: Map<string, Known>;
};

export function emptyFolderState(): FolderState {
  return { listComplete: false, listed: new Set(), known: new Map() };
}

/**
 * 掃描完成後記下結果。掃描期間已經知道的個案(這台剛寫進去的、存檔前補讀的)比掃描結果新,不覆蓋。
 */
export function recordScan(
  state: FolderState,
  listedIds: readonly string[],
  listComplete: boolean,
  results: Map<string, FolderRead<unknown>>,
): void {
  state.listComplete = listComplete;
  for (const id of listedIds) state.listed.add(id);
  for (const [id, r] of results) if (!state.known.has(id)) recordRead(state, id, r);
}

/** 讀到一個檔(掃描或寫入前補讀)之後記下來 */
export function recordRead(state: FolderState, id: string, r: FolderRead<unknown>): void {
  if (r.kind === 'found') state.known.set(id, { at: r.at, ours: false });
  else if (r.kind === 'unreadable') state.known.set(id, { ours: false });
  else if (r.kind === 'missing') state.known.set(id, { ours: true }); // 不存在 → 寫進去的會是我們的
  // error:還是不知道裡面是什麼,不記
}

/** 寫入成功後:資料夾那份就是這台寫的 */
export function recordWrite(state: FolderState, id: string, at: string | undefined): void {
  state.known.set(id, { at, ours: true });
}

/** a 的時間比 b 晚(任一邊缺或看不懂都算否) */
export function isNewer(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  const x = Date.parse(a);
  const y = Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) && x > y;
}

/**
 * 要把一個個案寫進資料夾之前的判斷。
 * baseAt = 這次編輯的起點(開檔當下的修改時間);資料夾那份比它新,就是別台電腦改過。
 *   'write'      可以寫
 *   'read-first' 還不知道資料夾那份是什麼(逾時沒讀到,或資料夾沒列完)→ 先讀一次再判斷
 *   'conflict'   資料夾那份比較新 → 不寫,交給使用者決定
 */
export function decideFolderWrite(
  state: FolderState,
  id: string,
  baseAt: string | undefined,
): 'write' | 'read-first' | 'conflict' {
  const k = state.known.get(id);
  if (!k) {
    if (!state.listComplete || state.listed.has(id)) return 'read-first';
    return 'write'; // 列完了也沒看到 → 資料夾裡沒有這個個案
  }
  if (!k.ours && isNewer(k.at, baseAt)) return 'conflict';
  return 'write';
}
