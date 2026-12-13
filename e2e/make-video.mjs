/**
 * 把验收截图合成一段演示视频（mp4）。
 *
 * 为什么不直接用 Playwright 的录像：`recordVideo` 只会把「画面变化的帧」按 25fps
 * 顺序写进文件，长时间静止的等待会被压掉 —— 一次 ~90 秒的演示录出来只有 4.5 秒，
 * 变成了快进。截图是真跑出来的，用它做带字幕的逐镜头视频，时长和可读性都可控。
 *
 * 用法：
 *   node e2e/make-video.mjs            # 输出 docs/演示视频/演示视频.mp4
 *   FFMPEG=/path/to/ffmpeg node e2e/make-video.mjs
 *
 * 需要 ffmpeg（本机在 WinGet 的 Gyan.FFmpeg 包里）。
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const SHOT_DIR = resolve(root, 'docs/验收截图');
const OUT_DIR = resolve(root, 'docs/演示视频');
const OUT = resolve(OUT_DIR, '演示视频.mp4');

/**
 * 找 ffmpeg：环境变量 > PATH 里的 ffmpeg > 本机常见的安装位置。
 * 不写死某台机器的绝对路径 —— 换个人 clone 下来还要能跑。
 */
function findFfmpeg() {
  if (process.env.FFMPEG) return process.env.FFMPEG;
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ffmpeg'], {
    encoding: 'utf8',
  });
  const hit = (which.stdout ?? '').split(/\r?\n/u).map((s) => s.trim()).find((s) => s !== '');
  if (which.status === 0 && hit) return hit;
  const guesses = [
    'C:/ffmpeg/bin/ffmpeg.exe',
    'C:/Program Files/ffmpeg/bin/ffmpeg.exe',
    // Playwright 自带的那份只有 VP8，合成 mp4 会报 preset 不认识 —— 只作最后的兜底提示
    'C:/Users/20604/AppData/Local/ms-playwright/ffmpeg-1011/ffmpeg-win64.exe',
  ];
  return guesses.find((p) => existsSync(p)) ?? 'ffmpeg';
}

const FFMPEG = findFfmpeg();
const FONT = 'C:/Windows/Fonts/msyh.ttc';

/**
 * 片尾的用例数从 PROJECT.md 读，避免「改了测试忘了改片尾」。
 * 读不到就退化成一句不带数字的话。
 */
const TEST_COUNT = (() => {
  try {
    const text = readFileSync(resolve(root, 'docs/PROJECT.md'), 'utf8');
    const m = /\*\*\s*(\d+)\s*个用例\s*\//u.exec(text);
    return m ? m[1] : null;
  } catch {
    return null;
  }
})();

/** 每一屏：标题 + 截图 + 字幕。caption 里不要出现冒号/单引号/反斜杠。 */
const SLIDES = [
  { caption: '1 打开就有示例画布 7 个元素', file: '01-初始画布.png' },
  { caption: '2 一句话生成流程图 元素变成 12 个', file: '02-生成流程图.png' },
  { caption: '3 选中便签 它能说出你选中的是什么', file: '03-感知选中元素.png' },
  { caption: '4a 切到先确认模式 改画布前先问你', file: '04a-先确认模式.png' },
  { caption: '4b 要删元素 先弹审批卡等你点头', file: '04b-审批卡.png' },
  { caption: '4b 点拒绝之后 一个元素都没动', file: '04b-拒绝后没动.png' },
  { caption: '4c 点批准之后 才真的删掉', file: '04c-批准后真删了.png' },
  { caption: '4d 一次撤销 便签回来了', file: '04d-撤销后回来.png' },
  { caption: '5 主动体检 给出可执行的建议卡', file: '05-体检卡片.png' },
  { caption: '6 刷新之后 画布和执行记录都还在', file: '06-刷新后还在.png' },
  { caption: '7 新建空白画布 0 个元素', file: '07-空白画布.png' },
  { caption: '8 从空白一句话生成结构图', file: '08-从空白生成结构图.png' },
  { caption: '9 换成真实模型 走 HTTP 和工具调用', file: '09-真实模型链路.png' },
];

const missing = SLIDES.filter((s) => !existsSync(resolve(SHOT_DIR, s.file)));
if (missing.length > 0) {
  console.error(`缺截图：${missing.map((s) => s.file).join(', ')}（先跑 node e2e/demo.mjs）`);
  process.exit(1);
}
if (!existsSync(FFMPEG) && !(FFMPEG === 'ffmpeg' && spawnSync('ffmpeg', ['-version']).status === 0)) {
  console.error(`找不到 ffmpeg：${FFMPEG}（用 FFMPEG=... 指定）`);
  process.exit(1);
}

const W = 1440;
const H = 900;
const SLIDE_SECONDS = 3.2;

