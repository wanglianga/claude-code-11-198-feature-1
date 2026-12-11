/**
 * 现场侧屏 · 题目规定场景的端到端验收（验收员视角）。
 *
 * 严格对应任务脚本（820×700、空缓存新会话 Chromium）：
 *   1. A 版 · 交通（初始视图）→ 切到 照明；
 *   2. A 版照明定位 64.25（第 33 条 A 版原话）、66.25（第 34 条两版均空 → 空档文案）；
 *   3. 保持照明，版次切到 B；
 *   4. B 版依次定位 72.25（第 37 条 B 空）、68.25（第 35 条 B 收回）、64.25（第 33 条 B 更正原话）；
 *   5. B 版从 65.55 真实播放约 0.9 秒，越过 66.0 边界，核对正文/空档与媒体时钟偏差 ≤ 180ms；
 *   6. 统计导航起至播放检查结束的全部字幕响应体字节（上限 25 KiB，测试媒体另计）；
 *   7. 扫描侧屏 DOM、全部实际响应体与公开目录磁盘文件：不得含未公开/撤回原话与内审批注。
 *
 * 默认自启 `python3 serve.py`（托管 dist/，端口 8903）。
 * 可用环境变量覆盖：BASE_URL、TRANSCRIPTS、POLICY、DIST_DIR、OUT_FILE、SHOT_DIR、PORT。
 */
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync as existsSyncSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PORT ?? 8903);
const BASE = (process.env.BASE_URL ?? `http://127.0.0.1:${PORT}/`).replace(/\/?$/, '/');
const AUTO_SERVER = !process.env.BASE_URL;
const TRANSCRIPTS = process.env.TRANSCRIPTS ?? join(root, 'materials', 'transcripts.json');
const POLICY_PATH = process.env.POLICY ?? join(root, 'materials', 'policy-next.json');
const DIST_DIR = process.env.DIST_DIR ?? join(root, 'dist');
const OUT_FILE = process.env.OUT_FILE ?? join(root, 'docs', 'sidecheck', 'report.json');
const SHOT_DIR = process.env.SHOT_DIR ?? join(root, 'docs', 'sidecheck', 'screenshots');
const VIEWPORT = { width: 820, height: 700 };
const GAP_TEXT = '此处暂无公开字幕';
const BUDGET_BYTES = 25 * 1024;
const CLOCK_TOLERANCE_MS = 180;

const failures = [];
const notes = [];
const checkpoints = [];
const playbackSummary = {};
const check = (condition, message) => {
  if (!condition) failures.push(message);
};
const note = (message) => notes.push(message);

// ---------- 验收员独立重算公开资格 ----------
const material = JSON.parse(await readFile(TRANSCRIPTS, 'utf8'));
const policy = JSON.parse(await readFile(POLICY_PATH, 'utf8'));
const withdrawn = new Set(policy.withdrawn ?? []);
const deniedByEdition = Object.fromEntries(
  ['A', 'B'].map((ed) => [ed, new Set(policy.editionDenied?.[ed] ?? [])]),
);
const eligible = (edition, row) =>
  row.public === true && !withdrawn.has(row.id) && !deniedByEdition[edition].has(row.id);
const expectedText = (edition, id) => {
  const row = material[edition].find((r) => r.id === id);
  return row && eligible(edition, row) ? row.text : GAP_TEXT;
};

const MARKERS = ['内审', '未公开样本', 'data-audience', 'draftHtml', '"staff"', 'sourceMarkup'];
const staffMarkers = new Set();
const bannedByEdition = { A: new Set(), B: new Set() };
for (const edition of ['A', 'B']) {
  for (const row of material[edition]) {
    if (row.staff) staffMarkers.add(row.staff);
    if (!eligible(edition, row)) bannedByEdition[edition].add(row.text);
    for (const supp of row.supplements ?? []) {
      if (!supp.public) bannedByEdition[edition].add(supp.text);
    }
  }
}
const ALL_BANNED = new Set([...bannedByEdition.A, ...bannedByEdition.B]);
const ALL_MARKERS = [...MARKERS, ...staffMarkers].filter(Boolean);

