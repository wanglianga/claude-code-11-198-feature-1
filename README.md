# 公开听证字幕 · 现场侧屏与发行站（React + TypeScript + Vite）

面向听证现场与公众的字幕工程。当前交付包含两个入口：

| 入口 | 页面 | 说明 |
| --- | --- | --- |
| `/`（`dist/index.html`） | **听证现场侧屏 · 实时跟随**（本题修订对象） | 操作员按版次（A 历史 / B 更正）与议程（交通 / 照明 / 无障碍）回放 192 秒测试音轨；侧屏只依据**媒体实际播放位置**与**当前公开版**显示该时刻所属原始时段的获准原话，空档固定显示「此处暂无公开字幕」。 |
| `/side.html` | 现场侧屏（等价别名） | 与 `/` 同一构建入口，供按路径验收/书签使用。 |
| `/publication.html` | 公开阅读目录（0-1 冻结主任务） | 两版三区共 192 个原编号槽位的完整列表与资格状态，保留原有两阶段验收 `npm run verify`。 |

历史 **A 版**与当前 **B 版**各含 **交通 / 照明 / 无障碍**三个议程，每议程 **32 个原编号 2 秒时段**（全版 96 条，时间轴连续：交通 1–32 号 / 0–64 秒，照明 33–64 号 / 64–128 秒，无障碍 65–96 号 / 128–192 秒）。发布管线依据内部来稿的 `public` 资格与现行公开策略生成公开目录；**未批准、被撤回的位置一律 `text:""`，内审标注及其子内容永不进入公开目录或侧屏数据通道**。

> 本题（现场侧屏修订）的完整场景脚本、逐步结果、180ms 边界测量、传输预算与泄露扫描记录见 **[`docs/sidecheck/VERIFICATION.md`](docs/sidecheck/VERIFICATION.md)** 与机器可读的 [`docs/sidecheck/report.json`](docs/sidecheck/report.json)、`docs/sidecheck/screenshots/`。

## 1. 本次修订解决的问题

旧台侧屏在播放位置进入空档时，用「不晚于当前时刻的最后一条」回填，把上一句挂在侧屏上；切版/定位后还可能用旧版条目填空。修订后的判定只有一条规则（`src/SideScreen.tsx`）：

```ts
const slot = rows.find((row) => row.start <= clock && clock < row.end) ?? null;
const text = slot && slot.text !== '' ? slot.text : '此处暂无公开字幕';
```

- 获准文字只在自己的原始 `[start, end)` 时段内出现；槽位留空或时钟不属于任何时段 → 显示「此处暂无公开字幕」，**不回退上一句、不跨条悬挂**。
- 切版/切议程立即丢弃旧视图并按 `版次-议程` key 重新载入；渲染只认当前 key 的数据，**切版与定位后不可能以旧版条目填空**。
- `requestAnimationFrame` 每帧同步媒体时钟，并监听 `seeked/seeking/timeupdate`；三次实跑越过 66 秒边界的侧屏切换偏差为 **+22 / +26 / +33ms（≤180ms）**。
- 每次只取当前「版次×议程」一个字幕文件，会话内去重；规定场景（导航→A 交通→A 照明定位 64.25/66.25→切 B→定位 72.25/68.25/64.25→B 从 65.55 实播约 0.9s）的字幕响应体合计 **16 865 B = 16.47 KiB（≤25 KiB）**，测试媒体另计。
- 侧屏 DOM、实际响应体、`dist/captions/` 磁盘文件与构建 JS 均不含未公开/撤回原话及内审批注（详见验证记录第 5 节）。

规定定点语义（更正策略 `materials/policy-next.json`）：

- 第 **34** 条：A、B 原件均 `public:false` → 两版照明 66–68 秒均为空档；
- 第 **35** 条：仅 B 版被策略 `editionDenied` 收回 → B 照明 68–70 秒为空档；A 版仍按当时资格显示原批准文字；
- 第 **37** 条：B 原件 `public:false` → B 照明 72–74 秒为空档；A 版仍公开；
- 第 **33** 条：A、B 均获准但文字不同，64–66 秒分别显示**当版原话**（A：「站台照明，公开第 33 条。……」；B：「站台照明，B版正式更正。……」）；
- 第 **17** 条：策略全局撤回 → A/B 交通 32–34 秒均留空。

## 2. 本地启动

