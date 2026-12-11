# 验收记录

> **2026-12-11 现场侧屏修订追加**：根路径 `/` 已改为「听证现场侧屏」（本题修订对象），本文件记录的两阶段阅读目录验收入口相应改为 `/publication.html`（`scripts/verify.mjs` 已更新，最近一次运行仍退出码 0、零失败）。侧屏规定场景（64.25/66.25/72.25/68.25 定点、65.55 实播越 66 边界 ±180ms、25 KiB 预算、零泄露）的独立验收见 **[`docs/sidecheck/VERIFICATION.md`](../sidecheck/VERIFICATION.md)** 与 `docs/sidecheck/report.json`。

验收时间：2026-12-11，随题容器内执行。运行时：Node 22.14.0、Playwright 1.65.1、缓存内 Chromium（chromium-1255）、Python 3.12 静态服务器。

## 1. 验收方法

入口：`npm run verify`（脚本 `scripts/verify.mjs`）。脚本独立于发布管线重新计算期望结果，依次执行：

1. **初版发布**：以 `materials/policy.json`（空策略）执行 `npm run build` 重建 `dist/`，启动静态服务器，创建 **820×700 空缓存隔离浏览器上下文**（Playwright `newContext`，无存储状态），依次访问两版（A/B）× 三议程（交通/照明/无障碍）共 6 个视图。
2. **更正发布**：以 `materials/policy-next.json`（`withdrawn=[17]`、`editionDenied.B=[35]`）再次构建**同一 `dist/` 目录**，用**另一个全新空缓存上下文**重走同样 6 个视图。

每个视图的断言：

- 渲染 32 个 `<li>` 槽位，`data-id/data-start/data-end` 与内部原件逐槽位一致；
- 资格允许的槽位渲染 `.cue-text` 且文字与原件逐字相等；不允许的槽位渲染 `.cue-empty`、无原话；
- 监听该会话全部 HTTP 响应：响应体按所属版次扫描，内审标记（`内审`、`未公开样本`、`data-audience`、`draftHtml`、`staff`、`sourceMarkup`）与该版不允许原话出现次数均为零；渲染后 DOM 同样扫描为零；
- `materials/transcripts.json`、`materials/policy.json`、`materials/policy-next.json` 以及旧命名 `captions/A.json`、`captions/B.json` 在公开根目录均返回 **404**；`replay.wav` 可访问。

产物：`docs/verification/report.json`（机器可读全量结果）、`bytes-initial.json`、`bytes-corrected.json`、`screenshots/{initial,corrected}/A-{0,1,2}.png` 与 `B-{0,1,2}.png` 共 12 张全页截图。

## 2. 实际结果

脚本退出码 0，`failures: []`，全部断言通过。

| 指标 | 初版 | 更正后 |
| --- | --- | --- |
| 视图数 | 6 | 6 |
| 每视图槽位 | 32 | 32 |
| 公开字幕总量 | **167**（A 84 + B 83） | **164**（A 83 + B 81） |
| 留空槽位 | 25 | 28 |

各视图明细（公开/留空）：

| 视图 | 初版 | 更正后 |
| --- | --- | --- |
| A-0 交通 | 28 / 4 | 27 / 5（17 撤回） |
| A-1 照明 | 28 / 4 | 28 / 4（35 在 A 版保留） |
| A-2 无障碍 | 28 / 4 | 28 / 4 |
| B-0 交通 | 28 / 4 | 27 / 5（17 撤回） |
| B-1 照明 | 27 / 5 | 26 / 6（35 收回） |
| B-2 无障碍 | 28 / 4 | 28 / 4 |

定点复核（`scripts/spotcheck.mjs`，全部 PASS）：

- 初版：A-17、B-17、A-35、B-35 均保留原话；
- 更正：A-17、B-17 留空；B-35 留空；A-35 保留原批准文字，编号 35、起止 68–70 秒不变。

## 3. 撤回范围核对

- 第 17 条（两版交通议程，32–34 秒）：更正后 A、B 文件该槽位 `text:""`，新访客响应与页面均取不到原话——满足“任何历史或当前版都不得再提供原话”。
- 第 35 条（照明议程，68–70 秒）：仅 `B-1.json` 该槽位留空；`A-1.json` 保留当时获准文字——满足“只由 B 版收回，历史 A 版仍以当时获准文字服务”。
- 来稿自身未批准位置（`public:false`：每版 12–13 个槽位）在两阶段始终留空；带 `staff` 内审批注的第 37 条（A 版）等，批注与 `draftHtml` 子内容从未进入公开文件，获准原话正常展示（见 `screenshots/row37-A-1.png` 定点截图与 DOM 读取结果）。

## 4. 变更条目与字节账目

| 文件 | 初版 (B) | 更正后 (B) | 变化原因 |
| --- | ---: | ---: | --- |
| A-0.json | 5747 | 5593 | 槽位 17 留空 |
| B-0.json | 5747 | 5593 | 槽位 17 留空 |
| B-1.json | 5639 | 5476 | 槽位 35 留空 |
| A-1 / A-2 / B-2 / layout | — | — | 字节完全不变 |

实际新增或内容变化的字幕数据文件合计 **16 662 B = 16.27 KiB ≤ 30 KiB**（以变更后文件体积计；应用代码与音轨另计）。

## 5. 其他验证

- **可复现构建**：同一策略连续两次 `npm run build`，`dist/` 全部文件 SHA-256 一致（确定性输出，无时间戳/随机字段）。
- **磁盘全量扫描**：对最终 `dist/` 执行标记扫描，`内审`、`未公开样本`、`data-audience`、`draftHtml`、`sourceMarkup`、`"staff"`、`"public"` 均无命中；逐槽位结构核对 192 槽位零错误，公开文件 schema 严格限定为 `{id,start,end,text}` 四字段。
- **类型检查**：`npm run typecheck`（`tsc --noEmit`，strict）通过。

> 说明：同一句话可能在一版获准、另一版收回（如第 35 条），因此“按字符串全局禁用”不成立；权威安全不变量是**按（版次，编号）槽位**判定资格，验收脚本与磁盘核对均按槽位执行。
