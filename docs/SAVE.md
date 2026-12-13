# Nightcodex（夜谱）存档、迁移、崩溃恢复与回放规范

> 由存档组（`dev-save`）维护。记录 `src/save/**` 的存储键、数据结构、版本迁移规则、影备与事务日志崩溃恢复、确定性回放码（`NCR1`）、跨刷新槽位级回放持久化、多档位管理、策略化自动存档与实机验收契约。

---

## 1. 架构边界与模块拓扑

`src/save/**` 严格位于纯逻辑模拟层 `src/sim/**` 之外，仅通过 `../sim/index`（及 `browserModes.ts` 的纯类型导入 `'../sim'`）导入 `createRun` / `step` / `stateHash` 与类型定义，禁止深层导入 `src/sim/*` 内部实现；禁止 Node 专用 API（`node:*`、`Buffer`）、禁止 `Math.random` 与 `localeCompare`。墙钟时间（`savedAt`、`createdAt`）仅存于外层存档/回放包装结构中，绝不进入 `RunState`。

模块保持严格无环依赖（DAG，箭头方向为 `底层提供方 -> 上层依赖方`）：

```text
atomicStorage.ts (纯叶模块，0 导入)
  ├──> storage.ts
  └──> slots.ts
chronicleCore.ts -> progression.ts -> chronicle.ts -> storage.ts -> slots.ts
                                                   └-> replay.ts
progression.ts   -> unlockGoals.ts
autosave.ts      (仅类型导入 ../sim/index)
browserModes.ts  (仅类型导入 ../sim)
```

---

## 2. 存储键、影备槽、事务日志与三档位管理

### 2.1 默认 0 号槽（向后兼容旧版键名）

| 逻辑槽位 | `localStorage` 键名 | Schema 版本 | 单槽体积上限 | 职责 |
| --- | --- | --- | --- | --- |
| 跨局兽谱主槽（Meta） | `nightcodex.meta.v1` | `META_SCHEMA_VERSION = 2`（兼容读取 `1`） | `256 KiB`（`262,144` chars） | 兽谱（`codex`）、已解锁遗物/首发/难度、生涯统计、据点配置、夜行志（`chronicle`）、分难度专精记录（`difficultyRecords`） |
| 跨局兽谱影备槽 | `nightcodex.meta.v1.bak` | 同主槽 | `256 KiB` | 仅在覆写经校验有效的旧主槽时轮转写入；主槽遭撕裂写时自动回滚自愈 |
| 局内进度主槽（Run） | `nightcodex.run.v1` | `SAVE_SCHEMA_VERSION = 1` | `1 MiB`（`1,048,576` chars） | 进行中（`explore` / `battle`）的完整 `RunState` 快照及结算基线 `preRunBaseline` |
| 局内进度影备槽 | `nightcodex.run.v1.bak` | 同主槽 | `1 MiB` | 仅在覆写经校验有效的旧主槽时轮转写入；主槽遭撕裂写时自动回滚自愈 |
| 活跃局回放侧写槽（Replay） | `nightcodex.replay.v1` | `REPLAY_SCHEMA_VERSION = 1`（`NCR1`） | `1 MiB`（`1,048,576` chars） | 活跃局跨刷新续录用 `NCR1` 回放侧写；与当前 `RunState` `stateHash` 严格绑定，配额不足时最佳努力降级绝不阻塞主存档 |
| 结算事务日志（WAL） | `nightcodex.txn.v1` | `SETTLEMENT_TXN_SCHEMA_VERSION = 1` | `320 KiB`（`327,680` chars） | 跨局结算前落盘待提交兽谱载荷，保障任意断电/崩溃点零丢档、零重复结算 |
| 活跃档位指针 | `nightcodex.activeSlot.v1` | `0 \| 1 \| 2` | — | 记录当前活跃档位（缺失或非法时回退 `0`） |

### 2.2 三档位命名空间与归灯据点 UI（`src/save/slots.ts` · `src/ui/baseCampOverlay.ts`）
- **0 号槽（默认）**：零开销直通传统无前缀键名（`nightcodex.meta.v1` / `nightcodex.run.v1` / `.bak` / `nightcodex.txn.v1` / `nightcodex.replay.v1`），100% 兼容既有单档用户。
- **1 / 2 号槽**：经 `SlotScopedStorage` 透明映射至 `nightcodex.slot1.*` / `nightcodex.slot2.*`，三槽主档、影备、事务日志与回放侧写完全隔离；`getSlotStorageKeys(slotId)` 保持向后兼容 6 字段结构，槽位级回放键通过 `resolveSlotStorageKey(slotId, REPLAY_STORAGE_KEY)` 解析。
- **严格只读摘要与崩溃安全操作**：
  - `listSaveSlots` 严格只读（绝不改写或删除损坏/未来版本存档），输出每槽健康态（`empty` / `ok` / `corrupted` / `version_mismatch` / `storage_unavailable`）、兽谱入谱进度、最高层与进行中局内状态。
  - `copySaveSlot` 先清理目标 `txn`、`.bak` 与过期目标 `replay.v1` 再写主档（全程入栈回滚记录，抵御撕裂写）；主档与兽谱提交成功后最佳努力复制源槽活跃局回放侧写（源槽无活跃局时绝不复制孤立回放键，回放侧写触配额绝不阻塞主档复制）。
  - `deleteSaveSlot` 按崩溃安全顺序（`txn -> meta.bak -> run.bak -> replay.v1 -> run -> meta`）仅清理存在键，任何失败全量回滚。
