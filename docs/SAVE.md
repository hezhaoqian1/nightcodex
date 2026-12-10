# Nightcodex（夜谱）存档、迁移与回放规范

> 由存档组（`dev-save`）维护。记录当前 `src/save/**` 的存储键、数据结构、版本迁移规则、完整性校验与启动恢复契约。

---

## 1. 架构边界与模块拓扑

`src/save/**` 严格位于纯逻辑模拟层 `src/sim/**` 之外，仅通过 `../sim/index`（及 `browserModes.ts` 的纯类型导入 `'../sim'`）导入 `stateHash` 与类型定义（阶段三回放模块将按同一边界接入 `createRun` / `step`），禁止深层导入 `src/sim/*` 内部实现。墙钟时间（`savedAt`）仅存于外层存档包装结构中，绝不进入 `RunState`。

模块保持严格无环依赖（DAG，箭头方向为 `底层提供方 -> 上层依赖方`）：

```text
chronicleCore.ts -> progression.ts -> chronicle.ts -> storage.ts
progression.ts   -> unlockGoals.ts
browserModes.ts  (仅依赖 ../sim 类型)
```

---

## 2. 存储键与双槽隔离

| 逻辑槽位 | `localStorage` 键名 | Schema 版本 | 单槽体积上限 | 职责 |
| --- | --- | --- | --- | --- |
| 跨局兽谱槽（Meta） | `nightcodex.meta.v1` | `META_SCHEMA_VERSION = 2`（兼容读取 `1`） | `256 KiB`（`262,144` chars） | 兽谱（`codex`）、已解锁遗物/首发/难度、生涯统计、据点配置、夜行志（`chronicle`）、分难度专精记录（`difficultyRecords`） |
| 局内进度槽（Run） | `nightcodex.run.v1` | `SAVE_SCHEMA_VERSION = 1` | `1 MiB`（`1,048,576` chars） | 进行中（`explore` / `battle`）的完整 `RunState` 快照及结算基线 `preRunBaseline` |

### 关键隔离原则
- **局内不污染兽谱**：局内槽损坏、版本不匹配或终态清理时，绝不删除或改写 `nightcodex.meta.v1`。
- **兽谱异常不误删原槽**：`loadMetaSave` 遇到 `corrupted` 或 `version_mismatch` 时**保留原键值不删除**，由调用层进入受保护模式（`persistMeta = false`），防止旧版客户端覆盖新版存档。
- **终态不复活**：`phase` 为 `'victory'` 或 `'gameover'`（或队伍全员倒下）的 `RunState` 禁止写入 `nightcodex.run.v1`；若存储中残留终态载荷，`loadRunSave` 返回 `{ status: 'empty', reason: 'terminal_phase' }` 并清理该槽。

---

## 3. 载荷格式与完整性校验

### 3.1 跨局兽谱载荷（`MetaSavePayload`）

#### 历史 v1 格式（`schemaVersion: 1`，无 `metaHash`）
```json
{
  "schemaVersion": 1,
  "savedAt": 1795910400000,
  "codex": {
    "entries": {
      "<speciesId>": {
        "speciesId": "<speciesId>",
        "seenCount": 2,
        "pactedCount": 1,
        "discoveredAffixes": ["<affixId>"]
      }
    },
    "pactedSpeciesCount": 1,
    "totalSpeciesCount": 84,
    "globalBonusBp": 11
  },
  "unlockedRelicIds": ["<relicId>"],
  "bestFloor": 3,
  "runsCompleted": 0,
  "runsAttempted": 2
}
```

#### 当前 v2 格式（`schemaVersion: 2`）
在 v1 基础字段上增加：
- `metaHash: string`：16 位小写十六进制 FNV-1a 64-bit 规范哈希（对剔除 `savedAt`、`metaHash`、`migratedFromVersion` 后的规范字段按键码排序递归喂入，兼容旧版未排序 `unlockedRelicIds` 的哈希验证）。
- `unlockedStarterIds` / `unlockedStartingRelicIds` / `unlockedDifficultyIds` / `unlockedRuleIds`：由 `evaluateMetaProgress` 权威派生的解锁集合。
- `selectedStarterIds`（1..3 个已解锁首发）、`selectedStartingRelicId`（`string | null`）、`selectedDifficultyId`（默认 `'standard'`）。
- `lastRunSummary: HubLastRunSummary | null`、`lastRunUnlocks: readonly MetaUnlockNotice[]`。
- 可选扩展字段：`chronicle?: readonly RunChronicleEntry[]`（最多 10 条，按最新优先全序排列）、`difficultyRecords?: DifficultyRecordsMap`。