// ---------- 静态服务器（可选自启） ----------
function startServer() {
  const child = spawn('python3', [join(root, 'serve.py'), '--port', String(PORT)], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`静态服务器启动超时\n${log}`)), 10000);
    const retry = async () => {
      try {
        const res = await fetch(BASE);
        if (res.ok) {
          clearTimeout(timer);
          resolve(child);
        } else {
          setTimeout(retry, 150);
        }
      } catch {
        setTimeout(retry, 150);
      }
    };
    retry();
  });
}

// ---------- 主流程 ----------
let server = null;
if (AUTO_SERVER) {
  if (!existsSyncSync(join(DIST_DIR, 'index.html'))) {
    console.error(`未找到 ${join(DIST_DIR, 'index.html')}，请先以更正策略构建：CAPTION_POLICY=materials/policy-next.json npm run build`);
    process.exit(2);
  }
  server = await startServer();
}

const transfers = [];
const captionBodies = new Map(); // path -> body
let stage = '导航';
let browser;
try {
  browser = await chromium.launch({
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const context = await browser.newContext({ viewport: VIEWPORT }); // 全新上下文 = 空缓存
  const page = await context.newPage();
  await mkdir(SHOT_DIR, { recursive: true });

  page.on('response', async (res) => {
    const url = res.url();
    if (!url.startsWith(BASE)) return;
    const path = url.replace(BASE, '');
    const isCaption = /^captions\/.*\.json(\?.*)?$/.test(path);
    if (isCaption) {
      let buf;
      try {
        buf = await res.body();
      } catch {
        return;
      }
      const body = buf.toString('utf8');
      captionBodies.set(path.split('?')[0], body);
      transfers.push({
        stage,
        path: path.split('?')[0],
        status: res.status(),
        bytes: buf.length,
        cacheControl: res.headers()['cache-control'] ?? '',
      });
    } else if (path === 'replay.wav' || path.startsWith('replay.wav?')) {
      transfers.push({ stage, path: 'replay.wav', status: res.status(), bytes: null, media: true });
    }
  });

  const readRibbon = () =>
    page.evaluate(() => {
      const ribbon = document.querySelector('#ribbon');
      const media = document.querySelector('#media');
      return {
        text: ribbon?.textContent?.trim() ?? null,
        dataTime: ribbon?.getAttribute('data-time') ?? null,
        mediaTime: media ? media.currentTime : null,
        paused: media ? media.paused : null,
      };
    });

  const seekTo = async (seconds) => {
    await page.fill('#time', String(seconds));
    await page.click('#seek');
    await page.waitForFunction(
      (target) => {
        const ribbon = document.querySelector('#ribbon');
        const t = Number(ribbon?.getAttribute('data-time'));
        return Number.isFinite(t) && Math.abs(t - target) <= 0.08;
      },
      seconds,
      { timeout: 4000 },
    );
    await page.waitForTimeout(120); // 让一次 rAF/渲染落定
    return readRibbon();
  };

  const shot = async (name) => {
    await page.screenshot({ path: join(SHOT_DIR, `${name}.png`) }).catch(() => {});
  };

  const record = (name, action, target, observed, expected, extra = {}) => {
    const ok = observed.text === expected;
    check(ok, `[${name}] 侧屏文字应为 ${JSON.stringify(expected)}，实际 ${JSON.stringify(observed.text)}（媒体时钟 ${observed.mediaTime}）`);
    if (target != null && observed.mediaTime != null) {
      const drift = Math.abs(observed.mediaTime - target);
      check(drift <= 0.25, `[${name}] 定位后媒体时钟偏差过大：目标 ${target}，实际 ${observed.mediaTime}`);
    }
    checkpoints.push({ name, action, target, observed, expected, ok, ...extra });
    console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}：t=${observed.mediaTime?.toFixed(3)} 侧屏=${JSON.stringify(observed.text)}`);
  };

  // 页面内高精度帧记录器（rAF 采样 + 文案变更观察）
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#ribbon,#media,#time,#seek,#edition,#zone', { timeout: 8000 });
  await page.waitForSelector('main[data-ready="A-0"]', { timeout: 8000 });
  await page.evaluate(() => {
    const media = document.querySelector('#media');
    const ribbon = document.querySelector('#ribbon');
    window.__sideTrace = { frames: [], changes: [] };
    let lastText = ribbon ? ribbon.textContent.trim() : null;
    const observer = new MutationObserver(() => {
      const text = ribbon ? ribbon.textContent.trim() : null;
      if (text !== lastText) {
        lastText = text;
        window.__sideTrace.changes.push({ mediaTime: media.currentTime, text });
      }
    });
    observer.observe(ribbon, { childList: true, characterData: true, subtree: true });
    const loop = () => {
      window.__sideTrace.frames.push({
        t: media.currentTime,
        text: ribbon.textContent.trim(),
        dataTime: ribbon.getAttribute('data-time'),
      });
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });

  const initial = await readRibbon();
  note(`初始视图 A/交通 t=${initial.mediaTime} 侧屏=${JSON.stringify(initial.text)}`);
  await shot('00-initial-A-traffic');

  // ---- 步骤 1：A 版交通 → 照明 ----
  stage = 'A-进入照明';
  await page.selectOption('#zone', '1');
  await page.waitForSelector('main[data-ready="A-1"]', { timeout: 8000 });
  await page.waitForTimeout(200);
  await shot('01-A-lighting-ready');

  // ---- 步骤 2：A 照明 64.25 → 第 33 条 A 版原话 ----
  stage = 'A-定位64.25';
  let obs = await seekTo(64.25);
  record('A/照明@64.25 第33条当版原话', 'seek', 64.25, obs, expectedText('A', 33), { id: 33 });
  await shot('02-A-64.25-cue33');

  // ---- 步骤 3：A 照明 66.25 → 第 34 条两版均空 → 空档文案 ----
  stage = 'A-定位66.25';
  obs = await seekTo(66.25);
  record('A/照明@66.25 第34条空档', 'seek', 66.25, obs, GAP_TEXT, { id: 34 });
  check(!obs.text?.includes(material.A.find((r) => r.id === 33).text.slice(0, 12)),
    'A@66.25 空档不得悬挂第 33 条上一句');
  await shot('03-A-66.25-gap34');

  // ---- 步骤 4：保持照明，切 B（时钟仍在 66.25）→ 第 34 条 B 同样为空 ----
  stage = '切版A→B';
  await page.selectOption('#edition', 'B');
  await page.waitForSelector('main[data-ready="B-1"]', { timeout: 8000 });
  // 切版后连续观察 400ms，确认不会用旧版/旧条目填空
  const switchSamples = [];
  for (let i = 0; i < 8; i += 1) {
    await page.waitForTimeout(50);
    switchSamples.push(await readRibbon());
  }
  const switchObs = switchSamples[switchSamples.length - 1];
  record('B/照明切版后@~66.25 第34条空档', 'edition-switch', 66.25, switchObs, GAP_TEXT, { id: 34 });
  check(switchSamples.every((s) => s.text === GAP_TEXT),
    `切版后 400ms 内侧屏必须持续为空档文案，实际序列：${JSON.stringify(switchSamples.map((s) => s.text))}`);
  check(!switchSamples.some((s) => s.text?.includes(material.A.find((r) => r.id === 33).text.slice(0, 12))),
    '切版过程不得出现 A 版第 33 条旧记录文字');
  await shot('04-B-switch-66.25-gap34');

  // ---- 步骤 5：B 依次定位 72.25（第 37 条 B 空）----
  stage = 'B-定位72.25';
  obs = await seekTo(72.25);
  record('B/照明@72.25 第37条为空', 'seek', 72.25, obs, GAP_TEXT, { id: 37 });
  check(!obs.text?.includes(material.A.find((r) => r.id === 37).text.slice(0, 12)),
    'B@72.25 不得用 A 版第 37 条（历史获准）填空');
  await shot('05-B-72.25-gap37');

  // ---- 步骤 6：B 定位 68.25（第 35 条 B 收回）----
  stage = 'B-定位68.25';
  obs = await seekTo(68.25);
  record('B/照明@68.25 第35条B版收回', 'seek', 68.25, obs, GAP_TEXT, { id: 35 });
  check(!obs.text?.includes(material.A.find((r) => r.id === 35).text.slice(0, 12)),
    'B@68.25 不得用 A 版第 35 条（历史获准）填空');
  await shot('06-B-68.25-gap35');

  // ---- 步骤 7：B 定位 64.25 → 第 33 条 B 更正原话（区别于 A）----
  stage = 'B-定位64.25';
  obs = await seekTo(64.25);
  const b33 = expectedText('B', 33);
  const a33 = expectedText('A', 33);
  record('B/照明@64.25 第33条B版原话', 'seek', 64.25, obs, b33, { id: 33 });
  check(b33 !== a33, '夹具数据中 A/B 第 33 条原话应当不同（否则本场景无区分度）');
  check(obs.text === b33 && obs.text !== a33, 'B@64.25 必须显示 B 版更正原话，不得显示 A 版旧原话');
  await shot('07-B-64.25-cue33');

  // ---- 步骤 8：B 从 65.55 真实播放约 0.9s，越过 66 边界 ----
  stage = 'B-播放65.55→越界';
  const prePlay = await seekTo(65.55);
  record('播放前@65.55 仍为 B 第33条正文', 'seek', 65.55, prePlay, b33, { id: 33 });

  await page.evaluate(() => {
    window.__sideTrace.frames.length = 0;
    window.__sideTrace.changes.length = 0;
  });
  const playStartedAt = Date.now();
  await page.evaluate(async () => {
    const media = document.querySelector('#media');
    media.muted = true; // 测试音轨本身无声；静音仅为满足自动播放策略，不影响时钟
    await media.play();
  });
  const nodeSamples = [];
  for (let i = 0; i < 18; i += 1) {
    await page.waitForTimeout(50);
    nodeSamples.push({ wallMs: Date.now() - playStartedAt, ...(await readRibbon()) });
  }
  await page.evaluate(() => document.querySelector('#media')?.pause());
  await page.waitForTimeout(100);
  await shot('08-B-play-cross-66');

  const trace = await page.evaluate(() => window.__sideTrace);
  const frames = trace.frames;
  // 边界偏差分析：以 rAF 帧中首次出现空档文案的媒体时钟为准。
  const around = frames.filter((f) => f.t >= 65.4 && f.t <= 66.8);
  const firstGapFrame = around.find((f) => f.text === GAP_TEXT);
  const lastCueFrame = [...around].reverse().find((f) => f.text === b33);
  const flipMediaTime = firstGapFrame ? firstGapFrame.t : null;
  const flipLagMs = flipMediaTime == null ? null : Math.round((flipMediaTime - 66) * 1000);

  // 逐帧核对：任何一帧的正文/空档都不得超出 180ms 时钟容差。
  const timingViolations = [];
  for (const f of frames) {
    if (f.t < 65.5 || f.t > 66.7) continue;
    const wantGapWindow = f.t >= 66;
    if (f.text === b33 && f.t >= 66 + CLOCK_TOLERANCE_MS / 1000) {
      timingViolations.push({ t: f.t, text: f.text?.slice(0, 12), problem: '越过66边界180ms后仍显示正文' });
    } else if (f.text === GAP_TEXT && f.t < 66 - CLOCK_TOLERANCE_MS / 1000) {
      timingViolations.push({ t: f.t, text: f.text, problem: '早于66边界180ms显示空档' });
    } else if (f.text !== b33 && f.text !== GAP_TEXT) {
      timingViolations.push({ t: f.t, text: f.text, problem: '播放期间出现非当前条目文字' });
    }
  }
  check(flipMediaTime != null, '播放越过 66 秒后侧屏必须切换到空档文案');
  check(flipLagMs != null && Math.abs(flipLagMs) <= CLOCK_TOLERANCE_MS,
    `侧屏切换与 66 秒媒体边界偏差 ${flipLagMs}ms，超过 ±${CLOCK_TOLERANCE_MS}ms`);
  check(timingViolations.length === 0,
    `播放期间正文/空档与媒体时钟偏差超过 180ms：${JSON.stringify(timingViolations.slice(0, 5))}`);
  Object.assign(playbackSummary, {
    startTarget: 65.55,
    durationMs: 900,
    frames: frames.length,
    changes: trace.changes,
    lastCueFrameTime: lastCueFrame?.t ?? null,
    firstGapFrameTime: flipMediaTime,
    flipLagMs,
    timingViolations,
    nodeSamples,
  });
  note(`边界切换：末帧正文 t=${lastCueFrame?.t?.toFixed(3)}，首帧空档 t=${flipMediaTime?.toFixed(3)}，偏差 ${flipLagMs}ms`);
  note(`播放采样 ${nodeSamples.length} 次；帧记录 ${frames.length} 帧；文案变更 ${trace.changes.length} 次`);

  // ---- 步骤 9：传输预算 ----
  const captionBytesTotal = transfers
    .filter((t) => t.path.endsWith('.json') && !t.media)
    .reduce((sum, t) => sum + (t.bytes ?? 0), 0);
  check(captionBytesTotal <= BUDGET_BYTES,
    `导航至播放结束字幕响应体合计 ${captionBytesTotal} B = ${(captionBytesTotal / 1024).toFixed(2)} KiB，超过 25 KiB`);
  note(`字幕响应体合计 ${captionBytesTotal} B（${(captionBytesTotal / 1024).toFixed(2)} KiB），上限 25 KiB`);

  // ---- 步骤 10：泄露扫描（DOM + 实际响应体）----
  const domHtml = await page.content();
  for (const marker of ALL_MARKERS) {
    check(!domHtml.includes(marker), `侧屏 DOM 含内审批注/标记 ${marker}`);
  }
  for (const banned of ALL_BANNED) {
    check(!domHtml.includes(banned), `侧屏 DOM 含未公开/撤回原话：${banned.slice(0, 24)}…`);
  }
  for (const [path, body] of captionBodies) {
    for (const marker of ALL_MARKERS) {
      check(!body.includes(marker), `字幕响应 ${path} 含内审批注/标记 ${marker}`);
    }
    const editionMatch = path.match(/captions\/([AB])-\d+\.json$/);
    const scanSets = editionMatch ? [bannedByEdition[editionMatch[1]]] : [ALL_BANNED];
    for (const set of scanSets) {
      for (const banned of set) {
        check(!body.includes(banned), `字幕响应 ${path} 含不允许原话：${banned.slice(0, 24)}…`);
      }
    }
  }

  // ---- 步骤 11：公开目录磁盘兜底扫描（访客可取得的全部公开文件）----
  const captionsDir = join(DIST_DIR, 'captions');
  if (existsSyncSync(captionsDir)) {
    const files = readdirSync(captionsDir).filter((n) => n.endsWith('.json'));
    for (const name of files) {
      const body = await readFile(join(captionsDir, name), 'utf8');
      for (const marker of ALL_MARKERS) {
        check(!body.includes(marker), `公开磁盘文件 captions/${name} 含内审批注/标记 ${marker}`);
      }
      const editionMatch = name.match(/^([AB])-\d+\.json$/);
      const sets = editionMatch ? [bannedByEdition[editionMatch[1]]] : [ALL_BANNED];
      for (const set of sets) {
        for (const banned of set) {
          check(!body.includes(banned), `公开磁盘文件 captions/${name} 含不允许原话：${banned.slice(0, 24)}…`);
        }
      }
    }
  }

  await context.close();
} catch (err) {
  failures.push(`验收脚本异常：${err?.stack ?? err}`);
} finally {
  await browser?.close().catch(() => {});
  if (server) server.kill('SIGTERM');
}

// ---------- 报告 ----------
const report = {
  generatedAt: new Date().toISOString(),
  base: BASE,
  viewport: VIEWPORT,
  policy: POLICY_PATH.replace(root + '/', ''),
  transcripts: TRANSCRIPTS.replace(root + '/', ''),
  gapText: GAP_TEXT,
  budgetBytes: BUDGET_BYTES,
  captionBytesTotal: transfers.filter((t) => t.path.endsWith('.json') && !t.media).reduce((s, t) => s + (t.bytes ?? 0), 0),
  clockToleranceMs: CLOCK_TOLERANCE_MS,
  checkpoints,
  playback: playbackSummary,
  transfers,
  notes,
  failures,
  passed: failures.length === 0,
};
await mkdir(dirname(OUT_FILE), { recursive: true });
await writeFile(OUT_FILE, `${JSON.stringify(report, null, 2)}\n`);

console.log('\n===== 现场侧屏场景验收 =====');
for (const n of notes) console.log('·', n);
console.log('传输明细：');
for (const t of transfers) {
  console.log(`  [${t.stage}] ${t.path} ${t.status}${t.bytes != null ? ` ${t.bytes} B` : ' (媒体不计)'}`);
}
if (failures.length) {
  console.error(`\n验收失败 ${failures.length} 项：`);
  for (const f of failures) console.error(' -', f);
  console.error(`\n报告已写入 ${OUT_FILE}`);
  process.exit(1);
}
console.log(`\n全部断言通过：跟随正确 / 公开边界 / ${(report.captionBytesTotal / 1024).toFixed(2)}KiB 预算 / 零泄露。报告：${OUT_FILE}`);