- **归灯据点 3 档位切换 / 复制 / 二次清空面板（`BaseCampOverlay` + `ExploreScene`）**：
  - 展示 3 枚紧凑档位胶囊（`.nc-basecamp-saveslot-btn`）与当前档健康摘要提示，支持一键切换非活跃槽（切换/复制前自动通过 `flushActiveSlotBeforeSlotOp` 刷盘当前槽脏进度，刷盘失败 fail-closed 拒切并预警）。
  - 覆盖复制到非空槽与清空槽位均采用面板内两步二次确认（按 `Escape` / 切槽 / 隐藏自动撤防，并让位于文档级更高层级 `[role="dialog"]` 弹窗）。
  - `ExploreScene` 通过 `cachedBaseCampSaveSlots` 缓存档位摘要，在切槽、复制、清空、备份导入、据点编队编辑、`flushSaveSilently` 与 `flushSaveManually` 时精准失效，避免空刷 `localStorage`。

### 2.3 关键隔离与安全不变量
- **首写不建 `.bak`**：空槽首次写入只写主槽（绝不创建 `.bak`），保持紧配额与既有调用次数契约。
- **覆写前完整性校验**：仅当原主槽通过结构与完整性预检（兽谱含 `computeMetaHash` 校验；局内档拒绝终态与残缺对象）时才轮转写入 `.bak`，绝不让脏主档覆盖健康 `.bak`。
- **严格 `.bak` 回滚白名单**：仅当主槽为 `invalid_json`、`non_object_payload`、缺失或空白时才尝试从 `.bak` 恢复并自愈主槽；遇到 `version_mismatch`、`terminal_phase`、`oversized_payload` 或任何哈希/解锁/结构篡改拒绝时**严禁回滚 `.bak`**。
- **兽谱异常不误删原槽**：`loadMetaSave` 遇到 `corrupted` 或 `version_mismatch` 时保留原键值不删，进入受保护模式（`persistMeta = false`）。
- **自定义包失败不误删本地档**：传入非法自定义 `ContentPack`（含 `species: []`）或恶意 getter `options` 时 fail-closed 且跳过清理，保护主槽与 `.bak`。
- **终态不复活**：`phase` 为 `'victory'` / `'gameover'`（或全员倒下）的 `RunState` 禁止写入 `nightcodex.run.v1`；清理局内槽（`clearRunSave` / `clearRunSaveWithStatus`）始终先删 `.bak`（仅当存在时）再删主槽，并由 `ExploreScene` 同步清理磁盘 `nightcodex.replay.v1`。
- **隔离试玩零写入**：`?seed=` / `?fresh=1` / `?preview=` 模式严格零本地存档与回放侧写写入，槽位变更接口统一 fail-closed。

---

## 3. 载荷格式、校验与反篡改

### 3.1 跨局兽谱载荷（`MetaSavePayload`）
- **历史 v1（`schemaVersion: 1`，无 `metaHash`）**：保留全部原进度，`loadMetaSave` 规范化 `codex.entries` 键序、`discoveredAffixes` 与 `unlockedRelicIds`，计算稳定 `metaHash` 并标记 `migratedFromVersion: 1`。
- **当前 v2（`schemaVersion: 2`）**：含 16 位十六进制 `metaHash`（FNV-1a 64-bit）、权威派生解锁集（`unlockedStarterIds` / `unlockedStartingRelicIds` / `unlockedDifficultyIds` / `unlockedRuleIds`）、据点编队配置、`lastRunSummary`、`lastRunUnlocks`、可选 `chronicle`（最多 10 条）与 `difficultyRecords`。
- **前向兼容总量保护与独立旧局档自愈**：`normalizeCodexTotal` 在有扩展兽谱证据（如高版本 Meta / 未知物种 / `pacted > authoritativeTotal`）时严格保留扩容分母绝不向下截断；对无扩展证据的独立旧局档虚高分母则自动对齐至权威物种总数。
- **不可伪造校验令牌**：`ValidatedMetaKnownSets` 采用模块私有 `WeakMap` + 原生 `Set.prototype` 品牌校验 + `Object.freeze` 只读视图，彻底杜绝 symbol 反射伪造与调用方 `Set` 事后篡改。

### 3.2 局内进度载荷（`RunSavePayload`）
- 含 `schemaVersion: 1`、`savedAt`、32 位十六进制 128-bit `stateHash`、`state`（`RunState`）及可选 `preRunBaseline` + 16 位 `baselineHash`。
- 支持旧版省略 `pactFactors.breakdown.bonusBp` 的战斗档在原始哈希校验通过后无缝内存升级（标记 `migratedLegacyFields: ['pact_bonus_bp']`）并立刻回写落盘。
- 严格校验自定义 `ContentPack` 的物种/词条/遗物/遭遇（含 slotless `allowEvade: false`）/非标难度及首领阶段、蓄力、打断、召唤等全部反篡改不变量。

### 3.3 跨设备便携备份码（`NC1`）
- 格式：`NC1-<16位双域校验码>-<Base64URL(UTF-8(规范键序 JSON))>`（JSON `<= 262,144` chars，整码 `<= 589,824` chars）。
- `importMetaBackupCode` 与 `importMetaBackupToStorage` 均先完成格式/长度/版本/校验和/UTF-8/JSON 校验，再惰性单次解析 `ContentPack` 与调用方 `known*Ids`；`merge` 与 `replace` 模式完全对齐，且写盘走原子影备写引擎（存在未清结算 WAL 时 fail-closed 拦截导入）。

---

## 4. 崩溃安全结算事务日志与启动恢复