要求 Node 22（题环境固定 `/opt/node-22/bin/node`、npm 10.9.2，依赖已锁定 `package-lock.json`，npm 源为 `https://registry.npmmirror.com`）。

```bash
npm ci                                  # 安装依赖（含 Playwright，仅验收用）

# 方式 A：构建后用项目自带 Python 静态服务器托管 dist（验收脚本同款，支持 WAV Range）
CAPTION_POLICY=materials/policy-next.json npm run build
npm run serve:dist                      # http://127.0.0.1:8765  → 根路径即现场侧屏

# 方式 B：开发服务器（源码 + public/ 直出）
npm run dev                             # http://127.0.0.1:5173/  → 现场侧屏
```

策略选择（构建期由 `prepare.mjs` 读取，默认已是更正版 `materials/policy-next.json`）：

```bash
npm run build                                                       # 默认 policy-next（当前公开版）
CAPTION_POLICY=materials/policy.json npm run build                  # 初版空策略（无撤回）
npm run publish:initial                                             # 同上的快捷脚本
npm run publish:correction                                          # 显式更正版
```

`npm run build` 会先清空并重建 `public/captions/`，再由 Vite 多入口构建到 `dist/`；构建确定性、无时间戳/随机字段。

## 3. 测试账号

**无。** 本站为公开静态资料与现场侧屏，不需要登录、没有任何测试账号或密钥；所有数据来自公开字幕 JSON 与本地无声测试音轨 `replay.wav`（192 秒、8 kHz 单声道）。

## 4. 验证方式与实际结论

所有结论均为 2026-12-11 在本容器内实际执行所得（Playwright 1.65.1 + 缓存 Chromium 1255，820×700 全新上下文）。

### 4.1 现场侧屏规定场景（本题验收）

```bash
npm run verify:side     # = 更正策略构建 + node scripts/sidecheck.mjs（自启 :8903 静态服务器）
# 或已构建后：npm run sidecheck
```

`scripts/sidecheck.mjs` 独立重算资格并严格执行题目脚本，断言：七个定点文字/空档、切版后 400ms 持续空档、播放越 66 秒的 ±180ms 时钟偏差（三次实跑 +22/+26/+33ms）、字幕响应体 ≤25 KiB（实测 16.47 KiB）、DOM/响应/磁盘/产物零泄露。最近一次 `npm run verify:side` 运行 **退出码 0、`failures: []`**，产物：

- `docs/sidecheck/report.json`（逐检查点、rAF 帧轨迹、文案变更时刻、传输明细）
- `docs/sidecheck/screenshots/00..08-*.png`（各阶段截图）
- `docs/sidecheck/VERIFICATION.md`（完整记录，含对附件旧台缺陷的同脚本基线对照）

### 4.2 公开阅读目录两阶段回归（0-1 交付）

```bash
npm run verify          # 自动两次构建（初版 policy.json / 更正 policy-next），各起空缓存 820×700
                        # Chromium 新会话走两版三区共 12 个视图，独立重算并扫描泄露
```

最近一次运行 **退出码 0，全部断言通过**：初版公开 167 条/留空 25，更正后公开 164 条/留空 28；槽位总数两阶段均为 192；内审批注与各版不允许原话在 DOM 与全部响应体中为零；`materials/*` 与旧单文件命名 `captions/A.json`、`captions/B.json` 均 404。明细见 `docs/verification/report.json`、`docs/verification/bytes-*.json`、`docs/verification/screenshots/` 与 `docs/VERIFICATION.md`。

### 4.3 其他检查

```bash
npm run typecheck       # TypeScript 严格模式（noUnusedLocals 等），通过
```

> 说明：本容器未安装 `docker` CLI，因此未实际构建 Docker 镜像；Dockerfile 中构建阶段的 `npm ci` 与 `CAPTION_POLICY=materials/policy-next.json npm run build` 已在同一 Node 22 环境等价执行通过，运行阶段为 nginx 静态托管。

## 5. 目录与数据流

