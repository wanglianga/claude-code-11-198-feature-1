import { useEffect, useMemo, useState } from 'react';
import { loadZone } from './api';
import { EDITIONS, SLOTS_PER_ZONE, ZONES, type CueSlot, type Edition } from './types';

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; rows: CueSlot[] }
  | { status: 'error'; message: string };

export default function App() {
  const [edition, setEdition] = useState<Edition>('A');
  const [zone, setZone] = useState<number>(0);
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  const viewKey = `${edition}-${zone}`;

  useEffect(() => {
    let cancelled = false;
    setState({ status: 'loading' });
    loadZone(edition, zone)
      .then((rows) => {
        if (!cancelled) setState({ status: 'ready', rows });
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error', message: '字幕暂不可用，请稍后重试' });
      });
    return () => {
      cancelled = true;
    };
  }, [edition, zone]);

  const rows = state.status === 'ready' ? state.rows : [];
  const publishedCount = useMemo(() => rows.filter((r) => r.text !== '').length, [rows]);
  const zoneLabel = ZONES.find((z) => z.value === zone)?.label ?? '';

  return (
    <main data-ready={state.status === 'ready' ? viewKey : ''}>
      <header className="ribbon">
        <div className="ribbon-head-row">
          <div>
            <h1>公开听证记录 · 字幕发行</h1>
            <p>历史 A 版与当前 B 版 · 交通 / 照明 / 无障碍三个议程，每议程 32 个原编号时段</p>
          </div>
          <a className="ribbon-link" href="./index.html">
            现场侧屏 →
          </a>
        </div>
      </header>

      <nav aria-label="版次与议程选择">
        <label>
          发布版
          <select
            id="edition"
            value={edition}
            onChange={(event) => setEdition(event.target.value as Edition)}
          >
            {EDITIONS.map((ed) => (
              <option key={ed} value={ed}>
                {ed} 版
              </option>
            ))}
          </select>
        </label>
        <label>
          议程
          <select id="zone" value={zone} onChange={(event) => setZone(Number(event.target.value))}>
            {ZONES.map((z) => (
              <option key={z.value} value={z.value}>
                {z.label}
              </option>
            ))}
          </select>
        </label>
      </nav>

      <p className="status" role="status">
        {state.status === 'loading' && '等待字幕'}
        {state.status === 'error' && state.message}
        {state.status === 'ready' &&
          `${edition} 版 · ${zoneLabel}：公开 ${publishedCount} 条，留空 ${
            SLOTS_PER_ZONE - publishedCount
          } 条，共 ${SLOTS_PER_ZONE} 个原编号时段`}
      </p>

      <ol id="captions" aria-busy={state.status === 'loading'}>
        {rows.map((slot) => (
          <li
            key={slot.id}
            data-id={slot.id}
            data-start={slot.start}
            data-end={slot.end}
            className={slot.text === '' ? 'cue cue-blank' : 'cue'}
          >
            <div className="cue-meta">
              <span className="cue-id">第 {slot.id} 条</span>
              <time>
                {slot.start}–{slot.end} 秒
              </time>
            </div>
            {slot.text === '' ? (
              <p className="cue-empty">本时段无公开字幕</p>
            ) : (
              <p className="cue-text">{slot.text}</p>
            )}
          </li>
        ))}
      </ol>

      <section className="audio" aria-label="听证录音">
        <h2>听证录音</h2>
        <audio controls preload="none" src="./replay.wav" />
      </section>
    </main>
  );
}
