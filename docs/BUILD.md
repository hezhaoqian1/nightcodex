# 夜谱（Nightcodex）确定性发布构建与交付指南（`docs/BUILD.md`）

> 适用对象：**全体研发、构建与发布人员**。  
> 核心目标：提供一条零残留、可字节级复现、自带产物完整性校验与安全输出目录守卫的发布构建流水线（`npm run build:release`），并固化发版前门禁与静态子路径部署规范。

---

## 1. 环境要求与锁定依赖

| 项目 | 规范版本 / 要求 | 说明 |
|---|---|---|
| **Node.js** | `^22.18.0 \|\| ^24.0.0 \|\| >=26.0.0`（声明于 `package.json#engines.node`） | 实测基线环境：`Node v26.13.1` + `npm 11.20.0`，原生 Strip-Only TypeScript 搭配 `tools/balance/ts-loader.mjs` 零转译直跑 |
| **依赖安装** | `npm ci` | 严禁在发版流水线中使用 `npm install` 漂移锁文件；依赖以 `package-lock.json` 为唯一真源 |
| **运行时引擎** | `phaser@3.90.0`（**精确锁版本**） | `package.json` 与 `package-lock.json` 严格锁定 `3.90.0`，禁用 `^`/`~` 浮动范围 |
| **构建与测试链** | `vite@8.4.0`（Rolldown）、`vitest@5.1.2`、`typescript@7.0.2`（当前锁文件版本） | 实际安装版本以 `package-lock.json` 为唯一真源；`tests/release-config-stability.test.ts` 强制校验 `phaser@3.90.0` 精确锁版及 `package.json` ↔ `package-lock.json` 同步（含 `dependencies`、`devDependencies` 与 `engines.node`） |

---

## 2. 一键干净可复现构建命令

发布构建脚本入口为 `tools/release/build.ts`（通过 `node --import ./tools/balance/ts-loader.mjs tools/release/build.ts` 执行，已在 `package.json` 注册为 `build:release`）：

```bash
# 1. 标准干净发布构建（清空并重建 dist/，完成产物校验并写入 dist/build-manifest.json）
npm run build:release

# 2. 双次干净重建 + 字节级可复现校验（推荐发版前与 CI 必跑）
npm run build:release -- --verify-reproducible

# 3. 机器可读 JSON 输出（供自动化脚本解析）
npm run build:release -- --json
# 如需在管道中获得零 npm 头部回显的纯净 stdout JSON：
npm run --silent build:release -- --json
# 或直接通过 Node v26 Strip-Only 调用：
node --import ./tools/balance/ts-loader.mjs tools/release/build.ts --verify-reproducible --json

# 4. 指定隔离输出目录（必须严格位于仓库内非受保护路径或系统临时目录 os.tmpdir() 内）
npm run build:release -- --out-dir .tmp-release-dist --verify-reproducible
```

### CLI 参数速查

| 参数 | 默认值 | 作用 |
|---|---|---|
| `--out-dir <path>` / `--out-dir=<path>` | `<repoRoot>/dist` | 指定输出目录（相对路径按当前工作目录解析）；触发前强制经过安全目录守卫 |
| `--verify-reproducible` | 关闭 | 连续执行两次完全干净重建，逐文件核对路径、字节数、SHA-256、`aggregateSha256` 与 `build-manifest.json` 自身哈希；任何差异均返回退出码 `1` |
| `--json` | 关闭 | 仅向 `stdout` 输出格式化 `ReleaseBuildReport` JSON |
| `-h` / `--help` | — | 打印帮助信息并以退出码 `0` 退出 |

> 传入未知参数、多余位置参数或空 `--out-dir` 时，CLI 会向 `stderr` 输出明确错误并以退出码 `1` 终止。

---

## 3. 干净目录构建实测基线与分包瘦身对比

> **体积单位口径声明**：本文档与 `dist/build-manifest.json` 中的 `kB` 统一采用**十进制 `kB = bytes / 1000`**（保留 2 位小数），与 Vite 构建报告器口径完全一致（**非**二进制 `KiB = bytes / 1024`）。压缩体积采用确定性 Node `zlib.gzipSync(buf, { level: 9 })`（`gzip9`，略优于 Vite 默认 zlib level 6 报告值）。

### 3.1 优化前后同机实测对比（`Node v26.13.1` / `Vite 8.4.0` / `Phaser 3.90.0`）

`vite.config.ts` 在 `command === 'build'` 时启用两项零玩法改动优化（`vite dev` 与 `vitest` 保持原默认预构建入口不变）：

1. **Build-only `tools/release/phaser-slim.cjs` CANVAS-only 最小运行期入口**：通过 `resolve.alias` 精确匹配 `/^phaser$/` 至 `tools/release/phaser-slim.cjs`（保留 Nightcodex 实际使用的 `Phaser.CANVAS`、`Scale`、`Scene`/`Scenes.Events`、`ImageFactory`、`InputPlugin` 与全部 7 个 CoreScene 插件，移除未使用的 157 个 CJS 模块——涵盖 `LoaderPlugin` + 13 个 `FileTypes`、`TweenManager`、`Time/Clock`、`GamepadPlugin`、`KeyboardPlugin`、`Graphics`/`Text`/`Sprite`/`Layer` 类与工厂/创建器、`DataManagerPlugin`、`polyfills/requestVideoFrame` 及未用顶层 `Phaser.*` 命名空间聚合），并以 `'typeof ...'` 常量折叠关闭 WebGL / 3D / Phaser Sound，同时定义 `global: 'globalThis'`。
2. **Rolldown 10 块无环分包（`build.rolldownOptions.output.codeSplitting.groups`）**：按依赖 DAG 自底向上分块（`vendor-phaser`、`data-codex`、`sim-core`、`save-meta`、`audio-synth`、`render-world`、`render-fx`、`ui-adapters`、`ui-hud`、`scenes-explore`），`chunkSizeWarningLimit: 550`（`vendor-phaser` 预算收紧至 `<= 420 kB` raw / `<= 120 kB` gzip9），彻底消除 500 kB 构建告警并解锁全分块 `--max-budget-pct 90`。

