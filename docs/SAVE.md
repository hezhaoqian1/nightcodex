# Nightcodex（夜谱）存档、迁移、崩溃恢复与回放规范

> 由存档组（`dev-save`）维护。记录 `src/save/**` 的存储键、数据结构、版本迁移规则、影备与事务日志崩溃恢复、确定性回放码（`NCR1`）、多档位管理、策略化自动存档与实机验收契约。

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

## 2. 存储键、影备槽、事务日志与多档位隔离

### 2.1 默认 0 号槽（向后兼容旧版键名）

| 逻辑槽位 | `localStorage` 键名 | Schema 版本 | 单槽体积上限 | 职责 |
| --- | --- | --- | --- | --- |
| 跨局兽谱主槽（Meta） | `nightcodex.meta.v1` | `META_SCHEMA_VERSION = 2`（兼容读取 `1`） | `256 KiB`（`262,144` chars） | 兽谱（`codex`）、已解锁遗物/首发/难度、生涯统计、据点配置、夜行志（`chronicle`）、分难度专精记录（`difficultyRecords`） |
| 跨局兽谱影备槽 | `nightcodex.meta.v1.bak` | 同主槽 | `256 KiB` | 仅在覆写经校验有效的旧主槽时轮转写入；主槽遭撕裂写时自动回滚自愈 |
| 局内进度主槽（Run） | `nightcodex.run.v1` | `SAVE_SCHEMA_VERSION = 1` | `1 MiB`（`1,048,576` chars） | 进行中（`explore` / `battle`）的完整 `RunState` 快照及结算基线 `preRunBaseline` |
| 局内进度影备槽 | `nightcodex.run.v1.bak` | 同主槽 | `1 MiB` | 仅在覆写经校验有效的旧主槽时轮转写入；主槽遭撕裂写时自动回滚自愈 |
| 结算事务日志（WAL） | `nightcodex.txn.v1` | `SETTLEMENT_TXN_SCHEMA_VERSION = 1` | `320 KiB`（`327,680` chars） | 跨局结算前落盘待提交兽谱载荷，保障任意断电/崩溃点零丢档、零重复结算 |
| 活跃档位指针 | `nightcodex.activeSlot.v1` | `0 \| 1 \| 2` | — | 记录当前活跃档位（缺失或非法时回退 `0`） |

### 2.2 三档位命名空间（`src/save/slots.ts`）
- **0 号槽（默认）**：零开销直通传统无前缀键名（`nightcodex.meta.v1` / `nightcodex.run.v1` / `.bak` / `nightcodex.txn.v1`），100% 兼容既有单档用户。
- **1 / 2 号槽**：经 `SlotScopedStorage` 透明映射至 `nightcodex.slot1.*` / `nightcodex.slot2.*`，三槽主档、影备、事务日志完全隔离。
- `listSaveSlots` 严格只读（绝不改写或删除损坏/未来版本存档）；`copySaveSlot` / `deleteSaveSlot` 均先清理 `txn` 与 `.bak` 再操作主档，并在每次变更前入栈回滚记录，抵御撕裂写与撕裂删。

### 2.3 关键隔离与安全不变量
- **首写不建 `.bak`**：空槽首次写入只写主槽（绝不创建 `.bak`），保持紧配额与既有调用次数契约。
- **覆写前完整性校验**：仅当原主槽通过结构与完整性预检（兽谱含 `computeMetaHash` 校验；局内档拒绝终态与残缺对象）时才轮转写入 `.bak`，绝不让脏主档覆盖健康 `.bak`。
- **严格 `.bak` 回滚白名单**：仅当主槽为 `invalid_json`、`non_object_payload`、缺失或空白时才尝试从 `.bak` 恢复并自愈主槽；遇到 `version_mismatch`、`terminal_phase`、`oversized_payload` 或任何哈希/解锁/结构篡改拒绝时**严禁回滚 `.bak`**。
- **兽谱异常不误删原槽**：`loadMetaSave` 遇到 `corrupted` 或 `version_mismatch` 时保留原键值不删，进入受保护模式（`persistMeta = false`）。
- **自定义包失败不误删本地档**：传入非法自定义 `ContentPack`（含 `species: []`）或恶意 getter `options` 时 fail-closed 且跳过清理，保护主槽与 `.bak`。
- **终态不复活**：`phase` 为 `'victory'` / `'gameover'`（或全员倒下）的 `RunState` 禁止写入 `nightcodex.run.v1`；清理局内槽（`clearRunSave` / `clearRunSaveWithStatus`）始终先删 `.bak`（仅当存在时）再删主槽。

---

## 3. 载荷格式、校验与反篡改

