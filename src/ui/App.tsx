import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { createCanvasStore } from '../canvas/store';
import { analyzeCanvas } from '../agent/analysis';
import { deleteSelected as deleteSelectedFrom } from '../canvas/delete-selected';
import { buildHealthNotice, loadDismissedSignature, saveDismissedSignature } from './health-notice';
import { actorIdFor, loadActorName, saveActorName } from './identity';
import { buildMenu, clampMenuPosition, selectionAfterContextMenu, type MenuItem } from './context-menu';
import { duplicateSpecs, reorderZ, zSpecs } from '../canvas/element-ops';
import { buildBeautifySpecs, recenterAnchors } from '../canvas/tidy';
import { fitBounds, screenToWorld, visibleWorldRect, zoomAt } from '../canvas/viewport';
import { findFreeSpot } from '../canvas/placement';
import { clearDoc, type DocBackend } from '../canvas/persistence';
import {
  PROJECTS_KEY,
  docKeyFor,
  logKeyFor,
  makeProjectId,
  readProject,
  removeFromList,
  renameInList,
  touchInList,
  uniqueProjectName,
  writeIndex,
  writeProject,
  saveCurrentProjectId,
  type ProjectMeta,
} from '../canvas/projects';
import { loadChatState, removeChatState, type PersistedChatState } from './chat-storage';
import { SYNC_CHANNEL, createTabSync } from '../canvas/sync';
import { roomFromSearch, syncUrlFromSearch } from '../canvas/http-sync';
import { joinRoom } from '../canvas/room-join';
import { exportJson, exportPng, exportSvg, importJson, pickJsonFile } from './file-ops';
import { subsetDoc } from '../canvas/export';
import { searchElementIds } from '../canvas/text-search';
import {
  ELEMENT_SIZE_DEFAULTS,
  SHAPE_KINDS,
  createEmptyDoc,
  getElementBounds,
  isConnector,
  isGeometric,
  unionBounds,
  type CanvasDoc,
  type CanvasPatch,
  type CanvasElement,
  type CanvasStoreApi,
  type ConnectorElement,
  type CreateElementSpec,
  type ElementId,
  type ElementStyle,
} from '../types/canvas';
import { CanvasView } from './CanvasView';
import { ProjectPanel } from './ProjectPanel';
import {
  ConnectIcon,
  CursorIcon,
  CylinderIcon,
  DiamondIcon,
  EllipseIcon,
  HandIcon,
  HexagonIcon,
  NoteIcon,
  RectIcon,
  RefreshIcon,
  RoundedIcon,
  TextIcon,
  TrashIcon,
  DownloadIcon,
  TriangleIcon,
  RedoIcon,
  UndoIcon,
} from './icons';
import {
  connectIntent,
  DEFAULT_TOOL_MODE,
  TOOL_LABELS,
  TOOL_SHORTCUTS,
  describeToolMode,
  loadToolMode,
  modeForShortcut,
  saveToolMode,
  type ToolMode,
} from './tool-mode';
import { ChatPanel } from './ChatPanel';
import {
  TEXT_COLORS,
  stepFontSize,
  styleUpdates,
  supportsTextStyle,
  textStyleOf,
} from '../canvas/text-style';
import {
  ALIGN_BUTTONS,
  FILL_SWATCHES,
  nextStrokeWidth,
  presetsForAll,
  type StylePreset,
} from '../canvas/style-presets';
import { fitBoxToText } from '../canvas/text-metrics';
import {
  arrowModeOf,
  arrowStyleOf,
  describeArrowMode,
  nextArrowMode,
} from '../canvas/connector-arrow';
import { LogPanel } from './LogPanel';
import { useCanvasState } from './useCanvasState';
import { createDocAutosave, type DocAutosave } from './doc-autosave';
import './styles.css';

/* 右键菜单的估算尺寸。真实值在挂上去之后由 `menuRef` 量，这里只是第一帧的兜底。 */
const MENU_WIDTH = 208;
const MENU_ROW_HEIGHT = 38;
const MENU_PADDING = 16;


const ZOOM_STEP = 1.25;

/** 窄屏（≤980px）侧栏变成浮在画布上的抽屉，默认收起，点「对话」再拉开。 */
const NARROW_PANEL_QUERY = '(max-width: 980px)';

/** 会新建元素的那些模式，按工具栏上的顺序。 */
/**
 * 工具栏「新建元素」那一组按什么顺序排。
 *
 * 从 `SHAPE_KINDS` 派生：契约里加一种形状，这里自动多一个按钮，不用回来改。
 * 以前这个联合散在五个文件里各写一遍，加一种形状要记得改五处，
 * 漏一处就是「能画出来但工具不让建」。
 */
const CREATE_TOOLS = ['text', 'note', ...SHAPE_KINDS] as const;

/** 图标跟模式走。写成表而不是一堆内联 if，加一个模式只用改两行。 */
const TOOL_ICONS: Record<(typeof CREATE_TOOLS)[number], ReactElement> = {
  text: <TextIcon />,
  note: <NoteIcon />,
  rect: <RectIcon />,
  rounded: <RoundedIcon />,
  ellipse: <EllipseIcon />,
  diamond: <DiamondIcon />,
  triangle: <TriangleIcon />,
  hexagon: <HexagonIcon />,
  cylinder: <CylinderIcon />,
};

export interface AppProps {
  backend: DocBackend;
  initialDoc: CanvasDoc;
  /** 上次会话留下的操作日志。它进的是日志，不是撤销栈。 */
  initialLog: readonly CanvasPatch[];
  /** 上次会话留下的对话气泡与 Agent 执行记录（按项目隔离）。 */
  initialChat?: PersistedChatState | null;
  /** 这份画布是从哪儿来的，显示在标题栏上 —— 演示视频里要能一眼看出「刷新还在」。 */
  restoredFrom: 'stored' | 'fallback';
  /** 项目清单。老版本没有它 —— 启动时由 `loadProjectState` 把单画布迁移成第一个项目。 */
  initialProjects: ProjectMeta[];
  /** 上次打开的是哪个项目。 */
  initialProjectId: string;
}