| 指标 | 优化前基线（单体全量 Phaser，`5f05b31`） | 阶段 1（`phaser-core.js` + 10 块分包） | 当前实测（`phaser-slim.cjs` + 10 块分包） | 较基线变化 |
|---|---:|---:|---:|---:|
| **总 JS 原始体积** | `3,502,788 B`（`3,502.79 kB`） | `2,808,377 B`（`2,808.38 kB`） | **`2,665,410 B`（`2,665.41 kB`）** | **`-837.38 kB`（`-23.91%`）** |
| **总 JS Gzip9 体积** | `930,466 B`（`930.47 kB`） | `751,476 B`（`751.48 kB`） | **`713,721 B`（`713.72 kB`）** | **`-216.75 kB`（`-23.29%`）** |
| **`vendor-phaser` 分块** | （未分包） | `501.41 kB` / `134.10 kB` gz9 | **`358.44 kB` / `96.35 kB` gz9** | **较 `phaser-core` 再减 `-142.97 kB (-28.51%)`** |
| **产物总原始体积** | `3,706,363 B`（`3,706.36 kB`，`5` 文件） | `3,016,218 B`（`3,016.22 kB`，`16` 文件） | **`2,873,251 B`（`2,873.25 kB`，`16` 文件）** | **`-833.11 kB`（`-22.48%`）** |
| **产物总 Gzip9 体积** | `958,255 B`（`958.26 kB`） | `779,968 B`（`779.97 kB`） | **`742,216 B`（`742.22 kB`）** | **`-216.04 kB`（`-22.55%`）** |
| **最大业务 JS 分块** | `3,502.79 kB`（单体） | `360.67 kB`（`sim-core`） | **`360.67 kB`**（`sim-core`） | **`-89.70%`（零构建告警）** |
| **干净构建耗时** | `440–568 ms` / `379–440 ms` | `217–339 ms` / `153–268 ms` | **`211–408 ms` / `175–342 ms`** | **提速 ~2x** |

### 3.2 当前生产构建产物明细（`npm run build:release -- --verify-reproducible`）

- **构建耗时**：`pass1 = 407.94 ms` ｜ `pass2 = 342.05 ms`（`0` 告警，全分块与总量峰值利用率 `87.04% <= 90%`）
- **双次重建校验**：**`VERIFIED (pass1 === pass2, 100% byte-identical)`**

| 产物路径（POSIX） | 类型 (`kind`) | 原始字节 (`rawBytes`) | 十进制体积 (`decimalKb`) | Gzip9 字节 (`gzipBytes`) | Gzip9 (`gzipDecimalKb`) | SHA-256（全 64 位） |
|---|---:|---:|---:|---:|---:|---|
| `.vite/license.md` | `license` | `2,340 B` | `2.34 kB` | `871 B` | `0.87 kB` | `e668f1dcfd4188ff13619b13b621c4838739599603bc86be196db4147a20eb94` |
| `.vite/manifest.json` | `manifest` | `2,425 B` | `2.42 kB` | `519 B` | `0.52 kB` | `54fbb74948685e795dbf1ec056e498254494f7c665b3a42cffe2b65409730b91` |
| `assets/audio-synth-BxA1JYfE.js` | `js` | `82,819 B` | `82.82 kB` | `21,121 B` | `21.12 kB` | `c41c5370a06ab721e0f60b49616c599ecaa692a51a35ce08f74864346ecd920d` |
| `assets/data-codex-Dp7J5yro.js` | `js` | `359,372 B` | `359.37 kB` | `83,662 B` | `83.66 kB` | `cda48433c3d65a500f99320a45f84d3478c8d34fcaf29ee7cc19106fc7320892` |
| `assets/index-BAvCdvia.js` | `js` | `1,494 B` | `1.49 kB` | `817 B` | `0.82 kB` | `3a795a429cb83f4d8bf94ff04916542e383627e3148a2d23659f8968ba835e74` |
| `assets/index-C4b0p_wy.css` | `css` | `200,992 B` | `200.99 kB` | `26,185 B` | `26.19 kB` | `b0b1284d707ae01f8f47c65164606a1da97c17658c5e9461b4a63464a6d1130d` |
| `assets/render-fx-DOaxAbbs.js` | `js` | `284,795 B` | `284.80 kB` | `77,640 B` | `77.64 kB` | `d6edcad9c49ef732ce019a4304f24476255d9c7441c4433df34889acaf8cceca` |
| `assets/render-world-DFlKkEaw.js` | `js` | `220,505 B` | `220.51 kB` | `58,389 B` | `58.39 kB` | `13857e2e44e5290212583dd495ddcb701409831ea924168ef180ff935cfa258b` |
| `assets/rolldown-runtime-Dl_DZoUm.js` | `js` | `590 B` | `0.59 kB` | `356 B` | `0.36 kB` | `7a1c0346b11423c38dcbc809c9d58e8fe4ec9729b5485a68ba43b83bcbff0a89` |
| `assets/save-meta-TEpcts7O.js` | `js` | `168,997 B` | `169.00 kB` | `46,021 B` | `46.02 kB` | `3a41e9d22dc65cb8a86802a7991e7a0e04e51906fdfbace731b21a8730c85eff` |
| `assets/scenes-explore-CMMQJg1j.js` | `js` | `304,671 B` | `304.67 kB` | `76,157 B` | `76.16 kB` | `0ff16c3f30290695830eea0ff49aeba0efa10efa4f9c25d636fea5d03f0e0d84` |
| `assets/sim-core-DT7whDen.js` | `js` | `360,674 B` | `360.67 kB` | `97,619 B` | `97.62 kB` | `964f6618c837457642a634e871defe0f19cea1f04253c3897ee7fc29f19a1d84` |
| `assets/ui-adapters-CL7MxBNJ.js` | `js` | `261,762 B` | `261.76 kB` | `78,791 B` | `78.79 kB` | `466dcff3e94c6608a67eb036992d374de7a5fc0caf74cf0e4e18938ee159a48f` |
| `assets/ui-hud-D_unqI29.js` | `js` | `261,290 B` | `261.29 kB` | `76,801 B` | `76.80 kB` | `5780cac6d5890c09508c2dab027163321d1b1f12288530f659b75d9f66454adb` |
| `assets/vendor-phaser-DK7-mZGb.js` | `js` | `358,441 B` | `358.44 kB` | `96,347 B` | `96.35 kB` | `2922f56af97e81c1b1d1cb6cd5f9fd552c386ab2cff0296b9b70e179fede058e` |
| `index.html` | `html` | `2,084 B` | `2.08 kB` | `920 B` | `0.92 kB` | `07b7e6d5c7cc73bab1b34eb1cd4597d959bd5f707193e624ccbb0c2315c272b1` |
| **总计（`16` 文件）** | — | **`2,873,251 B`** | **`2,873.25 kB`** | **`742,216 B`** | **`742.22 kB`** | **`aggregateSha256`**: `77521392a9938b88bafda19d1d4b3ca86532f147037ad98e9989d2672b98718e` |

