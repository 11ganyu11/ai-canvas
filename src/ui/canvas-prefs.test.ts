import { describe, expect, it } from 'vitest';
import {
  CANVAS_BG_KEY,
  CANVAS_BG_OPTIONS,
  DEFAULT_CANVAS_BG,
  SHORTCUT_ENTRIES,
  loadCanvasBackground,
  normalizeCanvasBackground,
  saveCanvasBackground,
} from './canvas-prefs';

describe('canvas-prefs · 画布背景偏好存取与容错', () => {
  it('合法值原样保留，非法值回落到默认点阵', () => {
    expect(normalizeCanvasBackground('dots')).toBe('dots');
    expect(normalizeCanvasBackground('grid')).toBe('grid');
    expect(normalizeCanvasBackground('blank')).toBe('blank');
    expect(normalizeCanvasBackground('dark')).toBe(DEFAULT_CANVAS_BG);
    expect(normalizeCanvasBackground(null)).toBe(DEFAULT_CANVAS_BG);
    expect(normalizeCanvasBackground(123)).toBe(DEFAULT_CANVAS_BG);
  });

  it('能正常读写存储并在存储异常时静默兜底', () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
    };
    saveCanvasBackground('grid', storage);
    expect(map.get(CANVAS_BG_KEY)).toBe('grid');
    expect(loadCanvasBackground(storage)).toBe('grid');

    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(() => saveCanvasBackground('blank', broken)).not.toThrow();
    expect(loadCanvasBackground(broken)).toBe(DEFAULT_CANVAS_BG);
  });

  it('选项与快捷键列表非空且无重复值', () => {
    expect(CANVAS_BG_OPTIONS.map((o) => o.value)).toEqual(['dots', 'grid', 'blank']);
    expect(SHORTCUT_ENTRIES.length).toBeGreaterThanOrEqual(8);
  });
});