### 4.1 原子事务结算（`commitSettledRunToStorage(..., { useTransactionLog: true })`）
`ExploreScene` 在局内进入终态且 `persistMeta` 启用时**不再提前删除 `nightcodex.run.v1`**，而是按严格顺序执行四步事务：
1. **落盘 WAL（`nightcodex.txn.v1`）**：记录 `txnId`（64-bit 确定性指纹）、持久化的 `runStateHash`（主档撕裂时回退读取 `.bak`）、`metaHashBefore`、`metaHashAfter`、`phase: 'prepared'` 及待提交 `pendingMetaPayload`。
2. **原子写入兽谱（`nightcodex.meta.v1`）**：经影备写引擎落盘，配额吃紧时依次收缩 WAL、回收新轮转 `.bak`、最后按需驱逐局内槽；若主档写撕裂或写后抛错（`isPrimaryPayloadTorn` fail-closed），严格保留 `nightcodex.txn.v1`。
3. **先 `.bak` 后主槽清理局内档**：若局内清理失败，将 WAL 转为紧凑 `phase: 'meta_committed'` 留待下次启动清理，绝不提前删 WAL；清理成功后同步删除磁盘 `nightcodex.replay.v1`（保留内存录制器以供结算页即时导出）。
4. **删除 `nightcodex.txn.v1`** 完成提交。

### 4.2 启动自动恢复与 HUD 提示（`ExploreScene`）
- 非隔离启动（非 `?seed=` / `?fresh=1`）及切换档位重载时先执行 `recoverPendingSettlementInStorage`：
  - **Case A / B（`completed_cleanup`）**：兽谱已达 `metaHashAfter`（或已推进）→ 清理匹配的残留局内档与孤立 `.bak` 后删除 WAL，彻底消除重复结算；若清理仍失败（`reason: 'run_cleanup_failed'`），`ExploreScene` 拒绝续玩残留局内档、置 `persistRun = false` 与 `saveWriteFailed = true` 并保留 WAL。
  - **Case C（`rolled_forward`）**：兽谱未推进或主档被撕裂（直接检查主槽而不被旧 `.bak` 抢先覆盖）→ 对 `pendingMetaPayload` 执行完整 `loadMetaSave` 级验签后前滚落盘、清理局内档与 WAL；篡改载荷直接 `corrupted_cleared` 仅清坏 WAL。
  - **Case D（`rolled_back_stale`）**：过期紧凑 WAL 仅清事务键，原样保留兽谱与局内档（包括后续 `.bak` 回滚与 HUD 提示）。
- HUD 恢复文案（严格原创合规）：
  - 影备回滚：`✓ 局内主档异常已由影备自动回滚 · 第X/Y层 N步 · 兽谱 A/B` / `✓ 兽谱主档异常已由影备自动回滚...`
  - 结算 WAL 恢复：`✓ 已自动恢复中断的结算记录 · 兽谱 A/B · 提灯启程`

---

## 5. 确定性回放引擎、跨刷新续录与便携回放 UI（`src/save/replay.ts` · `NCR1`）

### 5.1 协议与确定性校验核心
- **格式**：`NCR1-<16位双域校验码>-<Base64URL(UTF-8(规范键序 ReplayLogV1 JSON))>`（JSON `<= 512 KiB`，整码 `<= 1 MiB`，最多 `50,000` 帧输入与 `5,000` 个检查点）。
- **核心能力**：
  - `computeContentPackFingerprint(pack)`：16 位规范 FNV-1a 内容包指纹（严格纯对象/无稀疏洞/无 accessor/节点预算涵盖所有自有键含 `undefined` 值）；对内置单例 `CONTENT_PACK` 启用懒缓存（`4.441ms -> 0.0002ms`，`decodeReplayCode + replayRun` 提速 **3.0x**）。
  - `createReplayRecorder`：零副作用快照 `Loadout`（精确区分 `affixes: undefined` 与 `[]`）、录制每步 `Input` 并按间隔打检查点（`stateHash` / `floor` / `phase`）、对 `label` 做 UTF-16 代理对安全截断。
  - `replayRun`：基于 `createRun` + `step` 逐帧重放并比对第 0 帧、检查点、中段 JSON 存档往返与终帧 `stateHash`/`finalPhase`/`floorReached`，精确回报 `firstDivergenceFrame`。
  - `buildReplayFromLiveSimResult`：与 `tools/balance/live-sim-bench.ts` 端到端对接，实测多种子 5 层战局 100% 逐帧零分叉复现。

### 5.2 跨刷新槽位级回放持久化与 O(1) 水合（Stage 6.2）
- **持久化 API（`src/save/replay.ts`）**：
  - `saveRunReplayLog(log, storage)` / `loadRunReplayLog(storage, { content, expectedFinalStateHash, cleanupOnError })` / `clearRunReplayLog(storage)`：通过 `REPLAY_STORAGE_KEY`（`nightcodex.replay.v1`，经 `SlotScopedStorage` 自动映射到 `nightcodex.slot1.replay.v1` / `nightcodex.slot2.replay.v1`）存取活跃局回放侧写。
  - 保护规则：前置长度 DoS 防护；`cleanupOnError: true` 仅清理损坏载荷或 `state_hash_mismatch` 过期侧写，**绝不误删未来版本 `NCR2+` 或内容指纹不匹配载荷**；无键时 `clearRunReplayLog` 零 `removeItem` 调用。
- **O(1) 续录水合（`resumeReplayRecorderFromLog`）**：
  - 浏览器刷新或切槽续玩时免重放历史全部输入帧，在 O(1) 内校验 `contentFingerprint`、重建第 0 帧核对 `initialStateHash`、比对当前 `RunState` 的 `finalStateHash` 与检查点/元信息一致性，无缝恢复活跃 `ReplayRecorder`，并在跨越任意次刷新时自动约束检查点数量 `<= MAX_REPLAY_CHECKPOINTS`。
  - 旧版无回放侧写的续玩档或损坏/不匹配侧写优雅降级为 `reason: 'resumed_mid_run'`，绝不影响正常游戏或存档读写；回放侧写遇配额失败时清掉过期侧写且绝不置 `saveWriteFailed`，配额恢复后下次存盘自动自愈。

