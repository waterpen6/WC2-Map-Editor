# 世界征服者 2 地图编辑器

**WC2 Map Editor** 是为《世界征服者 2》MOD 创作设计的地图工具。你可以从底图开始绘制地块，也可以打开已有地图，调整边界、通行规则和视觉样式，再将地图交给可视化编辑器编排剧本。

项目采用 Vue 3 和 TypeScript 开发，使用 npm workspaces 管理共享模块。Web 版支持浏览器内编辑，Windows 桌面版通过 Electron 和 Rust 工具提供本地文件处理及原生地图交换能力。

## 地图制作

1. **创建或导入**：新建地图、从图片识别区域，或打开已有的地图工程。
2. **调整地块**：使用画笔修整轮廓，分割或合并区域，检查邻接关系和跨区连接。
3. **配置规则**：设置地块的海陆属性、进入费用、叠兵上限和单向通行关系。
4. **编辑外观**：调整陆地与海洋纹理、边界线和海岸样式。
5. **保存与交换**：保留可继续编辑的工程，需要在其他工具中使用时再导出原生地图包。

| 文件格式 | 用途 |
| --- | --- |
| `.wc2map` | 保存地图素材和编辑数据，适合后续修改与协作 |
| 原生地图包 `.zip` | 交换游戏所需的地图资源，可导入兼容的可视化编辑器 |

## 快速开始

### Web 版

仅开发 Web 版时，只需要本仓库。推荐使用 Windows x64、Node.js 22.16.0 和 npm 10.9.2。

```sh
git clone https://github.com/waterpen6/WC2-Map-Editor.git
cd WC2-Map-Editor
npm ci
npm run dev:web
```

默认开发地址为 [http://127.0.0.1:4173](http://127.0.0.1:4173)。需要使用本地桥接工具或与可视化编辑器直接交换地图时，请使用桌面版。

### Windows 桌面版

桌面版从 [ConqueringEditor-Tauri](https://github.com/waterpen6/ConqueringEditor-Tauri) 仓库构建地图桥接和图像预览工具。在地图编辑器的父目录中克隆配套仓库：

```sh
git clone https://github.com/waterpen6/ConqueringEditor-Tauri.git
```

两个仓库的目录结构如下：

```text
workspace/
├── WC2-Map-Editor/
│   ├── apps/
│   └── packages/
└── ConqueringEditor-Tauri/
    ├── scripts/
    └── src-tauri/
```

安装 [rustup](https://rustup.rs/) 和 Visual Studio 2022 Build Tools。选择“使用 C++ 的桌面开发”，包含 MSVC x64 工具和 Windows SDK。Rust 版本及编译目标由 `ConqueringEditor-Tauri/rust-toolchain.toml` 指定。

在 `WC2-Map-Editor/` 根目录执行：

```sh
npm ci
npm run build:map-bridge
npm run dev:desktop
```

[桥接构建脚本](scripts/build-map-bridge.cjs) 会生成 `wc2-map-bridge.exe` 和 `wc2-image-preview.exe`，并复制到 `apps/desktop/bin/`。修改相关 Rust 代码后，重新执行 `npm run build:map-bridge` 即可更新本地工具。

## 构建命令

| 命令 | 用途 |
| --- | --- |
| `npm run typecheck` | 检查前端 TypeScript 类型 |
| `npm run build:web` | 将 Web 版构建到 `dist/web/` |
| `npm run preview:web` | 在本地预览已构建的 Web 版 |
| `npm run build:desktop` | 依次构建桥接工具、Web 版和 Windows x64 安装包，输出到 `release/` |

## 代码结构

| 目录 | 职责 |
| --- | --- |
| [apps/editor/](apps/editor/) | 编辑界面、地图渲染、交互工具和后台计算 |
| [apps/desktop/](apps/desktop/) | Electron 主进程、文件操作和桌面集成 |
| [packages/](packages/) | 地图模型、图片识别、格式编解码、兼容处理和校验 |
| [protocol/](protocol/) | 原生地图包与跨编辑器交换协议 |

## 参与贡献

反馈地图问题时，请注明使用的是 Web 版还是桌面版，并提供地图来源格式、尺寸、复现步骤及预期结果。示例地图应只包含可公开分享的素材。

修改共享模块或文件格式时，请在 Pull Request 中说明对旧地图读取、保存后重开以及跨编辑器往返的影响，尤其是地块编号、边界、邻接关系和通行费用。

## 许可证

本项目为独立的社区工具，与 EasyTech 无隶属关系。编辑器自有代码采用 [MIT 许可证](LICENSE)。第三方依赖遵循各自的许可。游戏本体、商标、地图底图和其他第三方素材的权利归各自权利人所有。
