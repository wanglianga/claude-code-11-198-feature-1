import { useEffect, useMemo, useRef, useState } from 'react';
import { EDITIONS, SLOTS_PER_ZONE, ZONES, type CueSlot, type Edition } from './types';

/**
 * 现场侧屏（照明议程听证现场）。
 *
 * 与旧台实现的根本区别：
 *  1. 侧屏文字只由「媒体实际时钟 currentTime」落在「当前版次 + 当前议程」
 *     某条字幕自己的原始 [start, end) 区间内决定；区间内槽位文字为空
 *     （未批准 / 撤回）或时钟不属于任何槽位时，一律显示固定空档文案，
 *     绝不回退到上一条已开始的字幕（旧台“把上一句挂在侧屏”的缺陷）。
 *  2. 版次 / 议程切换时立即丢弃旧视图数据并按新 key 重新载入；
 *     渲染只认当前 key 的数据，切版与定位后不可能用旧版条目填空。
 *  3. 数据只有发布管线产出的公开四字段 {id,start,end,text}；
 *     未公开 / 撤回原话与内审批注在公开 JSON 中已被剥离或留空。
 *  4. 时钟用 requestAnimationFrame 持续同步，并响应 seeked/timeupdate，
 *     保证越界切换与媒体时钟偏差远小于 180ms。
 */

const GAP_TEXT = '此处暂无公开字幕';
const base = `${import.meta.env.BASE_URL}captions/`;

// 同一版次/议程文件在一次会话内只取一次（React 严格模式双调用、
// 验收脚本重复监听等情况下也不会产生重复字幕响应）。
const inflight = new Map<string, Promise<CueSlot[]>>();

function loadZoneRows(edition: Edition, zone: number): Promise<CueSlot[]> {
  const key = `${edition}-${zone}`;
  const cached = inflight.get(key);
  if (cached) return cached;
  const promise = fetch(`${base}${edition}-${zone}.json`, { cache: 'no-store' })
    .then((response) => {
      if (!response.ok) throw new Error(`字幕资料 HTTP ${response.status}`);
      return response.json() as Promise<CueSlot[]>;
    })
    .then((rows) =>
      rows.map((row) => ({
        id: Number(row.id),
        start: Number(row.start),
        end: Number(row.end),
        text: typeof row.text === 'string' ? row.text : '',
      })),
    );
  inflight.set(key, promise);
  promise.catch(() => inflight.delete(key)); // 失败后允许重试
  return promise;
}

