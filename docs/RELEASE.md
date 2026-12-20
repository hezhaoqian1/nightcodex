# 夜谱（Nightcodex）标准发版与交付手册（`docs/RELEASE.md`）

> 适用对象：**构建与发布工程师、版本负责人与 CI/CD 维护者**。  
> 核心目标：固化从代码冻结、全链路预检、生产包真机冒烟、确定性离线归档与校验到静态托管上线及应急回滚的完整可执行发版 SOP。  
> 关联文档：构建细节与体积预算见 [docs/BUILD.md](./BUILD.md)。

---

## 1. 发版前置条件与环境基线

| 检查项 | 强制要求 | 验证方式 |
|---|---|---|
| **运行时版本** | Node.js `^22.18.0 \|\| ^24.0.0 \|\| >=26.0.0`（基线 `Node v26.13.1` + `npm 11.20.0`） | `node -v && npm -v` |
| **干净依赖树** | 严禁使用 `npm install`；必须以 `package-lock.json` 为唯一真源执行 `npm ci` | `npm ci` |
| **依赖精确锁定** | `phaser@3.90.0` 精确版本锁，与 `package-lock.json` 100% 同步 | `npx vitest run tests/release-config-stability.test.ts --maxWorkers=2` |
| **工作区状态** | 发布分支（或发布标签）`git status --porcelain` 为空，无未提交改动与越界文件 | `git status --short` |
| **原创性与架构红线** | 全仓与 `dist/` 原创性红线 0 命中；`src/sim/**` 外严禁深层导入 `src/sim/<non-index>` | `npm run verify:release` |

> 推荐在正式切包前先运行只读体检命令自动核查上述前 4 项及可选 Chrome/端口就绪度（`<300 ms`，零写入副作用）：
> ```bash
> npm run doctor:release -- --require-clean-git --check-smoke --smoke-port 16796
> ```

---

## 2. 一键端到端发版与分步流水线（SOP）

### 推荐入口：一键发版切片（`npm run release:cut`）

`npm run release:cut`（入口 `tools/release/cut.ts`）将预检、确定性打包、独立验包、可选跨版本体积对账与可选真机冒烟收敛为**单一 fail-fast 命令**，支持通过 `--report-out <file.json>` 原子落盘持久化发版回执（`ReleaseCutReport`，同时覆盖 PASS/FAIL 场景，中止信号 `SIGINT`/`SIGTERM` 时绝不写入）并通过 `--smoke-screenshots-dir <dir>` 一并采集归档本体真机 3 帧关键截图，单命令产出完整可审计发版交付包（`.tar.gz` + `.sha256` + `receipt.json` + 3 张实测 PNG）：

```bash
# 1. 标准一键正式发版（全量预检 -> 确定性 .tar.gz + .sha256 打包 -> 独立验包）
npm run release:cut

# 2. 快速预检 + 跨版本体积/预算对账门禁 + 持久化原子回执 + 机器可读 JSON 输出
#    注意：--diff-base / --report-out / --smoke-screenshots-dir 均受双向路径防重叠守卫保护
npm run release:cut -- --fast --out .vite/release/nightcodex-0.1.0-rc1.tar.gz --report-out .vite/release/receipt-rc1.json --diff-base .vite/release/nightcodex-0.1.0.tar.gz --fail-on-budget --max-js-raw-delta-kb 20 --max-js-gzip-delta-kb 8 --json

# 3. 含前置环境体检、95% 预算水位门禁、真机 Chrome 三路冒烟、关键帧截图、持久化回执、GFM 摘要并一键原子产出便携交接目录的完整发版命令
#    --doctor 在 Stage 1 前 <100ms 拦截坏环境或脏工作区（--require-clean-git 须配对 --doctor）；--max-budget-pct 在 Stage 3 单遍复用验包清单无需二次解压
#    仅在传入 --smoke 时按需懒加载 preview-smoke 模块；--smoke-screenshots-dir 必须与 --smoke 同用；--summary-out 与 --bundle-out 均可独立使用
npm run release:cut -- --doctor --require-clean-git --max-budget-pct 95 --smoke --smoke-port 16796 --smoke-screenshots-dir docs/screens --report-out .vite/release/receipt.json --summary-out .vite/release/cut-summary.md --verify-receipt --bundle-out .vite/release-handoff --bundle-force
```

