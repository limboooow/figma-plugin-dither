<p align="center">
  <img src="./assets/icon.svg" alt="点阵仿色 Dither Vector" width="96" height="96" />
</p>

# 点阵仿色（Dither Vector）

将 Figma 中的渐变或纯色图层一键转换为**可编辑的矢量点阵仿色（Dither）**或**高清像素填充（Image Fill）**的 Figma 插件。

## 核心特性

- **双模式支持**
  - **渐变转仿色**：原生读取 Figma 全部 4 种渐变（`Linear` / `Radial` / `Angular` / `Diamond`）及其 `gradientTransform` 与透明度。
  - **色块转仿色**：基于源图层纯色自动生成邻近双色组合，支持自由拾色、独立不透明度及 A/B 面积比例调节。
- **5 种精选仿色算法**
  - `Bayer 8×8`（经典有序网点）、`Bayer 4×4`（粗像素网点）、`蓝噪点`（32×32 Void-and-Cluster 自然颗粒）、`随机噪点`（可设种子）、`Atkinson`（复古高反差误差扩散，带密度补偿）。
- **矢量 + 像素图双输出**
  - **矢量模式**：支持「按颜色合并相邻轮廓」（4 连通边界追踪 + 共线简化，`EVENODD` 绕组规则，每个颜色仅生成 1 个 `VectorNode`）与「独立方格」模式；自动克隆原图层作为 `isMask` 蒙版贴合轮廓；内置 50,000 格上限保护。
  - **像素图模式**：离屏 Canvas 自动 1×/2× 锐利导出 PNG，直接作为 `IMAGE` Fill 赋给克隆形状，零蒙版层级。
- **无损二次编辑 & 实时响应**
  - 使用 `pluginData` 保存参数与原图层 ID，默认隐藏原图层；选中结果组自动回填参数并原地替换更新。
  - 兼容多选批量生成；通过 `PageNode.on('nodechange')` 监听同图层填充/尺寸变化并自动刷新预览。
- **原生 Figma 体验**
  - 100% 跟随 Figma 明暗主题变量，支持 60fps Canvas 实时预览。

## 本地开发与构建

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

构建产物位于 `dist/code.js` 与 `dist/index.html`。

## 在 Figma 桌面端导入使用

1. 运行 `pnpm build`（或从 Releases 下载已打包的发布压缩包并解压）。
2. 打开 **Figma 桌面客户端**，菜单选择 `Plugins → Development → Import plugin from manifest...`。
3. 选中项目根目录的 `manifest.json`。
4. 在画布中运行 `Plugins → Development → 点阵仿色`。

### 调试日志

在 Figma 桌面端打开 `Plugins → Development → Open Console`，可按前缀过滤核心日志：
- `[DitherVector:main]`：主线程选区解析、属性变更监听、渐变矩阵、矢量/像素图生成耗时与错误堆栈。
- `[DitherVector:ui]`：UI 侧消息收发、降采样状态、离屏 PNG 编码体积与耗时。
