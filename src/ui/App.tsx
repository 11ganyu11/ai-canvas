import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react';
import { createCanvasStore } from '../canvas/store';
import { analyzeCanvas } from '../agent/analysis';
import { deleteSelected as deleteSelectedFrom } from '../canvas/delete-selected';
import {
  buildHealthNotice,
  findingSignature,
  loadDismissedItems,
  loadDismissedSignature,
  noticeSignature,
  saveDismissedItems,
  saveDismissedSignature,
} from './health-notice';
import { actorIdFor, loadActorName, saveActorName } from './identity';
import { buildMenu, clampMenuPosition, selectionAfterContextMenu, type MenuItem } from './context-menu';
import { duplicateSpecs, reorderZ, zSpecs } from '../canvas/element-ops';
import {
  buildClipboardPayload,
  buildPasteSpecs,
  loadClipboardPayload,
  saveClipboardPayload,
  type ClipboardPayload,
} from '../canvas/clipboard';
import { buildBeautifySpecs, recenterAnchors } from '../canvas/tidy';
import { GUIDE_LAYOUT, guideLayoutSpecs, recoverTidiedGuide } from '../canvas/guide-layout';
import { prepareGuideProject } from './initial-workspace';
import { fitBounds, screenToWorld, visibleWorldRect, zoomAt } from '../canvas/viewport';
import { clearDoc, type DocBackend, type SaveStatus } from '../canvas/persistence';
import { clearDraft } from '../canvas/recovery';
import {
  PROJECTS_KEY,
  docKeyFor,
  logKeyFor,
  makeProjectId,
  readProject,
  removeFromList,
  renameInList,
  renameProjectDocTitle,
  touchInList,
  uniqueProjectName,
  updateProjectPrefs,
  writeIndex,
  writeProject,
  saveCurrentProjectId,
  type ProjectMeta,
} from '../canvas/projects';
import { loadChatState, removeChatState, type PersistedChatState } from './chat-storage';
import { SYNC_CHANNEL, createTabSync } from '../canvas/sync';
import { roomFromSearch, syncUrlFromSearch } from '../canvas/http-sync';
import { joinRoom } from '../canvas/room-join';
import { copyPngToClipboard, exportJson, exportPng, exportSvg, exportProject, importCanvas, pickJsonFile } from './file-ops';
import { appendProjects, collectProject, prepareProjectImport, PROJECT_FORMAT } from '../canvas/project-bundle';
import { subsetDoc } from '../canvas/export';
import { searchElementIds } from '../canvas/text-search';
import {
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
  type ElementId,
  type ElementStyle,
  type GeometricElement,
  type ShapeElement,
  type ShapeKind,
} from '../types/canvas';
import { CanvasView } from './CanvasView';
import { DiagramThemes } from './DiagramThemes';
import { CanvasGuideStatus, guideView } from './CanvasGuide';
import { GUIDE_ID, GUIDE_PROMPT, GUIDE_TITLE, guideProgress, loadDemoDoc } from './demo-doc';
import { Minimap } from './Minimap';
import { ProjectPanel } from './ProjectPanel';
import {
  ConnectIcon,
  CursorIcon,
  CylinderIcon,
  DiamondIcon,
  EllipseIcon,
  HandIcon,
  HexagonIcon,
  LinkIcon,
  NoteIcon,
  RectIcon,
  RefreshIcon,
  RoundedIcon,
  SettingsIcon,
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
import { SettingsModal, type SettingsDialogHandle, type SettingsTab } from './SettingsModal';
import type { ExecutionMode } from '../agent/protocol';
import {
  loadCanvasBackground,
  saveCanvasBackground,
  type CanvasBackground,
} from './canvas-prefs';
import {
  deriveSubCanvasName,
  popNavTo,
  pruneNavTrail,
  pushNavCrumb,
  trailFromParentChain,
  type NavCrumb,
} from './canvas-nav';
import { loadExecutionMode, saveExecutionMode } from './execution-mode';
import { loadModelConfig, saveModelConfig, type ModelConfig } from './model-config';
import {
  loadEmbeddingSettings,
  saveEmbeddingSettings,
  type EmbeddingSettings,
} from './retrieval-config';
import { loadStepLimit, saveStepLimit } from './step-limit';
import {
  TEXT_COLORS,
  stepFontSize,
  styleUpdates,
  supportsTextStyle,
  textStyleOf,
} from '../canvas/text-style';
import {
  ALIGN_BUTTONS,
  BORDER_WIDTH_OPTIONS,
  CORNER_RADII,
  FILL_SWATCHES,
  OPACITY_PRESETS,
  STROKE_STYLES,
  STROKE_SWATCHES,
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
import './night.css';

/* 右键菜单的估算尺寸。真实值在挂上去之后由 `menuRef` 量，这里只是第一帧的兜底。 */
const MENU_WIDTH = 208;
const MENU_ROW_HEIGHT = 38;
const MENU_PADDING = 16;


const DOCK_POS_KEY = 'ai-canvas.dock-pos.v1';
const STYLE_DOCK_POS_KEY = 'ai-canvas.style-dock-pos.v1';
const ZOOM_DOCK_POS_KEY = 'ai-canvas.zoom-dock-pos.v1';
type DockName = 'main' | 'style' | 'zoom';
const PROJECT_WIDTH_KEY = 'ai-canvas.proj-width.v1';
const SIDE_WIDTH_KEY = 'ai-canvas.side-width.v1';
const MINIMAP_OPEN_KEY = 'ai-canvas.minimap.v1';

function loadMinimapOpen(): boolean {
  try {
    const raw = localStorage.getItem(MINIMAP_OPEN_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch {
    /* 隐私模式忽略 */
  }
  return true;
}

function saveMinimapOpen(open: boolean): void {
  try {
    localStorage.setItem(MINIMAP_OPEN_KEY, open ? '1' : '0');
  } catch {
    /* 隐私模式忽略 */
  }
}

const DEFAULT_PROJECT_WIDTH = 208;
const MIN_PROJECT_WIDTH = 140;
const DEFAULT_SIDE_WIDTH = 360;
const MIN_SIDE_WIDTH = 260;
/** 拖动左右侧栏时，至少为中间画布保留的最小可视宽度。 */
const MIN_CANVAS_WIDTH = 320;

function loadPanelWidth(key: string, fallback: number, min: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= min) return Math.round(parsed);
  } catch {
    /* 读取失败退回默认 */
  }
  return fallback;
}

function savePanelWidth(key: string, width: number): void {
  try {
    localStorage.setItem(key, String(Math.round(width)));
  } catch {
    /* 隐私模式忽略 */
  }
}

function loadDockOffset(key: string): { x: number; y: number } {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return { x: 0, y: 0 };
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (typeof parsed.x === 'number' && Number.isFinite(parsed.x) && typeof parsed.y === 'number' && Number.isFinite(parsed.y)) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    /* 读取失败退回居中 */
  }
  return { x: 0, y: 0 };
}

function saveDockOffset(key: string, offset: { x: number; y: number }): void {
  try {
    localStorage.setItem(key, JSON.stringify(offset));
  } catch {
    /* 隐私模式忽略 */
  }
}

/** UI 图形选择器清单：把视觉近似的 rect 与 rounded 合并为单一「矩形」入口，直角/圆角直接在边框圆角里切换。 */
const PICKER_SHAPES: readonly ShapeKind[] = ['rounded', 'ellipse', 'diamond', 'triangle', 'hexagon', 'cylinder'];

function shapeDisplayLabel(kind: ShapeKind): string {
  return kind === 'rounded' ? '矩形' : TOOL_LABELS[kind];
}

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
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  /**
   * 画布体检提示 —— 不经过模型，自己算、自己弹。
   *
   * ⭐️4 要的是「主动发现」，而原来只在提示词里把结论递给模型：模型忙别的就不提，
   * 用户永远不知道画布上有两个框叠着。这里直接拿同一个 `analyzeCanvas` 算一遍，
   * 有事先说，没有就一条都不出现（`buildHealthNotice` 返回 null）。
   */
  /** 用户逐条忽略的异常提醒指纹集合（只删提醒，不动画布元素）。 */
  const [dismissedItems, setDismissedItems] = useState<string[]>(() => loadDismissedItems());
  const dismissedItemSet = useMemo(() => new Set(dismissedItems), [dismissedItems]);
  const healthReport = useMemo(() => analyzeCanvas(doc.elements), [doc.elements]);
  const health = useMemo(
    () => buildHealthNotice(healthReport, dismissedItemSet),
    [healthReport, dismissedItemSet],
  );
  /** 用户点过「全部忽略」的那批问题的指纹。同一批不再弹，问题换了或修好后再犯都会重新亮起。 */
  const [dismissedHealth, setDismissedHealth] = useState<string | null>(() => loadDismissedSignature());

  // 当用户把某条曾忽略的异常修好（不再存在于当前画布报告中）时，自动清掉对应的忽略记录，
  // 防止以后再次把同一对元素拖叠/拖交叉时因为旧指纹残留而不再触发提醒。
  useEffect(() => {
    const activeWarns = healthReport.findings.filter((f) => f.severity === 'warn');
    const activeSigs = new Set(activeWarns.map(findingSignature));
    const pruned = dismissedItems.filter((sig) => activeSigs.has(sig));
    if (pruned.length !== dismissedItems.length) {
      setDismissedItems(pruned);
      saveDismissedItems(pruned);
    }
    if (dismissedHealth !== null) {
      const rawTotalSig = activeWarns.length === 0 ? null : noticeSignature(activeWarns);
      if (rawTotalSig === null || (health !== null && health.signature !== dismissedHealth)) {
        setDismissedHealth(null);
        saveDismissedSignature(null);
      }
    }
  }, [healthReport, dismissedItems, dismissedHealth, health]);
  /** 项目清单。每次新建/改名/删除/切换都换一个新数组，ProjectPanel 靠它重画缩略图。 */
  const [projects, setProjects] = useState<ProjectMeta[]>(() => [...initialProjects]);
  const [currentProjectId, setCurrentProjectId] = useState(initialProjectId);
  /** 节点下钻子画布的返回路径栈（刷新或直接点开子画布时也会自动从 parentId 链恢复）。 */
  const [navTrail, setNavTrail] = useState<NavCrumb[]>(() =>
    trailFromParentChain(initialProjects, initialProjectId),
  );
  const projectNameById = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const currentProjectMeta = useMemo(
    () => projects.find((p) => p.id === currentProjectId),
    [projects, currentProjectId],
  );
  const currentProjectName = currentProjectMeta?.name ?? doc.title;
  const remoteRoom = useMemo(() => roomFromSearch(window.location.search), []);
  const isGuideProject = remoteRoom === null && currentProjectMeta?.guide !== undefined && doc.id === GUIDE_ID;
  const showGuide = isGuideProject && currentProjectMeta?.guide === 'open';
  const tidyLabel = isGuideProject ? '恢复指南布局' : '整理美化';
  function setGuideVisibility(guide: 'open' | 'hidden'): void {
    const next = projects.map(item => item.id === currentProjectId ? { ...item, guide } : item);
    setProjects(next);
    void writeIndex(backend, next, currentProjectId);
  }
  /** 项目栏展开状态。默认展开 —— 不点开就看不见「新建」，这个功能等于不存在。 */
  const [projectsOpen, setProjectsOpen] = useState(() => !showGuide || window.innerWidth > 800);
  const [canvasMapOpen, setMinimapOpen] = useState<boolean>(() => loadMinimapOpen());
  const [guideMapOpen, setGuideMapOpen] = useState(false);
  const minimapOpen = showGuide ? guideMapOpen : canvasMapOpen;
  // 只在进入指南或可用空间改变时居中，练习、平移和缩放时保留用户视角。
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (showGuide && shell?.clientWidth && shell.clientHeight) store.setViewport(guideView(shell));
  }, [showGuide, currentProjectId, store, size.width, size.height, minimapOpen]);
  function toggleMinimap(): void {
    if (showGuide) {
      setGuideMapOpen(open => !open);
      return;
    }
    setMinimapOpen((prev) => {
      const next = !prev;
      saveMinimapOpen(next);
      return next;
    });
  }
  /** 画布背景偏好（点阵 / 方格 / 纯白）与全局 AI / Agent 设置，统一由居中设置弹窗管理。 */
  const [canvasBg, setCanvasBg] = useState<CanvasBackground>(() => loadCanvasBackground());
  const [modelConfig, setModelConfig] = useState<ModelConfig>(() => loadModelConfig());
  const [execMode, setExecMode] = useState<ExecutionMode>(() => loadExecutionMode());
  const [stepLimit, setStepLimit] = useState<number>(() => loadStepLimit());
  const [embedding, setEmbedding] = useState<EmbeddingSettings>(() => loadEmbeddingSettings());
  // 弹窗开关状态由 SettingsModal 内部持有，通过 ref 命令式打开，
  // 这样开关弹窗时整棵 App 与画布 0 次重渲染，彻底消除主线程卡顿。
  const settingsDialogRef = useRef<SettingsDialogHandle | null>(null);
  const settingsOpenRef = useRef(false);

  function openSettings(tab: SettingsTab = 'ai'): void {
    if (fileMenu) setFileMenu(false);
    if (healthMenu) setHealthMenu(false);
    if (activePopover !== null) setActivePopover(null);
    settingsDialogRef.current?.open(tab);
  }

  function applyCanvasBg(next: CanvasBackground): void {
    saveCanvasBackground(next);
    setCanvasBg(next);
  }

  /** 为当前项目单独设置背景（传 null 恢复跟随全局默认），仅保存在当前项目元数据中。 */
  function applyProjectBg(next: CanvasBackground | null): void {
    setProjects((prev) => {
      const updated = updateProjectPrefs(prev, currentProjectId, { background: next });
      void writeIndex(backend, updated, currentProjectId);
      return updated;
    });
  }

  const currentProjectBg = currentProjectMeta?.prefs?.background;
  const effectiveCanvasBg: CanvasBackground = currentProjectBg ?? canvasBg;

  function applyModelConfig(next: ModelConfig): void {
    saveModelConfig(next);
    setModelConfig(next);
  }

  function applyExecMode(next: ExecutionMode): void {
    saveExecutionMode(next);
    setExecMode(next);
  }

  function applyStepLimit(next: number): void {
    saveStepLimit(next);
    setStepLimit(next);
  }

  function applyEmbedding(next: EmbeddingSettings): void {
    saveEmbeddingSettings(next);
    setEmbedding(next);
  }

  function resetAllLayout(): void {
    resetPanelWidth('project');
    resetPanelWidth('side');
    resetDockOffset('main');
    resetDockOffset('style');
    resetDockOffset('zoom');
  }
  const [projectWidth, setProjectWidth] = useState<number>(() =>
    loadPanelWidth(PROJECT_WIDTH_KEY, DEFAULT_PROJECT_WIDTH, MIN_PROJECT_WIDTH),
  );
  const [sideWidth, setSideWidth] = useState<number>(() =>
    loadPanelWidth(SIDE_WIDTH_KEY, DEFAULT_SIDE_WIDTH, MIN_SIDE_WIDTH),
  );
  const [resizingPane, setResizingPane] = useState<'project' | 'side' | null>(null);
  const appBodyRef = useRef<HTMLElement | null>(null);
  const paneResizeRef = useRef<{
    pane: 'project' | 'side';
    pointerId: number;
    startClientX: number;
    startWidth: number;
    minWidth: number;
    maxWidth: number;
  } | null>(null);

  /** 按住项目栏右缘或对话栏左缘分割条自由拖拽调整宽度，自动给画布保留最小操作空间。 */
  function beginPanelResize(event: ReactPointerEvent<HTMLDivElement>, pane: 'project' | 'side'): void {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const totalW = appBodyRef.current?.clientWidth ?? window.innerWidth;
    const otherW =
      pane === 'project'
        ? panelOpen
          ? sideWidth
          : 0
        : projectsOpen
          ? projectWidth
          : 34;
    const minWidth = pane === 'project' ? MIN_PROJECT_WIDTH : MIN_SIDE_WIDTH;
    const maxWidth = Math.max(minWidth, totalW - otherW - MIN_CANVAS_WIDTH);
    paneResizeRef.current = {
      pane,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startWidth: pane === 'project' ? projectWidth : sideWidth,
      minWidth,
      maxWidth,
    };
    setResizingPane(pane);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 忽略 */
    }
  }

  function movePanelResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const drag = paneResizeRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const delta = drag.pane === 'project' ? event.clientX - drag.startClientX : drag.startClientX - event.clientX;
    const next = Math.round(Math.min(drag.maxWidth, Math.max(drag.minWidth, drag.startWidth + delta)));
    if (drag.pane === 'project') setProjectWidth(next);
    else setSideWidth(next);
  }

  function endPanelResize(event: ReactPointerEvent<HTMLDivElement>): void {
    const drag = paneResizeRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const delta = drag.pane === 'project' ? event.clientX - drag.startClientX : drag.startClientX - event.clientX;
    const finalW = Math.round(Math.min(drag.maxWidth, Math.max(drag.minWidth, drag.startWidth + delta)));
    paneResizeRef.current = null;
    setResizingPane(null);
    if (drag.pane === 'project') {
      setProjectWidth(finalW);
      savePanelWidth(PROJECT_WIDTH_KEY, finalW);
    } else {
      setSideWidth(finalW);
      savePanelWidth(SIDE_WIDTH_KEY, finalW);
    }
  }

  function resetPanelWidth(pane: 'project' | 'side'): void {
    if (pane === 'project') {
      setProjectWidth(DEFAULT_PROJECT_WIDTH);
      savePanelWidth(PROJECT_WIDTH_KEY, DEFAULT_PROJECT_WIDTH);
    } else {
      setSideWidth(DEFAULT_SIDE_WIDTH);
      savePanelWidth(SIDE_WIDTH_KEY, DEFAULT_SIDE_WIDTH);
    }
  }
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
  const [chatDraft, setChatDraft] = useState<{ text: string; token: number; projectId: string } | null>(null);
  useEffect(() => setChatDraft(null), [currentProjectId]);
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
    () => typeof window.matchMedia === 'function'
      ? !window.matchMedia(showGuide ? '(max-width: 1160px)' : NARROW_PANEL_QUERY).matches
      : true,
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
  useEffect(() => {
    if (showGuide) {
      setTool(DEFAULT_TOOL_MODE);
      setConnectFrom(null);
    }
  }, [showGuide, currentProjectId]);
  /** 画布内悬浮工具栏 / 样式栏当前展开的弹出面板（同一时间只开一个，点外部或 Esc 自动收起）。 */
  const [activePopover, setActivePopover] = useState<
    'dockShapes' | 'fill' | 'stroke' | 'textColor' | 'shape' | 'preset' | 'link' | null
  >(null);
  const [dockOffset, setDockOffset] = useState<{ x: number; y: number }>(() => loadDockOffset(DOCK_POS_KEY));
  const [styleDockOffset, setStyleDockOffset] = useState<{ x: number; y: number }>(() =>
    loadDockOffset(STYLE_DOCK_POS_KEY),
  );
  const [zoomOffset, setZoomOffset] = useState(() => loadDockOffset(ZOOM_DOCK_POS_KEY));
  const [draggingDock, setDraggingDock] = useState<DockName | null>(null);
  const mainDockRef = useRef<HTMLDivElement | null>(null);
  const styleDockRef = useRef<HTMLDivElement | null>(null);
  const zoomDockRef = useRef<HTMLDivElement | null>(null);
  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const [zoomBounds, setZoomBounds] = useState<{
    minX: number; minY: number; maxX: number; maxY: number;
    launcherLeft: number; launcherTop: number; defaultY: number;
  } | null>(null);

  // 以缩放栏未平移时的右下角为基准。改变窗口或侧栏宽度时只修正显示位置，保留用户偏好。
  useLayoutEffect(() => {
    const shell = shellRef.current;
    const zoom = zoomDockRef.current;
    const main = mainDockRef.current;
    const launcher = launcherRef.current;
    if (!shell || !zoom || !main) return;
    const measure = (): void => {
      const pad = 8;
      const area = shell.getBoundingClientRect();
      const left = zoom.offsetLeft;
      const top = zoom.offsetTop;
      const right = left + zoom.offsetWidth;
      const bottom = top + zoom.offsetHeight;
      const chat = launcher?.getBoundingClientRect();
      const tools = main.getBoundingClientRect();
      setZoomBounds({
        minX: pad - left, maxX: shell.clientWidth - pad - right,
        minY: pad - top, maxY: shell.clientHeight - pad - bottom,
        launcherLeft: chat ? chat.left - area.left - right - pad : Infinity,
        launcherTop: chat ? chat.top - area.top - bottom - pad : Infinity,
        defaultY: tools.right + pad > area.left + left && tools.left < area.left + right + pad
          && tools.bottom + pad > area.top + top
          ? tools.top - area.top - bottom - pad : 0,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const node of [shell, zoom, main, launcher]) if (node) observer.observe(node);
    return () => observer.disconnect();
  }, [panelOpen, showGuide, dockOffset]);

  function fitZoomOffset(offset: { x: number; y: number }) {
    if (!zoomBounds) return offset;
    const { minX, maxX, minY, maxY, launcherLeft, launcherTop, defaultY } = zoomBounds;
    const x = Math.max(minX, Math.min(maxX, offset.x));
    const y = offset.x === 0 && offset.y === 0 ? defaultY : offset.y;
    return { x, y: Math.max(minY, Math.min(maxY, y, x > launcherLeft ? launcherTop : Infinity)) };
  }
  const visibleZoomOffset = fitZoomOffset(zoomOffset);
  const docks = {
    main: { ref: mainDockRef, offset: dockOffset, set: setDockOffset, key: DOCK_POS_KEY },
    style: { ref: styleDockRef, offset: styleDockOffset, set: setStyleDockOffset, key: STYLE_DOCK_POS_KEY },
    zoom: { ref: zoomDockRef, offset: visibleZoomOffset, set: setZoomOffset, key: ZOOM_DOCK_POS_KEY },
  };
  const dockDragRef = useRef<{
    which: DockName;
    moved: boolean;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startX: number;
    startY: number;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  } | null>(null);

  /** 按住握把移动悬浮栏，限制在画布可视范围内。 */
  function beginDockDrag(event: ReactPointerEvent<HTMLButtonElement>, which: DockName): void {
    if (event.button !== 0) return;
    const shell = shellRef.current;
    const dock = docks[which].ref.current;
    if (shell === null || dock === null) return;
    event.preventDefault();
    event.stopPropagation();
    const current = docks[which].offset;
    const shellRect = shell.getBoundingClientRect();
    const dockRect = dock.getBoundingClientRect();
    // 算出未平移时的基准外框，再求不超出画布内边距 8px 的最大允许偏移范围。
    const baseLeft = dockRect.left - current.x;
    const baseTop = dockRect.top - current.y;
    const pad = 8;
    const minX = Math.min(0, shellRect.left + pad - baseLeft);
    const maxX = Math.max(0, shellRect.right - pad - (baseLeft + dockRect.width));
    const minY = Math.min(0, shellRect.top + pad - baseTop);
    const maxY = Math.max(0, shellRect.bottom - pad - (baseTop + dockRect.height));
    dockDragRef.current = {
      which,
      moved: false,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startX: current.x,
      startY: current.y,
      minX,
      maxX,
      minY,
      maxY,
    };
    setDraggingDock(which);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 忽略 */
    }
  }

  function updateDockDrag(event: ReactPointerEvent<HTMLButtonElement>, finish: boolean): void {
    const drag = dockDragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    if (finish) {
      dockDragRef.current = null;
      setDraggingDock(null);
    }
    const dock = docks[drag.which];
    if (event.type === 'pointercancel') {
      dock.set(loadDockOffset(dock.key));
      return;
    }
    if (event.clientX === drag.startClientX && event.clientY === drag.startClientY && !drag.moved) return;
    drag.moved = true;
    const offset = {
      x: Math.round(Math.min(drag.maxX, Math.max(drag.minX, drag.startX + (event.clientX - drag.startClientX)))),
      y: Math.round(Math.min(drag.maxY, Math.max(drag.minY, drag.startY + (event.clientY - drag.startClientY)))),
    };
    const position = drag.which === 'zoom' ? fitZoomOffset(offset) : offset;
    dock.set(position);
    if (finish) saveDockOffset(dock.key, position);
  }

  function moveDockDrag(event: ReactPointerEvent<HTMLButtonElement>): void {
    updateDockDrag(event, false);
  }

  function endDockDrag(event: ReactPointerEvent<HTMLButtonElement>): void {
    updateDockDrag(event, true);
  }

  function resetDockOffset(which: DockName): void {
    const zero = { x: 0, y: 0 };
    docks[which].set(zero);
    saveDockOffset(docks[which].key, zero);
  }

  // 能调文字的元素（文本 / 便签 / 图形）。连线不算 —— 它的字贴着线画，
  // 字号由线决定，用户没法单独调。
  const selectedElements = store
    .getSelection()
    .map((id) => store.getElement(id))
    .filter((el): el is CanvasElement => el !== undefined);
  const textTargets = selectedElements.filter((el) => supportsTextStyle(el));
  const textStyle = textStyleOf(textTargets[0]?.style);
  /**
   * 能改外观的元素（图形 / 便签 / 文本）：填充、描边、圆角都只对它们有意义。
   * 连线的外观是另一套（线色、粗细、虚实），分开算。
   */
  const paintTargets = selectedElements.filter((el) => isGeometric(el));
  const shapeTargets = selectedElements.filter((el): el is ShapeElement => el.type === 'shape');
  const connectorTargets = selectedElements.filter((el): el is ConnectorElement => isConnector(el));
  /** 能调边框/线条外观的目标（图形、便签、连线）。 */
  const strokeTargets = selectedElements.filter(
    (el) => el.type === 'shape' || el.type === 'note' || isConnector(el),
  );
  /** 单选一个几何节点时可关联/下钻子画布。 */
  const singleLinkTarget: GeometricElement | null =
    selectedElements.length === 1 && isGeometric(selectedElements[0]!) ? selectedElements[0]! : null;
  /** 支持圆角调节的矩形/圆角矩形目标。 */
  const radiusTargets = shapeTargets.filter((el) => el.shape === 'rect' || el.shape === 'rounded');
  const arrowMode = arrowModeOf(connectorTargets[0]?.style);
  const usablePresets = presetsForAll([
    ...textTargets.map((el) => el.type),
    ...(connectorTargets.length > 0 ? (['connector'] as const) : []),
  ]);
  const firstPaint = paintTargets[0]?.style;
  const firstStroke = strokeTargets[0]?.style;
  const currentStrokeColor = firstStroke?.stroke ?? '#cbd5e1';
  const currentStrokeStyle = firstStroke?.strokeStyle ?? 'solid';
  const currentStrokeWidth = firstStroke?.strokeWidth ?? (connectorTargets.length > 0 ? 1.5 : 1.25);
  const currentCornerRadius = radiusTargets[0]?.style?.cornerRadius ?? (radiusTargets[0]?.shape === 'rounded' ? 12 : 0);
  const currentOpacity = firstPaint?.opacity ?? 1;
  const connectorRouting = connectorTargets[0]?.routing ?? 'straight';
  /** 连线标签的字号（没设过就用默认 12），样式条上显示哪个看选中的是什么。 */
  const currentFontSize = textTargets.length > 0 ? textStyle.fontSize : (connectorTargets[0]?.style?.fontSize ?? 12);

  // 选中项清空时顺手收起属性浮窗，避免空浮窗悬在画布上。
  useEffect(() => {
    if (selectedElements.length === 0 && activePopover !== null && activePopover !== 'dockShapes') {
      setActivePopover(null);
    }
  }, [selectedElements.length, activePopover]);

  function togglePopover(name: NonNullable<typeof activePopover>): void {
    setActivePopover((prev) => (prev === name ? null : name));
  }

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

  /** 一键整理美化：紧凑贴合文字尺寸 + 确定性排版 + 丝滑曲线/圆角折线 + 分层配色，单条 patch 可一步撤销。 */
  function tidyAndBeautify(): void {
    // 指南收起后也要保护练习区，通用排版会让图形与说明错位。
    if (isGuideProject) {
      const specs = guideLayoutSpecs(store, loadDemoDoc().elements);
      if (specs.length) store.updateElements(specs, 'user');
      openGuide();
      setFileNote(specs.length ? '已恢复练习布局，文字和进度已保留。可按 Ctrl+Z 撤销。' : '练习已在原位。');
      return;
    }
    const { specs } = buildBeautifySpecs(store.listElements());
    if (specs.length === 0) {
      setFileNote('当前画布已经整齐，无需调整');
      return;
    }
    store.updateElements(specs, 'user');
    setFileNote('已整理并美化（紧凑卡片 + 丝滑走线 + 分层配色），按 Ctrl+Z 可一步撤销');
  }

  /** 给选中的图形 / 便签 / 连线批量更新边框或线条样式（颜色、粗细、线型、圆角、不透明度）。 */
  function applyStrokeOrBoxStyle(patchStyle: ElementStyle, targets: readonly CanvasElement[] = strokeTargets): void {
    if (targets.length === 0) return;
    store.updateElements(styleUpdates(targets, patchStyle), 'user');
  }

  /** 无损切换选中图形的几何形状（保留文字、颜色、尺寸与连线）。 */
  function applyShapeKind(nextShape: ShapeKind): void {
    if (shapeTargets.length === 0) return;
    store.updateElements(
      shapeTargets.map((el) => ({ id: el.id, patch: { shape: nextShape } })),
      'user',
    );
    setActivePopover(null);
  }

  /** 画布元素剪贴板缓存（同时同步到 localStorage，支持跨项目和跨标签页粘贴）。 */
  const clipboardRef = useRef<ClipboardPayload | null>(null);
  const pasteCountRef = useRef(0);

  /** 复制当前选中的画布元素（Ctrl+C），自动带上节点之间的内部连线。 */
  function copySelected(): boolean {
    if (selectedElements.length === 0) return false;
    const payload = buildClipboardPayload(selectedElements, store.listElements(), currentProjectId);
    if (payload === null) return false;
    clipboardRef.current = payload;
    pasteCountRef.current = 0;
    saveClipboardPayload(payload);
    setFileNote(`已复制 ${payload.elements.length} 个元素（按 Ctrl+V 粘贴，支持跨画布）`);
    return true;
  }

  /** 剪切当前选中的画布元素（Ctrl+X）。 */
  function cutSelected(): boolean {
    if (selectedElements.length === 0) return false;
    const payload = buildClipboardPayload(selectedElements, store.listElements(), currentProjectId);
    if (payload === null) return false;
    clipboardRef.current = payload;
    pasteCountRef.current = 0;
    saveClipboardPayload(payload);
    deleteSelected();
    setFileNote(`已剪切 ${payload.elements.length} 个元素（按 Ctrl+V 粘贴）`);
    return true;
  }

  /** 将剪贴板中的画布元素粘贴到当前画布（Ctrl+V），同画布错开、跨画布自动视口居中。 */
  function pasteFromClipboard(): boolean {
    const payload = clipboardRef.current ?? loadClipboardPayload();
    if (payload === null) return false;
    clipboardRef.current = payload;
    const nextIndex = pasteCountRef.current + 1;
    const existingIds = new Set(store.listElements().map((el) => el.id));
    const specs = buildPasteSpecs(payload, {
      targetProjectId: currentProjectId,
      viewport: store.getDoc().viewport,
      canvasSize: size,
      pasteIndex: nextIndex,
      existingIds,
    });
    if (specs.length === 0) {
      setFileNote('剪贴板中的元素无法粘贴到当前画布');
      return false;
    }
    pasteCountRef.current = nextIndex;
    const patch = store.createElements(specs, 'user');
    const added: ElementId[] = [];
    for (const op of patch.ops) if (op.kind === 'add') added.push(op.element.id);
    if (added.length > 0) store.setSelection(added);
    setFileNote(`已粘贴 ${added.length} 个元素（按 Ctrl+Z 可撤销）`);
    return true;
  }

  /** 快捷复制当前选中的元素（单条可撤销记录，并把选中落到新副本上）。 */
  function duplicateSelected(): void {
    if (selectedElements.length === 0) return;
    const payload = buildClipboardPayload(selectedElements, store.listElements(), currentProjectId);
    const specs =
      payload !== null
        ? buildPasteSpecs(payload, {
            targetProjectId: currentProjectId,
            viewport: store.getDoc().viewport,
            canvasSize: size,
            pasteIndex: 1,
            existingIds: new Set(store.listElements().map((el) => el.id)),
          })
        : duplicateSpecs(selectedElements);
    if (specs.length === 0) return;
    const patch = store.createElements(specs, 'user');
    const added: ElementId[] = [];
    for (const op of patch.ops) if (op.kind === 'add') added.push(op.element.id);
    if (added.length > 0) store.setSelection(added);
  }

  /** 调整层级：置顶 / 置底。 */
  function reorderSelected(direction: 'front' | 'back'): void {
    const ids = store.getSelection();
    if (ids.length === 0) return;
    const changes = reorderZ(store.listElements(), ids, direction);
    if (changes.length > 0) store.updateElements(zSpecs(changes), 'user');
  }

  /** 一键全览：把当前画布上的全部元素居中缩放到视野内。 */
  function fitAllToView(): void {
    const geoms = store.listElements().filter(isGeometric);
    if (showGuide && shellRef.current) {
      store.setViewport(guideView(shellRef.current, unionBounds(geoms)));
      return;
    }
    if (geoms.length === 0) {
      resetZoom();
      return;
    }
    const target = unionBounds(geoms);
    if (target === null) return;
    store.setViewport(fitBounds(target, size, { maxZoom: 1 }));
  }

  /** 套预设：只把预设关心的字段合并进去，别的样式不动（`styleUpdates` 负责合并）。 */
  function applyPreset(preset: StylePreset): void {
    const targets = preset.kinds.includes('connector') ? connectorTargets : paintTargets;
    if (targets.length === 0) return;
    store.updateElements(styleUpdates(targets, preset.style), 'user');
    setActivePopover(null);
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

  // 导出 / 导入 与 顶栏体检面板：点别处 / 滚轮 / Esc 自动收起。
  const [fileMenu, setFileMenu] = useState(false);
  const [healthMenu, setHealthMenu] = useState(false);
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
  function copyAsImage(scope: 'all' | 'selection'): void {
    setFileMenu(false);
    const ids = store.getSelection();
    if (scope === 'selection' && ids.length === 0) {
      setFileNote('先选中要复制为图片的元素');
      return;
    }
    const targetDoc = scope === 'selection' ? subsetDoc(store.getDoc(), ids) : store.getDoc();
    if (targetDoc.elements.length === 0) {
      setFileNote('当前画布为空，先画点内容再复制图片');
      return;
    }
    const scopeNote = scope === 'selection' ? `（选中 ${targetDoc.elements.length} 个）` : '';
    void copyPngToClipboard(targetDoc).then(
      () => setFileNote(`已复制高清图片到剪贴板${scopeNote}，可直接 Ctrl+V 粘贴`),
      (error: unknown) => {
        const msg = error instanceof Error && error.message !== '' ? error.message : '复制图片失败，可改用「导出 PNG」';
        setFileNote(msg);
      },
    );
  }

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
        setFileNote(doc.elements.some(el => el.type !== 'connector' && el.linkProjectId)
          ? '单张 JSON 不含关联画布。需要一起带走时，请选「导出完整项目」。' : `已导出 JSON${scopeNote}`);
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

  async function runProjectExport(): Promise<void> {
    setFileMenu(false);
    try {
      const bundle = await collectProject(backend, projects, currentProjectId, store.getDoc());
      exportProject(bundle);
      setFileNote(`已导出完整项目，共 ${bundle.projects.length} 张画布，保留目录和节点关联。`);
    } catch (error) {
      setFileNote(error instanceof Error ? error.message : '完整项目导出失败。');
    }
  }

  async function runImport(): Promise<void> {
    if (switchingProject) return;
    setFileMenu(false);
    const text = await pickJsonFile();
    if (text === null || autosaveRef.current?.key !== currentProjectId) return;
    let raw: unknown;
    try { raw = JSON.parse(text); } catch {
      setFileNote('无法读取 JSON 文件，请检查文件格式。');
      return;
    }
    if (!raw || typeof raw !== 'object' || !('format' in raw) || raw.format !== PROJECT_FORMAT) {
      setFileNote(importCanvas(store, raw).message);
      return;
    }
    setSwitchingProject(true);
    try {
      const { copies, root } = prepareProjectImport(raw, projects);
      if (!await saveBeforeSwitch()) return;
      await addCanvases(copies);
      if (!await saveBeforeSwitch()) return;
      openNewCanvas(root.meta.id, root.doc);
      setFileNote(`已导入 ${copies.length} 张画布，原有画布保留。当前打开「${root.meta.name}」。`);
    } catch (error) {
      setFileNote(error instanceof Error ? error.message : '完整项目导入失败。');
    } finally {
      setSwitchingProject(false);
    }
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
      if (settingsOpenRef.current) return;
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
        if (key === 'c' && !event.shiftKey) {
          // 若用户在对话气泡或侧栏划选了普通文本，放行浏览器原生文字复制。
          const pageSelection = typeof window !== 'undefined' ? window.getSelection()?.toString().trim() ?? '' : '';
          if (pageSelection !== '' || selectedElements.length === 0) return;
          event.preventDefault();
          copySelected();
          return;
        }
        if (key === 'x' && !event.shiftKey) {
          const pageSelection = typeof window !== 'undefined' ? window.getSelection()?.toString().trim() ?? '' : '';
          if (pageSelection !== '' || selectedElements.length === 0) return;
          event.preventDefault();
          cutSelected();
          return;
        }
        if (key === 'v' && !event.shiftKey) {
          if (clipboardRef.current === null && loadClipboardPayload() === null) return;
          event.preventDefault();
          pasteFromClipboard();
          return;
        }
        if (key === 'd') {
          event.preventDefault();
          duplicateSelected();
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
        if (activePopover !== null) {
          setActivePopover(null);
          return;
        }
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
  }, [activePopover, connectFrom, currentProjectId, menu, selectedElements, size, store]);

  // 点击画布悬浮弹窗外部或滚轮缩放时自动收起弹窗，保持界面清爽。
  useEffect(() => {
    if (activePopover === null) return;
    const onDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest('.dock-popover-anchor') !== null) return;
      setActivePopover(null);
    };
    const onWheel = (): void => setActivePopover(null);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('wheel', onWheel, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('wheel', onWheel, true);
    };
  }, [activePopover]);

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
    if (!healthMenu) return;
    const onDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest('.health-badge-wrap') !== null) return;
      setHealthMenu(false);
    };
    const onWheel = (): void => setHealthMenu(false);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setHealthMenu(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('wheel', onWheel, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('wheel', onWheel, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [healthMenu]);

  useEffect(() => {
    const node = shellRef.current;
    if (!node) return;
    const update = (): void => setSize({ width: node.clientWidth, height: node.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // 保存状态以事务为准。离开页面时同步保留未提交的画布，刷新后自动补写。
  useEffect(() => {
    const hub = createDocAutosave(store, backend, { onStatus: setSaveStatus });
    hub.setKey(currentProjectId);
    autosaveRef.current = hub;
    const preserve = () => hub.preserve();
    const onVisibility = () => { if (document.visibilityState === 'hidden') preserve(); };
    window.addEventListener('pagehide', preserve);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', preserve);
      document.removeEventListener('visibilitychange', onVisibility);
      hub.stop();
      if (autosaveRef.current === hub) autosaveRef.current = null;
    };
  }, [store, backend]);

  // 当前项目变了就换 key；同一个 id 重复设是空操作。
  useEffect(() => {
    autosaveRef.current?.setKey(currentProjectId);
  }, [currentProjectId]);

  // 刚进入旧版指南时检查一次，不能在用户主动撤销恢复之后再次触发。
  useEffect(() => {
    if (isGuideProject && recoverTidiedGuide(store)) {
      setGuideVisibility('open');
      setFileNote('已恢复上次整理前的指南布局，练习进度已保留。');
    }
  }, [currentProjectId, isGuideProject, store]);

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
    for (const item of projects) clearDraft(item.id);
    void Promise.all([
      clearDoc(backend),
      backend.remove(docKeyFor(currentProjectId)).catch(() => {}),
      backend.remove(logKeyFor(currentProjectId)).catch(() => {}),
      removeChatState(backend, currentProjectId),
      backend.remove(PROJECTS_KEY).catch(() => {}),
    ]).then(() => window.location.reload());
  }

  const centerScreen = { x: size.width / 2, y: size.height / 2 };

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

  /** 定位查看异常项：高亮选中相关元素，并将画布视口平滑居中到该异常包围盒。 */
  const lookAtHealth = (ids?: readonly ElementId[]) => {
    const targetIds = ids ?? healthNotice?.elementIds;
    if (targetIds === undefined || targetIds.length === 0) return;
    const all = store.listElements();
    const byId = new Map(all.map((el) => [el.id, el]));
    const lookup = (id: ElementId) => byId.get(id);
    const targets = targetIds
      .map((id) => byId.get(id))
      .filter((el): el is CanvasElement => el !== undefined);
    if (targets.length === 0) return;

    store.setSelection(targets.map((el) => el.id));
    const box = unionBounds(targets, lookup);
    if (box !== null) {
      const currentZoom = store.getDoc().viewport.zoom;
      const fitted = fitBounds(box, size, { maxZoom: Math.max(1, currentZoom) });
      // 如果目标本来放得下当前缩放，只平移居中不突然改变缩放比例，体感更平滑。
      const fitsAtCurrent =
        box.width * currentZoom <= size.width * 0.72 && box.height * currentZoom <= size.height * 0.72;
      if (fitsAtCurrent) {
        store.setViewport({
          x: box.x + box.width / 2 - size.width / (2 * currentZoom),
          y: box.y + box.height / 2 - size.height / (2 * currentZoom),
          zoom: currentZoom,
        });
      } else {
        store.setViewport(fitted);
      }
    }
    setHealthMenu(false);
  };

  /** 仅移除这一条异常提醒，不修改或删除画布上的任何元素。 */
  const dismissHealthItem = (signature: string) => {
    setDismissedItems((prev) => {
      if (prev.includes(signature)) return prev;
      const next = [...prev, signature];
      saveDismissedItems(next);
      return next;
    });
  };

  /** 「让它修」：把结论塞进输入框，发不发最后由用户按。 */
  const askToFixHealth = () => {
    if (healthNotice === null) return;
    const sentence = healthNotice.detail === '' ? healthNotice.headline : `${healthNotice.headline}；${healthNotice.detail}`;
    setChatDraft({
      projectId: currentProjectId,
        text: modelConfig.useMock ? '画布体检' : `画布体检发现：${sentence}。先看一眼这几处，再修掉；改哪几个、怎么改你自己判断。`,
      token: Date.now(),
    });
    setHealthMenu(false);
    setPanelOpen(true);
  };

  /* ------------------------------------------------------------ 项目 ---- */

  async function saveBeforeSwitch(): Promise<boolean> {
    if (await autosaveRef.current?.flush() !== false) return true;
    setFileNote('当前画布保存失败，已留在原画布。请重试或下载备份。');
    return false;
  }

  // 新建和导入共用一次事务。补上旧画布还在等 600ms 定时器更新的元素计数。
  async function addCanvases(entries: { meta: ProjectMeta; doc: CanvasDoc }[]): Promise<void> {
    const count = store.getDoc().elements.length;
    const list = projects.map(item => item.id === currentProjectId && item.elementCount !== count
      ? { ...item, elementCount: count } : item);
    setProjects(await appendProjects(backend, list, entries));
  }

  function openNewCanvas(id: string, initial: CanvasDoc): void {
    autosaveRef.current?.stop();
    store.replaceDoc(initial, []);
    autosaveRef.current?.setKey(id);
    setConnectFrom(null);
    setActivePopover(null);
    pasteCountRef.current = 0;
    setCurrentChat(null);
    setCurrentProjectId(id);
    setNavTrail([]);
    saveCurrentProjectId(id);
  }

  async function switchProject(
    id: string,
    options: { trail?: typeof navTrail; focusElementId?: ElementId; showGuide?: boolean } = {},
  ): Promise<void> {
    if (id === currentProjectId || switchingProject) return;
    const target = projects.find((item) => item.id === id);
    if (target === undefined) return;
    setSwitchingProject(true);
    try {
      const leavingId = currentProjectId;
      const loaded = await prepareGuideProject(backend, target, await readProject(backend, target));
      const loadedChat = await loadChatState(backend, id);
      if (!await saveBeforeSwitch()) return;
      const leavingCount = store.listElements().length;
      autosaveRef.current?.stop();
      const alignedDoc =
        loaded.doc.title === target.name ? loaded.doc : { ...loaded.doc, title: target.name };
      store.replaceDoc(alignedDoc, loaded.log);
      autosaveRef.current?.setKey(id);
      // 连接线两拍的那个起点属于上一张画布，不能带过来。
      setConnectFrom(null);
      setActivePopover(null);
      pasteCountRef.current = 0;
      setCurrentChat(loadedChat);
      setCurrentProjectId(id);
      saveCurrentProjectId(id);
      setNavTrail(options.trail ?? trailFromParentChain(projects, id));
      // 切换查看项目不改 updatedAt、也不重排列表顺序；仅同步可能变化的元素数量。
      const next = projects.map((item) => {
        if (item.id === leavingId && item.elementCount !== leavingCount) {
          return { ...item, elementCount: leavingCount };
        }
        if (item.id === id && (loaded.meta !== item || options.showGuide || item.elementCount !== loaded.doc.elements.length)) {
          return { ...loaded.meta, elementCount: loaded.doc.elements.length, ...(options.showGuide ? { guide: 'open' as const } : {}) };
        }
        return item;
      });
      setProjects(next);
      await writeIndex(backend, next, id);
      // 返回上级画布时自动选中并聚焦刚才下钻的源节点，快速找回上下文。
      if (options.focusElementId !== undefined) {
        const sourceEl = store.getElement(options.focusElementId);
        if (sourceEl !== undefined) {
          store.setSelection([sourceEl.id]);
          const bounds = getElementBounds(sourceEl, (eid) => store.getElement(eid));
          const visible = visibleWorldRect(store.getDoc().viewport, size);
          const outside =
            bounds.x + bounds.width < visible.x ||
            bounds.x > visible.x + visible.width ||
            bounds.y + bounds.height < visible.y ||
            bounds.y > visible.y + visible.height;
          if (outside) store.setViewport(fitBounds(bounds, size, { padding: 140, maxZoom: 1 }));
        }
      }
      setFileNote(`打开项目「${target.name}」（${loaded.doc.elements.length} 个元素）。撤销栈已清空。`);
    } finally {
      setSwitchingProject(false);
    }
  }

  /** 给单个节点设置或解除关联画布（走 store 可一步 Ctrl+Z 撤销）。 */
  function linkElementToProject(elementId: ElementId, targetProjectId: string | null): void {
    store.updateElements([{ id: elementId, patch: { linkProjectId: targetProjectId } }], 'user');
    setActivePopover(null);
    if (targetProjectId === null) {
      setFileNote('已解除节点的子画布关联。');
    } else {
      const targetName = projectNameById.get(targetProjectId) ?? '目标画布';
      setFileNote(`已关联到画布「${targetName}」，点击节点右上角 ↗ 即可直达。`);
    }
  }

  /** 点击节点上的 ↗ 下钻角标，压入返回栈并切入目标画布。 */
  async function openLinkedProject(targetProjectId: string, sourceElementId?: ElementId): Promise<void> {
    if (switchingProject) return;
    if (targetProjectId === currentProjectId) {
      setFileNote('该节点关联的是当前画布本身。');
      return;
    }
    const target = projects.find((item) => item.id === targetProjectId);
    if (target === undefined) {
      setFileNote('关联的画布已被删除，请在选中属性栏中解除或重新关联。');
      return;
    }
    await switchProject(targetProjectId, {
      trail: pushNavCrumb(navTrail, currentProjectId, targetProjectId, sourceElementId),
    });
  }

  /** 点击画布左上角面包屑的某一祖先层，跳回对应上级画布并聚焦源节点。 */
  async function navigateBreadcrumb(index: number): Promise<void> {
    if (switchingProject) return;
    const res = popNavTo(navTrail, index);
    if (res === null) return;
    await switchProject(res.target.projectId, {
      trail: res.nextTrail,
      focusElementId: res.target.elementId,
    });
  }

  /** 从当前选中节点一键新建子画布、写入关联并立即下钻进入。 */
  async function createAndLinkSubCanvas(source: GeometricElement): Promise<void> {
    if (switchingProject) return;
    setSwitchingProject(true);
    try {
      const newId = makeProjectId();
      const name = deriveSubCanvasName(
        source.text,
        projects.map((item) => item.name),
      );
      const at = new Date().toISOString();
      const leavingId = currentProjectId;
      // 挂到当前项目的 parentId 下，左侧项目栏会自动归拢到父项目子目录中。
      const meta: ProjectMeta = {
        id: newId,
        name,
        createdAt: at,
        updatedAt: at,
        elementCount: 0,
        parentId: leavingId,
      };
      const empty = createEmptyDoc(`doc-${newId}`, name);

      if (!await saveBeforeSwitch()) return;
      await addCanvases([{ meta, doc: empty }]);
      store.updateElements([{ id: source.id, patch: { linkProjectId: newId } }], 'user');
      if (!await saveBeforeSwitch()) return;
      openNewCanvas(newId, empty);
      setNavTrail(pushNavCrumb(navTrail, leavingId, newId, source.id));
      setFileNote(`已创建并关联子画布「${name}」，点击左上角可随时返回上级画布。`);
    } catch (error) {
      setFileNote(error instanceof Error ? error.message : '创建子画布失败。');
    } finally {
      setSwitchingProject(false);
    }
  }

  function openGuide(): void {
    if (switchingProject) return;
    const existing = currentProjectMeta?.guide ? currentProjectMeta : projects.find(p => p.guide);
    if (!existing || (existing.id === currentProjectId && doc.id !== GUIDE_ID)) {
      void createProject(true);
    } else if (existing.id !== currentProjectId) {
      void switchProject(existing.id, { showGuide: true });
    } else {
      setGuideVisibility('open');
      store.setSelection([]);
      pickTool(DEFAULT_TOOL_MODE);
      if (shellRef.current) store.setViewport(guideView(shellRef.current));
    }
  }

  /** 新建空白画布或独立的练习副本，保留当前项目。 */
  async function createProject(asGuide = false): Promise<void> {
    if (switchingProject) return;
    setSwitchingProject(true);
    try {
      const id = makeProjectId();
      const name = uniqueProjectName(projects.map((item) => item.name), asGuide ? GUIDE_TITLE : undefined);
      const at = new Date().toISOString();
      const initial = asGuide ? { ...loadDemoDoc(), title: name } : createEmptyDoc(`doc-${id}`, name);
      const meta: ProjectMeta = {
        id, name, createdAt: at, updatedAt: at, elementCount: initial.elements.length,
        ...(asGuide ? { guide: 'open', guideLayout: GUIDE_LAYOUT } : {}),
      };
      // 先落盘：刷新之后这个「空项目」也得在，否则用户建完什么都没画就走了，
      // 回来发现项目列表里没有它。
      if (!await saveBeforeSwitch()) return;
      await addCanvases([{ meta, doc: initial }]);
      if (!await saveBeforeSwitch()) return;
      openNewCanvas(id, initial);
      setFileNote(asGuide ? null : `新建了「${name}」。这块画布是空的，画点东西或者直接跟 Agent 说。`);
    } catch (error) {
      setFileNote(error instanceof Error ? error.message : '新建画布失败。');
    } finally {
      setSwitchingProject(false);
    }
  }

  function renameProject(id: string, name: string): void {
    const clean = name.trim();
    if (clean === '') return;
    setProjects((prev) => {
      const next = renameInList(prev, id, clean);
      void writeIndex(backend, next, currentProjectId);
      return next;
    });
    // 当前项目的改名落到内存文档标题，非当前项目同步写回落盘文档，
    // 保证无论是否切过去，导出的文件名与画布标题始终与列表一致。
    if (id === currentProjectId) {
      store.setDocTitle(clean);
    } else {
      void renameProjectDocTitle(backend, id, clean);
    }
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
        clearDraft(id);
        await backend.remove(logKeyFor(id));
        await removeChatState(backend, id);
        setProjects(remaining);
        setNavTrail((prev) => pruneNavTrail(prev, new Set(remaining.map((p) => p.id))));
        await writeIndex(backend, remaining, currentProjectId);
        setFileNote(`删掉了「${target.name}」。`);
        return;
      }

      autosaveRef.current?.stop();
      await backend.remove(docKeyFor(id));
      clearDraft(id);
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
        setNavTrail([]);
        setCurrentChat(null);
        setCurrentProjectId(freshId);
        saveCurrentProjectId(freshId);
        await writeIndex(backend, [meta], freshId);
        setFileNote(`删掉了最后一个项目，已经开了一张新的空画布。`);
        return;
      }

      const nextCurrent = remaining[0]!;
      const loaded = await prepareGuideProject(backend, nextCurrent, await readProject(backend, nextCurrent));
      remaining[0] = loaded.meta;
      const nextChat = await loadChatState(backend, nextCurrent.id);
      store.replaceDoc(loaded.doc, loaded.log);
      autosaveRef.current?.setKey(nextCurrent.id);
      setConnectFrom(null);
      setProjects(remaining);
      setNavTrail((prev) => pruneNavTrail(prev, new Set(remaining.map((p) => p.id))));
      setCurrentChat(nextChat);
      setCurrentProjectId(nextCurrent.id);
      saveCurrentProjectId(nextCurrent.id);
      await writeIndex(backend, remaining, nextCurrent.id);
      setFileNote(`删掉了「${target.name}」，现在打开的是「${nextCurrent.name}」。`);
    } finally {
      setSwitchingProject(false);
    }
  }

  /** 填充底色：深色底色自动配白字、浅色底色把白字恢复成深墨色，省去二次手动调文字色。 */
  const DARK_FILLS = new Set(['#1e293b', '#1e3a5f', '#4f46e5', '#0f766e']);
  function applyFillColor(value: string | null): void {
    if (paintTargets.length === 0) return;
    const fill = value === null ? 'transparent' : value;
    const isDark = value !== null && DARK_FILLS.has(value.toLowerCase());
    const specs = paintTargets.map((el) => {
      const prevColor = el.style?.color;
      let nextColor = prevColor;
      if (isDark && (prevColor === undefined || prevColor === '#0b1220' || prevColor === '#1e293b')) {
        nextColor = '#ffffff';
      } else if (!isDark && prevColor === '#ffffff') {
        nextColor = '#1e293b';
      }
      return {
        id: el.id,
        patch: {
          style: {
            ...el.style,
            fill,
            ...(nextColor === undefined ? {} : { color: nextColor }),
          },
        },
      };
    });
    store.updateElements(specs, 'user');
  }

  /** 是否选中了「更多图形」里的某一种，用于在底部悬浮坞主按钮直接显示当前图形。 */
  const EXTRA_SHAPES: readonly ShapeKind[] = ['ellipse', 'diamond', 'triangle', 'hexagon', 'cylinder'];
  const activeExtraShape = EXTRA_SHAPES.find((kind) => tool === kind) ?? null;
  const fillColorValue =
    firstPaint?.fill !== undefined && firstPaint.fill !== 'transparent' && firstPaint.fill.startsWith('#')
      ? firstPaint.fill
      : '#ffffff';
  const strokeColorValue =
    currentStrokeColor !== 'transparent' && currentStrokeColor.startsWith('#') ? currentStrokeColor : '#94a3b8';
  const textColorValue = textStyle.color.startsWith('#') ? textStyle.color : '#0b1220';

  return (
    <div className="app">
      <header className="app-header">
        <div className="app-title">
          <svg width="33" height="33" viewBox="0 0 64 64" aria-hidden="true">
            <use href="/canvas-mark.svg#mark" />
          </svg>
          <strong>墨点</strong>
          <span className="app-subtitle">AI 协作画布</span>
        </div>
        <div className="app-meta">
          <div className="search-field header-search">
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
          <DiagramThemes key={currentProjectId} store={store} doc={doc} selection={selection}
            background={effectiveCanvasBg} onNotice={setFileNote} />
          <div className="file-menu-wrap">
            <button
              type="button"
              className="header-action-btn"
              onClick={toggleFileMenu}
              title="导出成图片或数据文件，可只导选中部分"
            >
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
                <button type="button" onClick={() => copyAsImage(exportScope)}>复制高清图片（剪贴板）</button>
                <button type="button" onClick={() => runExport('png')}>导出 PNG（图片）</button>
                <button type="button" onClick={() => runExport('svg')}>导出 SVG（矢量）</button>
                <button type="button" onClick={() => runExport('json')}>导出 JSON（数据）</button>
                <div className="file-project">
                  <button type="button" disabled={switchingProject} onClick={() => void runProjectExport()}
                    aria-label="导出完整项目（JSON）" aria-describedby="project-export-info">
                    导出完整项目（JSON）
                    <small id="project-export-info">含总图、子画布及关联画布</small>
                  </button>
                  <button type="button" disabled={switchingProject} onClick={() => void runImport()}
                    title="完整项目会新建副本，单张画布导入可撤销">导入 JSON…</button>
                </div>
              </div>
            )}
          </div>
          {/* 顶栏静默体检徽标：只在检测到真实硬伤（图形重叠/内容重复）时低调亮起，点开才看明细，绝不主动弹窗打扰。 */}
          {healthNotice !== null && (
            <div className="health-badge-wrap">
              <button
                type="button"
                className={`health-badge${healthMenu ? ' is-open' : ''}`}
                aria-expanded={healthMenu}
                onClick={() => setHealthMenu((open) => !open)}
                title={`画布检测到 ${healthNotice.count} 处异常，点击查看明细`}
              >
                <span className="health-badge-dot" aria-hidden="true" />
                {healthNotice.count} 处异常
              </button>
              {healthMenu && (
                <div className="health-popover" role="dialog" aria-label="画布异常明细">
                  <div className="health-pop-head">
                    <strong>检测到 {healthNotice.count} 处画布异常</strong>
                    <button
                      type="button"
                      className="health-pop-dismiss"
                      onClick={() => {
                        saveDismissedSignature(healthNotice.signature);
                        setDismissedHealth(healthNotice.signature);
                        setHealthMenu(false);
                      }}
                    >
                      全部忽略
                    </button>
                  </div>
                  <div className="health-pop-list">
                    {healthNotice.items.map((item, idx) => (
                      <div key={`${item.signature}-${idx}`} className="health-pop-row">
                        <details className="health-pop-details">
                          <summary className="health-pop-item">
                            <span className="health-pop-dot" aria-hidden="true" />
                            <span className="health-pop-text">{item.title}</span>
                          </summary>
                          <div className="health-pop-body">
                            <p>{item.detail}</p>
                            <p>{item.suggestion}</p>
                            {item.elementIds.map(id => {
                              const el = store.getElement(id);
                              return el && <div key={id}>{id} · {isConnector(el) ? el.label || '连线' : el.text || '无文字'}</div>;
                            })}
                          </div>
                        </details>
                        <button type="button" className="health-locate" onClick={() => lookAtHealth(item.elementIds)}>定位</button>
                        <button
                          type="button"
                          className="health-pop-del"
                          aria-label={`移除提醒：${item.title}`}
                          title="忽略并移除这条提醒（不修改画布内容）"
                          onClick={() => dismissHealthItem(item.signature)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="health-pop-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setHealthMenu(false);
                        tidyAndBeautify();
                      }}
                    >
                      {tidyLabel}
                    </button>
                    <button type="button" className="is-primary" onClick={askToFixHealth}>
                      {modelConfig.useMock ? '查看体检卡片' : '让 AI 修'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          <span className="save-badge" data-saved={saveStatus === 'saved'} data-status={saveStatus} role="status">
            {saveStatus === 'error' ? <>
              保存失败
              {backend.volatile
                ? <span> · 请先备份再刷新</span>
                : <button type="button" onClick={() => void autosaveRef.current?.flush()}>重试</button>}
              <button type="button" onClick={() => exportJson(store.getDoc())} title="下载当前画布的 JSON 文件">下载备份</button>
            </> : saveStatus === 'saving' ? '正在保存…' : saveStatus === 'saved' ? '已保存到本地'
              : restoredFrom === 'stored' ? '本地已恢复' : '本地画布'}
          </span>
          <span className="header-stat">
            {doc.elements.length} 元素 · 选 {selection.length}
          </span>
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
          {editingActor ? (
            <input
              className="actor-input"
              autoFocus
              defaultValue={actorName}
              maxLength={12}
              aria-label="当前用户昵称"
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
              title="当前用户昵称（点击可修改，多人协作时在日志中区分操作者）"
            >
              <svg
                className="actor-icon"
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="8" cy="5.2" r="2.7" />
                <path d="M3 13.5c.8-2.4 2.7-3.7 5-3.7s4.2 1.3 5 3.7" />
              </svg>
              <span>{actorName}</span>
            </button>
          )}
          <button
            className="header-action-btn header-settings-btn"
            type="button"
            aria-haspopup="dialog"
            aria-label="打开设置"
            onClick={() => openSettings('ai')}
            title="设置（AI 模型、画布背景与通用偏好）"
          >
            <SettingsIcon />
            <span>设置</span>
          </button>
          <button
            className="reset-button"
            type="button"
            data-confirm={confirmReset || undefined}
            onClick={resetCanvas}
            onBlur={() => setConfirmReset(false)}
            title={confirmReset ? '再点一下就会清空本地保存' : '清空本地项目列表并重新加载画布使用指南'}
          >
            <RefreshIcon />
            {confirmReset ? '确定重置？' : '重置画布'}
          </button>
        </div>
      </header>

      <main ref={appBodyRef} className={`app-body${resizingPane !== null ? ' is-resizing-pane' : ''}`}>
        <ProjectPanel
          backend={backend}
          projects={projects}
          currentId={currentProjectId}
          open={projectsOpen}
          width={projectWidth}
          resizing={resizingPane === 'project'}
          onToggle={() => setProjectsOpen((open) => !open)}
          onSelect={(id) => void switchProject(id)}
          onCreate={() => void createProject()}
          onGuide={remoteRoom === null ? openGuide : undefined}
          guidePanel={showGuide ? (
            <CanvasGuideStatus
              progress={guideProgress(doc, store.getLog())}
              missing={['n1', 's2', 's3'].some(id => !store.getElement(id))}
              modelLabel={modelConfig.useMock ? '本地模拟，不会调用 AI 模型' : modelConfig.apiKey ? modelConfig.model : `${modelConfig.model}（缺少 API Key）`}
              onPrompt={() => {
                store.setSelection([]);
                setChatDraft({ text: GUIDE_PROMPT, token: Date.now(), projectId: currentProjectId });
                setPanelOpen(true);
              }}
              onCreate={() => void createProject()}
              onRestore={() => void createProject(true)}
              onHide={() => setGuideVisibility('hidden')}
            />
          ) : undefined}
          onRename={renameProject}
          onDelete={(id) => void deleteProject(id)}
        />
        {projectsOpen && (
          <div
            className={`panel-resizer is-left${resizingPane === 'project' ? ' is-active' : ''}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整项目栏宽度"
            title="拖动调整项目栏宽度 · 双击恢复默认"
            onPointerDown={(event) => beginPanelResize(event, 'project')}
            onPointerMove={movePanelResize}
            onPointerUp={endPanelResize}
            onPointerCancel={endPanelResize}
            onDoubleClick={() => resetPanelWidth('project')}
          />
        )}
        <div className={showGuide ? 'canvas-shell has-guide' : 'canvas-shell'} ref={shellRef}>
          {/* 下钻子画布时的左上角轻量返回面包屑：平时隐藏，零视觉干扰。 */}
          {navTrail.length > 0 && (
            <nav className="canvas-breadcrumb" aria-label="画布下钻路径">
              {navTrail.length === 1 ? (
                <button
                  type="button"
                  className="canvas-crumb-btn is-back"
                  onClick={() => void navigateBreadcrumb(0)}
                  title={`返回上级画布「${projectNameById.get(navTrail[0]!.projectId) ?? '上级画布'}」`}
                >
                  <span aria-hidden="true">←</span>
                  <span>返回「{projectNameById.get(navTrail[0]!.projectId) ?? '上级画布'}」</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="canvas-crumb-btn is-back"
                    onClick={() => void navigateBreadcrumb(navTrail.length - 1)}
                    title="返回上一层画布"
                  >
                    <span aria-hidden="true">←</span>
                  </button>
                  {navTrail.map((crumb, idx) => (
                    <span className="canvas-crumb-seg" key={`${crumb.projectId}-${idx}`}>
                      {idx > 0 && (
                        <span className="canvas-crumb-sep" aria-hidden="true">
                          /
                        </span>
                      )}
                      <button
                        type="button"
                        className="canvas-crumb-btn"
                        onClick={() => void navigateBreadcrumb(idx)}
                      >
                        {projectNameById.get(crumb.projectId) ?? '未命名项目'}
                      </button>
                    </span>
                  ))}
                  <span className="canvas-crumb-sep" aria-hidden="true">
                    /
                  </span>
                  <span className="canvas-crumb-current">{currentProjectName}</span>
                </>
              )}
            </nav>
          )}
          {fileNote !== null && (
            <div className="canvas-toast" role="status">
              {fileNote}
            </div>
          )}

          {/* 选中项悬浮属性栏：可自由拖动，双击握把回到画布顶部中央。 */}
          {selectedElements.length > 0 && (
            <div
              ref={styleDockRef}
              className={`canvas-style-dock${draggingDock === 'style' ? ' is-dragging' : ''}`}
              style={{ transform: `translate(calc(-50% + ${styleDockOffset.x}px), ${styleDockOffset.y}px)` }}
              role="toolbar"
              aria-label="选中项样式"
            >
              <button
                type="button"
                className="dock-drag-handle"
                aria-label="拖动属性栏"
                title="按住拖动属性栏 · 双击回到居中"
                onPointerDown={(event) => beginDockDrag(event, 'style')}
                onPointerMove={moveDockDrag}
                onPointerUp={endDockDrag}
                onPointerCancel={endDockDrag}
                onDoubleClick={() => resetDockOffset('style')}
              >
                <span />
                <span />
                <span />
                <span />
                <span />
                <span />
              </button>
              {/* 图形形状一键互换 */}
              {shapeTargets.length > 0 && (
                <div className="dock-popover-anchor">
                  <button
                    type="button"
                    className={`dock-prop-btn${activePopover === 'shape' ? ' is-open' : ''}`}
                    title="切换图形形状（保留文字、颜色与连线）"
                    onClick={() => togglePopover('shape')}
                  >
                    {TOOL_ICONS[shapeTargets[0]!.shape]}
                    <span className="dock-caret">▾</span>
                  </button>
                  {activePopover === 'shape' && (
                    <div className="dock-popover dock-popover-down dock-shape-popover" role="menu">
                      <div className="dock-pop-title">切换形状</div>
                      <div className="dock-shape-grid">
                        {PICKER_SHAPES.map((kind) => {
                          const currentShape = shapeTargets[0]!.shape;
                          const isCurrent = kind === 'rounded'
                            ? currentShape === 'rounded' || currentShape === 'rect'
                            : currentShape === kind;
                          return (
                            <button
                              key={kind}
                              type="button"
                              className={`dock-shape-item${isCurrent ? ' is-active' : ''}`}
                              onClick={() => applyShapeKind(kind)}
                            >
                              {TOOL_ICONS[kind]}
                              <span>{shapeDisplayLabel(kind)}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 填充底色（16 色现代色盘 + 原生自定义取色器） */}
              {paintTargets.length > 0 && (
                <div className="dock-popover-anchor">
                  <button
                    type="button"
                    className={`dock-prop-btn${activePopover === 'fill' ? ' is-open' : ''}`}
                    title="填充底色（16 色 + 自定义取色）"
                    onClick={() => togglePopover('fill')}
                  >
                    <span
                      className="dock-swatch-dot"
                      style={
                        firstPaint?.fill === undefined || firstPaint.fill === 'transparent'
                          ? { background: 'repeating-linear-gradient(45deg, #cbd5e1 0 3px, #fff 3px 6px)' }
                          : { background: firstPaint.fill }
                      }
                    />
                    <span className="dock-prop-label">填充</span>
                    <span className="dock-caret">▾</span>
                  </button>
                  {activePopover === 'fill' && (
                    <div className="dock-popover dock-popover-down dock-color-popover" role="menu">
                      <div className="dock-pop-title">填充底色</div>
                      <div className="dock-swatch-grid">
                        {FILL_SWATCHES.map((swatch) => {
                          const isCurrent =
                            swatch.value === null
                              ? firstPaint?.fill === 'transparent'
                              : firstPaint?.fill?.toLowerCase() === swatch.value.toLowerCase();
                          return (
                            <button
                              key={swatch.label}
                              type="button"
                              className={`dock-swatch-cell${isCurrent ? ' is-active' : ''}`}
                              style={
                                swatch.value === null
                                  ? { background: 'repeating-linear-gradient(45deg, #cbd5e1 0 3px, #fff 3px 6px)' }
                                  : { background: swatch.value }
                              }
                              aria-label={`底色 ${swatch.label}`}
                              title={swatch.label}
                              onClick={() => applyFillColor(swatch.value)}
                            />
                          );
                        })}
                      </div>
                      <label className="dock-custom-color">
                        <span>自定义颜色</span>
                        <span className="dock-custom-picker">
                          <input
                            type="color"
                            value={fillColorValue}
                            onChange={(event) => applyFillColor(event.target.value)}
                          />
                          <code>{firstPaint?.fill === 'transparent' ? '透明' : fillColorValue}</code>
                        </span>
                      </label>
                    </div>
                  )}
                </div>
              )}

              {/* 边框 / 线条样式（12 色 + 自定义取色 + 实/虚/点线 + 粗细 + 圆角 + 透明度） */}
              {strokeTargets.length > 0 && (
                <div className="dock-popover-anchor">
                  <button
                    type="button"
                    className={`dock-prop-btn${activePopover === 'stroke' ? ' is-open' : ''}`}
                    title={connectorTargets.length > 0 ? '线条颜色、线型与粗细' : '边框颜色、线型、圆角与透明度'}
                    onClick={() => togglePopover('stroke')}
                  >
                    <span
                      className="dock-stroke-ring"
                      style={{
                        borderColor:
                          currentStrokeColor === 'transparent' ? '#cbd5e1' : currentStrokeColor,
                        borderStyle: currentStrokeStyle,
                      }}
                    />
                    <span className="dock-prop-label">{connectorTargets.length > 0 ? '线条' : '边框'}</span>
                    <span className="dock-caret">▾</span>
                  </button>
                  {activePopover === 'stroke' && (
                    <div className="dock-popover dock-popover-down dock-stroke-popover" role="menu">
                      <div className="dock-pop-title">{connectorTargets.length > 0 ? '线条颜色' : '边框颜色'}</div>
                      <div className="dock-swatch-grid is-6col">
                        {STROKE_SWATCHES.map((swatch) => {
                          const isCurrent = currentStrokeColor.toLowerCase() === swatch.value.toLowerCase();
                          return (
                            <button
                              key={swatch.label}
                              type="button"
                              className={`dock-swatch-cell${isCurrent ? ' is-active' : ''}`}
                              style={
                                swatch.value === 'transparent'
                                  ? { background: 'repeating-linear-gradient(45deg, #cbd5e1 0 3px, #fff 3px 6px)' }
                                  : { background: swatch.value }
                              }
                              aria-label={`边框色 ${swatch.label}`}
                              title={swatch.label}
                              onClick={() =>
                                applyStrokeOrBoxStyle(
                                  swatch.value === 'transparent'
                                    ? { stroke: 'transparent', strokeWidth: 0 }
                                    : {
                                        stroke: swatch.value,
                                        ...(currentStrokeWidth <= 0 ? { strokeWidth: 1.5 } : {}),
                                      },
                                )
                              }
                            />
                          );
                        })}
                      </div>
                      <label className="dock-custom-color">
                        <span>自定义色</span>
                        <span className="dock-custom-picker">
                          <input
                            type="color"
                            value={strokeColorValue}
                            onChange={(event) =>
                              applyStrokeOrBoxStyle({
                                stroke: event.target.value,
                                ...(currentStrokeWidth <= 0 ? { strokeWidth: 1.5 } : {}),
                              })
                            }
                          />
                          <code>{currentStrokeColor === 'transparent' ? '无' : strokeColorValue}</code>
                        </span>
                      </label>

                      <div className="dock-pop-section">
                        <div className="dock-pop-title">线型与粗细</div>
                        <div className="dock-seg-row">
                          {STROKE_STYLES.map((item) => (
                            <button
                              key={item.value}
                              type="button"
                              className={`dock-seg-btn${currentStrokeStyle === item.value ? ' is-active' : ''}`}
                              onClick={() => applyStrokeOrBoxStyle({ strokeStyle: item.value })}
                            >
                              {item.label}
                            </button>
                          ))}
                        </div>
                        <div className="dock-seg-row">
                          {BORDER_WIDTH_OPTIONS.map((w) => (
                            <button
                              key={w}
                              type="button"
                              className={`dock-seg-btn${Math.abs(currentStrokeWidth - w) < 0.15 ? ' is-active' : ''}`}
                              onClick={() => applyStrokeOrBoxStyle({ strokeWidth: w })}
                            >
                              {w}px
                            </button>
                          ))}
                        </div>
                      </div>

                      {radiusTargets.length > 0 && (
                        <div className="dock-pop-section">
                          <div className="dock-pop-title">圆角</div>
                          <div className="dock-seg-row">
                            {CORNER_RADII.map((item) => (
                              <button
                                key={item.value}
                                type="button"
                                className={`dock-seg-btn${Math.round(currentCornerRadius) === item.value ? ' is-active' : ''}`}
                                onClick={() => applyStrokeOrBoxStyle({ cornerRadius: item.value }, radiusTargets)}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {paintTargets.length > 0 && (
                        <div className="dock-pop-section">
                          <div className="dock-pop-title">不透明度</div>
                          <div className="dock-seg-row">
                            {OPACITY_PRESETS.map((item) => (
                              <button
                                key={item.value}
                                type="button"
                                className={`dock-seg-btn${Math.abs(currentOpacity - item.value) < 0.05 ? ' is-active' : ''}`}
                                onClick={() => applyStrokeOrBoxStyle({ opacity: item.value }, paintTargets)}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 文字排版与颜色 */}
              {(textTargets.length > 0 || connectorTargets.length > 0) && (
                <>
                  <span className="dock-sep" />
                  <div className="dock-stepper" aria-label="字号">
                    <button
                      type="button"
                      title="减小字号"
                      aria-label="字小一点"
                      onClick={() => applyTextStyle({ fontSize: stepFontSize(currentFontSize, -1) })}
                    >
                      −
                    </button>
                    <span className="dock-step-val" title="当前字号（px）">
                      {currentFontSize}
                    </span>
                    <button
                      type="button"
                      title="增大字号"
                      aria-label="字大一点"
                      onClick={() => applyTextStyle({ fontSize: stepFontSize(currentFontSize, 1) })}
                    >
                      +
                    </button>
                  </div>
                </>
              )}

              {textTargets.length > 0 && (
                <>
                  <div className="dock-popover-anchor">
                    <button
                      type="button"
                      className={`dock-prop-btn dock-text-color-btn${activePopover === 'textColor' ? ' is-open' : ''}`}
                      title="文字颜色（10 色 + 自定义取色）"
                      onClick={() => togglePopover('textColor')}
                    >
                      <span className="dock-letter-a">
                        A
                        <i style={{ background: textStyle.color }} />
                      </span>
                      <span className="dock-caret">▾</span>
                    </button>
                    {activePopover === 'textColor' && (
                      <div className="dock-popover dock-popover-down dock-color-popover" role="menu">
                        <div className="dock-pop-title">文字颜色</div>
                        <div className="dock-swatch-grid is-5col">
                          {TEXT_COLORS.map((color) => (
                            <button
                              key={color}
                              type="button"
                              className={`dock-swatch-cell${color.toLowerCase() === textStyle.color.toLowerCase() ? ' is-active' : ''}`}
                              style={{ background: color }}
                              aria-label={`文字颜色 ${color}`}
                              title={color}
                              onClick={() => applyTextStyle({ color })}
                            />
                          ))}
                        </div>
                        <label className="dock-custom-color">
                          <span>自定义字色</span>
                          <span className="dock-custom-picker">
                            <input
                              type="color"
                              value={textColorValue}
                              onChange={(event) => applyTextStyle({ color: event.target.value })}
                            />
                            <code>{textColorValue}</code>
                          </span>
                        </label>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    className={`dock-icon-btn dock-bold-btn${textStyle.fontWeight === 'bold' ? ' is-active' : ''}`}
                    aria-pressed={textStyle.fontWeight === 'bold'}
                    title="加粗"
                    onClick={() =>
                      applyTextStyle({ fontWeight: textStyle.fontWeight === 'bold' ? 'normal' : 'bold' })
                    }
                  >
                    B
                  </button>

                  <div className="dock-align-group" role="group" aria-label="对齐方式">
                    {ALIGN_BUTTONS.map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        className={`dock-icon-btn${textStyle.textAlign === item.value ? ' is-active' : ''}`}
                        aria-pressed={textStyle.textAlign === item.value}
                        title={item.label}
                        onClick={() => applyTextStyle({ textAlign: item.value })}
                      >
                        {item.value === 'left' ? '⯇' : item.value === 'center' ? '≡' : '⯈'}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {/* 风格预设下拉 */}
              {usablePresets.length > 0 && (
                <div className="dock-popover-anchor">
                  <button
                    type="button"
                    className={`dock-prop-btn${activePopover === 'preset' ? ' is-open' : ''}`}
                    title="一键套用预设样式"
                    onClick={() => togglePopover('preset')}
                  >
                    <span className="dock-prop-label">预设</span>
                    <span className="dock-caret">▾</span>
                  </button>
                  {activePopover === 'preset' && (
                    <div className="dock-popover dock-popover-down dock-preset-popover" role="menu">
                      <div className="dock-pop-title">快捷样式预设</div>
                      <div className="dock-preset-list">
                        {usablePresets.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            className="dock-preset-item"
                            title={preset.hint}
                            onClick={() => applyPreset(preset)}
                          >
                            <strong>{preset.label}</strong>
                            <span>{preset.hint.split('——')[0]?.trim()}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 连线专属走线与箭头 */}
              {connectorTargets.length > 0 && (
                <>
                  <span className="dock-sep" />
                  <button
                    type="button"
                    className="dock-prop-btn"
                    title="在柔和曲线、圆角折线、直线之间切换"
                    onClick={toggleConnectorRouting}
                  >
                    {connectorRouting === 'curve'
                      ? '〰 曲线'
                      : connectorRouting === 'elbow'
                        ? '⤴ 折线'
                        : '╱ 直线'}
                  </button>
                  <button
                    type="button"
                    className="dock-prop-btn"
                    title={`${describeArrowMode(arrowMode)}（点一下切换）`}
                    onClick={cycleArrow}
                  >
                    {arrowMode === 'none' ? '— 无箭头' : arrowMode === 'both' ? '↔ 双箭头' : '→ 单箭头'}
                  </button>
                </>
              )}

              {/* 单选几何节点专属：关联 / 下钻子画布 */}
              {singleLinkTarget !== null && (() => {
                const linkedId = singleLinkTarget.linkProjectId;
                const linkedName = linkedId !== undefined ? projectNameById.get(linkedId) : undefined;
                const hasLink = linkedId !== undefined && linkedId !== '';
                const brokenLink = hasLink && linkedName === undefined;
                const otherProjects = projects.filter((p) => p.id !== currentProjectId);
                const suggestedSubName = deriveSubCanvasName(
                  singleLinkTarget.text,
                  projects.map((p) => p.name),
                );
                return (
                  <div className="dock-popover-anchor">
                    <button
                      type="button"
                      className={`dock-prop-btn dock-link-btn${activePopover === 'link' ? ' is-open' : ''}${hasLink ? ' is-linked' : ''}${brokenLink ? ' is-broken' : ''}`}
                      aria-label={
                        brokenLink
                          ? '关联的画布已删除'
                          : linkedName !== undefined
                            ? `已关联子画布「${linkedName}」`
                            : '关联子画布'
                      }
                      title={
                        brokenLink
                          ? '关联的画布已删除（点击重新关联或解除）'
                          : linkedName !== undefined
                            ? `已关联子画布「${linkedName}」（点击管理或切换）`
                            : '关联子画布（支持下钻到另一张画布）'
                      }
                      onClick={() => togglePopover('link')}
                    >
                      <LinkIcon width={13} height={13} />
                      {hasLink && <span className="dock-link-dot" aria-hidden="true" />}
                      <span className="dock-caret">▾</span>
                    </button>
                    {activePopover === 'link' && (
                      <div className="dock-popover dock-popover-down dock-link-popover" role="menu">
                        <div className="dock-pop-title">关联子画布</div>

                        {hasLink && (
                          <div className={`dock-link-current${brokenLink ? ' is-broken' : ''}`}>
                            <div className="dock-link-current-info">
                              <strong>{brokenLink ? '关联画布已删除' : linkedName}</strong>
                              <span>{brokenLink ? '目标项目已不存在' : '当前已关联'}</span>
                            </div>
                            <div className="dock-link-current-ops">
                              {!brokenLink && (
                                <button
                                  type="button"
                                  className="dock-link-go"
                                  onClick={() => void openLinkedProject(linkedId, singleLinkTarget.id)}
                                >
                                  进入 ↗
                                </button>
                              )}
                              <button
                                type="button"
                                className="dock-link-clear"
                                onClick={() => linkElementToProject(singleLinkTarget.id, null)}
                              >
                                解除
                              </button>
                            </div>
                          </div>
                        )}

                        <button
                          type="button"
                          className="dock-link-create"
                          onClick={() => void createAndLinkSubCanvas(singleLinkTarget)}
                        >
                          <span aria-hidden="true">＋</span>
                          <span>新建子画布「{suggestedSubName}」并进入</span>
                        </button>

                        <div className="dock-link-divider" />
                        <div className="dock-link-subtitle">关联到已有画布</div>

                        {otherProjects.length === 0 ? (
                          <div className="dock-link-empty">暂无其他画布，可直接点击上方新建子画布</div>
                        ) : (
                          <div className="dock-link-list">
                            {otherProjects.map((proj) => {
                              const selected = linkedId === proj.id;
                              return (
                                <button
                                  key={proj.id}
                                  type="button"
                                  className={`dock-link-item${selected ? ' is-selected' : ''}`}
                                  onClick={() => linkElementToProject(singleLinkTarget.id, proj.id)}
                                >
                                  <span className="dock-link-item-name">{proj.name}</span>
                                  <span className="dock-link-item-meta">
                                    {selected ? '✓ 已关联' : `${proj.elementCount} 元素`}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* 快捷操作：复制为图片 / 置顶 / 置底 / 删除 */}
              <span className="dock-sep" />
              <button
                type="button"
                className="dock-prop-btn"
                title="将当前选中部分复制为高清图片到剪贴板，可直接 Ctrl+V 粘贴到文档/聊天"
                onClick={() => copyAsImage('selection')}
              >
                复制图
              </button>
              <button
                type="button"
                className="dock-icon-btn"
                title="置于顶层"
                onClick={() => reorderSelected('front')}
              >
                ⤒
              </button>
              <button
                type="button"
                className="dock-icon-btn"
                title="置于底层"
                onClick={() => reorderSelected('back')}
              >
                ⤓
              </button>
              <button
                type="button"
                className="dock-icon-btn is-danger"
                title="删除选中（Delete）"
                onClick={deleteSelected}
              >
                <TrashIcon />
              </button>
            </div>
          )}

          <CanvasView
            foundIds={foundSet}
            background={effectiveCanvasBg}
            projectNameById={projectNameById}
            onOpenLinkedProject={(targetId, elId) => void openLinkedProject(targetId, elId)}
            store={store}
            mode={tool}
            onPlaced={() => pickTool(DEFAULT_TOOL_MODE)}
            onConnectPick={connectPick}
            connectFrom={connectFrom}
            onConnectCancel={() => setConnectFrom(null)}
            onContextElement={openMenu}
            onContextBlank={(at) => openMenu(null, at)}
            editTarget={editTarget}
            onEditStarted={() => setEditTarget(null)}
          />

          {/* 画布悬浮主绘图坞：支持按住左侧握把自由拖动、双击回到默认居中位置 */}
          <div
            ref={mainDockRef}
            className={`canvas-dock${draggingDock === 'main' ? ' is-dragging' : ''}`}
            style={{ transform: `translate(calc(-50% + ${dockOffset.x}px), ${dockOffset.y}px)` }}
            role="toolbar"
            aria-label="画布工具栏"
          >
            {/* 非默认模式时，轻提示贴着主绘图坞上方一起移动，Esc 立即回到选择模式 */}
            {(tool !== 'select' || connectFrom !== null) && (
              <div className="canvas-mode-pill" role="status">
                <span>{describeToolMode(tool, connectFrom !== null)}</span>
                <button
                  type="button"
                  onClick={() => {
                    setConnectFrom(null);
                    pickTool(DEFAULT_TOOL_MODE);
                  }}
                >
                  退出
                </button>
              </div>
            )}

            <button
              type="button"
              className="dock-drag-handle"
              aria-label="拖动工具栏"
              title="按住拖动工具栏 · 双击回到居中"
              onPointerDown={(event) => beginDockDrag(event, 'main')}
              onPointerMove={moveDockDrag}
              onPointerUp={endDockDrag}
              onPointerCancel={endDockDrag}
              onDoubleClick={() => resetDockOffset('main')}
            >
              <span />
              <span />
              <span />
              <span />
              <span />
              <span />
            </button>

            <div className="dock-group" role="group" aria-label="鼠标模式">
              <button
                type="button"
                className={`dock-btn${tool === 'select' ? ' is-active' : ''}`}
                aria-pressed={tool === 'select'}
                onClick={() => pickTool('select')}
                title={`选择与框选（${TOOL_SHORTCUTS.select.toUpperCase()}）`}
              >
                <CursorIcon />
                <span>选择</span>
              </button>
              <button
                type="button"
                className={`dock-btn${tool === 'pan' ? ' is-active' : ''}`}
                aria-pressed={tool === 'pan'}
                onClick={() => pickTool('pan')}
                title={`抓手平移画布（${TOOL_SHORTCUTS.pan.toUpperCase()}）`}
              >
                <HandIcon />
                <span>平移</span>
              </button>
              <button
                type="button"
                className={`dock-btn${tool === 'connect' ? ' is-active' : ''}`}
                aria-pressed={tool === 'connect'}
                onClick={() => pickTool('connect')}
                title={`连线：先点起点再点终点（${TOOL_SHORTCUTS.connect.toUpperCase()}）`}
              >
                <ConnectIcon />
                <span>连线</span>
              </button>
            </div>

            <span className="dock-sep" />

            <div className="dock-group" role="group" aria-label="新建元素">
              <button
                type="button"
                className={`dock-btn${tool === 'text' ? ' is-active' : ''}`}
                aria-pressed={tool === 'text'}
                onClick={() => pickTool('text')}
                title={`文本（${TOOL_SHORTCUTS.text.toUpperCase()}）`}
              >
                {TOOL_ICONS.text}
                <span>文本</span>
              </button>
              <button
                type="button"
                className={`dock-btn${tool === 'note' ? ' is-active' : ''}`}
                aria-pressed={tool === 'note'}
                onClick={() => pickTool('note')}
                title={`便签（${TOOL_SHORTCUTS.note.toUpperCase()}）`}
              >
                {TOOL_ICONS.note}
                <span>便签</span>
              </button>
              <button
                type="button"
                className={`dock-btn${tool === 'rounded' || tool === 'rect' ? ' is-active' : ''}`}
                aria-pressed={tool === 'rounded' || tool === 'rect'}
                onClick={() => pickTool('rounded')}
                title="矩形（可在属性栏随时切换直角 / 圆角，快捷键 R / U）"
              >
                {TOOL_ICONS.rounded}
                <span>矩形</span>
              </button>

              {/* 更多图形弹出网格（去重合并后 6 种几何图形） */}
              <div className="dock-popover-anchor">
                <button
                  type="button"
                  className={`dock-btn${activeExtraShape !== null || activePopover === 'dockShapes' ? ' is-active' : ''}`}
                  aria-expanded={activePopover === 'dockShapes'}
                  onClick={() => togglePopover('dockShapes')}
                  title="更多图形：椭圆、菱形、三角形、六边形、圆柱"
                >
                  {activeExtraShape !== null ? TOOL_ICONS[activeExtraShape] : <DiamondIcon />}
                  <span>{activeExtraShape !== null ? TOOL_LABELS[activeExtraShape] : '图形'}</span>
                  <span className="dock-caret">▴</span>
                </button>
                {activePopover === 'dockShapes' && (
                  <div className="dock-popover dock-popover-up dock-shape-popover" role="menu">
                    <div className="dock-pop-title">选择要放置的图形</div>
                    <div className="dock-shape-grid">
                      {PICKER_SHAPES.map((kind) => {
                        const isCurrent = kind === 'rounded' ? tool === 'rounded' || tool === 'rect' : tool === kind;
                        return (
                          <button
                            key={kind}
                            type="button"
                            className={`dock-shape-item${isCurrent ? ' is-active' : ''}`}
                            onClick={() => {
                              pickTool(kind);
                              setActivePopover(null);
                            }}
                          >
                            {TOOL_ICONS[kind]}
                            <span>{shapeDisplayLabel(kind)}</span>
                            <kbd>{(kind === 'rounded' ? TOOL_SHORTCUTS.rect : TOOL_SHORTCUTS[kind]).toUpperCase()}</kbd>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <span className="dock-sep" />

            <div className="dock-group" role="group" aria-label="快捷操作">
              <button
                type="button"
                className="dock-btn dock-btn-icon"
                onClick={() => store.undo()}
                disabled={store.getHistory().length === 0}
                title="撤销（Ctrl+Z）"
                aria-label="撤销"
              >
                <UndoIcon />
              </button>
              <button
                type="button"
                className="dock-btn dock-btn-icon"
                onClick={() => store.redo()}
                disabled={store.getRedoHistory().length === 0}
                title="重做（Ctrl+Shift+Z）"
                aria-label="重做"
              >
                <RedoIcon />
              </button>
              <button
                type="button"
                className="dock-btn dock-btn-accent"
                onClick={tidyAndBeautify}
                disabled={doc.elements.length === 0}
                title={isGuideProject ? '恢复原始练习的位置、尺寸和样式，保留文字和新增元素' : '一键排版美化：确定性对齐 + 丝滑曲线/折线 + 分层配色（可 Ctrl+Z 撤销）'}
              >
                <span>{isGuideProject ? '↺' : '✦'} {tidyLabel}</span>
              </button>
            </div>
          </div>

          {/* 画布右上角 · 极简可折叠小地图 */}
          {minimapOpen && (
            <Minimap
              elements={doc.elements}
              viewport={doc.viewport}
              canvasSize={size}
              selectedIds={selection}
              onNavigate={(next) => store.setViewport(next)}
              onClose={toggleMinimap}
            />
          )}

          {/* 画布右下角 · 缩放、全览与小地图开关悬浮胶囊 */}
          <div
            ref={zoomDockRef}
            className={`canvas-zoom-dock${draggingDock === 'zoom' ? ' is-dragging' : ''}`}
            style={{ transform: `translate(${visibleZoomOffset.x}px, ${visibleZoomOffset.y}px)` }}
            role="group"
            aria-label="缩放控制"
          >
            <button
              type="button"
              className="dock-drag-handle"
              aria-label="拖动预览栏"
              title="按住拖动预览栏 · 双击恢复默认位置"
              onPointerDown={(event) => beginDockDrag(event, 'zoom')}
              onPointerMove={moveDockDrag}
              onPointerUp={endDockDrag}
              onPointerCancel={endDockDrag}
              onDoubleClick={() => resetDockOffset('zoom')}
            >
              <span /><span /><span /><span /><span /><span />
            </button>
            <button type="button" onClick={() => zoomBy(1 / ZOOM_STEP)} title="缩小">
              −
            </button>
            <button type="button" className="zoom-val" onClick={resetZoom} title="重置为 100%">
              {Math.round(doc.viewport.zoom * 100)}%
            </button>
            <button type="button" onClick={() => zoomBy(ZOOM_STEP)} title="放大">
              +
            </button>
            <span className="zoom-sep" />
            <button type="button" onClick={fitAllToView} title="缩放并居中显示全部内容">
              全览
            </button>
            <button
              type="button"
              className={minimapOpen ? 'is-active' : undefined}
              aria-pressed={minimapOpen}
              onClick={toggleMinimap}
              title={minimapOpen ? '收起小地图' : '展开小地图'}
            >
              地图
            </button>
          </div>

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
            滚轮缩放 · 双击改字 · 右键菜单 · Shift 多选
          </div>
        </div>

        {/* 收起时用 CSS 藏起来而不是卸载；切项目时用 key 隔离会话，
            避免把上一个项目的聊天历史和元素 id 带到新项目里。 */}
        {panelOpen && (
          <div
            className={`panel-resizer is-right${resizingPane === 'side' ? ' is-active' : ''}`}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整对话栏宽度"
            title="拖动调整对话栏宽度 · 双击恢复默认"
            onPointerDown={(event) => beginPanelResize(event, 'side')}
            onPointerMove={movePanelResize}
            onPointerUp={endPanelResize}
            onPointerCancel={endPanelResize}
            onDoubleClick={() => resetPanelWidth('side')}
          />
        )}
        <aside
          className={`side-panel${panelOpen ? '' : ' is-hidden'}`}
          style={panelOpen ? { width: sideWidth } : undefined}
          aria-hidden={!panelOpen}
        >
          <LogPanel store={store} />

          <ChatPanel
            background={effectiveCanvasBg}
            key={currentProjectId}
            backend={backend}
            projectId={currentProjectId}
            initialChat={currentChat}
            store={store}
            canvasSize={size}
            draft={chatDraft?.projectId === currentProjectId ? chatDraft : null}
            modelConfig={modelConfig}
            execMode={execMode}
            stepLimit={stepLimit}
            embedding={embedding}
            onOpenSettings={() => openSettings('ai')}
            onClose={() => setPanelOpen(false)}
          />
        </aside>
        {!panelOpen && (
          <button
            type="button"
            ref={launcherRef}
            className="chat-launcher"
            onClick={() => setPanelOpen(true)}
            title="打开对话栏（快捷键不用记，点这里就行）"
          >
            <span className="chat-launcher-mark">&gt;_</span>
            对话
          </button>
        )}
      </main>

      <SettingsModal
        dialogRef={settingsDialogRef}
        onOpenChange={(next) => {
          settingsOpenRef.current = next;
        }}
        modelConfig={modelConfig}
        onSaveModelConfig={applyModelConfig}
        execMode={execMode}
        onExecMode={applyExecMode}
        stepLimit={stepLimit}
        onStepLimit={applyStepLimit}
        embedding={embedding}
        onEmbedding={applyEmbedding}
        currentProjectName={currentProjectName}
        projectBg={currentProjectBg}
        onProjectBg={applyProjectBg}
        canvasBg={canvasBg}
        onCanvasBg={applyCanvasBg}
        minimapOpen={minimapOpen}
        onToggleMinimap={toggleMinimap}
        actorName={actorName}
        onActorName={commitActorName}
        remoteRoom={remoteRoom}
        remoteStatus={remoteStatus}
        onResetLayout={resetAllLayout}
      />
    </div>
  );
}