`release:cut` 严格按以下 fail-fast 顺序推进，任一前置阶段失败立即中止（绝不打包未通过预检的产物）：
0. `doctor`（可选，传入 `--doctor` 时触发）：在 Stage 1 前 `<100 ms` 只读调用 `runReleaseDoctor`（支持 `--require-clean-git` 并自动按 `--smoke`/`--smoke-port` 同步检查 Chrome 与回环端口），环境异常时立刻短路跳过 Stages 1–5 并照常原子落盘 `--report-out` 与 `--summary-out`；未传 `--doctor` 时省略该阶段与字段，100% 兼容旧回执；
1. `preflight`：调用 `runReleasePreflight`（支持 `--fast` / `--full`、`--test-workers <1|2>`、`--out-dir <dir>`）；
2. `pack`：对已通过预检的 `--out-dir` 调用 `packReleaseArchive` 产出 `.tar.gz` 与 `.sha256`（支持 `--release-dir <dir>` 或互斥参数 `--out <file.tar.gz>`）；
3. `verify-archive`：独立调用 `verifyAndReadReleaseArchive` 单遍复核落盘归档校验和、USTAR/Gzip 确定性头、清单与预算，并核对 SHA-256 与 `pack` 输出一致；当传入 `--max-budget-pct <0..100>`（独立可用，不依赖 `--diff-base`）时零二次解压校验所有 JS/CSS 总量与分块预算水位，超限即 fail-fast 中止；
4. `diff`（可选，传入 `--diff-base <path>` 时触发）：支持直接传入上一版的 `build-manifest.json`、`dist/`、`.tar.gz` 或 `bundle:release` 便携交接目录（含 `receipt.json`），与**实际打包出的新 `.tar.gz` 归档**执行体积回归对比；支持 `--fail-on-budget`、`--max-js-raw-delta-kb <kB>`、`--max-js-gzip-delta-kb <kB>`（三项均要求配合 `--diff-base`，且预检与打包阶段始终默认强制体积预算）；
5. `smoke`（可选，传入 `--smoke` 时懒加载触发）：直接对已验包的 `.tar.gz` 离线归档本体（`--archive` 模式）执行真机预览冒烟并核对归档哈希溯源，支持 `--smoke-port`、`--smoke-seed`、`--smoke-floors`、`--smoke-subpath`、`--smoke-screenshots-dir <dir>`（允许 `docs/screens` 或隔离目录，拒绝符号链接及 `repoRoot`/`src`/`.git` 等受保护路径）、`--skip-dev-parity`（未传 `--smoke` 时传入任意冒烟子参数均直接报错防静默跳过）；
6. **持久化原子回执（可选，`--report-out <file.json>` 与 `--verify-receipt`）**：前置校验 `.json` 文件名（拦截非法字符与 Windows 保留设备名）、安全父目录（`assertSafeOutDir`）、非符号链接常规文件目标与全路径双向防重叠；阶段执行结束后经同目录临时文件 `flag: 'wx'` 写入并原子 `rename` 落盘（PASS/FAIL 均落盘供 CI 审计，`AbortSignal` 中止时不写入）；若同时传入 `--verify-receipt`，在切包 PASS 落盘后即时调用离线 `verifyReleaseReceipt` 完成端到端闭环与溯源交叉自验真（自验真失败时自动以 `ok: false` 原子覆盖更新磁盘回执，防止陈旧 `ok: true` 误导上游发布流水线）。
7. **一键便携离线交接目录（可选，`--bundle-out <dir>` 与 `--bundle-force`）**：在 Stages 1–5 与可选 `--verify-receipt` 全部 PASS 后直接调用 `bundleReleaseArtifacts`（未传 `--report-out` 时在 `os.tmpdir()` 下临时生成并在 `finally` 中无条件清理瞬态 `receipt.json`），对 `--bundle-out` 施加自顶向下非遍历祖先符号链接守卫、`assertSafeOutDir` 与全路径双向防重叠（含 `--out-dir`/`--release-dir`/`--out`/`--diff-base`/`--smoke-screenshots-dir`/`--report-out`），默认拒绝覆盖已有目录（`--bundle-force` 必须配对 `--bundle-out` 启用原子替换）；打包后逐字段核对产物清单、哈希、预算与暂存自验真溯源，任何异常均将磁盘 `--report-out` 原子回写为 `ok: false` 并保留原有目标目录无损。
8. **持久化 GFM 发版摘要（可选，`--summary-out <file.md>`）**：独立可选参数，前置执行自顶向下符号链接/联接祖先拦截（`findForbiddenSymlinkAncestor`）、`.md` 文件名与 Windows 保留设备名校验、`assertSafeOutDir` 及全路径双向防重叠（允许与归档同处于 `--release-dir` 下的兄弟文件如 `.vite/release/cut-summary.md`）；无论全绿 PASS 还是前置/验执/打包 FAIL 均经 `formatCutMarkdownReport` 生成确定性 LF-only、零宿主路径泄漏的 GFM 摘要（含各阶段表、内嵌降级 `###`..`######` 体积对比表、冒烟/验执/交接包状态与失败原因）并经 `.tmp-cut-summary-*.md`（`flag: 'wx'`）原子 `rename` 落盘（`AbortSignal` 中止或 Stage 2 动态归档冲突时不写入）；若 Stage 8 写入或实时重叠校验失败，自动将 `ok` 置为 `false`、`summaryOutPath` 与 `bundle` 置为 `null`（在 Stage 7 之前前置校验并在 Stage 8 失败时原子回滚新发布/恢复 `--bundle-force` 旧交接目录）并原子同步回写磁盘 `--report-out`。

