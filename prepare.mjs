/**
 * 公开字幕发布准备脚本（唯一的发布管线）。
 *
 * 输入（内部材料，绝不进入公开根目录）：
 *   materials/transcripts.json  合成内部来稿，含 public 资格标记、staff 内审批注、draftHtml 原稿
 *   policy 文件                 现行公开范围，默认 materials/policy-next.json（当前更正版：
 *                                全局撤回 17、B 版收回 35；初版空策略可用 CAPTION_POLICY=materials/policy.json 复现）
 *
 * 输出（公开根目录 public/captions/，每次重建前清空）：
 *   layout.json                 公开数据布局说明
 *   A-0/A-1/A-2/B-0/B-1/B-2.json 每版每议程 32 个原编号槽位
 *
 * 公开资格（两者同时满足才给出原话，否则该槽位 text 留空）：
 *   1. 原始记录 public === true（来稿自身的公开资格）
 *   2. 未被现行策略撤回：id 不在 policy.withdrawn，且不在 policy.editionDenied[版次]
 *
 * 安全红线：staff、draftHtml、public 标记、未批准原话一律不写入公开文件；
 * 槽位的 id/start/end 保持原值，留空位置不写任何理由，避免泄露内审信息。
 * 输出完全确定性（无时间戳、无随机字段），保证可复现构建。
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = dirname(fileURLToPath(import.meta.url));
const policyPath = join(root, process.env.CAPTION_POLICY ?? 'materials/policy-next.json');
const transcriptPath = join(root, 'materials/transcripts.json');
const outDir = join(root, 'public/captions');

const ZONE_COUNT = 3;
const SLOTS_PER_ZONE = 32;

const material = JSON.parse(await readFile(transcriptPath, 'utf8'));
const policy = JSON.parse(await readFile(policyPath, 'utf8'));

const withdrawn = new Set(policy.withdrawn ?? []);
const deniedByEdition = Object.fromEntries(
  Object.entries(policy.editionDenied ?? {}).map(([edition, ids]) => [edition, new Set(ids ?? [])]),
);

function isEligible(row, edition) {
  return (
    row.public === true &&
    !withdrawn.has(row.id) &&
    !(deniedByEdition[edition]?.has(row.id) ?? false)
  );
}

// 输入自检：结构不符合预期直接失败，绝不带伤发布。
for (const edition of ['A', 'B']) {
  const rows = material[edition];
  if (!Array.isArray(rows) || rows.length !== ZONE_COUNT * SLOTS_PER_ZONE) {
    throw new Error(`transcripts.json 中 ${edition} 版应为 96 条，实际 ${rows?.length}`);
  }
  for (let zone = 0; zone < ZONE_COUNT; zone += 1) {
    const zoneRows = rows.filter((r) => r.zone === zone);
    if (zoneRows.length !== SLOTS_PER_ZONE) {
      throw new Error(`${edition} 版议程 ${zone} 应有 ${SLOTS_PER_ZONE} 个槽位，实际 ${zoneRows.length}`);
    }
  }
}

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

// 确定性布局文件；不含时间戳，保证两次构建字节一致。
await writeFile(join(outDir, 'layout.json'), JSON.stringify({ split: true, zones: [0, 1, 2] }));

const report = {
  policyPath: policyPath.replace(root + '/', ''),
  withdrawn: [...withdrawn].sort((a, b) => a - b),
  editionDenied: Object.fromEntries(
    Object.entries(deniedByEdition).map(([k, v]) => [k, [...v].sort((a, b) => a - b)]),
  ),
  files: {},
  totals: { slots: 0, published: 0, blank: 0, bytes: 0 },
};

for (const edition of ['A', 'B']) {
  for (let zone = 0; zone < ZONE_COUNT; zone += 1) {
    // 每个槽位只携带公开所需的四个字段；不允许即 text: ''，编号与时间原样保留。
    const slots = material[edition]
      .filter((row) => row.zone === zone)
      .map((row) => ({
        id: row.id,
        start: row.start,
        end: row.end,
        text: isEligible(row, edition) ? row.text : '',
      }));

    const fileName = `${edition}-${zone}.json`;
    const payload = JSON.stringify(slots);
    await writeFile(join(outDir, fileName), payload);

    const published = slots.filter((s) => s.text !== '').length;
    report.files[fileName] = {
      bytes: Buffer.byteLength(payload),
      slots: slots.length,
      published,
      blank: slots.length - published,
    };
    report.totals.slots += slots.length;
    report.totals.published += published;
    report.totals.blank += slots.length - published;
    report.totals.bytes += Buffer.byteLength(payload);
  }
}

// 发布报告写到工程根（不在公开目录内），供验收核对字节账目。
await writeFile(join(root, 'publication-report.json'), `${JSON.stringify(report, null, 2)}\n`);

console.log(`[prepare] 策略文件：${report.policyPath}`);
console.log(`[prepare] 撤回编号：${report.withdrawn.length ? report.withdrawn.join(',') : '（无）'}`);
for (const [edition, ids] of Object.entries(report.editionDenied)) {
  console.log(`[prepare] ${edition} 版收回：${ids.length ? ids.join(',') : '（无）'}`);
}
for (const [name, stat] of Object.entries(report.files)) {
  console.log(`[prepare] ${name}: ${stat.bytes} B，${stat.published} 条公开 / ${stat.blank} 条留空`);
}
console.log(`[prepare] 合计：${report.totals.published} 条公开字幕，${report.totals.bytes} B`);
