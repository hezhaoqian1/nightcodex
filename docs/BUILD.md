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

## 3. 干净目录构建实测基线

> **体积单位口径声明**：本文档与 `dist/build-manifest.json` 中的 `kB` 统一采用**十进制 `kB = bytes / 1000`**（保留 2 位小数），与 Vite 构建报告器口径完全一致（**非**二进制 `KiB = bytes / 1024`）。压缩体积采用确定性 Node `zlib.gzipSync(buf, { level: 9 })`（`gzip9`，略优于 Vite 默认 zlib level 6 报告值）。

以下为本机（`Node v26.13.1` / `npm 11.20.0` / `Vite 8.4.0` / `Phaser 3.90.0`）执行 `npm run build:release -- --verify-reproducible` 的真实基线输出：

- **构建耗时**：`pass1 = 488.32 ms` ｜ `pass2 = 434.67 ms`
- **双次重建校验**：**`VERIFIED (pass1 === pass2, 100% byte-identical)`**

| 产物路径（POSIX） | 类型 (`kind`) | 原始字节 (`rawBytes`) | 十进制体积 (`decimalKb`) | Gzip9 字节 (`gzipBytes`) | Gzip9 (`gzipDecimalKb`) | SHA-256（全 64 位） |
|---|---:|---:|---:|---:|---:|---|
| `.vite/license.md` | `license` | `1,225 B` | `1.23 kB` | `745 B` | `0.75 kB` | `19a38b88aedb3ebc83a9e0fabc232545d361cd417a57be45b351273b70a46c1b` |
| `.vite/manifest.json` | `manifest` | `185 B` | `0.19 kB` | `142 B` | `0.14 kB` | `10d962c666146b1b793d2736bd9824b51f7bd1f2b182824fdf254aa47d8e60b0` |
| `assets/index-C4b0p_wy.css` | `css` | `200,992 B` | `200.99 kB` | `26,185 B` | `26.19 kB` | `b0b1284d707ae01f8f47c65164606a1da97c17658c5e9461b4a63464a6d1130d` |
| `assets/index-D0wyqvmN.js` | `js` | `3,502,788 B` | `3,502.79 kB` | `930,466 B` | `930.47 kB` | `c10eda84cd73314e5c128a3fdf254e858cd2a27352085c94f8ed474ab25b1b8c` |
| `index.html` | `html` | `1,173 B` | `1.17 kB` | `717 B` | `0.72 kB` | `0bd9166c2640ca92c9e4bf69adc647c279d2f6056c5d64b629b977259bc32aef` |
| **总计（`5` 文件）** | — | **`3,706,363 B`** | **`3,706.36 kB`** | **`958,255 B`** | **`958.26 kB`** | **`aggregateSha256`**: `0eaa6ea630f1ba1775a3cf10717b4dbb73c899ddb8acd916209cf2eef772e5c0` |