function formatClock(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const minutes = Math.floor(ms / 60000);
  const secs = Math.floor(ms / 1000) % 60;
  const millis = ms % 1000;
  return `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

interface RibbonState {
  text: string;
  isGap: boolean;
  slot: CueSlot | null;
}

export default function SideScreen() {
  const [edition, setEdition] = useState<Edition>('A');
  const [zone, setZone] = useState<number>(0);
  const viewKey = `${edition}-${zone}`;

  // view 只在对应 key 的数据到达后设置；切换 key 时先置 null，
  // 因此任何中间帧都不会渲染上一版/上一议程的行。
  const [view, setView] = useState<{ key: string; rows: CueSlot[] } | null>(null);
  const [loadError, setLoadError] = useState('');

  const mediaRef = useRef<HTMLVideoElement | null>(null);
  const [clock, setClock] = useState(0);
  const [seekValue, setSeekValue] = useState(0.25);

  // 载入当前版次 + 议程的公开槽位。
  useEffect(() => {
    let cancelled = false;
    setLoadError('');
    setView(null);
    loadZoneRows(edition, zone)
      .then((rows) => {
        if (!cancelled) setView({ key: viewKey, rows });
      })
      .catch(() => {
        if (!cancelled) {
          setView(null);
          setLoadError('公开字幕暂不可用，请稍后重试');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [edition, zone, viewKey]);

  const ready = view?.key === viewKey;
  const rows = ready && view ? view.rows : [];

  // 媒体时钟高频同步：rAF 保证播放越界时当帧即可见；
  // seeked/seeking/timeupdate 覆盖定位与低帧率事件场景。
  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return undefined;
    let raf = 0;
    const sync = () => {
      setClock(media.currentTime);
      raf = requestAnimationFrame(sync);
    };
    raf = requestAnimationFrame(sync);
    const onMediaEvent = () => setClock(media.currentTime);
    media.addEventListener('seeked', onMediaEvent);
    media.addEventListener('seeking', onMediaEvent);
    media.addEventListener('timeupdate', onMediaEvent);
    return () => {
      cancelAnimationFrame(raf);
      media.removeEventListener('seeked', onMediaEvent);
      media.removeEventListener('seeking', onMediaEvent);
      media.removeEventListener('timeupdate', onMediaEvent);
    };
  }, []);

  // 唯一的字幕判定：严格落在某条原始时段内，且该槽位有公开文字。
  // 不做“取上一条”之类的回退 —— 空档就是空档。
  const ribbon: RibbonState = useMemo(() => {
    const slot = rows.find((row) => row.start <= clock && clock < row.end) ?? null;
    if (slot && slot.text !== '') {
      return { text: slot.text, isGap: false, slot };
    }
    return { text: GAP_TEXT, isGap: true, slot };
  }, [rows, clock]);

  const publishedCount = useMemo(() => rows.filter((row) => row.text !== '').length, [rows]);
  const zoneLabel = ZONES.find((item) => item.value === zone)?.label ?? '';

  const seekTo = (value: number) => {
    const media = mediaRef.current;
    if (!media || !Number.isFinite(value)) return;
    const duration = Number.isFinite(media.duration) ? media.duration : Number.MAX_SAFE_INTEGER;
    const target = Math.min(Math.max(value, 0), duration);
    media.currentTime = target;
    setClock(target); // 定位即时反馈；seeked 事件随后用真实时钟校正
  };

  return (
    <main className="side-app" data-ready={ready ? viewKey : ''}>
      <header className="side-header">
        <div className="side-title">
          <span className="side-badge">听证现场侧屏</span>
          <h1>公开听证字幕 · 实时跟随</h1>
        </div>
        <a className="side-archive-link" href={`${import.meta.env.BASE_URL}publication.html`}>
          公开阅读目录
          <span aria-hidden="true">→</span>
        </a>
      </header>

      <nav className="side-nav" aria-label="版次与议程选择">
        <label className="side-field">
          <span>当前公开版</span>
          <select
            id="edition"
            value={edition}
            onChange={(event) => setEdition(event.target.value as Edition)}
          >
            {EDITIONS.map((ed) => (
              <option key={ed} value={ed}>
                {ed} 版{ed === 'A' ? '（历史记录）' : '（更正记录）'}
              </option>
            ))}
          </select>
        </label>
        <label className="side-field">
          <span>听证议程</span>
          <select id="zone" value={zone} onChange={(event) => setZone(Number(event.target.value))}>
            {ZONES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <p className="side-status" id="side-status" role="status">
          {loadError
            ? loadError
            : ready
              ? `${edition} 版 · ${zoneLabel}：已载入 ${SLOTS_PER_ZONE} 个原编号时段，公开 ${publishedCount} 条、空档 ${
                  SLOTS_PER_ZONE - publishedCount
                } 条`
              : `正在载入 ${edition} 版 · ${zoneLabel} 的公开字幕…`}
        </p>
      </nav>

      <section className={`ribbon-stage${ribbon.isGap ? ' is-gap' : ''}`} aria-label="当前字幕">
        <div className="ribbon-meta">
          <span className="ribbon-clock" id="clock" data-clock={clock}>
            媒体时钟 {formatClock(clock)}
          </span>
          <span className="ribbon-slot" id="slot-meta">
            {ribbon.slot
              ? `第 ${ribbon.slot.id} 条 · 原始时段 ${ribbon.slot.start}–${ribbon.slot.end} 秒${
                  ribbon.isGap ? ' · 该时段无公开字幕' : ''
                }`
              : '当前回放位置不在本议程任何原始时段内'}
          </span>
        </div>
        <output
          id="ribbon"
          className="ribbon-text"
          data-time={clock}
          aria-live="polite"
          aria-atomic="true"
        >
          {ribbon.text}
        </output>
      </section>

      <section className="player-panel" aria-label="听证回放">
        <video
          ref={mediaRef}
          id="media"
          className="side-media"
          controls
          preload="metadata"
          src={`${import.meta.env.BASE_URL}replay.wav`}
        />
        <div className="seek-row">
          <label className="side-field seek-field" htmlFor="time">
            <span>回放秒数</span>
            <input
              id="time"
              type="number"
              step="0.25"
              min="0"
              value={seekValue}
              onChange={(event) => setSeekValue(Number(event.target.value))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') seekTo(seekValue);
              }}
            />
          </label>
          <button
            id="seek"
            type="button"
            className="seek-button"
            onClick={() => seekTo(seekValue)}
          >
            定位
          </button>
          <span className="seek-hint">按原始 2 秒时段对齐；播放时字幕随媒体时钟即时切换</span>
        </div>
      </section>

      <section className="slot-rail" aria-label="本议程 32 个原编号时段">
        <div className="slot-rail-head">
          <span>本议程时段编号（实心＝有公开文字，空心＝空档）</span>
          <span className="slot-rail-range">
            {zone * SLOTS_PER_ZONE + 1}–{zone * SLOTS_PER_ZONE + SLOTS_PER_ZONE} 号 ·{' '}
            {zone * SLOTS_PER_ZONE * 2}–{(zone + 1) * SLOTS_PER_ZONE * 2} 秒
          </span>
        </div>
        <div className="slot-grid">
          {rows.map((slot) => {
            const active = ribbon.slot?.id === slot.id;
            return (
              <button
                key={slot.id}
                type="button"
                className={`slot-chip${slot.text === '' ? ' is-blank' : ''}${active ? ' is-active' : ''}`}
                data-slot-id={slot.id}
                title={`第 ${slot.id} 条 · ${slot.start}–${slot.end} 秒${slot.text === '' ? ' · 无公开字幕' : ''}`}
                onClick={() => {
                  setSeekValue(slot.start);
                  seekTo(slot.start);
                }}
              >
                {slot.id}
              </button>
            );
          })}
          {!ready &&
            Array.from({ length: SLOTS_PER_ZONE }, (_, index) => (
              <span key={`pending-${index}`} className="slot-chip is-pending">
                {zone * SLOTS_PER_ZONE + index + 1}
              </span>
            ))}
        </div>
      </section>

      <footer className="side-footer">
        字幕依据媒体实际回放位置与当前公开版逐时段判定：获准文字只在其原始时间段内出现，
        未获准或已撤回的时段一律显示「{GAP_TEXT}」，不悬挂上一句，不跨版次填充。
        侧屏仅读取公开字幕目录中的四字段数据。
      </footer>
    </main>
  );
}
