# 现场侧屏修订 · 规定场景验收记录

- 日期：2026-12-11（本隔离容器内实际执行）
- 对象：`/` 现场侧屏（`index.html` → `src/side-main.tsx` → `src/SideScreen.tsx`），更正策略 `materials/policy-next.json`
- 环境：Node 22.14.0 / npm 10.9.2 / Playwright 1.65.1 / Chromium 1255（`/home/node/.cache/ms-playwright/chromium-1255`，与 Playwright 1.65.1 锁定修订一致）
- 视口：**820×700**；每个阶段使用全新 BrowserContext（等价空缓存新会话）
- 结论：**题目规定的跟随、公开边界、180ms 时钟偏差、25 KiB 传输预算、零泄露全部通过**。机器可读明细见 [`report.json`](./report.json)，关键节点截图见 [`screenshots/`](./screenshots)。

复现：

```bash
CAPTION_POLICY=materials/policy-next.json npm run build   # 生成更正版 dist/
npm run sidecheck                                        # 自启 python3 serve.py :8903 并跑完整场景
# 或一条命令：
npm run verify:side
```

`scripts/sidecheck.mjs` 是验收员视角的独立脚本：它从 `materials/transcripts.json` 与策略文件**独立重算**每条资格，驱动与题目完全一致的操作序列，并记录 DOM、媒体时钟、rAF 帧轨迹、响应体字节与泄露扫描。

## 1. 修订语义（对照旧台缺陷）

旧实现（附件复现包 `src/main.tsx` 的 scene 1）的判定式为：

```ts
rows.find(r => r.start <= t && t < r.end)?.text
  || rows.filter(r => r.start <= t).at(-1)?.text   // ← 空档时回退到“上一条已开始”
  || '此处暂无公开字幕'
```

且切版瞬间仍用旧 `data.rows` 计算侧屏。实测该旧实现在规定脚本下：A@66.25 悬挂 A 第 33 条；切 B 后 @66.25 悬挂 B 第 33 条；B@72.25 悬挂 B 第 36 条；B@68.25 悬挂 B 第 33 条；65.55 真实播放越过 66 秒后到 66.6 秒仍显示第 33 条（见文末“修订前基线”）。

修订后 `src/SideScreen.tsx` 只保留**严格区间判定**：

```ts
const slot = rows.find((row) => row.start <= clock && clock < row.end) ?? null;
const text = slot && slot.text !== '' ? slot.text : '此处暂无公开字幕';
```

- 不做任何“取上一条”回退；槽位 `text:""`（未批准 / 撤回）或时钟不属于任何槽位 → 固定空档文案「此处暂无公开字幕」。
- 版次 / 议程切换时先把视图置空，数据按 `${edition}-${zone}` key 载入，渲染只认当前 key；带 generation 的 effect 清理与模块级 Promise 去重，杜绝竞态与重复传输。
- 时钟由 `requestAnimationFrame` 每帧同步，并监听 `seeked/seeking/timeupdate`，定位与越界切换的延迟在一帧量级。
- 侧屏 DOM 只渲染当前一条字幕、时钟/编号元信息与不含文字的时段编号轨；不渲染整版原文列表，从界面结构上杜绝跨条/跨版残留。

## 2. 规定操作序列逐步结果（最终一次运行）

