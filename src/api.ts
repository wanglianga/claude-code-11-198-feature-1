import type { CaptionLayout, CueSlot, Edition } from './types';

/**
 * 前端只读取公开目录 captions/ 下的静态 JSON。
 * 公开文件本身已在发布管线中完成资格过滤与内审剥离，
 * 这里不做任何二次拼装，也不存在内部字段可供渲染。
 */
const base = `${import.meta.env.BASE_URL}captions/`;

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function loadLayout(): Promise<CaptionLayout> {
  return fetchJson<CaptionLayout>(`${base}layout.json`);
}

/** 读取某版某议程的 32 个原编号槽位（含留空位置）。 */
export async function loadZone(edition: Edition, zone: number): Promise<CueSlot[]> {
  const layout = await loadLayout();
  const suffix = layout.split ? `-${zone}` : '';
  return fetchJson<CueSlot[]>(`${base}${edition}${suffix}.json`);
}
