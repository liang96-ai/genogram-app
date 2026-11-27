import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import Canvas from './components/Canvas/Canvas';
import ViewToolbar from './components/Canvas/ViewToolbar';
import StartCard from './components/Canvas/StartCard';
import Inspector from './components/Inspector/Inspector';
import ConfirmDialog from './components/ConfirmDialog';
import HoverTooltip from './components/HoverTooltip';
import CaseList from './components/CaseList/CaseList';
import { ExportDialog } from './components/CaseList/ExportImportDialog';
import ScaleDialog from './components/Scales/ScaleDialog';
import InstallBanner from './components/InstallBanner';
import SettingsDialog from './components/CaseList/SettingsDialog';
import AboutDialog from './components/About/AboutDialog';
import EyeComfortButton from './components/EyeComfort/EyeComfortButton';
import { SupportAutoPrompt, SupportDialog } from './components/About/SupportDialog';
import GuidedTour from './components/Onboarding/GuidedTour';
import Icon from './components/ui/Icon';
import { useT } from './i18n';
import { getScale } from './components/Scales/registry';
import { db } from './services/database';
import type { Genogram } from './types/genogram';
import { loadRootDirHandle, writeCaseJson, writeCaseJsonChecked, readCaseFromFolder,
  loadAllCasesFromFolder,
} from './services/fileSystem';
import { findNewerInFolder, isFolderDecided, rescueCasesFromFolder } from './services/folderRescue';
import { PERMISSION_TIMEOUT_MS, READ_TIMEOUT_MS, isNewer, withTimeout } from './services/folderGuard';
import { promptNewerInFolder } from './services/folderConflictPrompt';
import { OPEN_SCALE_PICKER_EVENT, OPEN_QUICK_BUILD_EVENT } from './services/uiEvents';
import { modalCount } from './components/ui/modalStack';
import { createPortal } from 'react-dom';
import { deleteConfirmSpec } from './services/deleteSelection';
import { shouldSkipMirror } from './services/saveSemantics';
import { recordEdit } from './services/backupReminder';
import { circlesToCarry } from './services/groupMove';
import { flushDrafts } from './services/draftFlush';
import { setupPwaInstallListener } from './services/pwaInstall';
import {
  applyUpdate,
  shouldAutoApply,
  readLastAutoApplyAt,
  markAutoApplied,
  getNeedRefresh,
  onNeedRefreshChange,
} from './services/pwaUpdate';
import { ensurePersistentStorage } from './services/storagePersist';
import { GRID_SIZE, MARRIAGE_SUBTYPE_SET, useGenogramStore } from './store/genogramStore';

// 大塊且非常用的畫面 lazy 拆包(#127):教學手冊 / 符號圖例 開啟時才載入
const Tutorial = lazy(() => import('./components/Tutorial/Tutorial'));
const SymbolGallery = lazy(() => import('./components/Gallery/SymbolGallery'));
const QuickBuildDialog = lazy(
  () => import('./components/QuickBuild/QuickBuildDialog'),
);
const ScalePickerDialog = lazy(
  () => import('./components/Scales/ScalePickerDialog'),
);
const KinshipDialog = lazy(() => import('./components/Kinship/KinshipDialog'));

// 啟動時就註冊 beforeinstallprompt 監聽(全域,只執行一次)
setupPwaInstallListener();