- **分类汇总**：JS `2,665,410 B`（gzip9 `713,721 B`）｜ CSS `200,992 B`（gzip9 `26,185 B`）｜ HTML `2,084 B`（gzip9 `920 B`）
- **`dist/build-manifest.json` 自身 SHA-256**：`a4df13bd71f77c93215d45d318039b9f08c0448e6c4dd1bdacac8c73a058224e`

---

## 4. `dist/build-manifest.json` 确定性契约与产物校验项

### 4.1 确定性清单契约（`schemaVersion: 1`）

`dist/build-manifest.json` 采用 UTF-8 + LF 编码写入，**严格禁止任何易变字段**（不含构建时间戳、不含构建耗时、不含本机绝对路径、不含主机名或环境变量）：

- 所有 `files[]` 路径统一为 POSIX `/` 格式，并按**纯 ASCII 码点顺序**排序（不使用受系统区域设置影响的 `localeCompare`）。
- `aggregateSha256` 对排序后全部产物按 `${path}\0${rawBytes}\0${sha256}\n` 规范拼接后计算 SHA-256。
- 构建耗时（`durationMs`）与本机解析后的 `outDir` 仅出现在 CLI 运行报告（`ReleaseBuildReport`）中，**绝不写入** `dist/build-manifest.json`，保证同一提交下两次干净重建的产物与 `build-manifest.json` 100% 字节一致。

### 4.2 自动产物完整性校验项（`verifyBuildOutput`）

每次构建完成后都会自动执行全量校验（收集全部错误而非遇错即停），任一项不通过即失败中止：

1. **目录与文件卫生**：递归扫描整个 `outDir`（含可读性异常捕获，不因 I/O 错误未捕获崩溃），禁止任何符号链接（symlink）与 0 字节空文件（zero-byte file），并建立磁盘真实文件名大小写精确索引（防止 Windows 大小写不敏感掩盖 Linux/CDN 404）。
2. **状态机 HTML 解析与严格发布壳 / 相对路径 / 零外链校验**：使用严格 O(N) 线性无回溯状态机词法扫描 `index.html`（准确处理 HTML5 注释 `<!-->`/`<!--->`/`--!>`、`<script>` 转义/双重转义、`style`/`title` 原始文本体及引号感知闭标签，并 fail-closed 拦截未闭合注释/标签、`<![CDATA[` 与外来命名空间/模式切换标签 `<svg>`/`<math>`/`<select>`/`<frameset>`/`<template>`/`<textarea>`/`<iframe>`/`<xmp>`/`<noembed>`/`<noframes>`/`<noscript>`/`<plaintext>`/`<object>`/`<embed>`/`<applet>`/`<portal>`），禁止 `<base>` 劫持相对路径，禁止带引号或无引号的 `/assets/` 根绝对路径，禁止 `<link rel>` 中的 HTML 字符实体引用（`&`）与重复 `<script src>` / `<link rel="stylesheet">` / `<link rel="modulepreload">` 标签（组合 `rel="stylesheet modulepreload"` 同步双路校验）；仅允许纯图标 `<link rel="icon">` / `<link rel="shortcut icon">` 使用 `data:` URI（组合 `rel="icon modulepreload"`、`stylesheet` 或 `<script>` 使用 `data:` 一律报错），拒绝 `http://`、`https://`、`//` 外部引用，强制要求至少 1 个脚本与 1 个样式表，且全部以 `./assets/` 开头、不含 `..` 路径穿越、并落盘匹配真实大小写非空常规文件。
3. **Vite 构建清单双向一致性校验（`.vite/manifest.json`）**：校验文件存在、非空且为合法 JSON 普通对象；校验 `index.html` 入口项具备 `isEntry === true`、有效 `file` 与至少 1 项 `css`，并执行**双向交叉校验**——既要求 `index.html` 覆盖入口及全部传递静态导入分块声明的样式表与入口脚本，也要求 `index.html` 中不存在清单未声明的多余/残留脚本、样式表或 `modulepreload`；同时遍历清单中全部 chunk 项，核验其 `file`、`css[]`、`assets[]` 均落在 `outDir` 内、大小写精确匹配且非空，且所有 `imports[]` / `dynamicImports[]` 键均在清单中真实存在。
4. **第三方许可归属（`.vite/license.md`）**：校验文件存在、非空且包含 `Phaser` 开源许可归属声明。
5. **安全 `outDir` 删除守卫（`assertSafeOutDir`）**：在执行任何预检失败前绝不清空旧产物；在清理前对目标路径、`repoRoot` 与 `os.tmpdir()` 对称执行既有祖先规范化解析（Windows 拦截 `\\?\`/`\\.\` 设备前缀、纯空白/尾部点空格段、NTFS `:` 与保留设备名，拒绝目标本身为符号链接/非常规目录，且对悬空符号链接祖先与普通文件祖先严格 fail-closed 报错），禁止清空文件系统根目录、用户主目录、仓库根目录、系统临时根目录或其任意祖先；要求目标必须严格位于仓库内或 `os.tmpdir()` 内；若位于仓库内，强制拦截受保护顶层目录/文件（`src`、`tests`、`tools`、`docs`、`node_modules`、`.git*`、`package.json`、`package-lock.json`、`index.html`、`vite.config.ts`、`vitest.config.ts`、`tsconfig.json`）。
6. **逐块与总包体积预算门禁（`evaluateBuildBudgets` / `DEFAULT_RELEASE_BUDGETS`）**：每次 `build:release` 校验总 JS（`<= 3,100 kB` raw / `<= 820 kB` gzip9）、总 CSS（`<= 240 kB` raw / `<= 35 kB` gzip9）、11 个必选分块存在性（`index`、`vendor-phaser`、`data-codex`、`sim-core`、`save-meta`、`audio-synth`、`render-world`、`render-fx`、`ui-adapters`、`ui-hud`、`scenes-explore`）以及逐块原始与 gzip9 上限（其中 `vendor-phaser <= 420 kB / 120 kB`，未知新分块 `<= 300 kB / 90 kB`），任一超限即失败中止。

---

## 5. 本地预览与子路径静态部署

### 5.1 本地预览与自动化生产包真机冒烟（`smoke:preview`）

```bash
# 1. 执行干净发布构建，并启动本地静态预览服务（固定回环地址 127.0.0.1:16780）
npm run build:release
npm run preview