### 5.3 实机录制生命周期与玩家交互 UI（`ExploreScene` · `SettlementOverlay` · `ChronicleModal`）
- **`ExploreScene` 生命周期**：
  - 新启程（冷启新局 / 据点启程 `launchHubRun` / `restart`）自动绑定 `createReplayRecorder`；每步推进通过 `recordReplayTransitionAfterStep` 录制状态转移（跳过 `nextState === prevState` 精确无变化引用，遇外部状态替换标记 `state_replaced`，销毁后标记 `disposed`，预览标记 `preview_mode`）。
  - 每次 `saveRunState` 成功后最佳努力同步 `nightcodex.replay.v1`；终局结算清理磁盘侧写同时保留内存录制器供结算台/夜行志即时导出。
  - 暴露 `canExportCurrentRunReplay()`、`getCurrentRunReplayStatus()`、`exportCurrentRunReplayCode()`、`verifyRunReplayCode(code)` 供 UI 与调试使用。
- **结算台（`SettlementOverlay`）**：终局可用时渲染一键 **「导出回放码 (NCR1)」** 按钮与状态反馈，支持剪贴板自动复制及受限环境文本降级。
- **夜行志（`ChronicleModal`）**：
  - 内置 **「导出本局回放码 (NCR1)」** 与 **「核验回放码 (NCR1)」** 操作区，核验通过后展示完整战局富摘要（种子、结局 `凯旋/止步/进行中`、难度中文名、步数、最高层、首发夜兽队名、短哈希）与篡改/格式错误/指纹失配中文诊断，并遵循文档级高阶弹窗 `Escape` / `Tab` 焦点陷阱契约。
  - 核验通过后按需展示上下文按钮 **「按种子 `<seed>` 启程」**（仅在非预览且处于归灯据点/终局结算态可点；活跃进行中残局置灰保护防误覆盖；编辑输入框、再次核验失败或切预览立即失效隐藏，聚焦态动态隐藏/禁用时自动将焦点迁移回 `核验回放码` 或 `关闭` 按钮；`ExploreScene.handleChronicleStartSeedRun` 严格 fail-closed 校验 `0..0xffffffff` 整数并通过 `launchHubRun({ exactSeed: true })` 精确还原包含 `seed === 0` 在内的全部回放种子）。
  - 备份区支持 **「`NC1` 导入前只读预览 + 覆盖导入内联二次确认」**（`inspectMetaBackupCode`，零写盘、兼容 `MetaSavePayload` 信封字段）：点击「覆盖导入」先校验并展示备份档案与当前档案的兽谱/局数/最高层对照；若检测到任意维度（兽谱、最高层、局数、通关、难度通关、已解锁遗物/首发/起始遗物/难度/规则、已结契物种集合或已发现词缀集合）低于当前档案，给出醒目降级预警并建议改用「合并导入」，二次点击「确认覆盖导入」方执行覆盖（按 `Esc` 或修改文本立即解除确认态，零 `window.confirm`）。
  - 备份区标题栏与归灯据点三槽管理区共用纯只读 `measureSaveSlotStorageUsage(storage)` 与单遍组合快照 `inspectSaveSlotsWithUsage(storage, options)`（仅调用 `StorageLike.getItem` `<= 19` 次，0 写 0 删，坏存储 fail-closed，并在 `ExploreScene` 共享 `cachedBaseCampStorageUsage` 缓存以消除刷新期重复读盘）：夜行志显示当前档位与占用（`当前档位 X · 占用 Y KiB · 防篡改校验`），归灯据点显示三槽合计占用（`占用 Y KiB`）、单槽悬停展示含回放侧写（`支持跨刷新续录`）、`.bak` 影备（`含影备`）与待恢复事务日志（`含待恢复结算日志`）提示，非活跃槽存在待前滚 WAL 日志时直接标注 `待前滚结算` 并提示切入自动前滚恢复，总占用达到 `SAVE_STORAGE_SOFT_WARN_CHARS`（`2,000,000` UTF-16 字符）时自动呈现 `▲ 占用偏高` 与温和备份/清理提示（提示优先级：`显式操作反馈 > 活跃槽损坏/高版本保护 > 总占用偏高 > 非活跃槽待前滚恢复`，预览模式与 `?seed=` 隔离模式零读取）。
  - 操作区内置纯只读 **「复制存档诊断」** 快捷按钮（复用 `buildSaveHealthDiagnosticReport` 单遍快照 `<= 19` 次 `getItem` 与 `formatSaveHealthDiagnosticText`，0 写 0 删、绝不含原始存档正文）：支持剪贴板自动复制与受限环境文本框降级，点击时自动解除待确认的覆盖导入态，`?preview=` 与 `?seed=` 隔离模式自动锁定零读盘；若文本框内当前为存档诊断文本时误点「合并导入」/「覆盖导入」/「核验回放码 (NCR1)」，自动拦截并提示先粘贴对应的 `NC1-` 或 `NCR1-` 代码。

---

## 6. 策略化自动存档引擎（`src/save/autosave.ts` · `ExploreScene`）