export default function App() {
  const appMode = useGenogramStore((s) => s.appMode);
  const loadCaseList = useGenogramStore((s) => s.loadCaseList);
  const goToList = useGenogramStore((s) => s.goToList);
  const renameCase = useGenogramStore((s) => s.renameCase);
  const showTutorial = useGenogramStore((s) => s.showTutorial);
  const setShowTutorial = useGenogramStore((s) => s.setShowTutorial);
  const currentCase = useGenogramStore((s) => s.currentCase);
  const selectedPersonIds = useGenogramStore((s) => s.selectedPersonIds);
  const movePerson = useGenogramStore((s) => s.movePerson);
  const commitMoveHistory = useGenogramStore((s) => s.commitMoveHistory);
  const selectPersonsAndUnits = useGenogramStore((s) => s.selectPersonsAndUnits);
  // 方向鍵 burst 的快照(一串連按 = 一格復原)
  const nudgeRef = useRef<{ before: Genogram | null; timer: number | null }>({
    before: null,
    timer: null,
  });
  const showConfirm = useGenogramStore((s) => s.showConfirm);
  const describeDeletable = useGenogramStore((s) => s.describeDeletable);
  const deleteSelected = useGenogramStore((s) => s.deleteSelected);
  const undo = useGenogramStore((s) => s.undo);
  const redo = useGenogramStore((s) => s.redo);
  const loadInstitutionHistory = useGenogramStore(
    (s) => s.loadInstitutionHistory,
  );
  const loadMedicalHistory = useGenogramStore((s) => s.loadMedicalHistory);
  const loadAttributeHistory = useGenogramStore(
    (s) => s.loadAttributeHistory,
  );
  const loadLanguage = useGenogramStore((s) => s.loadLanguage);
  const loadPrivacySettings = useGenogramStore((s) => s.loadPrivacySettings);
  const loadProbandStyle = useGenogramStore((s) => s.loadProbandStyle);
  const loadYearDisplay = useGenogramStore((s) => s.loadYearDisplay);

  const t = useT();
  // 鍵盤 handler(useEffect 內)要用翻譯:走 ref,避免語言切換把整個 listener 重掛
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);
  const [loaded, setLoaded] = useState(false);
  // 載入超過 8 秒 → 顯示說明與「重新整理」(1.7.1);loadStep 是給使用者回報用的代碼
  const [loadSlow, setLoadSlow] = useState(false);
  const [loadStep, setLoadStep] = useState<'L1' | 'L2'>('L1');
  // 儲存異常警示(#120):db = IndexedDB 失敗(紅)/ folder = 資料夾備份失效(黃)
  const [saveIssue, setSaveIssue] = useState<null | 'db' | 'folder'>(null);
  // 同個案開兩個視窗警告(#124)
  const [multiTabWarn, setMultiTabWarn] = useState(false);
  // 有新版就緒(A 系列 #131)— prompt 模式,使用者按「立即更新」才套用
  const [updateReady, setUpdateReady] = useState(getNeedRefresh());
  const saveTimer = useRef<number | null>(null);
  // 排隊等待寫入的個案快照 — flushPendingSave() 立即寫出(#117)
  const pendingSave = useRef<Genogram | null>(null);
  // 使用者是否設定過備份資料夾(settings 有紀錄;權限休眠時 rootDirHandle 是 null)
  const folderConfiguredRef = useRef(false);
  // 啟動時資料夾權限還在 → 進首頁之後才在背景掃資料夾(1.7.1:以前掃完才離開「載入中」,雲端硬碟會卡住)
  const folderScanPendingRef = useRef(false);
  // 存檔時發現資料夾裡有別台改過的版本 → 問使用者(同一個個案同時只問一次)
  const reconcileRef = useRef<(id: string) => void>(() => undefined);
  // 「開啟不算編輯」的判準資料(services/saveSemantics.ts):
  //   openedAtRef:每個個案開檔當下的 lastModifiedAt;touchedRef:這次開啟後已寫過變動的個案
  const openedAtRef = useRef<Map<string, string>>(new Map());
  const touchedRef = useRef<Set<string>>(new Set());
  const loadedSnapshot = useGenogramStore((s) => s.loadedSnapshot);
  useEffect(() => {
    if (!loadedSnapshot) return;
    openedAtRef.current.set(loadedSnapshot.id, loadedSnapshot.lastModifiedAt);
    touchedRef.current.delete(loadedSnapshot.id);
  }, [loadedSnapshot]);

  // 立即寫出排隊中的儲存 — timer 到期 / 關閉分頁 / 切換個案 共用(#117)
  const flushPendingSave = useCallback((): Promise<void> => {
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    // 先把「還沒寫進 store 的草稿」結算掉(2026-08-30 複核):
    // 元件自己的 visibilitychange 監聽器一定比 App 的晚註冊、也就晚觸發,
    // 靠元件自己來不及 —— 必須由這裡在寫出去之前主動收一次。
    const draftChanged = flushDrafts();
    if (draftChanged) {
      const latest = useGenogramStore.getState().currentCase;
      // 只在「本來就有東西要存」或「草稿剛寫進同一個個案」時更新排隊快照;
      // pendingSave 為 null 且個案剛被刪除的情況不可補寫(見下方 effect 的註解)
      if (latest && (!pendingSave.current || pendingSave.current.id === latest.id)) {
        pendingSave.current = latest;
      }
    }
    const g = pendingSave.current;
    if (!g) return Promise.resolve();
    pendingSave.current = null;
    // 「開啟不算編輯」(docs/STORAGE.md):只是打開看一眼、內容沒變 → 資料庫照寫(便宜、冪等),
    // 但不重寫備份資料夾(共用 iCloud 資料夾時會把別台的新版蓋掉)、也不算進備份提醒的編輯次數。
    const untouched = shouldSkipMirror(g, openedAtRef.current, touchedRef.current);
    if (!untouched) touchedRef.current.add(g.id);
    // 主儲存(IndexedDB):回傳此 promise,讓「立即更新」能等寫完再重載(防掉資料)
    const dbWrite = db.cases.put(g).then(
      () => {
        setSaveIssue((prev) => (prev === 'db' ? null : prev));
        if (!untouched) void recordEdit(); // 備份提醒的編輯計數(純本機)
      },
      (err) => {
        console.error('Auto save (IndexedDB) failed:', err);
        setSaveIssue('db'); // 主儲存失敗 → 紅色警示(#120)
      },
    );
    if (untouched) return dbWrite;
    // 同時寫一份到資料夾:沒設定過 → 靜默;設定過但失敗 → 黃色警示(#120)
    // 1.7.1:資料夾那份比這次開檔時新(別台電腦改過)→ 不覆蓋,改問使用者
    writeCaseJsonChecked(g, { baseAt: openedAtRef.current.get(g.id) }).then(
      (result) => {
        if (result === 'conflict') {
          reconcileRef.current(g.id);
        } else if (result === 'failed' && folderConfiguredRef.current) {
          setSaveIssue((prev) => (prev === 'db' ? prev : 'folder'));
        } else if (result === 'ok') {
          setSaveIssue((prev) => (prev === 'folder' ? null : prev));
        }
      },
      (err) => console.error('Auto save (folder) failed:', err),
    );
    return dbWrite;
  }, []);

  // 採用資料夾版本前:丟掉這個個案排隊中的自動存檔(畫面換成資料夾版本前不能把舊內容寫回去)
  const dropPendingSave = useCallback((id: string) => {
    if (pendingSave.current?.id !== id) return;
    pendingSave.current = null;
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
  }, []);

  // 存檔時發現資料夾那份比較新(1.7.1)→ 問「用資料夾的版本 / 保留這台的版本」。
  // 典型情況:啟動時這個檔還沒從雲端下載好、沒讀到,使用者就開始編輯了。
  const reconcilingRef = useRef<Set<string>>(new Set());
  const reconcileFolderCase = useCallback(
    async (id: string) => {
      if (reconcilingRef.current.has(id)) return;
      reconcilingRef.current.add(id);
      try {
        const r = await withTimeout(readCaseFromFolder(id), READ_TIMEOUT_MS);
        if (!r.ok || r.value.kind !== 'found') {
          // 還是讀不到 → 這次沒備份到資料夾,亮黃燈;下次存檔再判斷
          if (folderConfiguredRef.current) setSaveIssue((prev) => (prev === 'db' ? prev : 'folder'));
          return;
        }
        const folder = r.value.case;
        const latestLocal = async () => {
          const st = useGenogramStore.getState();
          return st.appMode === 'edit' && st.currentCase?.id === id
            ? st.currentCase
            : await db.cases.get(id);
        };
        const local = await latestLocal();
        if (!local) return;
        const base = openedAtRef.current.get(id) ?? local.lastModifiedAt;
        if (isNewer(folder.lastModifiedAt, base) && !(await isFolderDecided(folder))) {
          // 對話框上「這台電腦」的時間用開檔當下的版本,才看得出資料夾那份比較新
          const adopted = await promptNewerInFolder(
            [{ folder, local: { ...local, lastModifiedAt: base } }],
            {
              beforeAdopt: dropPendingSave,
              afterAdopt: (aid) => useGenogramStore.getState().reloadCaseIfOpen(aid),
            },
          );
          if (adopted.includes(id)) {
            await loadCaseList();
            return;
          }
        }
        // 保留這台的版本(或之前已經決定過)→ 寫出最新的這份
        const latest = await latestLocal();
        if (latest && (await writeCaseJson(latest, { force: true }))) {
          setSaveIssue((prev) => (prev === 'folder' ? null : prev));
        }
      } catch (err) {
        console.error('folder conflict check failed:', err);
      } finally {
        reconcilingRef.current.delete(id);
      }
    },
    [loadCaseList, dropPendingSave],
  );
  useEffect(() => {
    reconcileRef.current = (id) => void reconcileFolderCase(id);
  }, [reconcileFolderCase]);

  // 進首頁之後才在背景掃備份資料夾(1.7.1)。
  // 掃描有時間上限(folderGuard.ts);沒讀到的檔,之後寫回前會先補讀,不會被蓋掉。
  useEffect(() => {
    if (!loaded || !folderScanPendingRef.current) return;
    folderScanPendingRef.current = false;
    let cancelled = false;
    void (async () => {
      try {
        const folderCases = await loadAllCasesFromFolder();
        if (cancelled) return;
        const restored = await rescueCasesFromFolder(folderCases);
        if (restored > 0) await loadCaseList();
        // 資料夾裡比這台新的版本 → 問使用者;採用的個案若正開著,畫面也換成新的
        const adopted = await promptNewerInFolder(await findNewerInFolder(folderCases), {
          beforeAdopt: dropPendingSave,
          afterAdopt: (id) => useGenogramStore.getState().reloadCaseIfOpen(id),
        });
        if (adopted.length > 0) await loadCaseList();
      } catch (err) {
        console.error('scan folder failed:', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loaded, loadCaseList, dropPendingSave]);

  // 載入超過 8 秒 → 顯示說明(1.7.1)
  useEffect(() => {
    if (loaded) return;
    const id = window.setTimeout(() => setLoadSlow(true), 8000);
    return () => window.clearTimeout(id);
  }, [loaded]);

  // 初始化:
  //   1. 載歷史 + 個案清單(IndexedDB)
  //   2. 嘗試還原使用者選過的資料夾權限(最多等 3 秒)
  //   3. 進首頁;資料夾掃描與救援在背景跑(上面那個 effect)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await Promise.all([
          loadInstitutionHistory(),
          loadMedicalHistory(),
          loadAttributeHistory(),
          loadCaseList(),
          loadLanguage(),
          loadProbandStyle(),
          loadYearDisplay(),
          loadPrivacySettings(),
        ]);

        // 請求持久化儲存(#133)— 降低 IndexedDB 被瀏覽器驅逐的機率;失敗不影響
        void ensurePersistentStorage();

        // 是否設定過備份資料夾(權限休眠時 loadRootDirHandle 回 null,但 settings 紀錄還在)
        try {
          folderConfiguredRef.current = !!(await db.settings.get(
            'rootDirHandle',
          ));
        } catch {
          folderConfiguredRef.current = false;
        }

        // 嘗試還原資料夾權限(若使用者已選過且權限還在)。
        // 這一步留在進首頁之前:附件分頁開啟時要知道有沒有資料夾,第一次存檔也要知道要不要寫資料夾。
        // 最多等 3 秒;逾時就當這次沒有資料夾,晚到的結果也不套用(要用時會再問權限)。
        if (!cancelled) setLoadStep('L2');
        let abandoned = false;
        const perm = await withTimeout(
          loadRootDirHandle({ isCancelled: () => abandoned }),
          PERMISSION_TIMEOUT_MS,
        );
        if (!perm.ok) {
          abandoned = true;
          console.warn('restoring backup folder permission timed out; skipping folder this time');
        }
        // 掃資料夾 → 找 IndexedDB 沒有的個案補進去(抽成共用 rescueCasesFromFolder,
        // 所有「選資料夾」入口也會呼叫同一份 —— 換電腦選完資料夾個案要立刻出現)
        if (perm.ok && perm.value) folderScanPendingRef.current = true;
        // 改成「點新增個案時才彈 FolderSetupModal」(在 CaseList 處理),
        // 不在 app 載入時就彈 — 避免跟首頁隱私彈窗連續疊兩個 modal
      } catch (err) {
        console.error('Initial load failed:', err);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    loadPrivacySettings,
    loadInstitutionHistory,
    loadMedicalHistory,
    loadAttributeHistory,
    loadCaseList,
    loadLanguage,
    loadProbandStyle,
    loadYearDisplay,
  ]);

  // 「帶著做一次」只在編輯畫面進行;回到清單就結束(1.6.0)
  const tourActive = useGenogramStore((s) => s.tourActive);
  const setTourActive = useGenogramStore((s) => s.setTourActive);
  useEffect(() => {
    if (appMode !== 'edit' && tourActive) setTourActive(false);
  }, [appMode, tourActive, setTourActive]);

  // 自動儲存(write-through):
  //   1. 寫 IndexedDB(快,必有)
  //   2. 寫 case.json 到使用者資料夾(若有設過,best effort,失敗不影響)
  //   編輯後 0.8 秒寫入;關閉分頁 / 切換個案 由 flushPendingSave 立即補寫(#117)
  useEffect(() => {
    if (!loaded) return;
    if (pendingSave.current) {
      if (!currentCase) {
        // currentCase → null 只發生在「刪除目前個案」(goToList 不清空 currentCase)
        // → 丟棄排隊中的儲存,不可把剛刪除的個案寫回 DB
        pendingSave.current = null;
        if (saveTimer.current !== null) {
          window.clearTimeout(saveTimer.current);
          saveTimer.current = null;
        }
      } else if (pendingSave.current.id !== currentCase.id) {
        // 換個案:先把上一個個案還沒寫出的編輯立即存掉
        flushPendingSave();
      }
    }
    if (!currentCase) return;
    pendingSave.current = currentCase;
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      flushPendingSave();
    }, 800);
    return () => {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current);
    };
  }, [currentCase, loaded, flushPendingSave]);

  // 離開編輯器回列表時,立即把還沒寫出的編輯寫掉 ——
  // 防「同一個案 0.8 秒內快速關掉再重開」:openCase 會 await db.cases.get() 讀 DB,
  // 若沒先 flush 會讀到舊版、覆蓋掉最後一筆編輯。
  // (goToList 不清空 currentCase → 靠 id 變化觸發的 flush 不會作用;用 appMode 轉換補上)
  const prevAppModeRef = useRef(appMode);
  useEffect(() => {
    const leftEditor = prevAppModeRef.current === 'edit' && appMode !== 'edit';
    prevAppModeRef.current = appMode;
    // currentCase 為 null = 刪除個案(pendingSave 已由上方 effect 丟棄),不可寫回
    if (leftEditor && currentCase) void flushPendingSave();
  }, [appMode, currentCase, flushPendingSave]);

  // 有新版就緒 → 顯示更新橫幅(A 系列 #131)
  useEffect(() => {
    return onNeedRefreshChange(() => setUpdateReady(true));
  }, []);

  // 1.6.1:不在畫圖時自動換新版(剛打開、回到個案清單、從背景切回來)。
  // 有彈窗開著就等它關掉;每 2 秒看一次條件,換之前先把存檔寫完。
  useEffect(() => {
    if (!updateReady || appMode === 'edit') return;
    let started = false;
    const tryApply = () => {
      if (started) return;
      const ok = shouldAutoApply({
        updateReady: true,
        editing: false,
        dialogOpen: !!document.querySelector('[role="dialog"]'),
        visible: document.visibilityState === 'visible',
        lastAutoApplyAt: readLastAutoApplyAt(),
        now: Date.now(),
      });
      if (!ok) return;
      started = true;
      markAutoApplied();
      void flushPendingSave().finally(() => applyUpdate());
    };
    tryApply();
    const id = window.setInterval(tryApply, 2000);
    return () => window.clearInterval(id);
  }, [updateReady, appMode, flushPendingSave]);

  // 關閉分頁 / 切到背景 → 立即把排隊中的儲存寫出(#117)
  useEffect(() => {
    const onPageHide = () => flushPendingSave();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushPendingSave();
    };
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [flushPendingSave]);

  // 同個案開兩視窗偵測(#124)— BroadcastChannel 只通同一瀏覽器的分頁/PWA 視窗
  const bcRef = useRef<BroadcastChannel | null>(null);
  const caseIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel('genogram-case-open');
    ch.onmessage = (ev: MessageEvent) => {
      const m = ev.data as { t?: string; id?: string } | null;
      if (!m?.id || m.id !== caseIdRef.current) return;
      if (m.t === 'open') {
        setMultiTabWarn(true);
        ch.postMessage({ t: 'busy', id: m.id }); // 回報對方:這裡也開著同個案
      } else if (m.t === 'busy') {
        setMultiTabWarn(true);
      }
    };
    bcRef.current = ch;
    return () => {
      ch.close();
      bcRef.current = null;
    };
  }, []);
  const currentCaseId = currentCase?.id ?? null;
  useEffect(() => {
    caseIdRef.current = currentCaseId;
    setMultiTabWarn(false);
    if (currentCaseId) {
      bcRef.current?.postMessage({ t: 'open', id: currentCaseId });
    }
  }, [currentCaseId]);

  // 全域鍵盤:Delete / Backspace / Cmd+Z / Cmd+Shift+Z
  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' || // 下拉選單的 ↑↓ 是選選項,不是移人物(2026-08-29 審查)
          target.isContentEditable)
      ) {
        return;
      }
      // 有彈窗開著就完全退開(2026-08-31 實測 bug):
      // 教學手冊用左右鍵翻頁,而新個案的案主是自動選取狀態 ——
      // 使用者以為在翻頁,畫布上的人已經被方向鍵移走了(實測 480,360 → 720,540)。
      // Delete 同理會穿透。全 App 的彈窗都有 aria-modal="true",用它當唯一判準;
      // 之後新增彈窗只要照樣標,這道防護自動生效。
      if (modalCount() > 0 || document.querySelector('[aria-modal="true"]')) return;
      // 全域鍵盤只在編輯模式作用(2026-08-29 審查線索)——
      // goToList 不清 currentCase/選取,回首頁後方向鍵會無聲移動看不見的人、
      // Delete 會對殘留選取跳確認。首頁沒有任何鍵盤操作對象,直接擋掉。
      if (appMode !== 'edit') return;

      // Cmd/Ctrl+A 全選(2026-08-27 決議)—— 所有繪圖工具的標配
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        if (appMode === 'edit' && currentCase) {
          e.preventDefault();
          selectPersonsAndUnits(
            currentCase.persons.map((p) => p.id),
            (currentCase.networkUnits ?? []).map((u) => u.id),
          );
        }
        return;
      }

      // 方向鍵微調(2026-08-27 決議)—— 滑鼠手不穩的使用者也能精修排版。
      // 連續按算一個手勢:第一下先存快照,停 600ms 後補記一格復原(照拖曳的 commitMoveHistory 模式)
      // 選取的人物、網絡單位一起移;群組移動時,整圈都在選取內的同住圈/生態圈也跟著移
      const nudgeUnitIds = useGenogramStore.getState().selectedUnitIds;
      if (
        (e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight') &&
        (selectedPersonIds.length > 0 || nudgeUnitIds.length > 0) &&
        currentCase
      ) {
        e.preventDefault();
        const dx =
          e.key === 'ArrowLeft' ? -GRID_SIZE : e.key === 'ArrowRight' ? GRID_SIZE : 0;
        const dy =
          e.key === 'ArrowUp' ? -GRID_SIZE : e.key === 'ArrowDown' ? GRID_SIZE : 0;
        if (nudgeRef.current.before === null) {
          nudgeRef.current.before = currentCase;
        }
        const st = useGenogramStore.getState();
        const latest = st.currentCase;
        if (latest) {
          const carried = circlesToCarry(latest, selectedPersonIds, nudgeUnitIds);
          for (const id of selectedPersonIds) {
            const p = latest.persons.find((x) => x.id === id);
            if (p) movePerson(id, p.position.x + dx, p.position.y + dy);
          }
          for (const id of nudgeUnitIds) {
            const u = (latest.networkUnits ?? []).find((x) => x.id === id);
            if (u) st.moveNetworkUnit(id, u.position.x + dx, u.position.y + dy);
          }
          st.placeCarriedCircles(carried, dx, dy);
        }
        if (nudgeRef.current.timer !== null) {
          window.clearTimeout(nudgeRef.current.timer);
        }
        nudgeRef.current.timer = window.setTimeout(() => {
          const before = nudgeRef.current.before;
          nudgeRef.current = { before: null, timer: null };
          // 結算前確認還在同一個個案 —— 按完立刻切個案的話,
          // 把舊個案的快照推進新個案的 history 會讓 undo 跨案污染
          const nowCase = useGenogramStore.getState().currentCase;
          if (before && nowCase && nowCase.id === before.id) {
            commitMoveHistory(before);
          }
        }, 600);
        return;
      }

      // Undo / Redo
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }

      // Delete — 單獨按:跳確認;Cmd/Ctrl + Delete:直接刪除
      if (e.key === 'Delete' || e.key === 'Backspace') {
        // 刪什麼、問什麼、怎麼刪:store.describeDeletable / deleteSelected + services/deleteSelection
        // 一處定義(1.4.0 統一);這裡只剩「要不要先問」。每一種刪除都是一步復原。
        const d = describeDeletable();
        if (!d) return;
        e.preventDefault();
        if (e.metaKey || e.ctrlKey) {
          deleteSelected();
          return;
        }
        const spec = deleteConfirmSpec(d);
        const ok = await showConfirm(tRef.current(spec.key, spec.vars));
        if (ok) deleteSelected();
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    appMode,
    commitMoveHistory,
    movePerson,
    selectPersonsAndUnits,
    selectedPersonIds,
    currentCase,
    showConfirm,
    undo,
    redo,
    describeDeletable,
    deleteSelected,
  ]);

  // 系統警示橫幅(#120 / #124 / #131)— 清單與編輯模式都掛最上層
  // 系統橫幅 portal 到 body:彈窗開著時 #root 是 inert,留在裡面會「看得到、按不到」(2026-09-03 審查)
  const banners =
    saveIssue || multiTabWarn || updateReady ? (
      <div
        style={{
          position: 'fixed',
          // C 系列:避開 iOS 瀏海/狀態列(viewport-fit=cover 下需手動讓開)
          top: 'calc(env(safe-area-inset-top, 0px) + 8px)',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 3000,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          maxWidth: 'min(720px, calc(100vw - 32px))',
        }}
      >
        {saveIssue && (
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 14px',
              borderRadius: 8,
              fontSize: 13,
              boxShadow: '0 4px 14px rgba(0,0,0,0.18)',
              background: saveIssue === 'db' ? '#fff1f0' : '#fff5e6',
              border:
                saveIssue === 'db' ? '1px solid #ffccc7' : '1px solid #ffd9a3',
              color: saveIssue === 'db' ? '#cf1322' : '#8a6d3b',
            }}
          >
            <Icon name="warning" size={17} />
            <span style={{ flex: 1 }}>
              {saveIssue === 'db'
                ? t('alert.saveDbFailed')
                : t('alert.saveFolderFailed')}
            </span>
            <button onClick={() => setSaveIssue(null)} style={alertBtnStyle}>
              {t('alert.dismiss')}
            </button>
          </div>
        )}
        {multiTabWarn && (
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 14px',
              borderRadius: 8,
              fontSize: 13,
              boxShadow: '0 4px 14px rgba(0,0,0,0.18)',
              background: '#fff5e6',
              border: '1px solid #ffd9a3',
              color: '#8a6d3b',
            }}
          >
            <Icon name="warning" size={17} />
            <span style={{ flex: 1 }}>{t('alert.multiTab')}</span>
            <button
              onClick={() => setMultiTabWarn(false)}
              style={alertBtnStyle}
            >
              {t('alert.dismiss')}
            </button>
          </div>
        )}
        {updateReady && (
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '8px 14px',
              borderRadius: 8,
              fontSize: 13,
              boxShadow: '0 4px 14px rgba(0,0,0,0.18)',
              background: '#e6f1fb',
              border: '1px solid #b5d4f4',
              color: '#0c447c',
            }}
          >
            <Icon name="refresh" size={17} />
            <span style={{ flex: 1 }}>{t('alert.updateReady')}</span>
            <button
              onClick={async () => {
                // 先把進行中的編輯寫進 IndexedDB,再讓 SW 重載 → 不會掉最後幾秒
                await flushPendingSave();
                setUpdateReady(false); // 按下就收起;重載後若真的還有新版,橫幅會再出現
                applyUpdate();
              }}
              style={{
                ...alertBtnStyle,
                background: '#007aff',
                color: '#fff',
                border: 'none',
                fontWeight: 600,
              }}
            >
              {t('alert.updateNow')}
            </button>
            <button onClick={() => setUpdateReady(false)} style={alertBtnStyle}>
              {t('alert.later')}
            </button>
          </div>
        )}
      </div>
    ) : null;

  if (!loaded) {
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 12,
          width: '100vw',
          height: '100vh',
          padding: '0 24px',
          boxSizing: 'border-box',
          color: '#86868b',
          fontSize: 14,
          textAlign: 'center',
        }}
      >
        <div>{t('editor.loading')}</div>
        {loadSlow && (
          <>
            <div style={{ maxWidth: 420, color: '#3a3a3c', lineHeight: 1.6 }}>
              {t('editor.loadingSlow')}
            </div>
            <button
              onClick={() => window.location.reload()}
              style={{
                padding: '8px 18px',
                background: '#007aff',
                color: '#fff',
                border: 'none',
                borderRadius: 8,
                fontSize: 14,
                cursor: 'pointer',
                fontFamily: 'inherit',
              }}
            >
              {t('editor.loadingReload')}
            </button>
            <div style={{ fontSize: 11, color: '#aeaeb2' }}>
              {t('editor.loadingCode', { code: loadStep })}
            </div>
          </>
        )}
      </div>
    );
  }

  // 個案清單模式
  if (appMode === 'list') {
    return (
      <>
        <CaseList />
        {banners && createPortal(banners, document.body)}
        <ConfirmDialog />
        {showTutorial && (
          <Suspense fallback={null}>
            <Tutorial onClose={() => setShowTutorial(false)} />
          </Suspense>
        )}
        <InstallBanner />
        {/* 抖內自動提示掛 App 層:清單/編輯模式的匯出都接得到(#129) */}
        <SupportAutoPrompt />
      </>
    );
  }

  // 編輯模式
  return (
    <>
      <div
        style={{
          display: 'flex',
          width: '100vw',
          height: '100vh',
          overflow: 'hidden',
        }}
      >
        <div style={{ flex: 1, position: 'relative', minWidth: 0 }}>
          <Canvas />
          <Toolbar onBack={() => goToList()} onRename={renameCase} />
          <ViewToolbar />
          <StartCard />
          <PrivacyMaskBadge />
          <HouseholdQuickAction />
        </div>
        <Inspector />
      </div>
      {banners && createPortal(banners, document.body)}
      <ConfirmDialog />
      <HoverTooltip />
      {showTutorial && (
        <Suspense fallback={null}>
          <Tutorial onClose={() => setShowTutorial(false)} />
        </Suspense>
      )}
      {tourActive && <GuidedTour />}
      <SupportAutoPrompt />
    </>
  );
}

