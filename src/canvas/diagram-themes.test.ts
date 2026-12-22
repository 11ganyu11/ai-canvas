import { describe, expect, it } from 'vitest';
import { applyDiagramTheme, commonTheme, DIAGRAM_THEMES, themeTargets } from './diagram-themes';
import { createCanvasStore } from './store';
import { parseDoc } from './persistence';
import { buildBeautifySpecs } from './tidy';
import { toSvg } from './export';

function graph(mindmap = false) {
  const store = createCanvasStore();
  store.createElements([
    { ref: 'a', type: 'shape', shape: 'rounded', text: '入口', x: 10, y: 20 },
    { ref: 'b', type: 'shape', shape: 'rect', text: '审核', x: 190, y: 20 },
    { ref: 'c', type: 'shape', shape: 'diamond', text: '通过？', x: 380, y: 20 },
    { ref: 'd', type: 'shape', shape: 'ellipse', text: '归档', x: 580, y: 20 },
    { type: 'connector', from: { ref: 'a' }, to: { ref: 'b' }, label: '审核中',
      style: { arrowEnd: !mindmap, strokeStyle: 'dashed', manualRoute: true } },
    { type: 'connector', from: { ref: 'b' }, to: { ref: 'c' }, style: { arrowEnd: !mindmap } },
    { type: 'connector', from: { ref: mindmap ? 'a' : 'c' }, to: { ref: 'd' }, style: { arrowEnd: !mindmap } },
    { type: 'note', x: 80, y: 240, text: '周五前', style: { opacity: 0.8 } },
    { type: 'text', x: 150, y: 380, text: '文档流程', style: { fontSize: 24, fontWeight: 'bold' } },
  ]);
  return store;
}

describe('图表主题', () => {
  it.each(DIAGRAM_THEMES)('$name 按节点含义换色，不改布局，支持持久化、导出和整图撤销', theme => {
    const store = graph();
    const before = store.listElements();
    expect(applyDiagramTheme(store, theme, [])).toBe(9);
    const after = store.listElements();
    const content = (els: typeof before) => els.map(({ style, meta, ...rest }) => rest);
    expect(content(after)).toEqual(content(before));
    expect(after[0]?.style).toMatchObject(theme.root);
    expect(after[1]?.style).toMatchObject(theme.step);
    expect(after[2]?.style).toMatchObject(theme.decision);
    expect(after[3]?.style).toMatchObject(theme.end);
    expect(after[4]?.style).toMatchObject({ stroke: theme.line, manualRoute: true, strokeStyle: 'dashed', arrowEnd: true });
    expect(after[7]?.style).toMatchObject({ ...theme.note, opacity: 0.8 });
    expect(after[8]?.style).toMatchObject({ color: theme.step.color, fontWeight: 'bold', fontSize: 24 });
    expect(parseDoc(store.getDoc())?.elements).toEqual(after);
    expect(toSvg(store.getDoc()).svg).toContain(theme.root.fill);
    expect(applyDiagramTheme(store, theme, [])).toBe(0);
    store.undo();
    expect(store.listElements()).toEqual(before);
    store.redo();
    expect(store.listElements()).toEqual(after);
    store.updateElements(buildBeautifySpecs(after).specs);
    expect(store.getElement(before[0]!.id)?.style.fill).toBe(theme.root.fill);
  });

  it('局部换色保留外部连线和其他节点的样式', () => {
    const store = graph();
    const before = store.listElements();
    const ids = [before[0]!.id, before[1]!.id];
    expect(themeTargets(before, ids)).toEqual([before[0], before[1], before[4]]);
    expect(applyDiagramTheme(store, DIAGRAM_THEMES[2]!, ids)).toBe(3);
    expect(store.getElement(before[5]!.id)).toEqual(before[5]);
    expect(store.getElement(before[2]!.id)).toEqual(before[2]);
    expect(commonTheme(store.listElements())).toBeUndefined();
  });

  it('无箭头思维导图按分支配色，分支连线与节点对应', () => {
    const store = graph(true);
    applyDiagramTheme(store, DIAGRAM_THEMES[3]!, []);
    const els = store.listElements();
    expect(els[1]?.style.fill).not.toBe(els[3]?.style.fill);
    expect(els[4]?.style.stroke).toBe(els[1]?.style.stroke);
    expect(els[6]?.style.stroke).toBe(els[3]?.style.stroke);
    expect(els[6]?.style.arrowEnd).toBe(false);
  });

  it('空画布保存初始主题，手动和助手创建均继承，显式指定颜色优先', () => {
    const theme = DIAGRAM_THEMES[1]!;
    const empty = createCanvasStore();
    empty.setInitialDiagramTheme(theme.id);
    expect(empty.getLog()).toHaveLength(0);
    const store = createCanvasStore({ doc: parseDoc(empty.getDoc())! });
    store.createElements([{ type: 'note', x: 0, y: 0, text: '准备' }], 'agent');
    expect(store.listElements()[0]?.style).toMatchObject(theme.note);
    store.createElements([{ type: 'shape', x: 100, y: 0, shape: 'rect', style: { fill: '#123456', color: '#ffffff' } }]);
    expect(store.listElements()[1]?.style).toMatchObject({ fill: '#123456', color: '#ffffff', diagramTheme: theme.id });
  });

  it('超过 200 个元素也只写一条日志', () => {
    const store = createCanvasStore();
    for (let j = 0; j < 2; j++) {
      store.createElements(Array.from({ length: 110 }, (_, i) => ({ type: 'note', x: i * 100, y: j * 100 })));
    }
    const before = store.listElements();
    expect(applyDiagramTheme(store, DIAGRAM_THEMES[5]!, [])).toBe(220);
    expect(store.getLog()).toHaveLength(3);
    store.undo();
    expect(store.listElements()).toEqual(before);
  });
});