# 2. 生产包自动化真机冒烟（根路径 vite preview + 子路径隔离 404 + vite dev 终局哈希一致 + handle.destroy()）
npm run smoke:preview -- --port 16794
# 仅跑根路径与子路径（跳过 vite dev 对账）或输出 JSON / 截图：
npm run smoke:preview -- --port 16794 --skip-dev-parity --json
npm run smoke:preview -- --port 16794 --screenshots-dir docs/screens
# 直接验证离线归档（单次校验 SHA-256 / 清单 / 预算，安全解压至隔离临时目录冒烟并在退出时自动清理）：
npm run smoke:preview -- --archive .vite/release/nightcodex-0.1.0.tar.gz --port 16794
npm run smoke:preview -- --archive <file.tar.gz> --sha256-file <path> --port 16794
```

浏览器访问 `http://127.0.0.1:16780/` 即可验证生产包。`vite.config.ts` 已对 `server` 与 `preview` 均锁定 `host: '127.0.0.1'`、`port: 16780`、`strictPort: true`；当本机默认端口 `16780` 已被开发服务占用时，可对 `npm run smoke:preview` 传入 `--port <1024..65535>` 在隔离回环端口完成验证。

### 5.2 子路径静态托管

`vite.config.ts` 锁定 `base: './'`，且发布校验强制保证 `index.html` 中全部 JS/CSS 均使用相对前缀 `./assets/`、零外链。因此直接将 `dist/` 整体拷贝到任意静态站点根目录或子路径均可直接运行，无需针对部署路径二次构建：

- 根路径示例：`https://example.com/`
- 版本化子路径示例：`https://example.com/nightcodex/v0.1.0/`
- 静态对象存储 / Pages 子目录示例：`https://cdn.example.com/releases/nightcodex/`

> 若部署端按纯静态文件托管，建议对 `assets/*`（带内容哈希）配置长缓存（如 `Cache-Control: public, max-age=31536000, immutable`），对 `index.html` 配置 `no-cache` 以确保版本切换及时生效。

### 5.3 离线交付包与回执验真（`verify:receipt`）

`npm run verify:receipt`（入口 `tools/release/verify-receipt.ts`）面向发布工程师、CI 流水线与下游验收方，提供**零外部依赖、`<200 ms` 离线端到端交付包验真**能力，覆盖原位校验与跨机迁移后的隔离目录校验（`--bundle-dir`）：

```bash
# 1. 原位校验 release:cut 产出的持久化回执 + .tar.gz + .sha256（含可选 3 帧截图）
npm run verify:receipt -- .vite/release/receipt.json

# 2. 跨机/迁移目录验真（自动按 basename 在 <bundle-dir> 下定位归档/校验和及 <bundle-dir>/screens）
npm run verify:receipt -- --receipt /path/to/bundle/receipt.json --bundle-dir /path/to/bundle --require-full --require-smoke --require-screenshots --json

# 3. 单独指定迁移后的截图目录并输出人类可读报告
npm run verify:receipt -- .vite/release/receipt.json --screenshots-dir docs/screens --require-screenshots
```