#### v2 校验与反篡改不变量（分阶段 Fail-Closed）
1. 递归扫描并拒绝任何自有危险键（`__proto__`、`constructor`、`prototype`）及深度超过 `32` 层的对象（`invalid_meta_fields`）。
2. `codex.totalSpeciesCount >= MIN_VALID_CODEX_TOTAL_SPECIES (19)`（自定义小内容包按 `max(1, min(19, species.size))`），且 `pactedCount <= seenCount`、`pactedSpeciesCount` 与 `globalBonusBp = min(1000, floor(pacted * 1000 / total))` 严格自洽（否则 `invalid_meta_fields`）。
3. 基础数值与前置一致性校验（在哈希校验前执行）：`runsCompleted <= runsAttempted <= 1_000_000_000`，`bestFloor <= 1000`，且 `chronicle` / `difficultyRecords` 必须通过结构校验与 `bestFloor` / `runsCompleted` / `runsAttempted` 聚合上界一致性校验（`isConsistentRunChronicle` / `isConsistentDifficultyRecords`，否则返回 `{ status: 'corrupted', reason: 'invalid_meta_fields' }`）。
4. 完整性哈希校验：校验 `metaHash` 是否匹配规范哈希（及未排序 `unlockedRelicIds` 的兼容哈希），不匹配则返回 `{ status: 'corrupted', reason: 'meta_hash_mismatch' }`。
5. 权威语义反篡改校验（在 `metaHash` 通过后执行）：重新执行 `evaluateMetaProgress(baseMeta, pack)`，若存档内任何 `unlocked*`、`selected*`、`lastRunUnlocks`、`chronicle`、`difficultyRecords` 包含未解锁条目，或 `lastRunSummary` 与权威统计/难度/兽谱不一致，返回 `{ status: 'corrupted', reason: 'tampered_meta_unlocks' }`。

### 3.2 局内进度载荷（`RunSavePayload`）

```json
{
  "schemaVersion": 1,
  "savedAt": 1795910500000,
  "stateHash": "<32位十六进制128-bit Quad FNV-1a + fmix32>",
  "state": { "...RunState (version: 1)..." },
  "preRunBaseline": {
    "bestFloor": 3,
    "unlockedRelicIds": ["<relicId>"],
    "unboundStarterIds": ["<speciesId>"]
  },
  "baselineHash": "<16位十六进制 FNV-1a 64-bit>",
  "migratedLegacyFields": ["pact_bonus_bp"]
}
```

- `migratedLegacyFields?: readonly string[]`：仅在 `loadRunSave` 内存升级旧版省略字段（如 `pact_bonus_bp`）时附加于返回对象，不写入持久化 JSON。

#### 校验顺序（Fail-Closed）
1. 体积限制（`<= 1 MiB`）与 JSON 解析。
2. `schemaVersion === 1` 校验（数字/字符串不匹配返回 `version_mismatch`，缺失或非法类型返回 `corrupted / missing_schema_version`）。
3. 危险键递归扫描（`containsUnsafeOwnKey`）及 `options.content` 完整性预检（畸形或含空洞的内容包数组直接 fail-closed，不抛出异常、不误删本地存档）。
4. `isValidRunStateShape` 全字段结构、地图可达性、迷雾（`visible ⊆ explored`）、队伍前排唯一性、自定义 `ContentPack` 物种/词条/遗物/遭遇（含 `allowEvade`）/非标难度校验、战斗首领阶段/蓄力/打断/结契因子/事件白名单与反篡改校验。
5. `stateHash(rawState) === payload.stateHash` 校验；若带 `preRunBaseline`，同时校验 `computePreRunBaselineHash(computedHash, preRunBaseline) === payload.baselineHash`。
6. `isResumablePhase(rawState.phase)` 校验（仅允许 `'explore'` 与 `'battle'`）。
7. **旧版局内战斗字段无缝升级**：在原始 `stateHash`/`baselineHash` 校验通过后，若旧版战斗档省略了 `pactFactors.breakdown.bonusBp` 且按当前内容包计算的非零期望值不为 `0`，`loadRunSave` 在内存中补齐 `bonusBp`、重算 `stateHash` 与 `baselineHash` 并标记 `migratedLegacyFields: ['pact_bonus_bp']`，使续玩后的立即重存严格满足 `requireExplicitPactBonusBp: true`。

### 3.3 跨设备便携备份码（`NC1`）

格式：`NC1-<16位双域校验码>-<Base64URL(UTF-8(规范键序 JSON))>`