```
materials/                     # 内部材料（保留内审原件，不发布、不拷入 dist）
  transcripts.json            # 合成内部来稿：public 标记、staff 内审批注、draftHtml 原稿
  policy.json                  # 初版策略（空撤回）——两阶段验收阶段 1 使用
  policy-next.json             # 更正策略：withdrawn=[17]，editionDenied.B=[35]
prepare.mjs                    # 唯一发布管线：资格过滤 + 内审剥离 → public/captions/（默认 policy-next）
public/captions/*.json         # 生成产物：layout.json + A-0..2/B-0..2，每文件 32 槽 {id,start,end,text}
public/replay.wav              # 192s 无声测试音轨（媒体，不计入字幕预算）
index.html                     # 现场侧屏入口（根 /）→ src/side-main.tsx
side.html                      # 现场侧屏别名入口
publication.html               # 公开阅读目录入口 → src/main.tsx（0-1 主任务）
src/SideScreen.tsx             # 侧屏：严格时钟区间判定、切版防护、rAF 时钟、编号轨
src/side-main.tsx / side.css   # 侧屏挂载与深色现场样式
src/App.tsx / api.ts / types.ts / style.css  # 阅读目录（publication.html）
scripts/sidecheck.mjs          # 本题 820×700 场景验收（预算/时序/泄露）
scripts/verify.mjs             # 两阶段两版三区阅读目录验收（导航至 publication.html）
scripts/spotcheck.mjs          # 更正范围定点抽查
serve.py                       # 带 WAV Range 支持的 dist 静态服务器（验收与 serve:dist 使用）
Dockerfile / docker-compose.yml / nginx.conf  # 一键容器化（见第 7 节）
docs/sidecheck/                # 本题验收记录、报告与截图
docs/verification/              # 两阶段验收报告与截图
```

公开数据布局：`layout.json` 为 `{"split":true,"zones":[0,1,2]}`；`A-0/A-1/A-2.json`、`B-0/B-1/B-2.json` 每版每议程 32 个槽位，元素仅 `{id,start,end,text}`，不允许的槽位 `text:""`（编号与起止原样保留，不写任何理由）。

资格规则（`prepare.mjs` 实现，两个验收脚本均独立重算）：槽位同时满足 ① 原件 `public===true`、② `id` 不在策略 `withdrawn`、③ `id` 不在该版 `editionDenied` 时才写入原话，否则留空。

## 6. 字幕变更量账目（更正发行）

以变更后文件内容字节计，仅统计实际新增或内容变化的字幕数据文件；应用代码、录音不计：

| 文件 | 初版字节 | 更正后字节 | 是否变化 |
| --- | ---: | ---: | --- |
| A-0.json | 5747 | 5593 | 是（槽位 17 留空） |
| A-1.json | 5796 | 5796 | 否（34/42/50/58 等本就不公开） |
| A-2.json | 5867 | 5867 | 否 |
| B-0.json | 5747 | 5593 | 是（槽位 17 留空） |
| B-1.json | 5639 | 5476 | 是（槽位 35 收回；34/37 等本就不公开） |
| B-2.json | 5867 | 5867 | 否 |
| layout.json | 30 | 30 | 否 |

变化文件合计 5593 + 5593 + 5476 = **16 662 B = 16.27 KiB ≤ 30 KiB**。

侧屏场景的单次会话字幕传输预算是另一本账（只含导航到播放结束实际拉取的三个文件）：A-0 5593 + A-1 5796 + B-1 5476 = **16 865 B = 16.47 KiB ≤ 25 KiB**。

## 7. Docker 一键启动

```bash
# 更正版（docker-compose 默认 CAPTION_POLICY=materials/policy-next.json）
docker compose up --build -d          # http://127.0.0.1:8765/  → 现场侧屏；/publication.html 为阅读目录

# 初版发行
CAPTION_POLICY=materials/policy.json docker compose up --build -d
# 或：docker build --build-arg CAPTION_POLICY=materials/policy-next.json -t hearing-caption .
```

多阶段构建：Node 22-alpine 阶段 `npm ci`（构建期设置 `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`，镜像不含浏览器）并按策略生成 `dist/`；nginx 1.27-alpine 阶段仅托管静态文件。`nginx.conf` 对 `/captions/` 发送 `Cache-Control: no-store` 并 `try_files $uri =404`，保证撤回/更正即时生效；`/` 与 `/publication.html`、`/side.html` 均为真实静态文件。

## 8. 独立静态托管

`dist/` 为纯静态产物（HTML + 带哈希 JS/CSS + JSON + WAV，Vite `base: './'` 相对路径），可直接上传 Nginx、OSS、CDN 等任意静态主机；建议对 `/captions/` 配置 `no-store`。本地也可用 `npm run serve:dist`（Python，默认 8765）或 `npx vite preview --host 127.0.0.1` 托管。