function Toolbar({
  onBack,
  onRename,
}: {
  onBack: () => void;
  onRename: (id: string, name: string) => Promise<void>;
}) {
  const currentCase = useGenogramStore((s) => s.currentCase);
  const undo = useGenogramStore((s) => s.undo);
  const redo = useGenogramStore((s) => s.redo);
  const canUndo = useGenogramStore((s) => s.history.past.length > 0);
  const canRedo = useGenogramStore((s) => s.history.future.length > 0);
  const t = useT();
  const [open, setOpen] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [exportOpen, setExportOpen] = useState(false);
  const [activeScaleId, setActiveScaleId] = useState<string | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [quickBuildOpen, setQuickBuildOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [kinshipOpen, setKinshipOpen] = useState(false);
  const [scalePickerOpen, setScalePickerOpen] = useState(false);
  // 「整理子女排列」:選取的線剛好是一條婚姻線時才可用(新增不再自動排列,想整齊的人自己按)
  const selectedLineIds = useGenogramStore((s) => s.selectedLineIds);
  const tidyChildrenOfMarriage = useGenogramStore((s) => s.tidyChildrenOfMarriage);
  const bringSpousesTogether = useGenogramStore((s) => s.bringSpousesTogether);
  const tidyTarget =
    selectedLineIds.length === 1 &&
    currentCase?.lines.some((l) => l.id === selectedLineIds[0] && MARRIAGE_SUBTYPE_SET.has(l.subType))
      ? selectedLineIds[0]
      : null;
  // 第四分頁「施測」按鈕 → 開同一個量表挑選器(services/uiEvents.ts)
  useEffect(() => {
    const onOpen = () => setScalePickerOpen(true);
    window.addEventListener(OPEN_SCALE_PICKER_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SCALE_PICKER_EVENT, onOpen);
  }, []);
  useEffect(() => {
    const onOpen = () => setQuickBuildOpen(true);
    window.addEventListener(OPEN_QUICK_BUILD_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_QUICK_BUILD_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-toolbar-menu]')) return;
      setOpen(false);
    };
    // 用 capture phase 確保比 Canvas 的 stopPropagation 早收到事件
    const id = window.setTimeout(
      () => document.addEventListener('pointerdown', onDown, true),
      0,
    );
    return () => {
      window.clearTimeout(id);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [open]);

  const lastModified = formatDate(currentCase?.lastModifiedAt);
  const isMac =
    typeof navigator !== 'undefined' &&
    /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  const mod = isMac ? '⌘' : 'Ctrl';

  return (
    <div
      data-toolbar-menu
      style={{
        position: 'absolute',
        top: 'calc(env(safe-area-inset-top, 0px) + 12px)',
        left: 'calc(env(safe-area-inset-left, 0px) + 12px)',
        zIndex: 30,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          maxWidth: 'calc(100vw - 24px)',
          padding: '4px 10px 4px 6px',
          background: 'rgba(255,255,255,0.92)',
          backdropFilter: 'blur(10px)',
          borderRadius: 8,
          border: '1px solid #e5e4e7',
          fontSize: 13,
          color: '#1d1d1f',
          userSelect: 'none',
        }}
      >
        <button
          onClick={onBack}
          title={t('editor.back')}
          style={{ ...hamburgerBtnStyle, marginRight: 2 }}
        >
          <svg width="14" height="14" viewBox="0 0 14 14">
            <polyline
              points="9,2 3,7 9,12"
              fill="none"
              stroke="#1d1d1f"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <button
          onClick={() => setOpen((v) => !v)}
          title={t('editor.menu')}
          aria-label={t('editor.menu')}
          data-tour="editor-menu"
          style={hamburgerBtnStyle}
        >
          <svg width="18" height="14" viewBox="0 0 18 14">
            <line x1="0" y1="1" x2="18" y2="1" stroke="#1d1d1f" strokeWidth="2" strokeLinecap="round" />
            <line x1="0" y1="7" x2="18" y2="7" stroke="#1d1d1f" strokeWidth="2" strokeLinecap="round" />
            <line x1="0" y1="13" x2="18" y2="13" stroke="#1d1d1f" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
        {/* 護眼緊鄰漢堡,與首頁頂列一致;「支持」收進選單(1.6.0:工作區不放) */}
        <EyeComfortButton />
        {renaming ? (
          <input
            type="text"
            value={draftName}
            autoFocus
            onChange={(e) => setDraftName(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') {
                if (currentCase && draftName.trim()) {
                  onRename(currentCase.id, draftName.trim());
                }
                setRenaming(false);
              }
              if (e.key === 'Escape') setRenaming(false);
            }}
            onBlur={() => {
              if (currentCase && draftName.trim()) {
                onRename(currentCase.id, draftName.trim());
              }
              setRenaming(false);
            }}
            style={{
              minWidth: 100,
              padding: '2px 6px',
              fontSize: 13,
              border: '1px solid #007aff',
              borderRadius: 4,
              fontFamily: 'inherit',
            }}
          />
        ) : (
          <span
            onDoubleClick={() => {
              if (!currentCase) return;
              setDraftName(currentCase.caseName);
              setRenaming(true);
            }}
            title={t('editor.renameTip')}
            style={{
              cursor: 'text',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
            }}
          >
            {currentCase?.caseName ?? t('editor.untitled')} ·{' '}
            {t('editor.personCount', { n: currentCase?.persons.length ?? 0 })}
          </span>
        )}
        {!renaming && (
          <button
            onClick={() => {
              if (!currentCase) return;
              setDraftName(currentCase.caseName);
              setRenaming(true);
            }}
            title={t('editor.renameTip')}
            aria-label={t('editor.rename')}
            style={{ ...hamburgerBtnStyle, width: 26, color: '#6e6e73' }}
          >
            <Icon name="pencil" size={15} />
          </button>
        )}
      </div>

      {open && (
        <div
          style={{
            marginTop: 4,
            minWidth: 220,
            padding: 4,
            background: '#ffffff',
            border: '1px solid #e5e4e7',
            borderRadius: 8,
            boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
            fontFamily: 'inherit',
          }}
        >
          <MenuItem
            icon={<Icon name="undo" />}
            label={t('editor.undo')}
            shortcut={`${mod}Z`}
            disabled={!canUndo}
            onClick={() => {
              undo();
              setOpen(false);
            }}
          />
          <MenuItem
            icon={<Icon name="redo" />}
            label={t('editor.redo')}
            shortcut={`${mod}⇧Z`}
            disabled={!canRedo}
            onClick={() => {
              redo();
              setOpen(false);
            }}
          />
          <MenuItem
            icon={<Icon name="bolt" />}
            label={t('quickBuild.menuLabel')}
            onClick={() => {
              setQuickBuildOpen(true);
              setOpen(false);
            }}
          />
          <MenuItem
            icon={<Icon name="exportFile" />}
            label={t('menu.exportFile')}
            onClick={() => {
              setExportOpen(true);
              setOpen(false);
            }}
          />
          {/* v1.1 拿掉「輸入檔案」— 個案內漢堡不再提供匯入入口
              理由:個案內按匯入語意混亂(匯入別份檔案不會插進此個案,只會新增到 case list)
              首頁 CaseList 已有完整匯入入口 */}
          <MenuDivider />
          {/* 參考工具:查東西用的,不改個案內容 */}
          <MenuItem
            icon={<Icon name="shapes" />}
            label={t('menu.symbolGallery')}
            onClick={() => {
              setGalleryOpen(true);
              setOpen(false);
            }}
          />
          <MenuItem
            icon={<Icon name="family" />}
            label={t('kinship.menuLabel')}
            onClick={() => {
              setKinshipOpen(true);
              setOpen(false);
            }}
          />
          <MenuDivider />
          {/* v1.2.2:原本 7 個分類各自展開子選單,把選單撐得又長又難掃視 → 收成單一彈窗
              (量表版權聲明也一併搬進該彈窗底部) */}
          <MenuItem
            icon={<Icon name="clipboard" />}
            label={t('menu.assessmentTools')}
            onClick={() => {
              setScalePickerOpen(true);
              setOpen(false);
            }}
          />
          <MenuItem
            icon={<Icon name="bringTogether" />}
            label={t('menu.bringSpouses')}
            subtitle={t('menu.bringSpousesHint')}
            disabled={!tidyTarget}
            onClick={() => {
              if (tidyTarget) bringSpousesTogether(tidyTarget);
              setOpen(false);
            }}
          />
          <MenuItem
            icon={<Icon name="tidy" />}
            label={t('menu.tidyChildren')}
            subtitle={t('menu.tidyChildrenHint')}
            disabled={!tidyTarget}
            onClick={() => {
              if (tidyTarget) tidyChildrenOfMarriage(tidyTarget);
              setOpen(false);
            }}
          />
          {/* 學怎麼用:在這個個案上帶著做一次、按主題查的說明手冊(1.6.0);「支持」從工具列收進這裡 */}
          <MenuDivider />
          <MenuItem
            icon={<Icon name="route" />}
            label={t('menu.guidedTour')}
            onClick={() => {
              setOpen(false);
              useGenogramStore.getState().setTourActive(true);
            }}
          />
          <MenuItem
            icon={<Icon name="book" />}
            label={t('menu.manual')}
            onClick={() => {
              setOpen(false);
              useGenogramStore.getState().setShowTutorial(true);
            }}
          />
          <MenuItem
            icon={<Icon name="settings" />}
            label={t('menu.settings')}
            onClick={() => {
              setOpen(false);
              setSettingsOpen(true);
            }}
          />
          <MenuItem
            icon={<Icon name="heart" />}
            label={t('menu.support')}
            onClick={() => {
              setOpen(false);
              setSupportOpen(true);
            }}
          />
          <MenuDivider />
          <MenuInfo>{t('editor.lastModified', { time: lastModified })}</MenuInfo>
        </div>
      )}
      {galleryOpen && (
        <Suspense fallback={null}>
          <SymbolGallery onClose={() => setGalleryOpen(false)} />
        </Suspense>
      )}
      {aboutOpen && <AboutDialog onClose={() => setAboutOpen(false)} />}
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
      {supportOpen && <SupportDialog onClose={() => setSupportOpen(false)} />}
      {quickBuildOpen && (
        <Suspense fallback={null}>
          <QuickBuildDialog onClose={() => setQuickBuildOpen(false)} />
        </Suspense>
      )}
      {kinshipOpen && (
        <Suspense fallback={null}>
          <KinshipDialog onClose={() => setKinshipOpen(false)} />
        </Suspense>
      )}
      {scalePickerOpen && (
        <Suspense fallback={null}>
          <ScalePickerDialog
            onPick={(id) => {
              setScalePickerOpen(false);
              setActiveScaleId(id);
            }}
            onClose={() => setScalePickerOpen(false)}
          />
        </Suspense>
      )}
      {exportOpen && (
        <ExportDialog
          defaultTab="image"
          defaultCaseId={currentCase?.id}
          onClose={() => setExportOpen(false)}
        />
      )}
      {activeScaleId && (() => {
        const scale = getScale(activeScaleId);
        if (!scale) return null;
        return (
          <ScaleDialog
            scale={scale}
            onClose={() => setActiveScaleId(null)}
          />
        );
      })()}
    </div>
  );
}

function formatDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

function MenuItem({
  icon,
  label,
  shortcut,
  subtitle,
  disabled,
  onClick,
}: {
  icon: React.ReactNode;
  label: React.ReactNode;
  shortcut?: string;
  subtitle?: string;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      style={{
        display: 'flex',
        alignItems: 'center',
        width: '100%',
        padding: '8px 10px',
        background: 'transparent',
        border: 'none',
        borderRadius: 4,
        cursor: disabled ? 'not-allowed' : 'pointer',
        color: disabled ? '#c7c7cc' : '#1d1d1f',
        fontSize: 13,
        fontFamily: 'inherit',
        textAlign: 'left',
        gap: 8,
      }}
      onMouseEnter={(e) => {
        if (!disabled) e.currentTarget.style.background = '#f0f0f5';
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = 'transparent';
      }}
    >
      <span style={{ width: 18, display: 'inline-flex', justifyContent: 'center', color: '#3a3a3c' }}>{icon}</span>
      <span style={{ flex: 1 }}>{label}</span>
      {shortcut && (
        <span style={{ color: '#86868b', fontSize: 11 }}>{shortcut}</span>
      )}
      {subtitle && (
        <span
          style={{
            color: '#c7c7cc',
            fontSize: 10,
            fontStyle: 'italic',
          }}
        >
          {subtitle}
        </span>
      )}
    </button>
  );
}

function MenuDivider() {
  return (
    <div
      style={{
        height: 1,
        background: '#e5e4e7',
        margin: '4px 4px',
      }}
    />
  );
}

function MenuInfo({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        padding: '6px 10px',
        fontSize: 11,
        color: '#86868b',
      }}
    >
      {children}
    </div>
  );
}