---

### 分步手工执行明细（5 步 SOP）

### 第 1 步：全链路发布预检闸门（`verify:release`）

```bash
# 快速开发态预检（约 14 秒：类型 + 内容校验 + 锁步 + 双次可复现构建与预算 + 4 项静态/离线审计 + 核心回归套件）
npm run verify:release -- --fast

# 正式发版全量预检（含全仓 Vitest --maxWorkers=2 全量回归）
npm run verify:release
```

`verify:release` 会按顺序执行并汇总 9 道硬门禁，任一失败即以退出码 `1` 中止：
1. `typecheck`（`tsc --noEmit`，`strict` + `noUncheckedIndexedAccess` + `noImplicitOverride` + `isolatedModules`）
2. `validate:data`（全内容包 0 错 0 警）
3. `parity:strict`（单模拟器全帧锁步 + 7/7 ZERO-DIFF）
4. `build:release`（`--verify-reproducible` 双次干净重建 + 100% 字节一致 + 12 分块与 JS/CSS 总包预算）
5. `audit:originality`（全仓源码/文档/工具/测试 + `dist/` 产物原创性红线扫描）
6. `audit:sim-imports`（`src/` 非 `sim` 目录与 `tools/` 导入边界纯净度校验）
7. `audit:release-tools`（`tools/release/**` 零类型抑制、零显式 `any`、Node v26 Strip-Only 语法卫生）
8. `audit:dist-urls`（`dist/` 离线零外部网络引用扫描，仅上下文白名单放行 W3C XML 命名空间与 `vendor-phaser` 内置 banner）
9. `tests`（Vitest `--maxWorkers=2` 全量或 `--fast` 档位）

### 第 2 步：生产包真机 Chrome 三路冒烟（`smoke:preview`）