export function App({
  backend,
  initialDoc,
  initialLog,
  initialChat,
  restoredFrom,
  initialProjects,
  initialProjectId,
}: AppProps) {
  // store 只建一次。放 useState 的惰性初始化里，别在渲染里直接 createCanvasStore()，
  // 那样每次渲染都会把画布清空重建。
  const [store] = useState<CanvasStoreApi>(() =>
    createCanvasStore({ doc: initialDoc, log: initialLog, actor: actorIdFor(loadActorName()) }),
  );
  const [currentChat, setCurrentChat] = useState<PersistedChatState | null>(() => initialChat ?? null);
  const { doc, selection } = useCanvasState(store);

  const shellRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [saved, setSaved] = useState(false);
  /**
   * 画布体检提示 —— 不经过模型，自己算、自己弹。
   *
   * ⭐️4 要的是「主动发现」，而原来只在提示词里把结论递给模型：模型忙别的就不提，
   * 用户永远不知道画布上有两个框叠着。这里直接拿同一个 `analyzeCanvas` 算一遍，
   * 有事先说，没有就一条都不出现（`buildHealthNotice` 返回 null）。
   */
  const health = useMemo(() => buildHealthNotice(analyzeCanvas(doc.elements)), [doc.elements]);
  /** 用户点过「先不管」的那批问题的指纹。同一批不再弹，问题换了就重新弹。 */
  const [dismissedHealth, setDismissedHealth] = useState<string | null>(() => loadDismissedSignature());
  /** 项目清单。每次新建/改名/删除/切换都换一个新数组，ProjectPanel 靠它重画缩略图。 */
  const [projects, setProjects] = useState<ProjectMeta[]>(() => [...initialProjects]);
  const [currentProjectId, setCurrentProjectId] = useState(initialProjectId);
  /** 项目栏展开状态。默认展开 —— 不点开就看不见「新建」，这个功能等于不存在。 */
  const [projectsOpen, setProjectsOpen] = useState(true);
  /**
   * 正在切项目。切的过程中禁掉再点 —— 两次切换交错执行会让 store 里
   * 剩下「A 的文档 + B 的日志」，而界面显示的是 C。
   */
  const [switchingProject, setSwitchingProject] = useState(false);
  /**
   * 自动保存的 stop 函数。切项目前必须**先停掉**再落盘：
   * 那个 effect 的闭包里拿着旧项目的 key，停晚一步，flush 会把新项目的图
   * 写进旧项目的 key 里 —— 两张画布悄悄串成一张。
   */
  const autosaveRef = useRef<DocAutosave | null>(null);

  /** 塞给对话框的一句话（「让它修」用）。token 变了才覆盖输入框。 */
  const [chatDraft, setChatDraft] = useState<{ text: string; token: number } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  // 鼠标现在干什么。存起来是为了刷新之后还在 —— 演示时切到「平移」再刷新，
  // 回来看见又变回「选择」会以为设置没生效。
  const [tool, setTool] = useState<ToolMode>(() => loadToolMode());

  // 「你是谁」——多人协同时日志里用它区分是谁改的。
  // 改名字只影响之后写的记录，已经写下的署名不动（历史不能追认）。
  const [actorName, setActorName] = useState(() => loadActorName());
  const [editingActor, setEditingActor] = useState(false);

  function commitActorName(next: string): void {
    const name = saveActorName(next); // 规范化后的名字由 store 那边再取一次
    setActorName(loadActorName());
    store.setActor(actorIdFor(name));
    setEditingActor(false);
  }

  // 连线是两拍：第一下选起点，第二下选终点。起点先存在这里，
  // 中途切模式、按 Esc、点空白都要把它放掉，否则下次进连线模式
  // 会莫名其妙带着一个上一轮的起点。
  // 侧栏开合。宽屏默认开着；窄屏它是抽屉、会盖住画布，所以默认收起。
  const [panelOpen, setPanelOpen] = useState(
    () => typeof window.matchMedia === 'function' ? !window.matchMedia(NARROW_PANEL_QUERY).matches : true,
  );

  // 窗口缩到窄屏就自动收起抽屉；拉宽不自动展开（用户刚收起可能是故意的）。
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(NARROW_PANEL_QUERY);
    const onChange = () => {
      if (mq.matches) setPanelOpen(false);
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const [connectFrom, setConnectFrom] = useState<ElementId | null>(null);

  // 能调文字的元素（文本 / 便签 / 图形）。连线不算 —— 它的字贴着线画，
  // 字号由线决定，用户没法单独调。
  const textTargets = store
    .getSelection()
    .map((id) => store.getElement(id))
    .filter((el): el is CanvasElement => el !== undefined && supportsTextStyle(el));
  const textStyle = textStyleOf(textTargets[0]?.style);
  /**
   * 能改外观的元素（图形 / 便签 / 文本）：填充、描边、圆角都只对它们有意义。
   * 连线的外观是另一套（线色、粗细、虚实），分开算。
   */
  const paintTargets = store
    .getSelection()
    .map((id) => store.getElement(id))
    .filter((el): el is CanvasElement => el !== undefined && isGeometric(el));

  /** 一次改一批：选了几个改几个，撤销时也是一步退回去。 */
  // 连线的「方向」是另一个维度：它没有文字可调，但「这条线有没有方向」得能改 ——
  // 否则用户想在流程图上去掉一个箭头，只能删了重画。
  const connectorTargets = store
    .getSelection()
    .map((id) => store.getElement(id))
    .filter((el): el is ConnectorElement => el !== undefined && isConnector(el));
  const arrowMode = arrowModeOf(connectorTargets[0]?.style);
  const usablePresets = presetsForAll([
    ...textTargets.map((el) => el.type),
    ...(connectorTargets.length > 0 ? (['connector'] as const) : []),
  ]);
  const firstPaint = paintTargets[0]?.style;
  const connectorWidth = connectorTargets[0]?.style?.strokeWidth ?? 1;
  const connectorRouting = connectorTargets[0]?.routing ?? 'straight';
  /** 连线标签的字号（没设过就用默认 13），样式条上显示哪个看选中的是什么。 */
  const currentFontSize = textTargets.length > 0 ? textStyle.fontSize : (connectorTargets[0]?.style?.fontSize ?? 13);
  function cycleArrow(): void {
    if (connectorTargets.length === 0) return;
    const next = nextArrowMode(arrowMode);
    // style 在 store 里是整块替换，所以每一笔都要带上原来的字段再盖上去。
    store.updateElements(
      connectorTargets.map((el) => ({ id: el.id, patch: { style: { ...el.style, ...arrowStyleOf(next) } } })),
      'user',
    );
  }

  /** 在「柔和曲线 / 圆角折线 / 直线」之间循环切换选中的连线。 */
  function toggleConnectorRouting(): void {
    if (connectorTargets.length === 0) return;
    const next =
      connectorRouting === 'curve'
        ? ('elbow' as const)
        : connectorRouting === 'elbow'
          ? ('straight' as const)
          : ('curve' as const);
    store.updateElements(
      connectorTargets.map((el) => ({ id: el.id, patch: { routing: next } })),
      'user',
    );
  }

  /** 一键整理美化：紧凑贴合文字尺寸 + 确定性排版 + 丝滑曲线/圆角折线 + 6 色分支配色，单条 patch 可一步撤销。 */
  function tidyAndBeautify(): void {
    const { specs } = buildBeautifySpecs(store.listElements());
    if (specs.length === 0) {
      setFileNote('当前画布已经整齐，无需调整');
      return;
    }
    store.updateElements(specs, 'user');
    setFileNote('已整理并美化（紧凑卡片 + 丝滑分支线 + 彩色层次），按 Ctrl+Z 可一步撤销');
  }

  /** 线宽按一下往下一档（1 → 2 → 3 → 1）。连线才用得上。 */
  function cycleStrokeWidth(): void {
    if (connectorTargets.length === 0) return;
    const next = nextStrokeWidth(connectorWidth);
    store.updateElements(
      connectorTargets.map((el) => ({ id: el.id, patch: { style: { ...el.style, strokeWidth: next } } })),
      'user',
    );
  }

  /** 套预设：只把预设关心的字段合并进去，别的样式不动（`styleUpdates` 负责合并）。 */
  function applyPreset(preset: StylePreset): void {
    const targets = preset.kinds.includes('connector') ? connectorTargets : paintTargets;
    if (targets.length === 0) return;
    store.updateElements(styleUpdates(targets, preset.style), 'user');
  }

  function applyTextStyle(style: ElementStyle): void {
    // 连线也能改字号 —— 它没有「盒子」要撑，只需要把 fontSize 写进 style。
    // 颜色和加粗对连线标签没意义，所以只放行字号。
    if (style.fontSize !== undefined && connectorTargets.length > 0) {
      store.updateElements(
        connectorTargets.map((el) => ({ id: el.id, patch: { style: { ...el.style, fontSize: style.fontSize } } })),
        'user',
      );
    }
    if (textTargets.length === 0) return;
    // 改字号之后纯文本元素要跟着长高 —— 否则字撑破了它自己的盒子，
    // 选中的时候就能看见字贴着选区边。图形不改尺寸（那是排版意图）。
    const specs = styleUpdates(textTargets, style).map((spec) => {
      const target = textTargets.find((el) => el.id === spec.id);
      if (target === undefined || !isGeometric(target)) return spec;
      const fontSize =
        typeof spec.patch.style?.fontSize === 'number' ? spec.patch.style.fontSize : textStyleOf(target.style).fontSize;
      const fitted = fitBoxToText({ width: target.width, height: target.height }, target.text, fontSize);
      // 图形也要跟着长：字号一加大，字就从方框里穿出去了（用户截图那种）。
      // 宽度不够先补宽，高度不够再补高；原来的尺寸已经够就不动。
      if (fitted.width === target.width && fitted.height === target.height) return spec;
      return { id: spec.id, patch: { ...spec.patch, width: fitted.width, height: fitted.height } };
    });
    store.updateElements(specs, 'user');
  }


  // 右键菜单。`origin` 是相对画布容器的坐标（不是 client 坐标）——
  // 菜单是画布的子元素，跟着画布走才不会错位。
  // 位置在渲染时才夹一次（`clampMenuPosition`），因为那要用到真实的容器尺寸。
  const [menu, setMenu] = useState<{
    origin: { x: number; y: number };
    size: { width: number; height: number };
    items: MenuItem[];
  } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // 菜单里点了「编辑文字」之后递给 CanvasView 的目标，它接手后回调清空。
  const [editTarget, setEditTarget] = useState<ElementId | null>(null);

  function pickTool(mode: ToolMode): void {
    saveToolMode(mode);
    setTool(mode);
    if (mode !== 'connect') setConnectFrom(null);
  }

  /**
   * 右键菜单。`clickedId` 是 null 表示点在空白处。
   *
   * **先按 `selectionAfterContextMenu` 把选中定下来，再生成菜单** ——
   * 顺序反过来的话，菜单里「删除」针对的还是上一次的选中，
   * 用户右键点一个没选中的元素再点删除，删掉的是别的东西。
   */
  function openMenu(clickedId: ElementId | null, at: { x: number; y: number }): void {
    const next = selectionAfterContextMenu(store.getSelection(), clickedId);
    if (next.join('\u0000') !== store.getSelection().join('\u0000')) store.setSelection(next);

    const targets = next
      .map((id) => store.getElement(id))
      .filter((el): el is NonNullable<typeof el> => el !== undefined);
    const proposed = buildMenu({
      targets,
      elementCount: store.listElements().length,
      canUndo: store.getHistory().length > 0,
    });

    const rect = shellRef.current?.getBoundingClientRect();
    const origin = rect === undefined ? at : { x: at.x - rect.left, y: at.y - rect.top };
    // 菜单还没渲染出来，尺寸只能估。提示文字常常换行，估得偏小 ——
    // 所以挂上去之后有一个 layout effect 会用真实尺寸再夹一次。
    const size = { width: MENU_WIDTH, height: proposed.length * MENU_ROW_HEIGHT + MENU_PADDING };
    setMenu({ origin, size, items: proposed });
  }

  function closeMenu(): void {
    setMenu(null);
  }

  /**
   * 菜单挂上去之后，用真实尺寸把位置再夹一次。
   *
   * 为什么不能一次算准：菜单还没渲染出来，宽度只能按 208 估、每行高度只能按 38 估。
   * 变灰的项会多带一行「为什么点不了」，那行字在 208px 里常常折成两行 ——
   * 于是实际比估计的高几十像素，原本贴着下边缘的菜单就会露出画布外面。
   *
   * 用 `useLayoutEffect` 而不是 `useEffect`：它在浏览器绘制前跑，
   * 所以不会看到菜单先跳一下再回位。
   */
  useLayoutEffect(() => {
    const node = menuRef.current;
    const shell = shellRef.current;
    if (menu === null || node === null || shell === null) return;
    const box = shell.getBoundingClientRect();
    const measured = { width: node.offsetWidth, height: node.offsetHeight };
    if (Math.abs(measured.width - menu.size.width) < 2 && Math.abs(measured.height - menu.size.height) < 2) return;
    if (menu.size.width >= box.width || menu.size.height >= box.height) return; // 本来就没地方放，不用再算
    setMenu({ ...menu, size: measured });
  }, [menu, size]);

  // 菜单位置在渲染时才算：`clampMenuPosition` 要用真实的容器尺寸，
  // 而容器尺寸在 ResizeObserver 里（`size`）。
  const menuAt = menu === null ? null : clampMenuPosition(menu.origin, menu.size, size);

  function runMenuAction(item: MenuItem): void {
    if (item.disabled) return;
    const ids = store.getSelection();
    closeMenu();

    switch (item.id) {
      case 'edit-text': {
        const only = ids[0];
        if (only !== undefined) setEditTarget(only);
        break;
      }
      case 'connect': {
        const only = ids[0];
        if (only !== undefined) {
          pickTool('connect');
          setConnectFrom(only);
        }
        break;
      }
      case 'duplicate': {
        const originals = ids
          .map((id) => store.getElement(id))
          .filter((el): el is NonNullable<typeof el> => el !== undefined);
        if (originals.length === 0) break;
        const patch = store.createElements(duplicateSpecs(originals), 'user');
        // 复制完选中落在新的一份上：接着拖走或者接着复制都顺手。
        const added: ElementId[] = [];
        for (const op of patch.ops) if (op.kind === 'add') added.push(op.element.id);
        store.setSelection(added);
        break;
      }
      case 'bring-front':
      case 'send-back': {
        const changes = reorderZ(store.listElements(), ids, item.id === 'bring-front' ? 'front' : 'back');
        if (changes.length > 0) store.updateElements(zSpecs(changes), 'user');
        break;
      }
      case 'delete':
        if (ids.length > 0) store.deleteElements(ids, 'user');
        break;
      case 'center-line': {
        const anchors = recenterAnchors(store.listElements(), ids);
        if (anchors.length === 0) { setFileNote('选中的连线已经不在了。'); break; }
        store.updateElements(anchors.map((a) => ({ id: a.id, patch: { from: a.from, to: a.to } })), 'user');
        setFileNote(`置中了 ${anchors.length} 条连线。`);
        break;
      }
      case 'select-all':
        store.setSelection(store.listElements().map((el) => el.id));
        break;
      case 'undo':
        store.undo();
        break;
    }
  }

  /**
   * 连线模式点了一个元素。判断逻辑在 `connectIntent` 里（纯函数、有测试），
   * 这里只负责把结果落到 store 上。
   */
  /**
   * 删掉选中的东西。
   *
   * 选中的 id 可能已经不存在了（刚撤销过、导入换了内容、协作里对方删了）。
   * 直接整批交给 `deleteElements` 的话，里面有一个死 id 就会整批拒绝 ——
   * 用户按了 Delete 什么都没发生，只会以为键盘坏了。
   */
  function deleteSelected(): void {
    deleteSelectedFrom(store);
  }

  function connectPick(id: ElementId): void {
    const intent = connectIntent(connectFrom, id);
    if (intent.kind === 'start') {
      setConnectFrom(intent.from);
      return;
    }
    if (intent.kind === 'cancel') {
      setConnectFrom(null);
      return;
    }
    const target = store.getElement(intent.to);
    const source = store.getElement(intent.from);
    if (source === undefined || target === undefined || !isGeometric(source) || !isGeometric(target)) {
      // 元素中途被删了。不当成错误弹东西，静静地把起点放掉就行。
      setConnectFrom(null);
      return;
    }
    // 不写 anchor：进出哪条边是渲染时按几何现算的（见 CONTRACT v2.54），
    // 写死一个反而会让这条线和 AI 连的线在数据上长得不一样。
    try {
      store.createElements([{ type: 'connector', from: { id: intent.from }, to: { id: intent.to } }], 'user');
    } catch (error) {
      // 画布自己会挡非法连线（两个元素不存在、连到连线上）。
      // 走到这里说明是数据层拒绝的，不该让界面炸 —— 记一笔，把起点放掉。
      console.warn('[canvas] 连线没建成', error);
    }
    setConnectFrom(null);
    pickTool(DEFAULT_TOOL_MODE);
  }

  // 导出 / 导入：一次只开一个，关掉的方式和右键菜单一样（点别处 / 滚轮 / Esc）。
  const [fileMenu, setFileMenu] = useState(false);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [exportScope, setExportScope] = useState<'all' | 'selection'>('all');

  /** 打开菜单时按「有没有选中」定默认范围：选了三块的人多半就是想导这三块。 */
  function toggleFileMenu(): void {
    setFileMenu((open) => {
      if (!open) setExportScope(store.getSelection().length > 0 ? 'selection' : 'all');
      return !open;
    });
  }

  /**
   * 一键整理：先让 AI 给每个元素一个新坐标（它懂图的结构），
   * 拿不到再退回「按关系分组 → 组内成网格」的规则排版。
   * 整件事落成**一条** patch，按一次撤销就全回去 —— 这种「大动干戈」的功能
   * 必须能一步反悔，否则用户不敢按。
   */
  /**
   * 一键整理：**只做局部优化**（同层对齐 + 拆重叠），不动整体结构。
   * 不做「重新排版」—— 规则重排会先把你画好的图拆散再按规则重拼，
   * 生成时好端端的布局被毁掉。宁可只挪三个元素，也不重排十二个。
   */
  function runExport(kind: 'png' | 'svg' | 'json'): void {
    setFileMenu(false);
    const ids = store.getSelection();
    if (exportScope === 'selection' && ids.length === 0) {
      setFileNote('先选中要点导出的元素');
      return;
    }
    const doc = exportScope === 'selection' ? subsetDoc(store.getDoc(), ids) : store.getDoc();
    const scopeNote = exportScope === 'selection' ? `（选中 ${doc.elements.length} 个）` : '';
    try {
      if (kind === 'json') {
        exportJson(doc);
        setFileNote(`已导出 JSON${scopeNote} —— 换台机器导回来还是这张图`);
      } else if (kind === 'svg') {
        exportSvg(doc);
        setFileNote(`已导出 SVG${scopeNote} —— 矢量图，放进文档和 PPT 都不糊`);
      } else {
        void exportPng(doc).then(
          () => setFileNote(`已导出 PNG${scopeNote}`),
          () => setFileNote('导出 PNG 失败，换 SVG 试试'),
        );
      }
    } catch {
      setFileNote('导出失败');
    }
  }

  function runImport(): void {
    setFileMenu(false);
    void pickJsonFile().then((text) => {
      if (text === null) return;
      const result = importJson(store, text);
      setFileNote(result.message);
    });
  }

  /** 那句提示自己消失，不用用户去关。 */
  useEffect(() => {
    if (fileNote === null) return;
    const timer = setTimeout(() => setFileNote(null), 3600);
    return () => clearTimeout(timer);
  }, [fileNote]);

  // 画布内搜索：只标出来，不改任何东西。回车把第一个命中选中并把它挪到
  // 视野中间 —— 光高亮但看不见等于没搜。
  const [findQuery, setFindQuery] = useState('');
  const findInput = useRef<HTMLInputElement>(null);
  const findHits = findQuery.trim() === '' ? [] : searchElementIds(store.listElements(), findQuery);
  const foundSet = new Set(findHits);

  function jumpToHit(id: ElementId): void {
    const el = store.getElement(id);
    if (el === undefined) return;
    store.setSelection([id]);
    if (!isGeometric(el)) return;
    const zoom = store.getDoc().viewport.zoom;
    const bounds = { x: el.x, y: el.y, width: el.width, height: el.height };
    store.setViewport({
      x: bounds.x + bounds.width / 2 - size.width / (2 * zoom),
      y: bounds.y + bounds.height / 2 - size.height / (2 * zoom),
      zoom,
    });
  }

  function submitFind(): void {
    const first = findHits[0];
    if (first !== undefined) jumpToHit(first);
  }

  // 快捷键：V/H/T/N/R/O/D 切模式，Esc 回选择。
  // 输入框里打字时一律不拦 —— 否则在便签里打一个 v 就被拽走了。
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(target.tagName));
      if (typing) return;

      // 带修饰键的那一套：撤销 / 重做 / 全选。
      // 放在「输入框里不拦」之后 —— 在便签里按 Ctrl+Z 该撤的是文字，
      // 不是把整个画布退回去。
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === 'z' && event.shiftKey) {
          event.preventDefault();
          store.redo();
          return;
        }
        if (key === 'z') {
          event.preventDefault();
          store.undo();
          return;
        }
        if (key === 'y') {
          event.preventDefault();
          store.redo();
          return;
        }
        if (key === 'a') {
          event.preventDefault();
          store.setSelection(store.listElements().map((el) => el.id));
          return;
        }
        // Ctrl+F 聚焦搜索框。少了这一条，界面上写着「（Ctrl+F）」但按下去没反应 ——
        // 用户会以为整个键盘快捷键都坏了。
        if (key === 'f') {
          event.preventDefault();
          findInput.current?.focus();
          findInput.current?.select();
          return;
        }
        return;
      }
      if (event.altKey) return;

      // Delete / Backspace 删掉选中的东西 —— 工具栏那个按钮离手太远。
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        deleteSelected();
        return;
      }

      if (event.key === 'Escape') {
        // 菜单开在最上面，Esc 先关它。不然按 Esc 是「工具切回选择」，
        // 菜单还杵在那儿，看着像没反应。
        if (menu !== null) {
          setMenu(null);
          return;
        }
        // 连线选了一半时 Esc 应该是「放掉起点」，不是「把整个模式切回选择」——
        // 后者会让用户以为 Esc 把连线模式整个退掉了。
        if (connectFrom !== null) {
          setConnectFrom(null);
          return;
        }
        pickTool(DEFAULT_TOOL_MODE);
        return;
      }
      const mode = modeForShortcut(event.key);
      if (mode === null) return;
      event.preventDefault();
      pickTool(mode);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [connectFrom, menu, store]);

  // 点别处、或者滚轮缩放，都把菜单收掉。用 capture 阶段监听 window：
  // 画布里的元素会 stopPropagation，冒泡阶段收不到那些点。
  useEffect(() => {
    if (menu === null) return;
    const onDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest('.context-menu') !== null) return;
      setMenu(null);
    };
    const onWheel = (): void => setMenu(null);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('wheel', onWheel, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('wheel', onWheel, true);
    };
  }, [menu]);

  // 导出菜单也要「点别处 / 滚轮 / Esc」收掉 —— 和右键菜单同一套习惯。
  // 之前只有右键菜单接了这套，导出菜单点开之后得再点一下按钮才关，
  // 用户点画布继续干活时会以为菜单卡住了。
  useEffect(() => {
    if (!fileMenu) return;
    const onDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest('.file-menu-wrap') !== null) return;
      setFileMenu(false);
    };
    const onWheel = (): void => setFileMenu(false);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setFileMenu(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('wheel', onWheel, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [fileMenu]);

  useEffect(() => {
    const node = shellRef.current;
    if (!node) return;
    const update = (): void => setSize({ width: node.clientWidth, height: node.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // 自动保存：改动停下来 300ms 之后落盘。卸载时 stop()，它会把挂着的最后一次补上。
  //
  // key 跟着当前项目走：deps 里带上 currentProjectId，切项目时旧的 stop 先跑
  // （把挂着的那一笔补进**旧**项目的 key），再挂一个新的盯新 key。
  // 自动保存挂一次就够了：换项目只是换它盯的 key（setKey 会先把旧的一笔补上）。
  // 早先「切项目 = 拆了重挂」，于是任何一条忘记重挂的路径都会让保存永久停摆 ——
  // 删除一个非当前项目正好踩中（见 src/ui/doc-autosave.ts 的注释）。
  useEffect(() => {
    const hub = createDocAutosave(store, backend);
    hub.setKey(currentProjectId);
    autosaveRef.current = hub;
    return () => {
      hub.stop();
      if (autosaveRef.current === hub) autosaveRef.current = null;
    };
  }, [store, backend]);

  // 当前项目变了就换 key；同一个 id 重复设是空操作。
  useEffect(() => {
    autosaveRef.current?.setKey(currentProjectId);
  }, [currentProjectId]);

  // 元素数或标题变了才更新项目清单（平移/缩放只改 doc.viewport，不该触发整份项目索引写盘
  // 与左侧 ProjectPanel 重读所有项目缩略图）。
  const projectSyncMountRef = useRef(true);
  useEffect(() => {
    if (projectSyncMountRef.current) {
      projectSyncMountRef.current = false;
      return;
    }
    const timer = setTimeout(() => {
      setProjects((prev) => {
        const now = new Date().toISOString();
        const next = touchInList(prev, currentProjectId, {
          elementCount: doc.elements.length,
          at: now,
        });
        void writeIndex(backend, next, currentProjectId);
        return next;
      });
    }, 600);
    return () => clearTimeout(timer);
  }, [doc.elements, doc.title, backend, currentProjectId]);

  // Agent 改完画布，如果它画到可视区外面去了，就把视野拉过去。
  //
  // 为什么需要这一段：模型不知道屏幕有多大，收到「新元素要放在用户看得见的
  // 范围里」这句也常常算错 —— 实测它会把整张图摆到现有内容**下方**，然后
  // 一半落在视口外面。用户看见的只有「Agent 说画好了，可是画布上什么都没有」。
  // 与其指望模型把算术做对，不如在它写完之后把镜头推过去。
  useEffect(() => {
    return store.onPatch((patch) => {
      if (patch.source !== 'agent') return;
      const added = patch.ops.flatMap((op) =>
        op.kind === 'add' && isGeometric(op.element) ? [op.element] : [],
      );
      if (added.length === 0) return;
      const doc = store.getDoc();
      const visible = visibleWorldRect(doc.viewport, size);
      const outside = added.some((el) => {
        const b = getElementBounds(el);
        return (
          b.x < visible.x ||
          b.y < visible.y ||
          b.x + b.width > visible.x + visible.width ||
          b.y + b.height > visible.y + visible.height
        );
      });
      if (!outside) return;
      // 只框住「它这次画的东西」，不拿整张画布去 fit。
      // 试过把「本来就看得见的内容」也并进来，结果：新图摆在原有内容下方之后，
      // 两块一合就撑到两千多像素高，镜头一路缩到 38% —— 什么都没丢，但什么也看不清。
      // 现在只框新内容，画完正好占满视野；想看别处，用户自己平移。
      const target = unionBounds(added);
      if (target === null) return; // added 非空就有边界，这一行只是让类型收窄
      store.setViewport(fitBounds(target, size, { maxZoom: 1 }));
    });
  }, [store, size]);

  /**
   * 开两个窗口就是两个人。
   *
   * 用 BroadcastChannel 在同一个浏览器的标签页之间广播 patch，零后端。
   * 收到的改动进日志、不进撤销栈（见 store.applyRemotePatch）——
   * 所以我按撤销只会撤自己做的事，不会把别人刚画的东西撤掉。
   */
  useEffect(() => {
    // 按当前项目隔离广播频道：同浏览器两个标签页开同一项目实时同步，开不同项目绝不串台。
    const sync = createTabSync({ store, channelName: `${SYNC_CHANNEL}:${currentProjectId}` });
    return () => sync.close();
  }, [store, currentProjectId]);

  /**
   * 跨机器同步：地址栏里带 `?room=xxx` 才启用（`?sync=http://host:port` 换中继地址）。
   * 不带参数就只有「同一个浏览器的标签页之间同步」这一层 —— 那条零配置就能演示，
   * 这条要多跑一个 `npm run sync`。**默认不连服务器**，别人打开来不该悄悄往外发数据。
   */
  const remoteRoom = useMemo(() => roomFromSearch(window.location.search), []);
  const [remoteStatus, setRemoteStatus] = useState<'idle' | 'online' | 'offline'>('idle');

  useEffect(() => {
    if (remoteRoom === null) return;
    const baseUrl = syncUrlFromSearch(window.location.search);
    /**
     * 进房间 = 先拿快照、再接增量，两件事绑在一个 `joinRoom` 里。
     * 之前这段是内联的，而且写错了一处：房间是空的时候（中继返回 204）直接 return，
     * 于是第一个进房间的人既不轮询、也不发布快照 —— 房间永远是空的。搬进
     * `room-join.ts` 并写了「空房间也要连上」的测试，防止再犯。
     */
    const session = joinRoom({
      store,
      baseUrl,
      room: remoteRoom,
      onStatus: setRemoteStatus,
      onSnapshot: (doc) => {
        setFileNote(`进房间了：房间里已经有 ${doc.elements.length} 个元素，先按这份接着画。`);
      },
    });

    // 关页面 / 切后台时立刻推一次，别把最后几秒的改动留在内存里
    const flushBeforeLeave = (): void => {
      void session.flush();
    };
    window.addEventListener('pagehide', flushBeforeLeave);

    return () => {
      window.removeEventListener('pagehide', flushBeforeLeave);
      session.close();
    };
  }, [store, remoteRoom]);

  // 「重置画布」要问一句，但不用 window.confirm —— 原生弹窗会把整个标签页卡住
  // （弹窗没被点掉之前页面完全不响应），长相也和这个界面格格不入。
  // 自己画一个：第一下变成「确定重置？」，3 秒没人理就自己收回去。
  useEffect(() => {
    if (!confirmReset) return;
    const timer = window.setTimeout(() => setConfirmReset(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmReset]);

  function resetCanvas(): void {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    // 演示视频里需要「回到干净状态重来一遍」，连当前项目的文档/日志/对话与清单一起清掉。
    autosaveRef.current?.stop();
    void Promise.all([
      clearDoc(backend),
      backend.remove(docKeyFor(currentProjectId)).catch(() => {}),
      backend.remove(logKeyFor(currentProjectId)).catch(() => {}),
      removeChatState(backend, currentProjectId),
      backend.remove(PROJECTS_KEY).catch(() => {}),
    ]).then(() => window.location.reload());
  }

  // 「已保存」的小提示：订阅一次，改动后闪一下。
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = store.subscribe(() => {
      setSaved(false);
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => setSaved(true), 420);
    });
    return () => {
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [store]);

  const centerScreen = { x: size.width / 2, y: size.height / 2 };

  /**
   * 双击画布空白处：就地放一张便签（Excalidraw / Miro 的习惯）。
   *
   * 位置还是过一遍 findFreeSpot —— 双击的地方可能正好压着别的元素，
   * 直接落上去会把它盖住，用户只会觉得「双击没反应」。
   */
  function quickAddNote(world: { x: number; y: number }): void {
    const at = findFreeSpot(ELEMENT_SIZE_DEFAULTS.note, world, doc.elements);
    const spec: CreateElementSpec = { type: 'note', text: '双击编辑便签', ...at };
    store.createElements([spec], 'user');
  }

  function zoomBy(factor: number): void {
    store.setViewport(zoomAt(doc.viewport, centerScreen, doc.viewport.zoom * factor));
  }

  function resetZoom(): void {
    // 以视口中心为锚点回到 100%，而不是把画面甩到左上角。
    const world = screenToWorld(centerScreen, doc.viewport);
    store.setViewport({ x: world.x - centerScreen.x, y: world.y - centerScreen.y, zoom: 1 });
  }

  /** 弹出来的那条提示：用户点过「先不管」的同一批问题不再出现。 */
  const healthNotice = health !== null && health.signature !== dismissedHealth ? health : null;

  /** 「看一下」：把牵涉到的元素选出来 —— 光说「有 3 处问题」，用户还是不知道说的是哪儿。 */
  const lookAtHealth = () => {
    if (healthNotice === null) return;
    store.setSelection(healthNotice.elementIds);
  };

  /** 「让它修」：把结论塞进输入框，发不发最后由用户按。 */
  const askToFixHealth = () => {
    if (healthNotice === null) return;
    const sentence = healthNotice.detail === '' ? healthNotice.headline : `${healthNotice.headline}；${healthNotice.detail}`;
    setChatDraft({
      text: `画布体检发现：${sentence}。先看一眼这几处，再修掉；改哪几个、怎么改你自己判断。`,
      token: Date.now(),
    });
    setPanelOpen(true);
  };

  /* ------------------------------------------------------------ 项目 ---- */

  /**
   * 切项目。
   *
   * 顺序是有讲究的：**先停自动保存、先把当前这张落盘，再换 store 里的文档**。
   * 反过来的话，那个 300ms 的定时器会在换完之后醒来，把新项目的图写进
   * 旧项目的 key —— 两张画布就串了，而且串得毫无痕迹。
   */
  async function switchProject(id: string): Promise<void> {
    if (id === currentProjectId || switchingProject) return;
    const target = projects.find((item) => item.id === id);
    if (target === undefined) return;
    setSwitchingProject(true);
    try {
      autosaveRef.current?.stop();
      const leavingCount = store.listElements().length;
      const at = new Date().toISOString();
      await writeProject(backend, currentProjectId, store.getDoc(), store.getLog());
      const loaded = await readProject(backend, target);
      const loadedChat = await loadChatState(backend, id);
      store.replaceDoc(loaded.doc, loaded.log);
      autosaveRef.current?.setKey(id);
      // 连接线两拍的那个起点属于上一张画布，不能带过来。
      setConnectFrom(null);
      setCurrentChat(loadedChat);
      setCurrentProjectId(id);
      saveCurrentProjectId(id);
      const next = touchInList(
        touchInList(projects, currentProjectId, { elementCount: leavingCount, at }),
        id,
        { elementCount: loaded.doc.elements.length, at },
      );
      setProjects(next);
      await writeIndex(backend, next, id);
      setFileNote(`打开项目「${target.name}」（${loaded.doc.elements.length} 个元素）。撤销栈已清空。`);
    } finally {
      setSwitchingProject(false);
    }
  }

  /** 新建一个空项目并切过去。名字自动避开重名。 */
  async function createProject(): Promise<void> {
    if (switchingProject) return;
    setSwitchingProject(true);
    try {
      const id = makeProjectId();
      const name = uniqueProjectName(projects.map((item) => item.name));
      const at = new Date().toISOString();
      const meta: ProjectMeta = { id, name, createdAt: at, updatedAt: at, elementCount: 0 };
      const empty = createEmptyDoc(`doc-${id}`, name);
      // 先落盘：刷新之后这个「空项目」也得在，否则用户建完什么都没画就走了，
      // 回来发现项目列表里没有它。
      await writeProject(backend, id, empty, []);
      autosaveRef.current?.stop();
      const leavingCount = store.listElements().length;
      await writeProject(backend, currentProjectId, store.getDoc(), store.getLog());
      store.replaceDoc(empty, []);
      autosaveRef.current?.setKey(id);
      setConnectFrom(null);
      const next = [
        meta,
        ...touchInList(projects, currentProjectId, { elementCount: leavingCount, at }),
      ];
      setProjects(next);
      setCurrentChat(null);
      setCurrentProjectId(id);
      saveCurrentProjectId(id);
      await writeIndex(backend, next, id);
      setFileNote(`新建了「${name}」。这块画布是空的，画点东西或者直接跟 Agent 说。`);
    } finally {
      setSwitchingProject(false);
    }
  }

  function renameProject(id: string, name: string): void {
    const next = renameInList(projects, id, name);
    setProjects(next);
    void writeIndex(backend, next, currentProjectId);
    // 当前项目的改名也要落到文档标题上：导出的文件名、图片里的标题
    // 都读 doc.title，只改清单的话导出还是旧名字。
    if (id === currentProjectId) store.setDocTitle(name);
  }

  /**
   * 删项目。
   *
   * 删的正好是当前项目时，得先换到别的项目再删 —— 否则 store 里那份文档
   * 会指向一个已经不存在的 key，下一次自动保存把它又写回来，用户就看见
   * 「删了又活了一张」。
   */
  async function deleteProject(id: string): Promise<void> {
    if (switchingProject) return;
    const target = projects.find((item) => item.id === id);
    if (target === undefined) return;
    const remaining = removeFromList(projects, id);
    setSwitchingProject(true);
    try {
      // 删的不是当前项目：自动保存盯的 key 一点没变，别去动它 ——
      // 早先这里先 stop 再 return，保存就永久停了。
      if (id !== currentProjectId) {
        await backend.remove(docKeyFor(id));
        await backend.remove(logKeyFor(id));
        await removeChatState(backend, id);
        setProjects(remaining);
        await writeIndex(backend, remaining, currentProjectId);
        setFileNote(`删掉了「${target.name}」。`);
        return;
      }

      autosaveRef.current?.stop();
      await backend.remove(docKeyFor(id));
      await backend.remove(logKeyFor(id));
      await removeChatState(backend, id);

      if (remaining.length === 0) {
        // 一个项目都不剩的时候自动建一个：没有项目的界面是死路。
        const freshId = makeProjectId();
        const freshName = uniqueProjectName([]);
        const at = new Date().toISOString();
        const meta: ProjectMeta = {
          id: freshId,
          name: freshName,
          createdAt: at,
          updatedAt: at,
          elementCount: 0,
        };
        const empty = createEmptyDoc(`doc-${freshId}`, freshName);
        await writeProject(backend, freshId, empty, []);
        store.replaceDoc(empty, []);
        autosaveRef.current?.setKey(freshId);
        setConnectFrom(null);
        setProjects([meta]);
        setCurrentChat(null);
        setCurrentProjectId(freshId);
        saveCurrentProjectId(freshId);
        await writeIndex(backend, [meta], freshId);
        setFileNote(`删掉了最后一个项目，已经开了一张新的空画布。`);
        return;
      }

      const nextCurrent = remaining[0]!;
      const loaded = await readProject(backend, nextCurrent);
      const nextChat = await loadChatState(backend, nextCurrent.id);
      store.replaceDoc(loaded.doc, loaded.log);
      autosaveRef.current?.setKey(nextCurrent.id);
      setConnectFrom(null);
      setProjects(remaining);
      setCurrentChat(nextChat);
      setCurrentProjectId(nextCurrent.id);
      saveCurrentProjectId(nextCurrent.id);
      await writeIndex(backend, remaining, nextCurrent.id);
      setFileNote(`删掉了「${target.name}」，现在打开的是「${nextCurrent.name}」。`);
    } finally {
      setSwitchingProject(false);
    }
  }

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-title">
          <strong>智能画布</strong>
          <span className="app-subtitle">支持 AI Agent 协作 · 画布数据模型 + 工具协议 + 可撤销改写</span>
        </div>
        <div className="app-meta">
          <span className="save-badge" data-saved={saved}>
            {saved ? '已保存到本地' : restoredFrom === 'stored' ? '本地已恢复' : '示例画布'}
          </span>
          <span>
            {doc.elements.length} 个元素 · 选中 {selection.length} 个
          </span>
          {/* 同步是「看得见才敢用」的功能：不说一声，没人会想到再开一个窗口。 */}
          <span
            className={`sync-badge${remoteRoom === null ? '' : ` is-remote is-${remoteStatus}`}`}
            title={
              remoteRoom === null
                ? '在同一个浏览器里再开一个窗口，两边会实时同步。要跨机器同步，地址栏加 ?room=名字 并先跑 npm run sync。'
                : `跨机器同步 · 房间「${remoteRoom}」· ${remoteStatus === 'online' ? '已连上中继' : remoteStatus === 'offline' ? '中继没连上（画布照常能用）' : '正在连…'}`
            }
          >
            {remoteRoom === null ? '实时同步' : `房间 ${remoteRoom}`}
          </span>
          {/* 署名。多人协同时日志里靠它区分「谁改的」，
              所以放在标题栏 —— 一眼能看到自己现在是谁。 */}
          {editingActor ? (
            <input
              className="actor-input"
              autoFocus
              defaultValue={actorName}
              maxLength={12}
              aria-label="你的名字"
              onBlur={(event) => commitActorName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
                if (event.key === 'Escape') setEditingActor(false);
              }}
            />
          ) : (
            <button
              className="actor-button"
              type="button"
              onClick={() => setEditingActor(true)}
              title="点一下改名字。多人同时编辑时，操作日志里靠它区分是谁改的。"
            >
              {actorName}
            </button>
          )}
          {/* 文档级操作放标题栏，不放工具栏：它和「画什么」无关，
              而且贴着「删除选中」容易点错。 */}
          <button
            className="reset-button"
            type="button"
            data-confirm={confirmReset || undefined}
            onClick={resetCanvas}
            onBlur={() => setConfirmReset(false)}
            title={confirmReset ? '再点一下就会清空本地保存' : '清掉本地保存，重新加载示例画布'}
          >
            <RefreshIcon />
            {confirmReset ? '确定重置？' : '重置画布'}
          </button>
        </div>
      </header>

      <div className="toolbar">
        {/* 鼠标模式：选择 / 平移。这两个不新建元素，改的是「拖动会发生什么」。 */}
        <div className="tool-set" role="group" aria-label="鼠标模式">
          <button
            type="button"
            className={tool === 'select' ? 'active' : undefined}
            aria-pressed={tool === 'select'}
            onClick={() => pickTool('select')}
            title={`选择和移动（${TOOL_SHORTCUTS.select.toUpperCase()}）`}
          >
            <CursorIcon />
            选择
          </button>
          <button
            type="button"
            className={tool === 'pan' ? 'active' : undefined}
            aria-pressed={tool === 'pan'}
            onClick={() => pickTool('pan')}
            title={`平移画布（${TOOL_SHORTCUTS.pan.toUpperCase()}）`}
          >
            <HandIcon />
            平移
          </button>
          <button
            type="button"
            className={tool === 'connect' ? 'active' : undefined}
            aria-pressed={tool === 'connect'}
            onClick={() => pickTool('connect')}
            title={`连线：先点起点，再点终点（${TOOL_SHORTCUTS.connect.toUpperCase()}）`}
          >
            <ConnectIcon />
            连线
          </button>
        </div>

        <span className="toolbar-divider" />

        {/* 放置模式这五个是一组：选中之后去画布上点一下，东西落在你点的地方。 */}
        <div className="tool-set" role="group" aria-label="新建元素">
          {CREATE_TOOLS.map((mode) => (
            <button
              key={mode}
              type="button"
              className={tool === mode ? 'active' : undefined}
              aria-pressed={tool === mode}
              onClick={() => pickTool(mode)}
              title={`${TOOL_LABELS[mode]}：在画布上点一下放置（${TOOL_SHORTCUTS[mode].toUpperCase()}）`}
            >
              {TOOL_ICONS[mode]}
              {TOOL_LABELS[mode]}
            </button>
          ))}
        </div>

        {/* 这一条撑开的空白就是工具栏的分区线：左边「手里拿什么」，
            右边「看的角度」和「对整体做的事」。不加的话十几颗按钮连成
            一片，找缩放要横着扫一遍。 */}
        <span className="toolbar-spacer" />

        <div className="tool-set" role="group" aria-label="缩放">
          <button type="button" onClick={() => zoomBy(1 / ZOOM_STEP)} title="缩小">
            −
          </button>
          <button type="button" onClick={resetZoom} title="回到 100%">
            {Math.round(doc.viewport.zoom * 100)}%
          </button>
          <button type="button" onClick={() => zoomBy(ZOOM_STEP)} title="放大">
            +
          </button>
        </div>

        <span className="toolbar-divider" />

        <div className="tool-set" role="group" aria-label="编辑">
          <button
            type="button"
            onClick={() => store.undo()}
            disabled={store.getHistory().length === 0}
            title="撤销最近一次改动"
          >
            <UndoIcon />
            撤销
          </button>
          <button
            type="button"
            onClick={() => store.redo()}
            disabled={store.getRedoHistory().length === 0}
            title="把刚撤销的那一步放回去（Ctrl+Shift+Z）"
          >
            <RedoIcon />
            重做
          </button>
          
          <button
            type="button"
            onClick={tidyAndBeautify}
            disabled={doc.elements.length === 0}
            title="一键排版并美化：确定性对齐 + 共干圆角折线 + 分层配色（可 Ctrl+Z 撤销）"
          >
            整理美化
          </button>
          <button
            type="button"
            onClick={() => {
              deleteSelected();
            }}
            disabled={selection.length === 0}
            title="删掉当前选中的元素"
          >
            <TrashIcon />
            删除选中
          </button>
        </div>

        <span className="toolbar-divider" />

        <div className="tool-set" role="group" aria-label="文件">
          <div className="file-menu-wrap">
            <button type="button" onClick={toggleFileMenu} title="导出成图片或者数据文件，可以只导选中的">
              <DownloadIcon />
              导出
            </button>
            {fileMenu && (
              <div className="file-menu" role="menu">
                <div className="file-scope" role="group" aria-label="导出范围">
                  <button
                    type="button"
                    className={exportScope === 'all' ? 'is-active' : undefined}
                    aria-pressed={exportScope === 'all'}
                    onClick={() => setExportScope('all')}
                  >
                    整张画布
                  </button>
                  <button
                    type="button"
                    className={exportScope === 'selection' ? 'is-active' : undefined}
                    aria-pressed={exportScope === 'selection'}
                    disabled={selection.length === 0}
                    title={selection.length === 0 ? '先在画布上选中几块' : '只导出选中的这几块'}
                    onClick={() => setExportScope('selection')}
                  >
                    选中 {selection.length} 个
                  </button>
                </div>
                <button type="button" onClick={() => runExport('png')}>导出 PNG（图片）</button>
                <button type="button" onClick={() => runExport('svg')}>导出 SVG（矢量）</button>
                <button type="button" onClick={() => runExport('json')}>导出 JSON（数据）</button>
                <button type="button" onClick={runImport}>导入 JSON…</button>
              </div>
            )}
          </div>
        </div>

        <div className="search-field">
          <input
            ref={findInput}
            type="search"
            value={findQuery}
            placeholder="搜索元素（Ctrl+F）"
            aria-label="搜索画布上的元素"
            onChange={(event) => setFindQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                submitFind();
              }
              if (event.key === 'Escape') {
                setFindQuery('');
                // 清空之后把焦点还回画布 —— 否则按完 Esc 再按 r 是往搜索框里打字，
                // 用户以为「快捷键失灵了」。
                event.currentTarget.blur();
              }
            }}
          />
          {findQuery.trim() !== '' && (
            <span className="search-count">
              {findHits.length === 0 ? '没有' : `${findHits.length} 个`}
            </span>
          )}
        </div>
      </div>

      <div className="tool-hint">{describeToolMode(tool, connectFrom !== null)}</div>
      {fileNote !== null && <div className="file-note" role="status">{fileNote}</div>}

      <main className="app-body">
        <ProjectPanel
          backend={backend}
          projects={projects}
          currentId={currentProjectId}
          open={projectsOpen}
          onToggle={() => setProjectsOpen((open) => !open)}
          onSelect={(id) => void switchProject(id)}
          onCreate={() => void createProject()}
          onRename={renameProject}
          onDelete={(id) => void deleteProject(id)}
        />
        <div className="canvas-shell" ref={shellRef}>
          {/* 体检提示：不经过模型自己弹。没有问题时这一块整个不存在 ——
              画布上永远挂着一条「一切正常」，比不提示更烦。 */}
          {healthNotice !== null && (
            <div className={`cv-health is-${healthNotice.tone}`} role="status">
              <span className="cv-health-dot" aria-hidden="true" />
              <div className="cv-health-text">
                <strong>{healthNotice.headline}</strong>
                {healthNotice.detail !== '' && <span className="cv-health-detail">{healthNotice.detail}</span>}
              </div>
              <div className="cv-health-actions">
                <button type="button" onClick={lookAtHealth}>
                  看一下
                </button>
                <button type="button" className="is-primary" onClick={askToFixHealth}>
                  让它修
                </button>
                <button
                  type="button"
                  className="cv-health-close"
                  aria-label="先不管"
                  title="先不管（这一批问题不再提示；问题变了会再出现）"
                  onClick={() => {
                    saveDismissedSignature(healthNotice.signature);
                    setDismissedHealth(healthNotice.signature);
                  }}
                >
                  ×
                </button>
              </div>
            </div>
          )}
          <CanvasView
            foundIds={foundSet}
            store={store}
            mode={tool}
            onPlaced={() => pickTool(DEFAULT_TOOL_MODE)}
            onQuickAdd={quickAddNote}
            onConnectPick={connectPick}
            connectFrom={connectFrom}
            onConnectCancel={() => setConnectFrom(null)}
            onContextElement={openMenu}
            onContextBlank={(at) => openMenu(null, at)}
            editTarget={editTarget}
            onEditStarted={() => setEditTarget(null)}
          />
          {/* 选中项样式条：贴在画布左下角，文本/图形/便签和连线标签共用字号/颜色，
              连线额外提供箭头与线宽切换。 */}
          {(textTargets.length > 0 || connectorTargets.length > 0) && (
            <div className="text-style-bar" role="toolbar" aria-label="选中项样式">
              <span className="tsb-label">
                {textTargets.length > 0 ? '文字' : '连线'}
              </span>
              <button
                type="button"
                className="tsb-step"
                title="字小一点"
                aria-label="字小一点"
                onClick={() => applyTextStyle({ fontSize: stepFontSize(currentFontSize, -1) })}
              >
                −
              </button>
              <span className="tsb-size" title="当前字号（px）">
                {currentFontSize}
              </span>
              <button
                type="button"
                className="tsb-step"
                title="字大一点"
                aria-label="字大一点"
                onClick={() => applyTextStyle({ fontSize: stepFontSize(currentFontSize, 1) })}
              >
                +
              </button>
              <span className="tsb-sep" />
              {usablePresets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="tsb-preset"
                  title={preset.hint}
                  onClick={() => applyPreset(preset)}
                >
                  {preset.label}
                </button>
              ))}
              {textTargets.length > 0 && (
                <>
                  <span className="tsb-sep" />
                  {ALIGN_BUTTONS.map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      className={`tsb-align${textStyle.textAlign === item.value ? ' is-active' : ''}`}
                      aria-pressed={textStyle.textAlign === item.value}
                      title={item.label}
                      onClick={() => applyTextStyle({ textAlign: item.value })}
                    >
                      {item.value === 'left' ? '⯇' : item.value === 'center' ? '≡' : '⯈'}
                    </button>
                  ))}
                </>
              )}
              {paintTargets.length > 0 && (
                <>
                  <span className="tsb-sep" />
                  {FILL_SWATCHES.map((swatch) => (
                    <button
                      key={swatch.label}
                      type="button"
                      className={`tsb-fill${(firstPaint?.fill ?? null) === swatch.value ? ' is-active' : ''}`}
                      style={
                        swatch.value === null
                          ? { background: 'repeating-linear-gradient(45deg, #e2e8f0 0 3px, #fff 3px 6px)' }
                          : { background: swatch.value }
                      }
                      aria-label={`底色 ${swatch.label}`}
                      title={`底色 ${swatch.label}`}
                      onClick={() =>
                        applyTextStyle({ fill: swatch.value === null ? 'transparent' : swatch.value })
                      }
                    />
                  ))}
                </>
              )}
              {/* 颜色和加粗只对文字元素有意义：连线没有文字，按钮点了不会有任何反应。
                  之前这两个按钮对连线也渲染出来，于是「点了没反应」，比不显示更难查。 */}
              {textTargets.length > 0 && (
                <>
                  <span className="tsb-sep" />
                  {TEXT_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`tsb-color${color === textStyle.color ? ' is-active' : ''}`}
                      style={{ background: color }}
                      aria-label={`文字颜色 ${color}`}
                      title={`文字颜色 ${color}`}
                      onClick={() => applyTextStyle({ color })}
                    />
                  ))}
                  <span className="tsb-sep" />
                  <button
                    type="button"
                    className={`tsb-bold${textStyle.fontWeight === 'bold' ? ' is-active' : ''}`}
                    aria-pressed={textStyle.fontWeight === 'bold'}
                    title="加粗"
                    onClick={() =>
                      applyTextStyle({ fontWeight: textStyle.fontWeight === 'bold' ? 'normal' : 'bold' })
                    }
                  >
                    B
                  </button>
                </>
              )}
              {connectorTargets.length > 0 && (
                <>
                  <span className="tsb-sep" />
                  <button
                    type="button"
                    className="tsb-arrow"
                    title="在柔和曲线、圆角折线、直线之间切换"
                    onClick={toggleConnectorRouting}
                  >
                    {connectorRouting === 'curve'
                      ? '〰 柔和曲线'
                      : connectorRouting === 'elbow'
                        ? '⤴ 圆角折线'
                        : '╱ 直线'}
                  </button>
                  <button
                    type="button"
                    className="tsb-arrow"
                    title={`${describeArrowMode(arrowMode)}（点一下换一种）`}
                    onClick={cycleArrow}
                  >
                    {arrowMode === 'none' ? '— 无箭头' : arrowMode === 'both' ? '↔ 双箭头' : '→ 单箭头'}
                  </button>
                  <button
                    type="button"
                    className="tsb-arrow"
                    title={`线宽 ${connectorWidth}px（点一下换一档）`}
                    onClick={cycleStrokeWidth}
                  >
                    {connectorWidth}px
                  </button>
                </>
              )}
            </div>
          )}
          {menu !== null && (
            <div
              ref={menuRef}
              className="context-menu"
              role="menu"
              style={{ left: menuAt?.x ?? 0, top: menuAt?.y ?? 0 }}
              onContextMenu={(event) => event.preventDefault()}
            >
              {menu.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  className={`context-item${item.danger === true ? ' is-danger' : ''}`}
                  disabled={item.disabled}
                  title={item.hint}
                  onClick={() => runMenuAction(item)}
                >
                  <span className="context-label">{item.label}</span>
                  {item.hint !== undefined && <span className="context-hint">{item.hint}</span>}
                </button>
              ))}
            </div>
          )}
          <div className="canvas-hint">
            拖动空白处框选 · 滚轮缩放 · 双击元素改文字 · 拖连线改走向 · 右键更多操作 · Shift 点击多选
          </div>
        </div>

        {/* 收起时用 CSS 藏起来而不是卸载；切项目时用 key 隔离会话，
            避免把上一个项目的聊天历史和元素 id 带到新项目里。 */}
        <aside className={`side-panel${panelOpen ? '' : ' is-hidden'}`} aria-hidden={!panelOpen}>
          <LogPanel store={store} />

          <ChatPanel
            key={currentProjectId}
            backend={backend}
            projectId={currentProjectId}
            initialChat={currentChat}
            store={store}
            canvasSize={size}
            draft={chatDraft}
            onClose={() => setPanelOpen(false)}
          />
        </aside>
        {!panelOpen && (
          <button
            type="button"
            className="chat-launcher"
            onClick={() => setPanelOpen(true)}
            title="打开对话栏（快捷键不用记，点这里就行）"
          >
            <span className="chat-launcher-mark">&gt;_</span>
            对话
          </button>
        )}
      </main>
    </div>
  );
}