### 3.1 跨局兽谱载荷（`MetaSavePayload`）
- **历史 v1（`schemaVersion: 1`，无 `metaHash`）**：保留全部原进度，`loadMetaSave` 规范化 `codex.entries` 键序、`discoveredAffixes` 与 `unlockedRelicIds`，计算稳定 `metaHash` 并标记 `migratedFromVersion: 1`。
- **当前 v2（`schemaVersion: 2`）**：含 16 位十六进制 `metaHash`（FNV-1a 64-bit）、权威派生解锁集（`unlockedStarterIds` / `unlockedStartingRelicIds` / `unlockedDifficultyIds` / `unlockedRuleIds`）、据点编队配置、`lastRunSummary`、`lastRunUnlocks`、可选 `chronicle`（最多 10 条）与 `difficultyRecords`。
- **前向兼容总量保护**：`normalizeCodexTotal` 仅向上对齐低分母旧档，绝不将未来扩容版本的 `totalSpeciesCount` 向下截断。
- **不可伪造校验令牌**：`ValidatedMetaKnownSets` 采用模块私有 `WeakMap` + 原生 `Set.prototype` 品牌校验 + `Object.freeze` 只读视图，彻底杜绝 symbol 反射伪造与调用方 `Set` 事后篡改。

### 3.2 局内进度载荷（`RunSavePayload`）
- 含 `schemaVersion: 1`、`savedAt`、32 位十六进制 128-bit `stateHash`、`state`（`RunState`）及可选 `preRunBaseline` + 16 位 `baselineHash`。
- 支持旧版省略 `pactFactors.breakdown.bonusBp` 的战斗档在原始哈希校验通过后无缝内存升级（标记 `migratedLegacyFields: ['pact_bonus_bp']`）并立刻回写落盘。
- 严格校验自定义 `ContentPack` 的物种/词条/遗物/遭遇（含 slotless `allowEvade: false`）/非标难度及首领阶段、蓄力、打断、召唤等全部反篡改不变量。

### 3.3 跨设备便携备份码（`NC1`）
- 格式：`NC1-<16位双域校验码>-<Base64URL(UTF-8(规范键序 JSON))>`（JSON `<= 262,144` chars，整码 `<= 589,824` chars）。
- `importMetaBackupCode` 与 `importMetaBackupToStorage` 均先完成格式/长度/版本/校验和/UTF-8/JSON 校验，再惰性单次解析 `ContentPack` 与调用方 `known*Ids`；`merge` 与 `replace` 模式完全对齐，且写盘走原子影备写引擎。

---

## 4. 崩溃安全结算事务日志与启动恢复

### 4.1 原子事务结算（`commitSettledRunToStorage(..., { useTransactionLog: true })`）
`ExploreScene` 在局内进入终态且 `persistMeta` 启用时**不再提前删除 `nightcodex.run.v1`**，而是按严格顺序执行四步事务：
1. **落盘 WAL（`nightcodex.txn.v1`）**：记录 `txnId`（64-bit 确定性指纹）、持久化的 `runStateHash`（主档撕裂时回退读取 `.bak`）、`metaHashBefore`、`metaHashAfter`、`phase: 'prepared'` 及待提交 `pendingMetaPayload`。
2. **原子写入兽谱（`nightcodex.meta.v1`）**：经影备写引擎落盘，配额吃紧时依次收缩 WAL、回收新轮转 `.bak`、最后按需驱逐局内槽；若主档写撕裂或写后抛错（`isPrimaryPayloadTorn` fail-closed），严格保留 `nightcodex.txn.v1`。
3. **先 `.bak` 后主槽清理局内档**：若局内清理失败，将 WAL 转为紧凑 `phase: 'meta_committed'` 留待下次启动清理，绝不提前删 WAL。
4. **删除 `nightcodex.txn.v1`** 完成提交。

### 4.2 启动自动恢复与 HUD 提示（`ExploreScene`）
- 非隔离启动（非 `?seed=` / `?fresh=1`）时先执行 `recoverPendingSettlementInStorage`：
  - **Case A / B（`completed_cleanup`）**：兽谱已达 `metaHashAfter`（或已推进）→ 清理匹配的残留局内档与孤立 `.bak` 后删除 WAL，彻底消除重复结算；若清理仍失败（`reason: 'run_cleanup_failed'`），`ExploreScene` 拒绝续玩残留局内档、置 `persistRun = false` 与 `saveWriteFailed = true` 并保留 WAL。
  - **Case C（`rolled_forward`）**：兽谱未推进或主档被撕裂（直接检查主槽而不被旧 `.bak` 抢先覆盖）→ 对 `pendingMetaPayload` 执行完整 `loadMetaSave` 级验签后前滚落盘、清理局内档与 WAL；篡改载荷直接 `corrupted_cleared` 仅清坏 WAL。
  - **Case D（`rolled_back_stale`）**：过期紧凑 WAL 仅清事务键，原样保留兽谱与局内档（包括后续 `.bak` 回滚与 HUD 提示）。