```bash
# 完整三路验证：根路径 vite preview + 子路径隔离 404 + vite dev 终局哈希一致 + appHandle.destroy()
# 若本机 16780 已被开发服务占用，传入空闲回环端口（如 16796）
npm run smoke:preview -- --port 16796

# 如需归档本次版本关键帧实测截图：
npm run smoke:preview -- --port 16796 --screenshots-dir docs/screens

# 如需直接对打包后的离线归档执行冒烟（可选 --sha256-file 覆盖默认 <archive>.sha256）：
npm run smoke:preview -- --archive .vite/release/nightcodex-0.1.0.tar.gz --port 16796
npm run smoke:preview -- --archive <file.tar.gz> --sha256-file <path> --port 16796
```

验收红线：
- Root `vite preview`：Canvas 非白屏、`./assets/` 分块全 200、3 分辨率缩放 `3/3`、`pagehide` 存档哈希精确匹配、卸载 0 错；
- Subpath 静态隔离（默认 `/nightcodex/v0.1.0/`）：根 `/` 与 `/assets/*` 严格返回 HTTP `404`，子路径下全部资源 200，终局 `stateHash` 与 `browserDomDigest` 与根路径 100% 一致；
- `vite dev` 对账与销毁生命周期：三路终局哈希/DOM 摘要 100% 一致，`appHandle.destroy()` 后 `.nc-stage-shell` 为空、`<canvas>` 归零、0 残留报错。

### 第 3 步：生成确定性离线静态发布归档（`pack:release`）

```bash
# 校验 dist/ 完整性、build-manifest.json 与体积预算后，产出字节级确定性 .tar.gz 及 .sha256
# 默认输出至受 .gitignore 忽略的 .vite/release/nightcodex-<version>.tar.gz，绝不污染工作区
npm run pack:release

# 如需指定外部发版目录（自动经 assertSafeOutDir 校验防误覆盖）：
npm run pack:release -- --out-dir /path/to/release-artifacts --json
```

归档确定性保证：
- 纯 Node.js 内置模块实现（零新增三方依赖、零宿主机 `tar` 版本漂移）；
- USTAR 标准格式：所有成员路径为 POSIX `/` 相对路径并按纯 ASCII 排序，固定 `mtime=0`、`uid=0`、`gid=0`、常规文件权限 `0644`、目录权限 `0755`，禁止任何符号链接与空文件；
- RFC 1952 Gzip level 9 流规范化头部（`MTIME=0`、`OS=0x03`），同一提交在不同操作系统与时间点打包产生 **100% 比特一致的 `.tar.gz` 与 `.sha256`**。

### 第 4 步：离线归档完整性复核（`pack:release --verify`）

部署前必须在目标环境或发布机执行独立校验：

```bash
npm run pack:release -- --verify .vite/release/nightcodex-0.1.0.tar.gz

# 可选：对归档本体执行真机冒烟（单次读取并复用验包结果安全解压到隔离临时目录，完成后自动清理，不污染工作区）
npm run smoke:preview -- --archive .vite/release/nightcodex-0.1.0.tar.gz [--sha256-file <path>] --port 16796 --skip-dev-parity
```

校验器将自动核验：
1. `.tar.gz` 与同名 `.tar.gz.sha256` 均为常规文件且 SHA-256 精确一致；
2. 解压受防炸弹上限保护（64 MiB），全部 USTAR 头部校验和有效、严格 ASCII 有序、固定 `mtime=0`、零符号链接、零路径穿越（`..` / 绝对路径）；
3. 归档内 `build-manifest.json`、`index.html`、`.vite/manifest.json`、`.vite/license.md` 齐全，归档内全部文件的字节数与 SHA-256 与 `build-manifest.json` 及 `aggregateSha256` 100% 匹配，且通过 `DEFAULT_RELEASE_BUDGETS` 体积预算检查。

### 第 4.5 步（推荐）：跨版本体积回归与预算余量对比（`diff:release`）

