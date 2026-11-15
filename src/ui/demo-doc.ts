import fixture from '../../fixtures/sample-canvas.json';
import type { CanvasDoc } from '../types/canvas';

/**
 * 演示用的初始画布（fixtures/sample-canvas.json）。
 *
 * 为什么要 as unknown as CanvasDoc：JSON 导入会把 'rect' 推成 string，
 * 而契约里它是 'rect' | 'ellipse' | 'diamond' 的字面量联合。这份 fixture 本来就
 * 是给契约测试当 ground truth 用的，形状由 fixtures/expected-digests.json 保证。
 */
export function loadDemoDoc(): CanvasDoc {
  return structuredClone(fixture) as unknown as CanvasDoc;
}