- 4 级纯函数分类器（`classifyAutosaveStep`）：`noop`（撞墙/被忽略同层同阶段）→ `terminal_settle` → `immediate`（跨阶段/下层/战斗/关键节点事件与交互）→ `debounced`（常规探索步，默认 `350ms` 防抖）。
- 连续移动保护与双兜底阈值：按住移动或自动寻路时推迟防抖并在松键（`notifyMovementStopped`）立即补刷。
  - 通用默认策略（`DEFAULT_AUTOSAVE_POLICY`）：`maxDirtySteps = 12`、`maxDirtyMs = 2500ms`、`debounceMs = 350ms`。
  - 探索实机策略（`ExploreScene` `EXPLORE_AUTOSAVE_POLICY`）：`maxDirtySteps = 20`、`maxDirtyMs = 2500ms`、`debounceMs = 350ms`，确保长走廊 15 格按住连走全程 0 同步写盘卡顿，同时保持有界崩溃安全兜底。
- 生命周期钩子：`pagehide` / `visibility_hidden` / `beforeunload` / `dispose` 同步刷盘并清理定时器；失败重试保持 `mutationEpoch` 准确，绝不静默丢弃未落盘脏状态。

---

## 7. 实机浏览器验收记录（端口 `16804`）

验收环境：`vite --host 127.0.0.1 --port 16804 --strictPort` + 无头真机 Chrome（1280×720，每次验收完毕立即关闭浏览器与服务，`port 16804 free=true`），全程 **0 控制台报错 / 0 未拦截页面异常**：

### 7.1 阶段 4.3 影备回滚与 WAL 恢复实机验收
1. **实时探索 + 影备旋转 + F5 续玩**：键盘驱动下潜移动触发 `.bak` 旋转，F5 刷新后精确恢复同一 `stateHash` → [save-stage4-01-explore-live-1280x720.png](./screens/save-stage4-01-explore-live-1280x720.png)
2. **主档撕裂崩溃 → `.bak` 自动回滚自愈**：破坏 `nightcodex.run.v1` 为断截 JSON 后冷启，主档自动自愈回 `.bak` 原文，左上角渲染 `✓ 局内主档异常已由影备自动回滚 · 第1/5层 6步 · 兽谱 3/84` → [save-stage4-02-shadow-bak-rollback-1280x720.png](./screens/save-stage4-02-shadow-bak-rollback-1280x720.png)
3. **结算断电 WAL 恢复**：注入撕裂 `nightcodex.meta.v1` + `nightcodex.txn.v1` + 残留 `nightcodex.run.v1` 后冷启，自动前滚兽谱至 `已潜 1 局 · 通关 1 局 · 最高第 5 层 · 胜 8 战`，清空残留局内档与事务日志（零重复结算）并直达归灯据点 → [save-stage4-03-wal-settlement-recovery-1280x720.png](./screens/save-stage4-03-wal-settlement-recovery-1280x720.png)

### 7.2 阶段 5.2B 据点 3 档位 UI 实机验收
- 1280×720 归灯据点 3 枚槽位胶囊完整可见，最小字号 `>= 12px`，启程按钮无裁切（`bottom <= 720`）；实机完成 槽 1→槽 2 复制、切换、两步确认清空全链路，0 控制台报错 / 0 页面异常。

### 7.3 阶段 5.3B 结算台 & 夜行志 `NCR1` 导出/核验实机验收
- 1280×720 夜行志卡片 `860×560.5px`，导出按钮 `152.5×32px`（`12px`）、核验按钮 `128.5×32px`（`12px`）；实机一键导出生成合法 `NCR1-...`，合法核验绿标通过（`种子 20260915 · 3 步 · 最高第 1 层 · 哈希一致`），篡改码精准红标拦截，0 控制台报错 / 0 页面异常。

### 7.4 阶段 6.2B 跨 F5 刷新续玩完整 `NCR1` 回放实机验收（端口 `16804`）
- 1280×720 冷启新局走动自动落盘 `nightcodex.run.v1` + `nightcodex.replay.v1`（`NCR1-...`）→ 执行浏览器 F5 `page.reload()` → O(1) 水合恢复活跃录制器并继续走动 → 打开夜行志一键导出并核验，返回绿标 `.nc-chronicle-backup-status--ok` 展示刷新前后合计步数与 `哈希一致`，服务与浏览器关闭后 `port 16804 free=true`。
- 1,000 帧实测性能：`codeLen = 26,768 bytes`，`finalize + encode = 1.67ms`，`decode = 1.40ms`，O(1) `resumeReplayRecorderFromLog = 1.29ms`；同帧重复刷盘经 `lastSyncedReplayRef` 去重为 0 次写盘。
- 阶段 6.3–6.4 玩家体验补强：归灯据点切入或处于 `corrupted` / `version_mismatch` 槽位时自动呈现原地恢复/版本保护提示条；结算台与夜行志按钮透传实时 `replayFrameCount` 与禁用原因 `title` / `aria-label`；夜行志输入框自动识别误将 `NCR1` 粘贴至导入或误将 `NC1` 粘贴至核验并给出精准按钮引导。