在替换上一版本前，可对任意两个版本产物（支持 `build-manifest.json`、`dist/` 目录、`.tar.gz` 归档或 `bundle:release` 便携交接目录 `receipt.json` 四源任意组合；读取目录时零歧义严格校验，对便携交接目录自动触发 `verifyReleaseBundle` / `verifyReleaseReceipt` 离线验真与防篡改 `O_NOFOLLOW` 归档哈希锁定）执行增量与预算余量分析：

```bash
# 将上一版离线归档或便携交接目录与当前 dist/ 对比，并启用预算与总 JS 增量硬门禁
npm run diff:release -- --base .vite/release/nightcodex-0.1.0.tar.gz --head dist --fail-on-budget --max-js-raw-delta-kb 20 --max-js-gzip-delta-kb 8
npm run diff:release -- --base /srv/handoff/v0.1.0 --head dist --fail-on-budget --max-js-raw-delta-kb 20 --max-js-gzip-delta-kb 8

# 机器可读 JSON 或可直接贴 PR / 发版公告的 GitHub Flavored Markdown 报告（--format 与 --json 互斥）
npm run diff:release -- /srv/handoff/v0.1.0 dist --format markdown
npm run diff:release -- /srv/handoff/v0.1.0 dist --json
```

### 第 4.6 步（推荐）：离线交付包与发版回执一键验真（`verify:receipt`）

对于 `release:cut --report-out <receipt.json>` 产出的完整交付包（`receipt.json` + `.tar.gz` + `.sha256` + 可选 3 帧实测 PNG），可在原机或任意离线目标机使用 `npm run verify:receipt` 在 `<200 ms` 内完成端到端密码学复核：

```bash
# 1. 原位离线复核回执与交付包完整性
npm run verify:receipt -- .vite/release/receipt.json

# 2. 目标机/迁移目录严苛验收（校验 full 模式、smoke 通过、3 帧 PNG 齐全并输出 JSON）
npm run verify:receipt -- --receipt /srv/release-bundle/receipt.json --bundle-dir /srv/release-bundle --require-full --require-smoke --require-screenshots --json

# 3. 单独指定迁移后的截图目录（优先级高于 <bundle-dir>/screens）
npm run verify:receipt -- /srv/release-bundle/receipt.json --bundle-dir /srv/release-bundle --screenshots-dir /srv/release-bundle/custom-screens
```

核心验收契约：
1. 拒绝符号链接/联接（含父级符号链接逃逸）、超 10 MiB 或非 `.json` 回执，以及 `ok !== true`、缺失 `preflight`/`pack`/`verify-archive` 通过记录或非法 64 位小写 hex 哈希的回执；
2. 独立调用 `verifyReleaseArchive` 校验 `.tar.gz` + `.sha256`、USTAR/Gzip 确定性头、清单与预算，并与 `receipt.json`、`receipt.pack`（含 `fileCount`/`archiveBytes`）及 `receipt.smoke.archive` 全量哈希与包名版本交叉对账；
3. 当回执含截图记录或启用 `--require-screenshots` / `--screenshots-dir` 时，核验 `explore`/`battle`/`final` 三帧唯一存在、无路径越界与符号链接、磁盘字节数精确等于回执声明、合法 PNG 签名与 `IHDR`（长度 `13`，尺寸 `>= 320x240`）；
4. 通过 `--require-full`、`--require-smoke`、`--require-screenshots` 按发版等级实施硬策略门禁。

### 第 4.7 步（推荐）：组装自包含便携离线交接目录（`bundle:release`）

如需将本次发版产物一次性交付给 QA、运维或离线环境（无需手工拼装归档、校验和、回执、截图与发版说明），执行 `npm run bundle:release` 生成原子校验过的便携交接目录：