| # | 操作 | 媒体时钟实测 | 侧屏实际文字 | 期望 | 结果 |
| --- | --- | ---: | --- | --- | --- |
| 0 | 导航到 `/`，默认 A 版·交通（zone 0） | 0.000 | A 第 1 条获准原话 | 正常载入 A-0 | PASS |
| 1 | 议程切到「照明」，等待 `main[data-ready="A-1"]` | — | 载入 A-1（32 槽，28 公开 / 4 空档） | — | PASS |
| 2 | A 照明定位 64.25 | 64.250 | 「站台照明，公开第 33 条。……反馈统一归入本次公开记录。」 | A 第 33 条当版原话（逐字） | PASS |
| 3 | A 照明定位 66.25 | 66.250 | 此处暂无公开字幕 | 第 34 条两版均空 | PASS（且不含第 33 条上一句） |
| 4 | 保持照明，版次切 A→B，随后连续采样 400ms（8 次） | 66.250 | 8/8 次均为「此处暂无公开字幕」 | 切版后第 34 条空档，不得出现 A/B 旧条目 | PASS |
| 5 | B 定位 72.25 | 72.250 | 此处暂无公开字幕 | 第 37 条 B 版未批准（`public:false`） | PASS（且不含 A 第 37 条历史原话） |
| 6 | B 定位 68.25 | 68.250 | 此处暂无公开字幕 | 第 35 条仅 B 版被策略收回 | PASS（且不含 A 第 35 条历史原话） |
| 7 | B 定位 64.25 | 64.250 | 「站台照明，B版正式更正。……反馈统一归入本次公开记录。」 | B 第 33 条更正原话，且与 A 版逐字不同 | PASS |
| 8 | B 从 65.55 定位并真实播放约 0.9s | 65.55→≈66.4 | 先 B 第 33 条，越 66 边界后切换空档 | 边界偏差 ≤180ms | PASS（见第 3 节） |

第 33 条两版原话差异由数据本身保证（A：「站台照明，**公开第 33 条**。……」；B：「站台照明，**B版正式更正**。……」），脚本同时断言二者不相等且页面文字严格等于各自版本。

## 3. 66 秒边界与 180ms 时钟偏差

播放前定位 65.55，侧屏为 B 第 33 条；脚本在页面内安装 rAF 帧记录器与 `MutationObserver` 文案变更记录，随后以 `muted=true` 调用 `media.play()`（测试音轨为无声 8kHz WAV；静音仅为自动播放策略，不改变时钟），Node 侧每 50ms 采样 18 次（实际播放约 0.9s）。

关键采样（最近一次 `npm run verify:side` 运行，Node 轮询）：

| 墙钟偏移 | 媒体时钟 | 侧屏 |
| --- | ---: | --- |
| +538ms | 65.978 | B 第 33 条正文 |
| +591ms | **66.030** | **此处暂无公开字幕** |
| +644ms | 66.084 | 此处暂无公开字幕 |

高精度帧/变更记录（同一次运行，`report.json` 的 `playback` 字段）：

- 最后一帧正文：媒体时钟 **66.0159s**；
- 第一帧空档：媒体时钟 **66.0328s**，相对 66.0 边界偏差 **+33ms**；
- `MutationObserver` 记录到的唯一一次文案变更发生在媒体时钟 **66.0172s**，新文案即「此处暂无公开字幕」；
- 整个播放窗口 67 帧中无任何一帧出现非当前条目文字，逐帧容差校验（正文不得晚于 66.18s、空档不得早于 65.82s）**零违规**；
- 同一脚本先后三次实际运行的边界偏差分别为 **+22 / +26 / +33ms**，均远小于 180ms；
- 越过空档后文案保持「此处暂无公开字幕」直到播放结束（采样至约 66.4s），没有回挂第 33 条或填入第 36 条。

## 4. 各阶段传输与 25 KiB 预算

统计窗口：从 `page.goto` 导航开始到播放检查结束；只计 `/captions/*.json` 字幕响应**响应体字节**（Playwright `response.body().length`），`replay.wav` 测试媒体另计（其 Range 请求为 206，不计入）。

| 阶段 | 请求 | 状态 | 响应体字节 |
| --- | --- | --- | ---: |
| 导航（默认 A/交通） | `captions/A-0.json` | 200 | 5 593 |
| A 进入照明 | `captions/A-1.json` | 200 | 5 796 |
| 切版 A→B（照明） | `captions/B-1.json` | 200 | 5 476 |
| 播放/元数据 | `replay.wav`（Range） | 206 | 媒体另计 |

**字幕响应体合计 16 865 B = 16.47 KiB ≤ 25 KiB（25 600 B）。** 侧屏每次只载入当前「版次×议程」一个文件，不预取其他议程/版次，也不请求 supplements；模块级去重保证每个文件在会话内只传输一次。

## 5. 公开边界与泄露扫描

