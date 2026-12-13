# 演示视频

- `演示视频.mp4` —— 交作业用的演示片，由 `node e2e/make-video.mjs` 从 `docs/验收截图/` 的真截图合成，
  每屏带一句字幕，顺序与 `docs/DEMO.md` 的镜头一致（10 步验收 + 真实模型链路）。
- `演示视频.webm` —— Playwright 跑 `E2E_VIDEO=1 node e2e/demo.mjs` 时的原始录像。
  Playwright 只记录画面变化的帧，静止等待会被压缩，所以它只是一个约 5 秒的快进版，留作原始记录。

重做：先 `npm run preview`（或 `npm run dev`），再 `node e2e/demo.mjs` 生成截图，最后 `node e2e/make-video.mjs`。

## 2026-12-13 的状态

- 截图已在本次界面调整后重跑（工具栏单行、体检条悬浮、窄屏断点），`docs/验收截图/` 里的 13 张是最新的。
- 视频还没重做：合成 mp4 需要带 libx264 的完整 ffmpeg，这台机器上只有 Playwright 自带的精简版
  （只含 libvpx/VP8，`Unrecognized option 'preset'`）。所以 `演示视频.mp4` 仍是旧界面。
- 有完整 ffmpeg 后一条命令即可刷新：

```bash
FFMPEG="C:/path/to/ffmpeg.exe" node e2e/make-video.mjs
```