const alertBtnStyle: React.CSSProperties = {
  padding: '4px 10px',
  fontSize: 12,
  background: 'rgba(255,255,255,0.7)',
  border: '1px solid rgba(0,0,0,0.12)',
  borderRadius: 6,
  cursor: 'pointer',
  fontFamily: 'inherit',
  color: 'inherit',
  flexShrink: 0,
};

const hamburgerBtnStyle: React.CSSProperties = {
  width: 28,
  height: 24,
  padding: 0,
  background: 'transparent',
  border: 'none',
  borderRadius: 4,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontFamily: 'inherit',
};




/** 遮蔽常駐指示(2026-08-27 決議)——
 *  遮蔽設定現在會被記住,所以「今天開著遮蔽」必須看得見,
 *  否則反過來變成「想看全部卻不知道為什麼看不到」。 */
function PrivacyMaskBadge() {
  const t = useT();
  const privacyEnabled = useGenogramStore((s) => s.privacyEnabled);
  const privateFields = useGenogramStore((s) => s.privateFields);
  // Inspector 拖到左側時,ViewToolbar 也會移到左下角 —— 徽章換邊,別疊在縮放鈕上(審查時發現的)
  const inspectorSide = useGenogramStore((s) => s.inspectorSide);
  const n = Object.values(privateFields).filter(Boolean).length;
  if (!privacyEnabled || n === 0) return null;
  return (
    <div
      title={t('privacyBadge.tooltip')}
      style={{
        position: 'absolute',
        ...(inspectorSide === 'left' ? { right: 12 } : { left: 12 }),
        bottom: 12,
        zIndex: 40,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '5px 12px',
        background: '#fff7e8',
        border: '1px solid #e8cfa0',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 500,
        color: '#8a5a00',
        pointerEvents: 'auto',
        userSelect: 'none',
      }}
    >
      <Icon name="lock" size={13} />
      {t('privacyBadge.masking', { n })}
    </div>
  );
}


