/**
 * 工具栏图标。
 *
 * 都是 14px 的线性图标，颜色跟着 currentColor 走 —— 按钮的文字色改了，
 * 图标自动跟着改，不用为 hover / disabled 各写一套。
 *
 * 单独一个文件是为了 App.tsx 别被几十行 <path> 淹掉。
 */
import type { ReactElement, SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

function Icon({ children, ...rest }: IconProps): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

/** 文本：一个「T」。 */
export function TextIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M3 4h10M8 4v9M6 13h4" />
    </Icon>
  );
}

/** 选择：标准箭头光标。 */
export function CursorIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M4 2.5v10l2.6-2.6h3.9z" />
    </Icon>
  );
}

/** 平移：一只张开的手。 */
export function HandIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M5 9V4.5a1 1 0 0 1 2 0V8M7 8V3.5a1 1 0 0 1 2 0V8M9 8V4.5a1 1 0 0 1 2 0V9M11 9V7a1 1 0 0 1 2 0v3.5a3.5 3.5 0 0 1-3.5 3.5h-1A4.5 4.5 0 0 1 4 9.5V9a1 1 0 0 1 1-1" />
    </Icon>
  );
}

/** 连线：一条带箭头的斜线（截图里也是这个样子）。 */
export function ConnectIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M3 11 11 3" />
      <path d="M7 3h4v4" />
    </Icon>
  );
}

/** 便签：折角的小方块。 */
export function NoteIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M3 3h7l3 3v7H3z" />
      <path d="M10 3v3h3" />
    </Icon>
  );
}

export function RectIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <rect x="2.5" y="4" width="11" height="8" rx="1.5" />
    </Icon>
  );
}

export function EllipseIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <ellipse cx="8" cy="8" rx="5.5" ry="4" />
    </Icon>
  );
}

export function DiamondIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M8 2.5 13.5 8 8 13.5 2.5 8z" />
    </Icon>
  );
}

/** 圆角矩形：四个角明显圆一点，一眼能和平角矩形分开。 */
export function RoundedIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <rect x="2.5" y="4" width="11" height="8" rx="3.5" />
    </Icon>
  );
}

/** 三角形：等边，底边贴着图标底。 */
export function TriangleIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M8 2.8 13.6 13H2.4z" />
    </Icon>
  );
}

/** 六边形：左右两个尖角。 */
export function HexagonIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M5.2 3.2h5.6L13.6 8l-2.8 4.8H5.2L2.4 8z" />
    </Icon>
  );
}

/** 圆柱：上下两条弧 + 侧边，顶盖再补一条下半弧才看得出是立体的。 */
export function CylinderIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M2.6 5.4a5.4 2.2 0 0 1 10.8 0v5.2a5.4 2.2 0 0 1-10.8 0z" />
      <path d="M2.6 5.4a5.4 2.2 0 0 0 10.8 0" />
    </Icon>
  );
}

export function DownloadIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M8 2.5v7" />
      <path d="M5 7 8 10l3-3" />
      <path d="M2.5 11.5v1a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-1" />
    </Icon>
  );
}

/** 一键整理：三条长短不一的横线，右边各对齐到一个栅格 —— 「摆整齐」的记号。 */
export function TidyIcon(props: SVGProps<SVGSVGElement>): ReactElement {
  return (
    <Icon {...props}>
      <path d="M3 4h6" />
      <path d="M3 8h9" />
      <path d="M3 12h5" />
      <path d="M12.5 3.5v9" />
    </Icon>
  );
}

export function RedoIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M13 8H6a3 3 0 0 0 0 6h3" />
      <path d="M10.5 5.5 13 8l-2.5 2.5" />
    </Icon>
  );
}

export function UndoIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M3 8h7a3 3 0 0 1 0 6H7" />
      <path d="M5.5 5.5 3 8l2.5 2.5" />
    </Icon>
  );
}

export function TrashIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M3 4.5h10M6.5 4.5V3h3v1.5" />
      <path d="M4.5 4.5 5 13h6l.5-8.5" />
    </Icon>
  );
}

export function RefreshIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M13 8a5 5 0 1 1-1.6-3.7" />
      <path d="M13 2.5V5h-2.5" />
    </Icon>
  );
}

/** 发送：纸飞机。 */
export function SendIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M14 2 7 9" />
      <path d="M14 2 9.5 14 7 9 2 6.5z" />
    </Icon>
  );
}

/** 重命名 / 编辑：一支细线斜铅笔。 */
export function EditIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.8 12.4 2.5 13.5l1.1-3.3z" />
      <path d="M9.8 4.2l2.1 2.1" />
    </Icon>
  );
}

/** 设置：极简六齿细线齿轮。 */
export function SettingsIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2.2v1.5M8 12.3v1.5M2.2 8h1.5M12.3 8h1.5M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9 11 5M5 11l-1.1 1.1" />
    </Icon>
  );
}

/** 关联子画布：双环链条。 */
export function LinkIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M6.7 9.3 9.3 6.7" />
      <path d="M9 10.6 7.4 12.2a2.6 2.6 0 0 1-3.6-3.6L5.4 7" />
      <path d="M7 5.4 8.6 3.8a2.6 2.6 0 0 1 3.6 3.6L10.6 9" />
    </Icon>
  );
}

/** 下钻跳转：斜向右上的微型箭头。 */
export function DrillOutIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M4.5 11.5 11.5 4.5" />
      <path d="M6 4.5h5.5V10" />
    </Icon>
  );
}

/** 加号：新建画布主按钮图标。 */
export function PlusIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </Icon>
  );
}

/** 搜索：简洁放大镜图标。 */
export function SearchIcon(props: IconProps): ReactElement {
  return (
    <Icon {...props}>
      <circle cx="7.2" cy="7.2" r="4.3" />
      <path d="m10.5 10.5 3 3" />
    </Icon>
  );
}