校验契约（全量收集错误，任一失败返回退出码 `1`）：
- **回执文件与结构校验**：严格按 `fs.lstatSync` 核验非符号链接常规 `.json` 文件（`<= 10 MiB`、合法 Windows 路径段、严格 UTF-8），强校验 Commit 12 `ReleaseCutReport` 顶层契约（`ok === true`、必选 `preflight`/`pack`/`verify-archive` 全通、64 位小写 hex `archiveSha256`/`aggregateSha256`、`failureReasons` 为空）；
- **离线归档密码学与预算交叉复核**：调用 `verifyReleaseArchive` 独立校验 `.tar.gz` + `.sha256`、USTAR/Gzip 确定性头、清单与预算，并与 `receipt.json`、`receipt.pack`（含 `fileCount`/`archiveBytes`）、`receipt.verifyArchive` 及 `receipt.smoke.archive` 逐字段交叉比对；
- **3 帧规范 PNG 实测截图验真**：当回执包含截图或传入 `--require-screenshots` / `--screenshots-dir` 时，强制核验 `explore`/`battle`/`final` 三帧唯一齐全、非符号链接常规目录与严格包含、精确磁盘字节数匹配、8 字节 PNG 签名、`IHDR` 块长度 `13` 与分辨率 `>= 320x240`；
- **策略门禁与机器可读输出**：支持 `--require-full`、`--require-smoke`、`--require-screenshots` 与 `--json`（参数错误时仅向 `stdout` 输出 `{ ok: false, error, errors }`，退出码 `1`）。
- **一键发版自动闭环验真、便携交接打包与 GFM 摘要**：在 `npm run release:cut` 中同时传入 `--report-out <file.json> --verify-receipt`，会在原子落盘回执后自动调用 `verifyReleaseReceipt` 复核磁盘交付包；传入 `--bundle-out <dir>`（可选 `--bundle-force` 原子覆盖既有非符号链接目录，且不强制要求 `--report-out`）则在所有阶段（及 `--verify-receipt`）全绿后直接调用 `bundleReleaseArtifacts` 原子产出可分发的便携离线交接目录（含 `.tar.gz`/`.sha256`/`receipt.json`/可选 `screens/*.png`/`RELEASE_NOTES.md`/`SHA256SUMS`），任何溯源偏差或打包失败均自动以 `ok: false` 原子回写磁盘回执并返回退出码 `1`。另支持独立传入 `--summary-out <file.md>`（PASS/FAIL 均以原子临时文件落盘、中止信号绝不写入），输出确定性 LF-only GFM 发版摘要（默认不泄漏宿主机路径；当启用 `--diff-base` 时内嵌 `formatDiffMarkdownReport` 明细并将标题降级至 `###`..`######`），且任何写入/重叠失败均自动将 `--report-out` 回写为 `ok: false`。
- **预检失败聚焦诊断**：`npm run verify:release` 的子步骤诊断提取器（`extractStepFailureDiagnosticLines`）自动剥离 ANSI 控制码并优先保留 `stderr` 中的 `FAIL` / `AssertionError` / `error TS` / `Timed out` 与最终汇总行，避免失败用例被尾部通过日志淹没。

### 5.4 自包含便携离线交接包（`bundle:release`）

`npm run bundle:release`（入口 `tools/release/bundle.ts`）从已通过校验的 `release:cut` 回执出发，以原子暂存与双路自验真方式产出可直接分发给 QA、运营或离线环境的自包含交接目录：

```bash
# 1. 从本地 release:cut 回执组装便携离线交接目录（默认拒绝覆盖已有目录，--force 启用备份交换原子覆盖）
npm run bundle:release -- .vite/release/receipt.json --out-dir .vite/release/handoff-v0.1.0

# 2. 强制要求 full 预检 + 真机 smoke + 3 帧 PNG 截图，输出机器可读 JSON（--out-dir 须位于仓库内非受保护路径或 os.tmpdir() 内）
npm run bundle:release -- --receipt .vite/release/receipt.json --out-dir .vite/release/handoff-v0.1.0 --require-full --require-smoke --require-screenshots --force --json

# 3. 交付目录校验（跨平台单命令全量离线复核，支持仓库外/目标机任意迁移目录；Linux/macOS 目录内亦可运行 GNU sha256sum）
npm run bundle:release -- --verify .vite/release/handoff-v0.1.0 --require-full --require-smoke --require-screenshots
(cd .vite/release/handoff-v0.1.0 && sha256sum -c SHA256SUMS)
npm run verify:receipt -- .vite/release/handoff-v0.1.0/receipt.json --bundle-dir .vite/release/handoff-v0.1.0
```

核心安全与确定性契约：
- **输入预检与路径边界**：组装模式 `--out-dir` 严格经 `assertSafeOutDir` 校验，必须位于仓库根目录内（非受保护路径）或系统临时目录 `os.tmpdir()` 内（编程调用相对路径按 `repoRoot` 解析）；调用 `verifyReleaseReceipt` 全量核验来源回执、`.tar.gz`、`.sha256` 与可选 3 帧 PNG；按严格无符号链接常规文件读取载荷并复核字节数、SHA-256、PNG 头与回执核心字段，防范磁盘 TOCTOU 替换与源/目标目录重叠；
- **确定性交接目录布局**：统一产出 `<archive>.tar.gz`、`<archive>.tar.gz.sha256`、`receipt.json`、可选 `screens/*.png`（保留已验 3 帧规范 PNG 文件名）、确定性 LF-only 人类可读 `RELEASE_NOTES.md`（无非确定性时间戳；当回执含 `diff` 数据时自动附加 `### Budget Headroom`、`### JS Chunk Breakdown` 与 `### Diff Gates` GFM 明细表，且不泄漏宿主机路径）以及纯 ASCII 排序的 GNU `sha256sum` 兼容 `SHA256SUMS`（拒绝 CRLF、目录大小写碰撞、多余未声明文件/空子目录与超深目录遍历）；
- **原子提交与提交前双路自验真**：全部文件先写入同父目录临时暂存目录，并在最终 `rename` 前同时通过 `verifyReleaseReceipt --bundle-dir <staged>` 与 `verifySha256SumsManifest(<staged>)` 双重自验；支持 `--force` 备份交换覆盖与失败自动回滚（保留原始目标目录完整无损）；
- **跨平台只读离线验真模式（`--verify <bundle-dir>`）**：单命令无外部依赖校验任意迁移后的交接目录（不受 `assertSafeOutDir` 仓库/临时目录限制，拒绝符号链接及非法祖先），串联 `SHA256SUMS` 流式复核、`verifyReleaseReceipt --bundle-dir` 密码学/预算/截图全检与精确文件/目录清单交叉对账，支持 `--require-full`/`--require-smoke`/`--require-screenshots`/`--json`。

