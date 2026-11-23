// 年齡輸入:接受「45」「40幾」「約45」「?」等寫法,資料仍存數字 + 一個約略標記。
// 圖上只用兩種約略寫法:40+(40幾、40多、約45 都算)與 ?(不詳)。
// 純函式,不碰 store / DOM,方便單元測試。

export type AgeApprox = 'plus' | 'unknown';

export type ParsedAge = { age?: number; approx?: AgeApprox };

const MAX_AGE = 120;

const CN_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

/** 中文數字(0–120 夠用):十、二十、四十五、一百、一百零五。看不懂回 null */
function cnToNumber(s: string): number | null {
  if (!/^[零〇一二兩两三四五六七八九十百]+$/.test(s)) return null;
  let total = 0;
  let rest = s;
  const hundred = rest.indexOf('百');
  if (hundred >= 0) {
    const head = rest.slice(0, hundred);
    const h = head === '' ? 1 : CN_DIGIT[head];
    if (h === undefined) return null;
    total += h * 100;
    rest = rest.slice(hundred + 1).replace(/^零/, '');
    if (rest === '') return total;
  }
  const ten = rest.indexOf('十');
  if (ten >= 0) {
    const head = rest.slice(0, ten);
    const tail = rest.slice(ten + 1);
    const t = head === '' ? 1 : CN_DIGIT[head];
    const u = tail === '' ? 0 : CN_DIGIT[tail];
    if (t === undefined || u === undefined) return null;
    return total + t * 10 + u;
  }
  if (rest.length !== 1) return null;
  const d = CN_DIGIT[rest];
  return d === undefined ? null : total + d;
}

const ABOUT_PREFIX = /^(?:大約|約莫|大概|約|~|about|approx\.?|abt\.?)/i;
const UNIT_RE = '歲|y|yo|yrs?|years?(?:old)?';
const NUM = '(\\d{1,3}|[零〇一二兩两三四五六七八九十百]+)';
const BODY = new RegExp(`^${NUM}(?:${UNIT_RE})?(\\+|幾|多|餘|左右|上下)?(?:${UNIT_RE})?$`, 'i');
const UNKNOWN_WORDS = new Set(['?', '不詳', '未知', '不明', 'unknown']);

/**
 * 解析年齡輸入。回 null = 看不懂;空字串 = 清除(回 {})。
 * 40幾 / 40多 / 40+ / 約45 / ~45 / 45左右 → plus(圖上顯示 40+、45+);? / 不詳 → unknown(age 為 undefined)。
 */
export function parseAgeInput(raw: string): ParsedAge | null {
  // NFKC:全形數字、＋、？、～ 都先轉成半形
  const s = raw.normalize('NFKC').replace(/\s+/g, '');
  if (s === '') return {};
  if (UNKNOWN_WORDS.has(s.toLowerCase())) return { approx: 'unknown' };

  let body = s;
  let about = false;
  const pre = ABOUT_PREFIX.exec(body);
  if (pre) {
    about = true;
    body = body.slice(pre[0].length);
  }
  const m = BODY.exec(body);
  if (!m) return null;
  const age = /^\d+$/.test(m[1]) ? Number(m[1]) : cnToNumber(m[1]);
  if (age === null || age < 0 || age > MAX_AGE) return null;
  const suffix = m[2];
  if (suffix || about) return { age, approx: 'plus' };
  return { age };
}

/** 畫布與輸入框顯示用:40+ / ? / 45;沒有年齡且非不詳回空字串 */
export function formatAgeLabel(age?: number | null, approx?: AgeApprox): string {
  if (approx === 'unknown') return '?';
  if (age === undefined || age === null) return '';
  if (approx === 'plus') return `${age}+`;
  return String(age);
}