- HUD 恢复文案（严格原创合规）：
  - 影备回滚：`✓ 局内主档异常已由影备自动回滚 · 第X/Y层 N步 · 兽谱 A/B` / `✓ 兽谱主档异常已由影备自动回滚...`
  - 结算 WAL 恢复：`✓ 已自动恢复中断的结算记录 · 兽谱 A/B · 提灯启程`

---

## 5. 确定性回放引擎与便携回放码（`src/save/replay.ts` · `NCR1`）

- **格式**：`NCR1-<16位双域校验码>-<Base64URL(UTF-8(规范键序 ReplayLogV1 JSON))>`（JSON `<= 512 KiB`，整码 `<= 1 MiB`，最多 `50,000` 帧输入与 `5,000` 个检查点）。
- **核心能力**：
  - `computeContentPackFingerprint(pack)`：16 位规范 FNV-1a 内容包指纹（严格纯对象/无稀疏洞/无 accessor/节点预算涵盖所有自有键含 `undefined` 值）。
  - `createReplayRecorder`：零副作用快照 `Loadout`（精确区分 `affixes: undefined` 与 `[]`）、录制每步 `Input` 并按间隔打检查点（`stateHash` / `floor` / `phase`）、对 `label` 做 UTF-16 代理对安全截断。
  - `replayRun`：基于 `createRun` + `step` 逐帧重放并比对第 0 帧、检查点、中段 JSON 存档往返与终帧 `stateHash`/`finalPhase`/`floorReached`，精确回报 `firstDivergenceFrame`。
  - `buildReplayFromLiveSimResult`：与 `tools/balance/live-sim-bench.ts` 端到端对接，实测多种子 5 层战局 100% 逐帧零分叉复现。

---

## 6. 策略化自动存档引擎（`src/save/autosave.ts`）

- 4 级纯函数分类器（`classifyAutosaveStep`）：`noop`（撞墙/被忽略同层同阶段）→ `terminal_settle` → `immediate`（跨阶段/下层/战斗/关键节点事件与交互）→ `debounced`（常规探索步，默认 `350ms` 防抖）。
- 连续移动保护与双兜底阈值：按住移动时推迟防抖，达到 `maxDirtySteps = 12` 或 `maxDirtyMs = 2500ms` 强制同步刷盘，松键（`notifyMovementStopped`）立即补刷。
- 生命周期钩子：`pagehide` / `visibility_hidden` / `beforeunload` / `dispose` 同步刷盘并清理定时器；失败重试保持 `mutationEpoch` 准确，绝不静默丢弃未落盘脏状态。

---

## 7. 实机浏览器验收记录（阶段 4.3 · 端口 `16804`）

验收环境：`vite --host 127.0.0.1 --port 16804 --strictPort` + 无头真机 `Chrome/158.0.8127.108`（1280×720，验收完毕立即关闭浏览器与服务，`port 16804 free=true`），全程 **0 控制台报错 / 0 未拦截页面异常**：

1. **实时探索 + 影备旋转 + F5 续玩**：键盘驱动下潜移动触发 `.bak` 旋转，F5 刷新后精确恢复同一 `stateHash` → [save-stage4-01-explore-live-1280x720.png](./screens/save-stage4-01-explore-live-1280x720.png)
2. **主档撕裂崩溃 → `.bak` 自动回滚自愈**：破坏 `nightcodex.run.v1` 为断截 JSON 后冷启，主档自动自愈回 `.bak` 原文，左上角渲染 `✓ 局内主档异常已由影备自动回滚 · 第1/5层 6步 · 兽谱 3/84` → [save-stage4-02-shadow-bak-rollback-1280x720.png](./screens/save-stage4-02-shadow-bak-rollback-1280x720.png)
3. **结算断电 WAL 恢复**：注入撕裂 `nightcodex.meta.v1` + `nightcodex.txn.v1` + 残留 `nightcodex.run.v1` 后冷启，自动前滚兽谱至 `已潜 1 局 · 通关 1 局 · 最高第 5 层 · 胜 8 战`，清空残留局内档与事务日志（零重复结算）并直达归灯据点 → [save-stage4-03-wal-settlement-recovery-1280x720.png](./screens/save-stage4-03-wal-settlement-recovery-1280x720.png)