```bash
# 1. 从 release:cut 回执生成自包含交接目录（包含 .tar.gz、.sha256、receipt.json、可选 screens/*.png、RELEASE_NOTES.md 与 SHA256SUMS）
npm run bundle:release -- .vite/release/receipt.json --out-dir .vite/release/handoff-v0.1.0

# 2. 正式发版严格门禁模式（要求 full 模式、smoke 通过且 3 帧 PNG 齐全；--out-dir 须位于仓库内非受保护路径或 os.tmpdir() 内，已有目录时可用 --force 原子替换）
npm run bundle:release -- --receipt .vite/release/receipt.json --out-dir .vite/release/handoff-v0.1.0 --require-full --require-smoke --require-screenshots --force --json

# 3. 接收端离线复核（推荐跨平台单命令 --verify，可直接校验 .vite/release/handoff-v0.1.0 或拷贝至 /srv/handoff/v0.1.0 后执行；Linux/macOS 目录内亦可运行 GNU sha256sum）
npm run bundle:release -- --verify /srv/handoff/v0.1.0 --require-full --require-smoke --require-screenshots
(cd /srv/handoff/v0.1.0 && sha256sum -c SHA256SUMS)
npm run verify:receipt -- /srv/handoff/v0.1.0/receipt.json --bundle-dir /srv/handoff/v0.1.0 --require-full --require-smoke --require-screenshots
```

交接目录保障：
1. 输入预检与源/目标重叠防护：组装模式 `--out-dir` 须通过 `assertSafeOutDir`（严格位于仓库内非受保护路径或 `os.tmpdir()` 内）；全量调用 `verifyReleaseReceipt` 校验源交付物并拒绝输出目录与来源文件/目录重叠或位于仓库受保护路径；
2. 确定性产物清单：`RELEASE_NOTES.md`（仅基于回执与归档实测数据，无非确定性时钟与宿主机路径字段；当回执含 `diff` 明细时自动渲染 `### Budget Headroom`、`### JS Chunk Breakdown` 与 `### Diff Gates` 零注入 GFM 表格）与 `SHA256SUMS`（LF-only、双空格 GNU `sha256sum` 格式、严格 ASCII 排序），相同输入重复执行产出 100% 字节一致目录；
3. 提交前双路自验真与原子回滚：在同父目录暂存区内同步通过 `verifyReleaseReceipt --bundle-dir` 与流式 `verifySha256SumsManifest` 后再原子 `rename` 到目标目录；`--force` 覆盖期间若提交失败将自动回滚原目录（回滚异常时保留备份路径并报错）；
4. 跨平台单命令只读验真（`--verify <bundle-dir>`）：无需 GNU `sha256sum` 即可在 Windows/macOS/Linux 单命令校验任意迁移目录的 `SHA256SUMS`、`RELEASE_NOTES.md`、`receipt.json`、`.tar.gz`/`.sha256`、可选 3 帧 PNG 与精确文件/空目录清单一致性。

### 第 4.8 步（推荐）：五类产物统一只读检查与单版本预算水位门禁（`inspect:release`）

任意单版本产物（`dist/`、`build-manifest.json`、`.tar.gz`、`receipt.json` 或 `bundle:release` 便携交接目录）均可通过单命令 `npm run inspect:release` 在 `<200 ms` 内完成只读识别、密码学复核、按最热占比排序的预算余量分析与 `--max-budget-pct` 早期预警：

```bash
# 查看当前 dist/ 的总包与 11 分块预算水位并设置 95% 预警门禁
npm run inspect:release -- dist --max-budget-pct 95 --sort util

# 复核便携交接目录并输出可贴 PR / 发布单的 GFM Markdown（默认隐藏宿主机路径）
npm run inspect:release -- .vite/release/handoff-v0.1.0 --require-full --require-smoke --require-screenshots --format markdown
```

### 第 4.9 步（推荐）：模块级体积归因与导入链排查（`analyze:release`）

当 `inspect:release --max-budget-pct` 触发水位预警或 `diff:release` 报告分块膨胀时，可直接运行零写盘 `npm run analyze:release` 定位具体热点模块、逻辑子树及最短静/动态导入链（不改动 `dist/`）：

