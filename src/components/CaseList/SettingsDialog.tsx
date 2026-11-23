import { useEffect, useState } from 'react';
import Modal from '../ui/Modal';
import { useT } from '../../i18n';
import { useGenogramStore } from '../../store/genogramStore';
import {
  getComfortLevel,
  onComfortChange,
  setComfortLevel,
} from '../../services/eyeComfort';

/**
 * 設定:四個全域偏好集中在一處(年份顯示 / 案主標示 / 介面語言 / 護眼)。
 * 原本的入口(Tab1 案主塗黑、首頁語言鈕、護眼鈕)都還在,讀寫同一份狀態。
 */
export default function SettingsDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const yearDisplay = useGenogramStore((s) => s.yearDisplay);
  const setYearDisplay = useGenogramStore((s) => s.setYearDisplay);
  const probandStyle = useGenogramStore((s) => s.probandStyle);
  const setProbandStyle = useGenogramStore((s) => s.setProbandStyle);
  const language = useGenogramStore((s) => s.language);
  const setLanguage = useGenogramStore((s) => s.setLanguage);
  const [eye, setEye] = useState(getComfortLevel());
  useEffect(() => onComfortChange(setEye), []);

  return (
    <Modal
      onClose={onClose}
      title={t('settings.title')}
      width={420}
      overlayStyle={{ background: 'rgba(0,0,0,0.5)' }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <Row label={t('settings.yearDisplay')} hint={t('settings.yearHint')}>
          <Segmented
            value={yearDisplay}
            onChange={setYearDisplay}
            options={[
              { value: 'ad', label: t('settings.yearAd') },
              { value: 'roc', label: t('settings.yearRoc') },
            ]}
          />
        </Row>
        <Row label={t('settings.proband')}>
          <Segmented
            value={probandStyle}
            onChange={setProbandStyle}
            options={[
              { value: 'border', label: t('settings.probandBorder') },
              { value: 'traditional', label: t('settings.probandFill') },
            ]}
          />
        </Row>
        <Row label={t('settings.language')}>
          <Segmented
            value={language}
            onChange={setLanguage}
            options={[
              { value: 'zh', label: '中文' },
              { value: 'en', label: 'English' },
            ]}
          />
        </Row>
        <Row label={t('settings.eye')} hint={t('settings.eyeHint')}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={eye}
              aria-label={t('settings.eye')}
              onChange={(e) => setComfortLevel(Number(e.target.value))}
              style={{ flex: 1, accentColor: '#854f0b', cursor: 'pointer' }}
            />
            <span style={{ width: 40, textAlign: 'right', fontSize: 13, fontWeight: 600, color: '#1d1d1f' }}>
              {eye}%
            </span>
          </div>
        </Row>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 20 }}>
        <button
          type="button"
          onClick={onClose}
          style={{
            padding: '8px 20px',
            background: '#0071e3',
            color: '#ffffff',
            border: 'none',
            borderRadius: 8,
            fontSize: 14,
            fontFamily: 'inherit',
            cursor: 'pointer',
          }}
        >
          {t('settings.close')}
        </button>
      </div>
    </Modal>
  );
}

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div style={{ fontSize: 13, fontWeight: 600, color: '#1d1d1f', marginBottom: 6 }}>{label}</div>
      {children}
      {hint && <div style={{ fontSize: 11.5, color: '#86868b', marginTop: 5, lineHeight: 1.4 }}>{hint}</div>}
    </div>
  );
}

/** 分段按鈕:原生 button 組成,選中的有底色 */
function Segmented<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <div
      role="radiogroup"
      style={{ display: 'flex', border: '1px solid #d2d2d7', borderRadius: 9, overflow: 'hidden' }}
    >
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            style={{
              flex: 1,
              padding: '8px 10px',
              border: 'none',
              borderLeft: i === 0 ? 'none' : '1px solid #d2d2d7',
              background: on ? '#0071e3' : '#ffffff',
              color: on ? '#ffffff' : '#1d1d1f',
              fontSize: 13,
              fontFamily: 'inherit',
              fontWeight: on ? 600 : 400,
              cursor: 'pointer',
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