### 7.5 阶段 7 存储占用诊断、同种子启程与 `NC1` 防降级保护实机验收（端口 `16804`）
- 验收环境：1280×720 无头真机 Chrome + `vite preview --host 127.0.0.1 --port 16804 --strictPort`，全程 **0 控制台报错 / 0 未拦截页面异常**，验完清理后 `port 16804 free=true`：
  1. **归灯据点三槽存储占用 & 复制/清空动态刷新（Stage 7.4）**：初始显示 `占用 1.4 KiB`（槽 1 悬停含 `占用 1.4 KiB`）→ `复制→档位 2` 后即时更新为 `占用 2.9 KiB` → 切至档位 2 两步确认清空后回落至 `占用 1.4 KiB`。
  2. **夜行志当前档位与本地占用（Stage 7.1）**：备份区标题栏精准渲染 `当前档位 1 · 占用 1.4 KiB · 防篡改校验`。
  3. **夜行志 `NCR1` 富摘要、编辑失效焦点迁移与一键同种子启程（Stage 7.2）**：核验合法 `NCR1`（种子 `20261212`）输出绿标富摘要（`种子 20261212 · 进行中 · 常规夜行 · 3 步 · 最高第 1 层 · 队伍 檐鸣兽 / 苔蚀兽 / 烛烬兽 · 哈希一致`）并启用 `按种子 20261212 启程`；聚焦按钮时编辑文本框立即隐藏按钮并将焦点迁移至核验按钮；重新核验并点击启程后顺利关闭据点进入探索，步进后 `localStorage['nightcodex.replay.v1']` 解码确认精确 `seed = 20261212`。
  4. **预览模式隔离（`?preview=base_camp`）**：归灯据点隐藏三槽存储占用徽章；夜行志隐藏 `当前档位` 与同种子启程按钮。
  5. **`NC1` 覆盖导入二次确认防降级（Stage 7.5）& 据点保存时间标注（Stage 8.1）实机验收（端口 `16804`）**：
     - 归灯据点槽 1 悬停精准呈现 `保存于 2026-12-12 06:45 · 占用 2.7 KiB`（含跨刷新回放侧写槽位另标注 `支持跨刷新续录`）。
     - 夜行志粘贴低进度 `NC1` 备份码首击「覆盖导入」0 写盘，按钮切为 `确认覆盖导入` 并提示降级对照（`0/84` vs `6/84`）及「合并导入」建议；按 `Esc` 弹窗保持开启、按钮解除确认态且 `localStorage` 零改动；重新触发并二次确认后正常覆盖提交（`已覆盖导入备份码`），全程 `0` 报错、`port 16804 free=true`。
  6. **纯只读三槽存档健康诊断与夜行志一键导出（Stage 8.2–9.2）**：`src/save/slots.ts` 提供单遍只读代理 `buildSaveHealthDiagnosticReport`、`inspectSaveSlotsWithUsage` 与 `formatSaveHealthDiagnosticText`（`<= 19` 次 `getItem`、0 写 0 删、绝不泄露原始存档正文）；实机 1280×720 无头 Chrome（端口 `16804`）3/3 场景通过（夜行志卡片 `853.1×556px`、`bottom=644<=720`、「复制存档诊断」按钮 `97.2×31.7px` `12px`，点击生成 4 行三槽摘要、零 `localStorage` 改动、`?preview=base_camp` 与 `?seed=20261212` 按钮禁用且 `localStorage.length === 0`，全程 `0` 报错、`port 16804 free=true`）。
  7. **据点非活跃槽待前滚 WAL 提示与点击切槽自愈联测（Stage 10.1–10.2，端口 `16804`）**：实机 1280×720 无头 Chrome 注入槽 1 健康据点档 + 槽 3 结算撕裂 WAL 崩溃现场（`txn` + 断截主档 + 残留局内档）→ 据点自动将槽 3 标注为 `待前滚结算` 并渲染 `✦ 检测到档位 3 存在未完成结算日志：切换至该档位将自动前滚恢复进度。` → 点击槽 3 后实时前滚结算至 `runsCompleted=1, bestFloor=5`、自动清理 `txn`/`run`、副标恢复为 `兽谱 3/84`、提示条精准反馈 `✓ 已切换至档位 3（已自动前滚恢复未完成结算）`（影备回滚场景反馈 `✓ 已切换至档位 X（已由影备自动回滚恢复）`）且夜行志「复制存档诊断」输出 `活跃档位: 3` 且零残留 `txn`，全程 `0` 报错、`port 16804 free=true`。
  8. **非默认档位（槽 2/3）探索 HUD 启动与手动保存提示标识（Stage 10.3–10.4，端口 `16804`）**：`src/scenes/ExploreScene.ts` 新增幂等辅助函数 `withSlotNoticePrefix`，在槽 2/槽 3 的冷启续玩/恢复提示与点击左上角保存胶囊（`.nc-save-pill`）手动保存 HUD 提示中统一注入 `档位 2 · ` / `档位 3 · ` 标识，同时保持默认槽 1（`saveSlotId === 0`）与 `?seed=` / `?fresh=1` 隔离试玩模式文案字节级不变；实机 1280×720 无头 Chrome（端口 `16804`）3/3 场景通过（槽 2 续玩/手动保存胶囊渲染 `✓ 档位 2 · 已续接存档` / `✓ 档位 2 · 进度已保存`、`286×38.4px` `12px` `scrollWidth === clientWidth === 283` 零溢出；槽 1 零前缀字节一致；`?seed=20260915` 且 `activeSlot='2'` 保持原隔离文案且 `localStorage` 零改写，`0` 报错，`port 16804 free=true`）。
  9. **夜行志多档位 `NC1` 备份目标槽位标注与切槽防误覆写保护（Stage 11.1）**：`src/ui/chronicleModal.ts` 在三档位模式下导出 `NC1` 备份码、二次确认覆盖导入与导入完成状态栏/按钮提示中显式标注目标档位（`档位 1/2/3` 及导出字符数），同时在运行中 `activeSaveSlotId` 变更时自动递增异步序列并立即解除覆盖确认态与回放同种子启程按钮，杜绝跨槽位误覆写；缺省单槽调用保持 100% 旧文案兼容。
  10. **探索 HUD 常驻保存胶囊（`.nc-save-pill`）非默认档位标识与 Stage 11.1–11.2 实机联测（Stage 11.2–11.3，端口 `16804`）**：`src/scenes/ExploreScene.ts` 新增幂等辅助函数 `withSlotSaveStatusLabel`，令槽 2/槽 3 在探索全程常驻显示 `✓ 档位 2 已保存` / `▲ 档位 2 存档异常` / `▲ 档位 2 存储异常`（即使底部提示条切换为移动日志仍一眼可辨当前槽位），同时保持槽 1 与 `?seed=` 隔离模式 100% 旧契约不变；实机 1280×720 无头 Chrome（端口 `16804`）3/3 场景通过（槽 2 移动后 `.nc-save-pill` 保持 `✓ 档位 2 已保存`、`109.3×34px` `12px`、顶栏 `scrollWidth === clientWidth === 1280` 零溢出；槽 1 保持 `✓ 进度已保存`；夜行志槽 2 导出 `1047 字符` `NC1` 且降级覆盖首击零写盘二次确认完成覆写，`0` 报错，`port 16804 free=true`）。
  11. **据点局内续玩阶段/难度悬停摘要与 HUD 保存胶囊无障碍语义增强（Stage 12.2）**：`src/ui/baseCampOverlay.ts` 在非空含局内存档槽位的悬停提示补齐阶段（`探索中`/`战斗中`）与难度（`常规夜行`/`灰烬深夜`/`渊夜试炼`）并纳入渲染签名缓存；`src/ui/hud.ts` 在顶栏稳态缓存块内为 `.nc-save-pill` 按槽位与告警状态同步生成语义化 `title`/`aria-label`（槽 1 正常态保持 `立即确认保存本地进度` 字节一致）。
  12. **跨设备聊天/剪贴板复制粘贴容错规范化与 Stage 12.1–12.2 实机联测（Stage 12.1–12.3，端口 `16804`）**：`src/save/chronicle.ts` 导出纯函数 `normalizeTransferCodeInput`（零 Node API / 严格无环 DAG），接入 `importMetaBackupCodeCore`、`src/save/replay.ts` `decodeReplayCode` 与 `src/ui/chronicleModal.ts` 导入/核验/跨码防误点入口，自动剥离最多 2 层成对外壳（Markdown 三反引号代码块含可选语言标签、反引号、中英文引号与书名号/方括号）及软换行/空白/零宽与 BOM 字符；所有入口均先执行硬 DoS 长度上限校验再规范化，篡改校验和与超长炸弹仍 100% 失败关闭；实机 1280×720 无头 Chrome（端口 `16804`）3/3 场景通过（槽 2 `.nc-save-pill` `title`/`aria-label` 呈现 `点击立即将当前进度保存至档位 2`、槽 1 保持 `立即确认保存本地进度`；据点非活跃残局槽悬停呈现 `局内第 1 层 · 探索中 · 常规夜行（切换将续玩）`；夜行志直接粘贴含三反引号+`\r\n`+`\u200B` 的 `1062` 字符 `NC1` 正常合并导入，粘贴含 `「...」`+`\r\n`+`\u200B` 的 `1203` 字符 `NCR1` 精准触发跨码拦截并绿标核验 `哈希一致 (531ab279)`，`0` 报错，`port 16804 free=true`）。
  13. **归灯据点高危覆盖/清空二次确认风险告警与实机验收（Stage 13.2–13.3，端口 `16804`）**：`src/ui/baseCampOverlay.ts` 将含待前滚 WAL 结算日志的槽位（含主档缺席的 `empty+txn` 场景）统一纳入覆盖二次确认，并在武装「确认覆盖档位 X」/「确认清空档位 X」时呈现高优先级内联告警（明确指出目标槽位的进行中残局层数/阶段/难度、待前滚结算日志建议先切入恢复、高版本保护或当前兽谱/总潜行局数，按 `Esc` 即刻解除并恢复原提示）；实机 1280×720 无头 Chrome（端口 `16804`）3/3 场景通过（武装覆盖槽 2 残局告警完整渲染且 `shell.bottom=706<=720`、`embarkBar.bottom=701<=720`、`docOverflowX=false`、`Esc` 解除恢复；仅含 `txn` 的 `empty+pending-WAL` 槽 3 强制二次确认且 `txn` 零丢失；武装清空槽 1 呈现兽谱/局数告警且原档零改动，`0` 报错，`port 16804 free=true`）。
  14. **结算台真实落盘状态、模态内一键重试保存与实机验收（Stage 14.1–14.3 + R1/R2 红队修复，端口 `16804`）**：`src/ui/settlementOverlay.ts` 与 `src/scenes/ExploreScene.ts` 在终局结算台透传 `activeSaveSlotId`、`settlementSaveState`（`'saved' | 'write_failed' | 'meta_protected' | 'isolated'`）与 `onRetrySave`：槽 2/槽 3 正常归档时在徽标与副标题清晰标注 `档位 2`/`档位 3`；写入失败时直接呈现可点击模态内按钮「重试保存进度」（接入 `flushSaveManually()` 与 Tab 焦点闭环，彻底修复 `z-index: 60` 遮挡顶栏保存胶囊导致无法重试的问题）；原兽谱保护态与 `?seed=` 隔离试玩态不再误报「已永久刻录」；默认槽 1 与预览态 100% 字节不变；实机 1280×720 无头 Chrome（端口 `16804`）4/4 场景全通过（含 `empty+pending-WAL` 悬停消歧、`?preview=settlement` 零漂移、槽 2 实机 1 层通关结算 `◆ 凯旋归夜 · 档位 2` 与 `?seed=14145&floors=1` 25 步实机通关隔离提示且 `localStorage` 零改写，`0` 报错，`port 16804 free=true`）；并同步补齐据点 `empty+backupChars>0` 残留影备占位/清空保护、Markdown 代码块语言标签前导空格/零宽容错及诊断文本前导零宽字符拦截。
  15. **紧配额可选回放侧写自动回收、缓存联动与实机验收（Stage 15.1–15.2 + 16.1，端口 `16804`）**：`src/save/atomicStorage.ts` 新增 `reclaimOptionalKeysOnQuota` 与 `reclaimedOptionalKeysOnQuota` 机制并接入 `src/save/storage.ts`（`saveMetaProgress`、`saveRunState`、`commitSettledRunToStorage` 事务与非事务路径统一透传 `reclaimedReplayOnQuota?: true`）：仅在非撕裂失败（`primaryUntouchedOnFail`）触达 `QuotaExceededError` 时，在牺牲 `.bak` 影备或失败前优先按槽回收同槽可选 `NCR1` 回放侧写（严格跳过主档/`.bak`/`txn` 关键键与 `NCR2+` 未来版本回放；Stage A 重试失败后重读主档更新 `primaryStillIntact` 护住 `.bak`；非配额永久失败逆序尽最大努力恢复原侧写）；`src/scenes/ExploreScene.ts` 在收到 `reclaimedReplayOnQuota` 时立即失效 `lastSyncedReplayRef` 与据点存储占用缓存、跳过当次冗余回放回写（待空间释放后自然续录），并在手动保存成功时诚实提示「空间紧张，已释放回放缓存保主档」；实机 1280×720 无头 Chrome（端口 `16804`）4/4 场景全通过（结算台 `write_failed` 模态内「重试保存进度」`112×36px`/`13px` 点击成功落盘并清空 `run`/`txn`、据点 `empty+backupChars=420` 残留影备首击武装/Esc 取消、夜行志 `\u200B``` text` 正常校验与 `\u200BNightcodex 存档诊断` 拦截、真机 `67,153` 字符预算自动回收 `37,982` 字符有效 `NCR1` 回放保住槽 2 主档与 `.bak` 且槽 1 零改动，`0` 报错，`port 16804 free=true`）。
  16. **夜行志 `NC1` 覆盖导入降级原因明细、据点残留影备/WAL 告警对齐与 Stage 16.1–16.3 实机联测（Stage 16.2–16.4，端口 `16804`）**：`src/save/chronicle.ts` `inspectMetaBackupCode` 返回有序 `downgradeReasons`（覆盖已契/已遇夜兽、词条收录、最高层数、通关/探索局数、难度通关/解锁、已解遗物、首发夜兽、奇遇规则），`src/ui/chronicleModal.ts` 覆盖导入二次确认告警据此附加 `｜将回退：...` 明细；`src/ui/baseCampOverlay.ts` 补齐 `empty+backupChars>0` 与活跃待前滚 WAL 的悬停消歧及清空二次确认精准告警；实机 1280×720 无头 Chrome（端口 `16804`）3/3 场景全通过（紧配额 `67,153` 字符预算点击保存胶囊展示 `（空间紧张，已释放回放缓存保主档）` `372×38.4px` `12px`，释放配额后同帧再点恢复 `38,172` 字符回放续录；夜行志同数量不同集合降级精准呈现 `｜将回退：词条收录、已解遗物` `802×45.6px` `12px`；据点活跃 `empty+backupChars=420` 槽位呈现残留影备悬停与两步清空告警并彻底清理 `.bak`，`0` 报错，`port 16804 free=true`）。
  17. **`saveRunReplayLog` 高版本 `NCR2+` 原地保护选项（Stage 17.3）**：`src/save/replay.ts` 为 `saveRunReplayLog` 增加可选 `SaveRunReplayOptions`（`preserveFutureVersion?: boolean`）并接入 `ExploreScene.ts` 同步入口，启用时若 `REPLAY_STORAGE_KEY` 已存合法格式 `NCR2+` 未来版本回放则以 `{ ok: false, reason: 'future_version_protected' }` 零写盘失败关闭，与 `loadRunReplayLog` / `clearRunReplayLog` 的前向兼容保护完全对齐。
  18. **多标签页跨标签冲突保护、双 Tab 真机验收与红队加固（Stage 17.2 + 17.4–17.5，端口 `16804`）**：`src/save/slots.ts` 导出零 DOM O(1) 纯分类器 `classifyCrossTabStorageEvent`，`src/scenes/ExploreScene.ts` 接入 `window` `'storage'` 监听并在 `cleanup()` 严格解绑：另一标签页修改当前活跃槽任意关键键或触发 `localStorage.clear()` 时立即冻结本页自动保存、卸载刷盘（`pagehide`/`beforeunload`/`visibilitychange`）、夜行志备份导入与覆盖写入，同步清理旧写盘失败锁死位确保玩家随时可经「切换档位」恢复，防恶意 `StorageEvent` getter 异常并在据点/结算切换间保留冲突提示；另一标签页修改非活跃槽或活跃槽指针时自动失效据点缓存并刷新列表；非 `localStorage` 事件、无关存储键与 `?seed=`/`?preview=` 隔离态 100% 忽略；实机 1280×720 无头 Chrome 同 `BrowserContext` 真双 Tab（端口 `16804`）3/3 场景全通过（Tab B 落盘槽 1 后 Tab A 原生触发 `StorageEvent` 切为 `▲ 存档异常` 并呈现冲突告警，旧 Tab A 点击保存/走步/`pageA.close()` 字节级零覆写 Tab B 新档；Tab B 写槽 2 时 Tab A 据点零刷新实时更新为 `兽谱 3/84` 且槽 1 编队照常落盘；实机保存保持 `NCR2-0123456789abcdef-e30` 原样不动，`0` 报错，`port 16804 free=true`）。