脚本按更正策略独立重算资格（`row.public===true` 且 id 不在 `policy.withdrawn=[17]` 且不在 `editionDenied={A:[],B:[35]}`），据此生成按版次区分的禁用原话集合与内审批注标记（`内审`、`未公开样本`、`data-audience`、`draftHtml`、`"staff"`、`sourceMarkup` 及全部 `row.staff` 原文），执行四层扫描，结果均为零：

1. 规定场景结束时的渲染后 DOM（`page.content()`）全局扫描全部禁用原话与标记；
2. 本会话实际取得的每个字幕响应体：版次文件按所属版次扫描（正确处理“A-35 获准 / B-35 收回但文字相同”的同文跨版情况），公共文件扫描全部版次；
3. `dist/captions/` 全部 7 个公开 JSON 磁盘文件兜底扫描；
4. 对构建产物 `dist/assets/*.js` 与三个 HTML 另做 grep：不含任何内审批注标记，也不含任何来稿原话（前端只渲染运行时取回的公开四字段）。

数据边界与题目一致：第 34 条 A/B 原件均 `public:false` → 两版公开文件均 `text:""`；第 35 条 A 版按自身资格保留原话（68–70s）、B 版被策略收回留空；第 37 条 A 版 `public:true` 保留、B 版 `public:false` 留空；第 17 条两版均被全局撤回留空。`staff`/`draftHtml`/`public` 等内部字段从未进入公开文件（`prepare.mjs` 只写 `{id,start,end,text}`）。

## 6. 修订前基线对照（同一脚本对附件旧实现）

对 `/task-input/fixture.zip` 解包后的预置 dist（scene 1 旧台，820×700 空缓存）运行同一套场景脚本，如实记录旧实现行为：

| 检查点 | 旧台实际显示 | 应为 |
| --- | --- | --- |
| A@64.25 第 33 条 | A 第 33 条原话 | A 第 33 条（旧台此处正确） |
| A@66.25 第 34 空档 | **悬挂 A 第 33 条全文** | 此处暂无公开字幕 |
| 切 B 后 @66.25 | **悬挂 B 第 33 条全文** | 此处暂无公开字幕 |
| B@72.25 第 37 空档 | **悬挂 B 第 36 条（70–72s）全文** | 此处暂无公开字幕 |
| B@68.25 第 35 收回 | **回退到 B 第 33 条全文** | 此处暂无公开字幕 |
| B 65.55 播放越 66 | 至媒体 66.6s 仍显示 B 第 33 条，播放期间文案变更 0 次 | 66 边界 ≤180ms 切换空档 |

旧实现该场景字幕传输 18 456 B（18.02 KiB，其公开文件省略留空槽位且额外携带 zone/term 字段），预算本身未超限，但跟随与公开边界失败。修订版在保持更小传输量（16.47 KiB，完整 32 槽位格式）的同时全部断言通过。

## 7. 回归与其他实际验证

- `npm run verify`（0-1 交付的两阶段、两版三区 12 视图验收，已把入口导航改为 `publication.html`）：**退出码 0，全部断言通过、零泄露**；初版公开 167 条/留空 25，更正后 164 条/留空 28；变更文件 `A-0.json 5747→5593`、`B-0.json 5747→5593`、`B-1.json 5639→5476`，合计 16 662 B（16.27 KiB ≤ 30 KiB）。其重新生成的 `docs/verification/report.json` 与截图为最新一次运行产物。
- `npm run typecheck`（严格 TS，含 `noUnusedLocals`）：通过。
- `npm run build`（`node prepare.mjs && vite build`）：通过，产出 `dist/index.html`（侧屏）、`dist/side.html`（等价别名）、`dist/publication.html`（阅读目录）与带哈希资源。
- `/side.html` 别名 Playwright 冒烟（820×700 新上下文）：正常载入 A/交通、`#ribbon` 出字、无 4xx。
- 本容器无 `docker` CLI，**未实际执行 `docker compose build`**；Dockerfile 的构建阶段命令（`npm ci`、`CAPTION_POLICY=materials/policy-next.json npm run build`）已在本容器用同一 Node 22 与锁定依赖等价执行通过，运行阶段仅为 nginx 静态托管 `dist/`（配置见 `nginx.conf`，`/captions/` 发送 `no-store`）。
