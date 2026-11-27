// File System Access API 包裝
//
// 三層儲存策略:
//   1. IndexedDB    — 主要編輯儲存,讀寫快(必有)
//   2. 使用者資料夾  — 持久備份,瀏覽器資料清掉也救得回(桌面 Chrome/Edge,write-through)
//   3. 附件         — case_<id>/attachments/ 下,實體檔案
//
// 不支援 FSA 的瀏覽器(iOS Safari) → 自動降級只用 IndexedDB(等同舊行為)

import { db } from './database';
import type { Genogram } from '../types/genogram';
import { isSupportedSchemaVersion } from './schemaVersion';
import {
  LIST_TIMEOUT_MS,
  MAX_CONSECUTIVE_TIMEOUTS,
  READ_TIMEOUT_MS,
  decideFolderWrite,
  emptyFolderState,
  readAllWithLimits,
  recordRead,
  recordScan,
  recordWrite,
  withTimeout,
  type FolderRead,
} from './folderGuard';

let rootDirHandle: FileSystemDirectoryHandle | null = null;
/** 這次啟動對資料夾裡各個案「知道多少」(1.7.1,見 folderGuard.ts);換資料夾就清空 */
let folderState = emptyFolderState();
/** 掃描時發現是新格式(2.x)的個案:這台的舊版 App 讀不懂,也不可以把 1.0 版寫回去覆蓋它 */
const unsupportedInFolder = new Set<string>();