```bash
# 查看全部分块与 Top 模块/子树归因并执行预算及 10 领域分块归属门禁
npm run analyze:release -- --fail-on-budget --fail-on-unassigned

# 聚焦单个分块或追踪某模块的最短入口导入链并输出 GFM Markdown
npm run analyze:release -- --chunk sim-core --top 15
npm run analyze:release -- --why phaser-slim --format markdown
```

### 第 5 步：静态托管部署与缓存策略

将校验通过的 `.tar.gz` 解压至任意静态站点根路径（`/`）或版本化子路径（如 `/nightcodex/v0.1.0/`），并推荐立即使用只读 `inspect:release` 钉死期望构建摘要（`aggregateSha256`）复核线上静态目录完整性：

```bash
mkdir -p /srv/www/nightcodex/v0.1.0
tar -xzf nightcodex-0.1.0.tar.gz -C /srv/www/nightcodex/v0.1.0
npm run inspect:release -- /srv/www/nightcodex/v0.1.0 --expected-aggregate-sha256 <64-hex>
```

推荐 HTTP 缓存与响应头：
- `assets/*`（内容哈希文件名）：`Cache-Control: public, max-age=31536000, immutable`
- `index.html`、`build-manifest.json`：`Cache-Control: no-cache`
- 严禁依赖外部 CDN/字体/脚本；离线内网或断网环境打开即可完整运行。

---

## 3. 版本号与回滚策略

### 3.1 版本升级规范
1. 修改 `package.json#version` 时，必须同步更新 `package-lock.json` 根包版本（通过 `npm install --package-lock-only` 或等价精确同步，禁止顺带漂移其他依赖版本），并确保 `tests/release-config-stability.test.ts` 全绿；
2. 升级 `phaser` 版本前，必须先重新核查 `tools/release/phaser-slim.cjs`（及 `phaser/src/phaser-core.js`）导出与核心插件兼容性，并在真机 `npm run smoke:preview` 下验证 5 层三路哈希零分叉后再更新精确锁版本与 `DEFAULT_RELEASE_BUDGETS`。

### 3.2 零停机子路径回滚
1. **推荐方案（不可变版本目录切换）**：每个版本部署到独立前缀目录（如 `/nightcodex/v0.1.0/`、`/nightcodex/v0.1.1/`），网关/入口重定向指向当前稳定目录；发现线上异常时仅将入口切回上一版本目录即可秒级回滚。
2. **单目录覆盖回滚**：保留上一个已校验的 `nightcodex-<prev>.tar.gz` 及其 `.sha256`，先用 `npm run pack:release -- --verify`（或 `npm run inspect:release -- <prev.tar.gz> --expected-archive-sha256 <hex>`）确认历史归档完好，清空目标目录后重新解压并用 `npm run inspect:release -- <webroot> --expected-aggregate-sha256 <hex>` 复核线上目录完整无损，再清除 CDN 对 `index.html` 的缓存。

---

## 4. 跨 Worktree 与工程边界协同约定

- **构建与发布工程（`dev-rel`）负责范围**：根构建/测试配置（`package.json`、`package-lock.json`、`vite.config.ts`、`vitest.config.ts`）、发布工具链（`tools/release/**`）、构建与发布文档及实测截图（`docs/BUILD.md`、`docs/RELEASE.md`、`docs/screens/**`）、发布门禁测试（`tests/release-*.test.ts`）。
- **严格隔离边界**：发版工具链**绝不修改** `src/**`（引擎/内容/渲染/UI/音频/场景）、`tools/playtest/**` 与 `.gitignore`，亦不跨 worktree 操作其他分支或终止其他 worktree 占用的 `16780` 开发服务（本地冒烟统一使用隔离回环端口）。
- **合入前纪律**：每次发版工具链改动必须经过独立只读审查（0 P0 / 0 P1 / 0 P2）+ `npm run verify:release` 全量门禁通过后方可推送并申请合入 `main`。