### 5.5 发布环境与就绪度只读体检（`doctor:release`）

`npm run doctor:release`（入口 `tools/release/doctor.ts`）是 `<300 ms`、严格只读、零副作用的发版前置诊断器，自动化核查 `docs/RELEASE.md` §1 全部宿主机前置条件，避免执行耗时 12–15 分钟的 `verify:release` / `release:cut --smoke` 后才在环境配置或端口冲突处失败：

```bash
# 1. 标准只读环境体检（Node engines、lockfile 同步、已装工具链与 rolldown AST、宿主机 env、git 工作区）
npm run doctor:release

# 2. 发版前严格模式：要求干净 git 工作区 + 校验 Chrome 二进制与回环端口 16796 可绑定性
npm run doctor:release -- --require-clean-git --check-smoke --smoke-port 16796

# 3. 机器可读 JSON 或 GFM Markdown 报告（支持 CI 摘要与排错粘贴）
npm run doctor:release -- --json
npm run doctor:release -- --format markdown
```

6 项只读检查契约：
- **`node-runtime`**：零外部依赖解析 `package.json#engines.node`（严格拒绝预发布与前导零漂移）并核查 Node `>= 22.4` 的 `--no-experimental-webstorage` 支持标志；
- **`manifest-lock-sync`**：有界读取 `package.json`（`<= 1 MiB`）与 `package-lock.json`（`<= 16 MiB`），核对 `name`/`version`/`engines.node`/`dependencies`/`devDependencies`、`phaser` 精确 `^\d+\.\d+\.\d+$` 版本锁与 `packages['node_modules/phaser']` 一致性；
- **`installed-toolchain`**：核查 `node_modules/{phaser,vite,vitest,typescript}` 已装版本与 `package-lock.json` 对齐、核心常规非空入口文件存在且 `rolldown/experimental` 可加载并导出 `parseSync`；
- **`host-env`**：当检测到递归保护变量 `NIGHTCODEX_PREFLIGHT_INNER=1|true` 时直接标 `failed`，当存在 `npm_config_store_dir` 或 `NODE_OPTIONS` 强制启用 `--experimental-webstorage` 时给出 `warned` 及清除建议；
- **`git-worktree`**：使用 `--no-optional-locks` 只读异步检查工作区（5 秒超时、支持 `AbortSignal` 强杀），默认脏工作区报 `warned`，传入 `--require-clean-git` 时报 `failed`；
- **`smoke-readiness`**（默认 `skipped`，仅在 `--check-smoke` 时启用）：检查 `--chrome-path` / `CHROME_PATH` / 平台默认路径为常规可执行文件（绝不启动 Chrome），并在 `127.0.0.1:<smokePort>`（默认 `16780`）上执行瞬态 `net.createServer()` 绑定后立即释放探测端口占用。

### 5.6 五类产物统一只读检查与预算水位门禁（`inspect:release`）

`npm run inspect:release`（入口 `tools/release/inspect.ts`）是 `<200 ms`、严格只读、零副作用的统一发布产物诊断器与上线目录验真工具。它自动无歧义识别 Nightcodex 全部 5 类产物（`dist/` 目录、`build-manifest.json`、`.tar.gz` 离线归档、`receipt.json` 发版回执、`bundle:release` 便携交接目录），单次遍历完成密码学验真、单版本总包/逐块预算水位分析（无需基线即可按最热占比排序并设置 `--max-budget-pct` 提前预警门禁）以及任意已部署静态目录的完整性复核：

```bash
# 1. 默认检查 dist/ 并按预算占用率从高到低展示总包与 11 个 JS 分块余量
npm run inspect:release

# 2. 对单版本构建启用 95% 预算水位早期预警门禁并输出 GFM Markdown（可直接贴 PR / Step Summary）
npm run inspect:release -- dist --max-budget-pct 95 --sort util --format markdown

# 3. 检查任意归档、回执或便携交接目录（自动识别类型，可选策略与哈希钉死门禁）
npm run inspect:release -- .vite/release/nightcodex-0.1.0.tar.gz --expected-archive-sha256 <64-hex>
npm run inspect:release -- .vite/release/handoff-v0.1.0 --require-full --require-smoke --require-screenshots --json

# 4. 部署后只读核验任意线上静态目录（不受 assertSafeOutDir 限制，无需写权限）
npm run inspect:release -- /srv/www/nightcodex/v0.1.0 --expected-aggregate-sha256 <64-hex>
```

核心契约与安全边界：
- **单遍无歧义识别与验真**：目录精确区分 `build-manifest.json`（`dist-dir`）与 `receipt.json`（`bundle-dir`，存在 `SHA256SUMS` 时调用单遍 `verifyReleaseBundleWithManifest`）；`.tar.gz` 经 `verifyAndReadReleaseArchive` 单次 `O_NOFOLLOW` 有界解包；`.json` 经 `readRegularFileSafeBounded`（严格 UTF-8、拒绝 BOM）按 schema 键无歧义区分 `manifest-file` 与 `receipt-file`；
- **精确预算水位与提前预警（`--max-budget-pct <0..100>`）**：使用精确无舍入比较（`BigInt` 精确比对防浮点精度漂移）核查 `jsRaw`/`jsGzip`/`cssRaw`/`cssGzip` 总量与全部分块 raw/gzip 水位，支持 `--sort util|size|name`；
- **严格策略 fail-closed 与哈希钉死**：`--sha256-file` 仅允许用于 `tar-gz`，`--bundle-dir`/`--screenshots-dir` 仅允许用于 `receipt-file`，`--expected-archive-sha256` 仅允许用于含归档产物，`--require-full`/`--require-smoke`/`--require-screenshots` 在无回执产物上显式 fail-closed；
- **只读与零宿主机路径泄漏**：默认 `--format markdown` 不输出宿主机绝对路径，所有路径前置通过 `findForbiddenSymlinkAncestor` + `validateWindowsPathSegments` 检查，且支持 `AbortSignal` 与单读选项快照。