- **分类汇总**：JS `3,502,788 B`（gzip9 `930,466 B`）｜ CSS `200,992 B`（gzip9 `26,185 B`）｜ HTML `1,173 B`（gzip9 `717 B`）
- **`dist/build-manifest.json` 自身 SHA-256**：`b16314f6adc5847012e5e15aa5ff2c7c1abeae9ae325fc9f208623ad78b6eb69`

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
2. **状态机 HTML 解析与严格发布壳 / 相对路径 / 零外链校验**：使用严格 O(N) 线性无回溯状态机词法扫描 `index.html`（准确处理 HTML5 注释 `<!-->`/`<!--->`/`--!>`、`<script>` 转义/双重转义、`style`/`title` 原始文本体及引号感知闭标签，并 fail-closed 拦截未闭合注释/标签、`<![CDATA[` 与外来命名空间/模式切换标签 `<svg>`/`<math>`/`<select>`/`<frameset>`/`<template>`/`<textarea>`/`<iframe>`/`<xmp>`/`<noembed>`/`<noframes>`/`<noscript>`/`<plaintext>`/`<object>`/`<embed>`/`<applet>`/`<portal>`），禁止 `<base>` 劫持相对路径，禁止带引号或无引号的 `/assets/` 根绝对路径，禁止重复 `<script src>` / `<link rel="stylesheet">` / `<link rel="modulepreload">` 标签（组合 `rel="stylesheet modulepreload"` 同步双路校验）；仅允许纯图标 `<link rel="icon">` / `<link rel="shortcut icon">` 使用 `data:` URI（组合 `rel="icon modulepreload"`、`stylesheet` 或 `<script>` 使用 `data:` 一律报错），拒绝 `http://`、`https://`、`//` 外部引用，强制要求至少 1 个脚本与 1 个样式表，且全部以 `./assets/` 开头、不含 `..` 路径穿越、并落盘匹配真实大小写非空常规文件。
3. **Vite 构建清单双向一致性校验（`.vite/manifest.json`）**：校验文件存在、非空且为合法 JSON 普通对象；校验 `index.html` 入口项具备 `isEntry === true`、有效 `file` 与至少 1 项 `css`，并执行**双向交叉校验**——既要求 `index.html` 覆盖清单声明的入口脚本与样式表，也要求 `index.html` 中不存在清单未声明的多余/残留脚本、样式表或 `modulepreload`；同时遍历清单中全部 chunk 项，核验其 `file`、`css[]`、`assets[]` 均落在 `outDir` 内、大小写精确匹配且非空，且所有 `imports[]` / `dynamicImports[]` 键均在清单中真实存在。
4. **第三方许可归属（`.vite/license.md`）**：校验文件存在、非空且包含 `Phaser` 开源许可归属声明。
5. **安全 `outDir` 删除守卫（`assertSafeOutDir`）**：在执行任何预检失败前绝不清空旧产物；在清理前对目标路径、`repoRoot` 与 `os.tmpdir()` 对称执行既有祖先规范化解析（Windows 大小写归一化、拒绝目标本身为符号链接/非常规目录，且对悬空符号链接祖先与普通文件祖先严格 fail-closed 报错），禁止清空文件系统根目录、用户主目录、仓库根目录、系统临时根目录或其任意祖先；要求目标必须严格位于仓库内或 `os.tmpdir()` 内；若位于仓库内，强制拦截受保护顶层目录/文件（`src`、`tests`、`tools`、`docs`、`node_modules`、`.git*`、`package.json`、`package-lock.json`、`index.html`、`vite.config.ts`、`vitest.config.ts`、`tsconfig.json`）。

---

## 5. 本地预览与子路径静态部署

### 5.1 本地预览

```bash
# 先执行干净发布构建，再启动本地静态预览服务（固定回环地址 127.0.0.1:16780）
npm run build:release
npm run preview
```

浏览器访问 `http://127.0.0.1:16780/` 即可验证生产包。`vite.config.ts` 已对 `server` 与 `preview` 均锁定 `host: '127.0.0.1'`、`port: 16780`、`strictPort: true`。

### 5.2 子路径静态托管

`vite.config.ts` 锁定 `base: './'`，且发布校验强制保证 `index.html` 中全部 JS/CSS 均使用相对前缀 `./assets/`、零外链。因此直接将 `dist/` 整体拷贝到任意静态站点根目录或子路径均可直接运行，无需针对部署路径二次构建：

- 根路径示例：`https://example.com/`
- 版本化子路径示例：`https://example.com/nightcodex/v0.1.0/`
- 静态对象存储 / Pages 子目录示例：`https://cdn.example.com/releases/nightcodex/`

> 若部署端按纯静态文件托管，建议对 `assets/*`（带内容哈希）配置长缓存（如 `Cache-Control: public, max-age=31536000, immutable`），对 `index.html` 配置 `no-cache` 以确保版本切换及时生效。

---

## 6. 完整提交前门禁命令表

| 门禁阶段 | 执行命令 | 验收标准 |
|---|---|---|
| **类型检查** | `npm run typecheck` | `tsc --noEmit` 退出码 `0`（`strict` + `noUncheckedIndexedAccess` + `noImplicitOverride` + `isolatedModules`） |
| **内容库静态校验** | `npm run validate:data` | 退出码 `0`（全内容包 0 错 0 警） |
| **逐帧锁步校验** | `npm run parity:strict` | 退出码 `0`（单模拟器全帧锁步 + 7/7 ZERO-DIFF） |
| **可复现发布构建** | `npm run build:release -- --verify-reproducible` | 退出码 `0`（产物完整性全通 + 两次干净重建 100% 字节一致） |
| **全仓自动化测试** | `npm test`（内部锁定 `--maxWorkers=2`） | 退出码 `0`（含 `tests/release-build.test.ts`、`tests/release-config-stability.test.ts`、`tests/sim-core.test.ts` 等全量通过） |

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