- 体积上限：编码前 JSON `<= 262,144` chars，整码 `<= 589,824` chars。
- 校验算法：`computeBackupChecksum('NC1', payloadB64)` 双域 64-bit 确定性校验（FNV-1a 32-bit + 位置加盐黄金比旋转域 + Murmur3 `fmix32`）。
- 导入模式（默认为 `'merge'`）：
  - `'merge'`（默认）：与现有已验证兽谱执行单调并集（兽谱计数取最大值、词条/遗物取并集、`bestFloor`/`runsCompleted`/`runsAttempted` 单调不减、夜行志去重保序截断至 10 条、分难度记录保上界合并），并自动将低分母旧兽谱升级至当前 `ContentPack` 权威物种数以防全局加成虚高；若本地原兽谱槽损坏或版本不匹配，拒绝写入并返回 `existing_meta_unreadable`。
  - `'replace'`：校验通过后规范化并覆盖写入。

---

## 4. 版本迁移规则与启动恢复决策

### 4.1 Meta v1 -> v2 无损迁移与启动持久化
- 读取 `schemaVersion: 1` 的合法 `nightcodex.meta.v1` 时，`loadMetaSave` 保留全部 v1 进度（`codex` 原分母与计数、`unlockedRelicIds`、`bestFloor`、`runsCompleted`、`runsAttempted`），对 `codex.entries` 键名、每条 `discoveredAffixes` 与 `unlockedRelicIds` 按规范码位排序（`canonicalizeCodexEntriesPreservingTotals`），重新计算权威解锁集合，初始化据点默认编队与标准难度，生成稳定无漂移的 `metaHash` 并标记 `migratedFromVersion: 1`。
- `resolveBootPlan` 根据传入的 `authoritativeTotalSpecies` 自动修正过旧的 `codex.totalSpeciesCount` 并重算 `globalBonusBp`。
- `ExploreScene` 在非隔离启动（`persistMeta && bootPlan.metaLoaded`）读入 v1→v2 迁移结果后，无论原 `totalSpeciesCount` 是否已等于当前物种数，都会立即将 v2 载荷落盘并在 HUD 显示迁移提示（展示实际落盘的兽谱计数）；续玩读入带 `migratedLegacyFields` 的旧版局内档时同样立即回写升级后的局内槽，写盘失败时如实切换为存储不可用告警。

### 4.2 启动 URL 参数优先级（`parseBootQuery` + `resolveBootPlan`）

支持查询参数：`?seed=<整数>`、`?floors=<1..12>`（默认 URL 下仅当已存局内 `maxFloors` 与 `?floors=` 一致时才自动续玩，除非同时传 `?resume=1`）、`?resume=1|true`、`?fresh=1|true`。

| 启动场景 | `mode` | `persistRun` | `persistMeta` | `notice` |
| --- | --- | --- | --- | --- |
| `?seed=X` 或 `?fresh=1`（未带 `?resume=1`） | `'fresh'` | `false` | `false` | `'none'` |
| 存在合法局内存档，且满足兽谱解锁前置（默认 URL / 匹配 `?floors=` 或 `?resume=1`） | `'resume'` | `true` | 视兽谱状态及 `?fresh=1` | `'resumed'` |
| 局内存档包含未解锁难度/开局遗物，且兽谱已权威验证 | `'fresh'`（并清理非法局内槽） | `true` | `true` | `'run_degraded'` |
| 局内存档包含非标难度/开局遗物，但兽谱不可读（`corrupted`/`version_mismatch`/`storage_unavailable`） | `'fresh'`（**保护局内原槽不删除**） | `false` | `false` | `'run_degraded'` |
| 局内槽损坏或版本不匹配，但兽谱可读 | `'fresh'`（保留兽谱） | `true` | `true` | `'run_degraded'` |
| 无局内存档，兽谱正常读取 | `'fresh'` | `true` | `true` | `'meta_loaded'` |

---

## 5. 演进路线

- **阶段一（已落地）**：完成存储规范文档、v1→v2 `discoveredAffixes`/键名规范化与启动立即持久化/HUD 提示、旧版省略 `pactFactors.breakdown.bonusBp` 续玩升级、全链路自定义 `ContentPack`（含 `allowEvade`、非标难度与畸形包防崩溃）校验、首领战反篡改加固及损坏/旧版专项测试网。
- **阶段二（下一阶段）**：原子写入与影备槽（`.bak`）损坏自动回滚、崩溃安全结算事务日志（`nightcodex.txn.v1`）及玩家回滚提示。
- **阶段三**：确定性回放模块（`src/save/replay.ts` / `NCR1` 便携回放码）及平衡模拟复现接口。
- **阶段四**：三档位档案槽管理（`src/save/slots.ts`）、策略化自动存档模块（`src/save/autosave.ts`）与端口 `16804` 浏览器实机验收。