### 5.7 零写盘模块级体积归因与导入链追踪（`analyze:release`）

`npm run analyze:release`（入口 `tools/release/analyze.ts`）以内存构建（Vite `build: { write: false, emptyOutDir: false }`）在不触碰 `dist/` 的前提下，快速输出每个 JS 分块的**模块级估算体积归因、逻辑子树汇总、`--why` 最短静/动态导入链追踪以及分块图无环与 `src/**` 归属审计**，为预算水位预警提供直接可落地的瘦身抓手：

```bash
# 1. 全量模块/子树体积归因 + 分块预算余量 + 无环/归属审计（零写盘，dist/ 不受影响）
npm run analyze:release

# 2. 聚焦单个分块（如 sim-core 或 vendor-phaser）并排查具体模块为何进入该包
npm run analyze:release -- --chunk sim-core --top 15
npm run analyze:release -- --why phaser-slim --format markdown

# 3. CI 体积与分块归属硬门禁（校验 DEFAULT_RELEASE_BUDGETS、禁止非入口 src/** 漏出 10 个领域分块、单模块上限）
npm run analyze:release -- --fail-on-budget --fail-on-unassigned --max-module-kb 120 --json
```

核心契约与安全边界：
- **零触盘与配置真源一致**：经 `loadConfigFromFile({ command: 'build', mode: 'production' }, 'vite.config.ts', ..., 'native')` 加载实际生产配置，强制 `build.write = false`、`emptyOutDir = false`、`reportCompressedSize = false`，只读 `generateBundle` 钩子采集模块与图数据；
- **模块体积归因与最短 `--why` 链路**：按分块 `renderedLength` 比例估算各模块压缩后及 gzip9 体积，按 `src/<area>/<subarea>` / `node_modules/<pkg>` / `virtual/<ns>` 聚合成逻辑子树，并以确定性 BFS 从入口模块追踪最短静态/动态导入链（遇模块环路安全终止）；
- **无环与归属审计**：分块图存在循环依赖时始终置 `ok: false`；`--fail-on-unassigned` 捕获除入口壳（`src/main.ts`、`src/scenes/index.ts`）外落入非 10 个领域分块的 `src/**` JS/TS 模块；`--max-module-kb` 在全局或 `--chunk` 作用域内校验单模块估算体积上限；
- **只读与零宿主机路径泄漏**：默认 `--format markdown` 经 `createMarkdownHostPathRedactor` 脱敏宿主机路径且全链路采用单读快照与 `AbortSignal` 守卫。

---

## 6. 完整提交前门禁命令表