export function isFileSystemAccessSupported(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

export function getRootDirHandle(): FileSystemDirectoryHandle | null {
  return rootDirHandle;
}

/** 第一次設定 root 資料夾(顯示 picker)
 *  若已有 rootDirHandle,picker 會自動定位到那個位置(方便「切換資料夾」場景)
 */
export async function selectRootFolder(): Promise<
  FileSystemDirectoryHandle | null
> {
  if (!isFileSystemAccessSupported()) return null;
  try {
    const options: Record<string, unknown> = {
      mode: 'readwrite',
      id: 'genogram-root',
    };
    if (rootDirHandle) {
      // 自動把 picker 定位到上次選的位置(使用者按確認就能再選同一個)
      options.startIn = rootDirHandle;
    }
    // @ts-expect-error showDirectoryPicker 不在 lib.dom 的標準 type
    const handle = (await window.showDirectoryPicker(
      options,
    )) as FileSystemDirectoryHandle;
    rootDirHandle = handle;
    unsupportedInFolder.clear(); // 換了資料夾,舊資料夾掃到的「新格式檔」紀錄不再適用
    folderState = emptyFolderState();
    await db.settings.put({ key: 'rootDirHandle', value: handle });
    return handle;
  } catch (err) {
    // 使用者取消選擇也走這
    console.warn('select root folder cancelled or failed:', err);
    return null;
  }
}

/** 取得目前 root 資料夾名稱(給 UI 顯示用,沒設過回 null) */
export function getRootFolderName(): string | null {
  return rootDirHandle?.name ?? null;
}

/** App 啟動時嘗試載回上次選的資料夾 */
export async function loadRootDirHandle(opts?: {
  /** 呼叫端已經不等了(逾時)→ 晚到的結果不要套用,免得在沒掃描的情況下開始寫資料夾 */
  isCancelled?: () => boolean;
}): Promise<FileSystemDirectoryHandle | null> {
  if (!isFileSystemAccessSupported()) return null;
  try {
    const rec = await db.settings.get('rootDirHandle');
    if (
      rec &&
      typeof rec === 'object' &&
      'value' in rec &&
      (rec as { value: unknown }).value
    ) {
      const handle = (rec as { value: FileSystemDirectoryHandle }).value;
      // 檢查/重新請求權限
      // @ts-expect-error queryPermission 不在標準 type
      const perm = await handle.queryPermission({ mode: 'readwrite' });
      if (perm === 'granted') {
        if (opts?.isCancelled?.()) return null;
        rootDirHandle = handle;
        return handle;
      }
      // 未授權 → 不主動 prompt(避免一進 App 就跳),等使用者操作再 request
      return null;
    }
  } catch (err) {
    console.error('load root dir failed:', err);
  }
  return null;
}

/** 確保有授權 — 若沒有 prompt 使用者重新授權 */
export async function ensureRootPermission(): Promise<boolean> {
  if (!rootDirHandle) return false;
  try {
    // @ts-expect-error queryPermission 不在 lib.dom 標準 type
    const perm = await rootDirHandle.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') return true;
    // @ts-expect-error requestPermission 不在 lib.dom 標準 type
    const newPerm = await rootDirHandle.requestPermission({
      mode: 'readwrite',
    });
    return newPerm === 'granted';
  } catch {
    return false;
  }
}

async function getCaseFolder(
  caseId: string,
): Promise<FileSystemDirectoryHandle | null> {
  if (!rootDirHandle) return null;
  if (!(await ensureRootPermission())) return null;
  try {
    return await rootDirHandle.getDirectoryHandle(`case_${caseId}`, {
      create: true,
    });
  } catch (err) {
    console.error('getCaseFolder failed:', err);
    return null;
  }
}

async function getAttachmentsFolder(
  caseId: string,
): Promise<FileSystemDirectoryHandle | null> {
  const caseDir = await getCaseFolder(caseId);
  if (!caseDir) return null;
  try {
    return await caseDir.getDirectoryHandle('attachments', { create: true });
  } catch {
    return null;
  }
}

export async function writeAttachment(
  caseId: string,
  filename: string,
  blob: Blob,
): Promise<boolean> {
  const dir = await getAttachmentsFolder(caseId);
  if (!dir) return false;
  try {
    const fileHandle = await dir.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(blob);
    await writable.close();
    return true;
  } catch (err) {
    console.error('write attachment failed:', err);
    return false;
  }
}

export async function readAttachment(
  caseId: string,
  filename: string,
): Promise<File | null> {
  const dir = await getAttachmentsFolder(caseId);
  if (!dir) return null;
  try {
    const fileHandle = await dir.getFileHandle(filename);
    return await fileHandle.getFile();
  } catch {
    return null;
  }
}

export async function deleteAttachmentFile(
  caseId: string,
  filename: string,
): Promise<boolean> {
  const dir = await getAttachmentsFolder(caseId);
  if (!dir) return false;
  try {
    await dir.removeEntry(filename);
    return true;
  } catch {
    return false;
  }
}

// ==================== 個案 JSON 寫入 / 讀取 / 列舉 ====================
//
// 每個個案結構:
//   case_<id>/
//     case.json          ← 整個 Genogram 資料(write-through)
//     attachments/       ← 附件實體檔案
//

/** 寫入個案 JSON 到 case_<id>/case.json — write-through 用 */
export type FolderWriteOpts = {
  /** 這次編輯的起點(開檔當下的修改時間);沒給就用 g 自己的修改時間 */
  baseAt?: string;
  /** 使用者已經決定用這台的版本(或採用過資料夾版本)→ 不再比對 */
  force?: boolean;
};

/** 寫 case.json。成功 true;失敗或資料夾裡有較新版本都回 false(呼叫端多半只需要知道有沒有寫成) */
export async function writeCaseJson(g: Genogram, opts?: FolderWriteOpts): Promise<boolean> {
  return (await writeCaseJsonChecked(g, opts)) === 'ok';
}

/**
 * 寫 case.json,並遵守「不覆蓋較新版本」(1.7.1,folderGuard.ts):
 *   'ok'       寫好了
 *   'conflict' 資料夾那份比這次編輯的起點新 → 沒寫,呼叫端要問使用者
 *   'failed'   沒寫成(沒資料夾、沒權限、讀不到資料夾那份、寫入出錯)
 */
export async function writeCaseJsonChecked(
  g: Genogram,
  opts?: FolderWriteOpts,
): Promise<'ok' | 'failed' | 'conflict'> {
  if (!rootDirHandle) return 'failed';
  if (unsupportedInFolder.has(g.id)) {
    console.warn(`refuse to overwrite newer-format case.json: ${g.id}`);
    return 'failed'; // 回 false → 資料夾備份黃燈,使用者看得到這個個案沒被備份
  }
  if (!(await ensureRootPermission())) return 'failed';
  if (!opts?.force) {
    const baseAt = opts?.baseAt ?? g.lastModifiedAt;
    let decision = decideFolderWrite(folderState, g.id, baseAt);
    if (decision === 'read-first') {
      // 掃描時沒讀到(逾時)或資料夾沒列完 → 寫之前先看一眼資料夾那份
      const r = await withTimeout(readCaseFromFolder(g.id), READ_TIMEOUT_MS);
      if (!r.ok || r.value.kind === 'error') {
        console.warn(`folder copy not readable yet, skip writing: ${g.id}`);
        return 'failed';
      }
      recordRead(folderState, g.id, r.value);
      decision = decideFolderWrite(folderState, g.id, baseAt);
    }
    if (decision === 'conflict') return 'conflict';
    if (unsupportedInFolder.has(g.id)) return 'failed'; // 剛補讀到的是新格式檔
  }
  try {
    const caseDir = await rootDirHandle.getDirectoryHandle(`case_${g.id}`, {
      create: true,
    });
    const fileHandle = await caseDir.getFileHandle('case.json', {
      create: true,
    });
    const writable = await fileHandle.createWritable();
    await writable.write(
      new Blob([JSON.stringify(g, null, 2)], { type: 'application/json' }),
    );
    await writable.close();
    recordWrite(folderState, g.id, g.lastModifiedAt);
    void updateFolderIndex(); // 目錄檔跟著更新(fire-and-forget,失敗不影響備份本體)
    return 'ok';
  } catch (err) {
    console.error('writeCaseJson failed:', err);
    return 'failed';
  }
}

/**
 * 在資料夾根維護一份人看得懂的目錄(2026-08-27 決議)——
 * 資料夾裡全是 case_c_xxxx 亂碼名,要抄個案給同事或人工救援時得逐檔打開猜。
 * 純輔助輸出:App 讀取備份永遠只認 case_<id>/case.json,不讀這份。
 */
async function updateFolderIndex(): Promise<void> {
  if (!rootDirHandle) return;
  try {
    const all = await db.cases.toArray();
    const lines = all
      .sort((a, b) => (b.lastModifiedAt > a.lastModifiedAt ? 1 : -1))
      .map(
        (c) =>
          `${c.caseName}  →  case_${c.id}/  (最後修改 ${String(c.lastModifiedAt).slice(0, 10)},${c.persons.length} 人)`,
      );
    const text = [
      '家系圖工具 備份資料夾目錄(自動產生,可放心刪除 —— App 不讀這份檔案)',
      `更新於 ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
      '',
      ...lines,
      '',
    ].join('\n');
    const fh = await rootDirHandle.getFileHandle('_目錄.txt', { create: true });
    const w = await fh.createWritable();
    await w.write(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    await w.close();
  } catch (err) {
    console.warn('updateFolderIndex failed (non-fatal):', err);
  }
}

/** 讀取 case_<id>/case.json — 啟動時掃資料夾用(壞檔、新格式、讀不到都回 null) */
export async function readCaseJson(caseId: string): Promise<Genogram | null> {
  const r = await readCaseFromFolder(caseId);
  return r.kind === 'found' ? r.case : null;
}

/** 讀取 case_<id>/case.json,並分清楚「沒有這個檔」「檔案壞了」「讀檔失敗」(1.7.1) */
export async function readCaseFromFolder(caseId: string): Promise<FolderRead<Genogram>> {
  if (!rootDirHandle) return { kind: 'error' };
  let text: string;
  try {
    const caseDir = await rootDirHandle.getDirectoryHandle(`case_${caseId}`);
    const fileHandle = await caseDir.getFileHandle('case.json');
    const file = await fileHandle.getFile();
    text = await file.text();
  } catch (err) {
    if ((err as { name?: string })?.name === 'NotFoundError') return { kind: 'missing' };
    return { kind: 'error' };
  }
  try {
    const g = JSON.parse(text) as Genogram & { schemaVersion?: unknown };
    // 與匯入端同一條版本規則(docs/VERSIONING.md):未來 2.x 的 case.json 不能被舊版靜默救進 DB。
    // 現行 case.json 沒有 schemaVersion 欄位 → 視為 1.0。
    if (!isSupportedSchemaVersion(g.schemaVersion, { allowMissing: true })) {
      console.warn(`skip case.json with unsupported schemaVersion ${String(g.schemaVersion)}: ${caseId}`);
      unsupportedInFolder.add(caseId); // 讀不進來的,也不准被本機舊格式寫回蓋掉
      return { kind: 'unreadable' };
    }
    unsupportedInFolder.delete(caseId);
    return { kind: 'found', case: g, at: typeof g.lastModifiedAt === 'string' ? g.lastModifiedAt : undefined };
  } catch {
    return { kind: 'unreadable' }; // 不是 JSON:跟以前一樣不救,之後可以被覆寫
  }
}

/** 列出資料夾裡所有個案 ID(掃 case_* 子資料夾) */
export async function listCaseIdsInFolder(): Promise<string[]> {
  return (await listCaseIdsLimited()).ids;
}

/** 列資料夾,最多等 LIST_TIMEOUT_MS;逾時或出錯就回傳已列到的,complete = false */
async function listCaseIdsLimited(): Promise<{ ids: string[]; complete: boolean }> {
  if (!rootDirHandle) return { ids: [], complete: true };
  if (!(await ensureRootPermission())) return { ids: [], complete: true };
  const dir = rootDirHandle;
  const ids: string[] = [];
  let complete = false;
  const run = (async () => {
    try {
      for await (const [name, handle] of (
        dir as unknown as {
          entries: () => AsyncIterable<[string, FileSystemHandle]>;
        }
      ).entries()) {
        if (handle.kind !== 'directory') continue;
        if (typeof name === 'string' && name.startsWith('case_')) {
          ids.push(name.slice(5)); // 去掉 'case_' prefix
        }
      }
      complete = true;
    } catch (err) {
      console.error('listCaseIdsInFolder failed:', err);
    }
  })();
  const r = await withTimeout(run, LIST_TIMEOUT_MS);
  if (!r.ok) console.warn(`listing backup folder took over ${LIST_TIMEOUT_MS}ms; using ${ids.length} found so far`);
  return { ids: [...ids], complete: r.ok && complete };
}

/**
 * 列出資料夾裡所有個案的完整資料(掃 + 讀 case.json)。
 * 1.7.1:每個檔最多等 READ_TIMEOUT_MS,連續 MAX_CONSECUTIVE_TIMEOUTS 個讀不到就停;
 * 沒讀到的不會出現在回傳裡,之後要寫回它之前會先補讀(writeCaseJsonChecked)。
 */
export async function loadAllCasesFromFolder(): Promise<Genogram[]> {
  const scanState = folderState; // 掃描途中換了資料夾 → 結果屬於舊資料夾,不記也不回傳
  const { ids, complete } = await listCaseIdsLimited();
  const { results, unread } = await readAllWithLimits(ids, readCaseFromFolder, {
    perItemMs: READ_TIMEOUT_MS,
    maxConsecutiveTimeouts: MAX_CONSECUTIVE_TIMEOUTS,
  });
  if (unread.length > 0) {
    console.warn(`backup folder: ${unread.length} case file(s) not read this time; they will be checked before being overwritten`);
  }
  if (folderState !== scanState) return [];
  recordScan(folderState, ids, complete, results);
  const cases: Genogram[] = [];
  for (const r of results.values()) if (r.kind === 'found') cases.push(r.case);
  return cases;
}

/** 把「全備份 JSON」寫到資料夾的 _backups/ 子資料夾
 *  - 檔名格式:2026-05-13_15-30-00.json(時間戳,不會蓋舊備份)
 *  - 放在 _backups/ 子資料夾跟 case_ 個案資料夾隔離(不污染掃描)
 *  - 回傳實際寫的檔名(失敗則 null)
 */
export async function writeBackupToFolder(
  jsonContent: string,
): Promise<string | null> {
  if (!rootDirHandle) return null;
  if (!(await ensureRootPermission())) return null;
  try {
    const backupsDir = await rootDirHandle.getDirectoryHandle('_backups', {
      create: true,
    });
    // 生成檔名:2026-05-13_15-30-00.json
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const filename =
      `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}` +
      `_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(
        now.getSeconds(),
      )}.json`;
    const fileHandle = await backupsDir.getFileHandle(filename, {
      create: true,
    });
    const writable = await fileHandle.createWritable();
    await writable.write(
      new Blob([jsonContent], { type: 'application/json' }),
    );
    await writable.close();
    return filename;
  } catch (err) {
    console.error('writeBackupToFolder failed:', err);
    return null;
  }
}

/** 全部重置用:目前設定的備份資料夾。權限休眠時(重開瀏覽器、沒選「每次都允許」)記憶體裡沒有 handle,
 *  也要從設定讀回來 —— 否則重置不會問、設定清掉之後再選同一個資料夾,個案會全部被救回來。 */
export async function getConfiguredRootHandle(): Promise<FileSystemDirectoryHandle | null> {
  if (rootDirHandle) return rootDirHandle;
  try {
    const rec = await db.settings.get('rootDirHandle');
    if (rec && typeof rec === 'object' && 'value' in rec && (rec as { value: unknown }).value) {
      return (rec as { value: FileSystemDirectoryHandle }).value;
    }
  } catch (err) {
    console.error('getConfiguredRootHandle failed:', err);
  }
  return null;
}

/** 全部重置用:刪掉備份資料夾裡本工具建立的個案資料夾與目錄檔。
 *  - 個案資料夾 = 名稱 case_ 開頭、是資料夾、而且裡面有 case.json;名字像但不是的(使用者自己的檔案)一律不碰
 *  - _目錄.txt 只刪檔案
 *  - _backups/ 不刪:裡面是使用者按「備份」存的全備份,刪了等於毀掉他剛做的備份
 *  要在使用者按下「一起刪除」之後呼叫(權限休眠時要在這裡請求授權)。
 *  @returns true = 全部刪掉;false = 沒有權限或有刪不掉的 */
export async function wipeAppFilesInFolder(handle: FileSystemDirectoryHandle): Promise<boolean> {
  try {
    // @ts-expect-error queryPermission 不在 lib.dom 標準 type
    let perm = await handle.queryPermission({ mode: 'readwrite' });
    // @ts-expect-error requestPermission 不在 lib.dom 標準 type
    if (perm !== 'granted') perm = await handle.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') return false;
  } catch {
    return false;
  }
  const targets: string[] = [];
  try {
    for await (const [name, entry] of (
      handle as unknown as {
        entries: () => AsyncIterable<[string, FileSystemHandle]>;
      }
    ).entries()) {
      if (entry.kind === 'directory' && name.startsWith('case_')) {
        try {
          await (entry as FileSystemDirectoryHandle).getFileHandle('case.json');
          targets.push(name);
        } catch {
          /* 沒有 case.json:不是本工具建的資料夾,不碰 */
        }
      } else if (entry.kind === 'file' && name === '_目錄.txt') {
        targets.push(name);
      }
    }
  } catch (err) {
    console.error('wipeAppFilesInFolder list failed:', err);
    return false;
  }
  let ok = true;
  for (const name of targets) {
    try {
      await handle.removeEntry(name, { recursive: true });
    } catch (err) {
      console.error('wipeAppFilesInFolder remove failed:', name, err);
      ok = false;
    }
  }
  return ok;
}

/** 刪除整個個案資料夾(case_<id>/ + 內含 case.json + attachments/) */
export async function deleteCaseFolder(caseId: string): Promise<boolean> {

  if (!rootDirHandle) return false;
  if (!(await ensureRootPermission())) return false;
  try {
    await rootDirHandle.removeEntry(`case_${caseId}`, { recursive: true });
    void updateFolderIndex();
    return true;
  } catch (err) {
    console.error('deleteCaseFolder failed:', err);
    return false;
  }
}

/** 把不重複的檔名生成出來(若同名就 -1, -2 後綴) */
export async function uniqueFilename(
  caseId: string,
  filename: string,
): Promise<string> {
  const dir = await getAttachmentsFolder(caseId);
  if (!dir) return filename;
  const dotIdx = filename.lastIndexOf('.');
  const base = dotIdx > 0 ? filename.slice(0, dotIdx) : filename;
  const ext = dotIdx > 0 ? filename.slice(dotIdx) : '';
  let candidate = filename;
  let i = 1;
  while (true) {
    try {
      await dir.getFileHandle(candidate);
      candidate = `${base}-${i}${ext}`;
      i++;
    } catch {
      return candidate;
    }
  }
}