/** 圈成同住(2026-08-27 決議)—— 同住圈符號在圖例上架很久,卻沒有任何建立入口。
 *  框選 ≥2 人時浮出,一鍵接現成的 addHousehold。 */
function HouseholdQuickAction() {
  const t = useT();
  const selectedPersonIds = useGenogramStore((s) => s.selectedPersonIds);
  const addHousehold = useGenogramStore((s) => s.addHousehold);
  if (selectedPersonIds.length < 2) return null;
  return (
    <button
      onClick={() => addHousehold(selectedPersonIds)}
      title={t('household.createTip')}
      style={{
        position: 'absolute',
        top: 64,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 40,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '7px 16px',
        background: '#ffffff',
        border: '1px solid #007aff',
        borderRadius: 999,
        boxShadow: '0 4px 14px rgba(0,0,0,0.12)',
        fontSize: 13,
        fontWeight: 600,
        color: '#007aff',
        cursor: 'pointer',
        fontFamily: 'inherit',
      }}
    >
      <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden>
        <circle cx={8} cy={8} r={6.2} fill="rgba(0,122,255,0.08)" stroke="#007aff" strokeWidth={1.6} strokeDasharray="3 2.2" />
      </svg>
      {t('household.create', { n: selectedPersonIds.length })}
    </button>
  );
}