| 门禁阶段 | 执行命令 | 验收标准 |
|---|---|---|
| **类型检查** | `npm run typecheck` | `tsc --noEmit` 退出码 `0`（`strict` + `noUncheckedIndexedAccess` + `noImplicitOverride` + `isolatedModules`） |
| **内容库静态校验** | `npm run validate:data` | 退出码 `0`（全内容包 0 错 0 警） |
| **逐帧锁步校验** | `npm run parity:strict` | 退出码 `0`（单模拟器全帧锁步 + 7/7 ZERO-DIFF） |
| **可复现发布构建** | `npm run build:release -- --verify-reproducible` | 退出码 `0`（产物完整性全通 + 体积预算全通 + 两次干净重建 100% 字节一致） |
| **生产包真机冒烟** | `npm run smoke:preview -- --port 16794`（或离线归档模式 `--archive <file.tar.gz> [--sha256-file <path>]`） | 退出码 `0`（根路径/子路径/dev 三路终局哈希与 DOM 摘要一致、零错误、`handle.destroy()` 零残留；归档模式同时完成单次验包、隔离解压与临时目录自动清理） |
| **全仓自动化测试** | `npm test`（内部锁定 `--maxWorkers=2`） | 退出码 `0`（含 `tests/release-build.test.ts`、`tests/release-config-stability.test.ts`、`tests/release-preview-smoke.test.ts`、`tests/release-preflight.test.ts`、`tests/release-pack.test.ts`、`tests/release-diff.test.ts`、`tests/release-cut.test.ts`、`tests/release-verify-receipt.test.ts`、`tests/release-bundle.test.ts`、`tests/release-doctor.test.ts`、`tests/release-inspect.test.ts`、`tests/release-analyze.test.ts`、`tests/sim-core.test.ts` 等全量通过） |
| **一键发版预检闸门** | `npm run verify:release`（或快速档 `-- --fast` / `-- --json`） | 退出码 `0`（串联类型检查、内容库校验、严苛锁步、双次可复现构建与预算、全仓+`dist/` 原创性红线、`src/sim` 导入纯净度、`tools/release` 类型卫生、`dist/` 离线零外部 URL 扫描及单测） |
| **离线静态归档与验包** | `npm run pack:release` 与 `npm run pack:release -- --verify .vite/release/nightcodex-0.1.0.tar.gz` | 退出码 `0`（纯 Node 内置零新依赖生成字节确定性 POSIX USTAR `.tar.gz` + `.sha256`，并通过归档头/清单/预算/外链全量校验；完整发版与回滚 SOP 见 `docs/RELEASE.md`） |
| **跨版本体积与预算对比** | `npm run diff:release -- --base <prev.tar.gz\|manifest\|dist\|handoff-dir> --head dist --fail-on-budget --max-js-raw-delta-kb 20 [--format human\|json\|markdown]` | 退出码 `0`（支持 `build-manifest.json` / `dist/` / `.tar.gz` / 便携交接目录 `receipt.json` 四源交叉验证；目录自动严格零歧义识别并触发离线验真，输出逐分块 raw/gzip9 增量与预算余量，并可选启用回归阈值门禁、`--format markdown` GFM PR 报告与 `--json`） |
| **一键端到端发版切片** | `npm run release:cut`（支持 `--doctor`、`--require-clean-git`、`--max-budget-pct <0..100>`、`--fast`、`--diff-base`、`--smoke`、`--smoke-screenshots-dir`、`--report-out`、`--summary-out`、`--verify-receipt`、`--bundle-out`、`--bundle-force`、`--json`） | 退出码 `0`（单命令 fail-fast 串联 `[doctor] -> preflight -> pack -> verify-archive (+ --max-budget-pct 单遍水位门禁) -> [diff] -> [smoke]`，可选原子落盘 `ReleaseCutReport` JSON 回执、GFM Markdown 摘要（`--summary-out`，PASS/FAIL 均落盘）、归档本体真机 3 帧截图、落盘后 `--verify-receipt` 离线闭环自验真与 `--bundle-out` 一键原子产出便携交接目录；详见 `docs/RELEASE.md`） |
| **离线回执与交付包验真** | `npm run verify:receipt -- <receipt.json> [--bundle-dir <dir>] [--require-full] [--require-smoke] [--require-screenshots]` | 退出码 `0`（`<200 ms` 零外部依赖离线复核回执、`.tar.gz`/`.sha256` 密码学完整性、体积预算与可选 3 帧 PNG 实测截图） |
| **便携离线交接目录组装与验真** | `npm run bundle:release -- <receipt.json> --out-dir <dir> [--force] [--json]` 与 `npm run bundle:release -- --verify <bundle-dir> [--require-full] [--require-smoke] [--require-screenshots] [--json]` | 退出码 `0`（原子产出含归档、`.sha256`、`receipt.json`、可选 `screens/*.png`、确定性 `RELEASE_NOTES.md` 与 `SHA256SUMS` 的自包含交接包并通过双路自验真；`--verify` 支持跨平台单命令离线复核任意迁移交接目录） |
| **发布环境只读前置体检** | `npm run doctor:release -- [--require-clean-git] [--check-smoke] [--smoke-port <port>] [--chrome-path <path>] [--format text\|markdown\|--json]` | 退出码 `0`（`<300 ms` 零副作用自动校验 Node 引擎、lockfile 同步、已装工具链与 `rolldown` AST、宿主机环境变量、`git` 工作区状态及可选 Chrome/回环端口就绪度） |
| **五类产物统一只读检查与上线验真** | `npm run inspect:release -- [<target>] [--max-budget-pct <0..100>] [--expected-aggregate-sha256 <hex>] [--expected-archive-sha256 <hex>] [--require-full\|--require-smoke\|--require-screenshots] [--sort util\|size\|name] [--format human\|markdown\|json]` | 退出码 `0`（`<200 ms` 零副作用自动识别 `dist/`、`build-manifest.json`、`.tar.gz`、`receipt.json`、交接目录 5 类产物，单遍完成密码学验真、单版本预算水位预警及任意已部署静态目录哈希钉死复核） |
| **零写盘模块级体积归因与导入链追踪** | `npm run analyze:release -- [--chunk <name>] [--top <1..500>] [--why <query>] [--fail-on-budget] [--fail-on-unassigned] [--max-module-kb <kB>] [--format human\|markdown\|json]` | 退出码 `0`（零写盘 Vite/Rolldown 内存构建，输出模块/逻辑子树估算体积、最短静/动态 `--why` 导入链、分块图无环与 `src/**` 领域分块归属审计及预算/单模块上限门禁） |

---

## 7. 常见问题排错

1. **Vitest 单用例触发 20 秒超时（`testTimeout: 20_000`）**：
   - `vitest.config.ts` 已将单测超时统一设为 `20_000 ms`，且 `package.json` 的 `test` / `test:watch` 均固定 `--maxWorkers=2` 以防高并发争抢导致慢测试偶发超时。
   - 若手动执行单文件回归，建议同样附带 `--maxWorkers=2`（例如 `npx vitest run --maxWorkers=2 tests/release-build.test.ts`）。
2. **Node 25/26 下的 `localStorage` / `--no-experimental-webstorage` 警告**：
   - Node 25+ / 26 默认启用实验性 WebStorage API（Node 22.4–24 为默认关闭、按需 `--experimental-webstorage` 启用，且自 Node 22.4 起支持 `--no-experimental-webstorage` 关闭标志），在无 `--localstorage-file` 参数时容易触发警告。
   - `vitest.config.ts` 已通过探测 `process.allowedNodeEnvironmentFlags` 自动为 worker 注入 `--no-experimental-webstorage`（或 `--no-webstorage`），确保跨 Node 22–26 测试输出零 webstorage 警告。
3. **宿主机环境出现 `npm warn Unknown env config "store-dir"` 提示**：
   - 当宿主机环境变量设置了 `npm_config_store_dir`（常见于 pnpm 兼容环境）时，npm 11 会向 `stderr` 打印该提示；该警告不影响退出码与产物正确性。
   - 若需在自动化流水线中消除该提示，可在调用前清除当前会话的 `npm_config_store_dir`，或直接调用 `node --import ./tools/balance/ts-loader.mjs tools/release/build.ts --json`。
4. **`--out-dir` 报错 `Refusing unsafe outDir`**：
   - 为避免误删源码、系统目录或用户目录，发布脚本仅允许清理**严格位于仓库内非受保护路径**（如 `dist/`、`.tmp-release/`）或 **OS 临时目录 `os.tmpdir()` 子目录**，且拒绝符号链接目标与 `.git*` / `src` / `tests` / `tools` / `docs` / `node_modules` 等受保护条目。
   - 请将自定义输出路径调整到仓库内独立构建目录或系统临时目录下的新建子目录后重试。