const TMP_DIR = resolve(root, '.tmp/captions');
mkdirSync(TMP_DIR, { recursive: true });
let captionSeq = 0;
/** 字幕写文件再由 drawtext 读：省掉 filter 语法里一堆引号转义。 */
function captionFile(text) {
  const file = resolve(TMP_DIR, `c${captionSeq}.txt`);
  writeFileSync(file, text, 'utf8');
  captionSeq += 1;
  return file;
}
/**
 * ffmpeg 的 filter 参数里 `:` 是分隔符，Windows 路径的 `C:` 要转义两层（filter → options），
 * 很容易写错。干脆把字体复制到项目里、用相对路径，彻底不出现冒号。
 */
const FONT_REL = '.tmp/msyh.ttc';
copyFileSync(FONT, resolve(root, FONT_REL));
/** 相对 root 的路径（spawn 时 cwd=root）。 */
const relPath = (path) => path.slice(root.length + 1).replace(/\\/gu, '/');
const drawtext = (text, size, y, color = 'white', box = true) =>
  [
    `drawtext=fontfile=${FONT_REL}`,
    `textfile=${relPath(captionFile(text))}`,
    `fontsize=${size}`,
    `fontcolor=${color}`,
    'x=(w-text_w)/2',
    `y=${y}`,
    ...(box ? ['box=1', 'boxcolor=black@0.58', 'boxborderw=14'] : []),
  ].join(':');

const inputs = [];
const filters = [];
let index = 0;

// 片头：纯色背景 + 标题
inputs.push('-f', 'lavfi', '-t', '3.0', '-i', `color=c=0x0f172a:s=${W}x${H}:r=25`);
filters.push(
  `[${index}:v]${drawtext('智能画布 · 验收演示', 64, '(h-text_h)/2-40', 'white', false)},${drawtext('Agent 能读、也能改的画布', 32, '(h-text_h)/2+60', '0xcbd5e1', false)}[v${index}]`,
);
index += 1;

for (const slide of SLIDES) {
  inputs.push('-loop', '1', '-t', String(SLIDE_SECONDS), '-i', resolve(SHOT_DIR, slide.file));
  filters.push(
    `[${index}:v]scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=white,setsar=1,${drawtext(slide.caption, 30, 'h-64')}[v${index}]`,
  );
  index += 1;
}

// 片尾
inputs.push('-f', 'lavfi', '-t', '3.5', '-i', `color=c=0x0f172a:s=${W}x${H}:r=25`);
filters.push(
  `[${index}:v]${drawtext('10 步自动化验收全部通过', 52, '(h-text_h)/2-50', 'white', false)},${drawtext(TEST_COUNT ? `${TEST_COUNT} 个单元测试 · 可替换的模型与工具协议` : '单元测试全绿 · 可替换的模型与工具协议', 30, '(h-text_h)/2+50', '0xcbd5e1', false)}[v${index}]`,
);

const filterGraph = [
  filters.join(';'),
  `${Array.from({ length: index + 1 }, (_, i) => `[v${i}]`).join('')}concat=n=${index + 1}:v=1:a=0[out]`,
].join(';');

mkdirSync(OUT_DIR, { recursive: true });
const args = [
  '-hide_banner',
  '-y',
  ...inputs,
  '-filter_complex',
  filterGraph,
  '-map',
  '[out]',
  '-c:v',
  'libx264',
  '-preset',
  'medium',
  '-crf',
  '23',
  '-pix_fmt',
  'yuv420p',
  '-movflags',
  '+faststart',
  OUT,
];

console.log(`合成 ${SLIDES.length + 2} 屏 → ${OUT}`);
const result = spawnSync(FFMPEG, args, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
if (result.status !== 0) {
  console.error(`ffmpeg 失败，退出码 ${result.status}`);
  process.exit(1);
}
writeFileSync(resolve(OUT_DIR, 'README.md'), [
  '# 演示视频',
  '',
  '- `演示视频.mp4` —— 交作业用的演示片，由 `node e2e/make-video.mjs` 从 `docs/验收截图/` 的真截图合成，',
  '  每屏带一句字幕，顺序与 `docs/DEMO.md` 的镜头一致（10 步验收 + 真实模型链路）。',
  '- `演示视频.webm` —— Playwright 跑 `E2E_VIDEO=1 node e2e/demo.mjs` 时的原始录像。',
  '  Playwright 只记录画面变化的帧，静止等待会被压缩，所以它只是一个约 5 秒的快进版，留作原始记录。',
  '',
  '重做：先 `npm run preview`（或 `npm run dev`），再 `node e2e/demo.mjs` 生成截图，最后 `node e2e/make-video.mjs`。',
].join('\n'));
console.log('完成。');
