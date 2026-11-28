# TEAM —— 三组协作协议

## 组与职责边界

| 组 | 目录 | 分支 | 可写路径 | 不可写 |
|---|---|---|---|---|
| mon-core | `D:\learn-data\nightcodex` | `dev-core` | `src/sim/**`、`src/scenes/battle/**`（战场逻辑）、根配置 | 数据文件、渲染层 |
| mon-content | `D:\learn-data\nightcodex-content` | `dev-content` | `src/data/**`、`tools/balance/**`、`docs/CODEX.md` | `src/sim/**`、`src/render/**` |
| mon-ui | `D:\learn-data\nightcodex-ui` | `dev-ui` | `src/render/**`、`src/ui/**`、`src/audio/**`、`src/scenes/**`（表现）、`docs/ART.md` | `src/sim/**`、`src/data/**` |

三方共用的目录结构在第一天由核心组建好并推到 `main`，另外两组从 `main` 拉最新再开工。

## 接口契约（核心组维护，改之前先在留言板广播）

`src/sim` 对外只暴露这三样，另外两组不准 import 更深的东西：

1. `createRun(seed: number, loadout: Loadout): RunState` —— 开一局
2. `step(state: RunState, input: Input): RunState` —— 推进一个固定步长，纯函数，不改入参
3. `stateHash(state: RunState): string` —— 用于确定性回放测试

`RunState` 里所有界面需要的字段必须在 `src/sim/types.ts` 里显式声明，并且有 `docs/API.md` 说明。界面组需要新字段时在留言板提。

## 合并规则

- **只有核心组能合并且只有核心组能碰 `main`**。另外两组只在自己的分支上提交、推送、然后等核心组合。
- 合并顺序：先 `dev-content` 后 `dev-ui`（数据先落地，界面才能读到）。
- 每次合并前先 `git log main..dev-content --oneline` 看一眼，跑全量测试，绿了再合。
- 冲突时以核心组定的接口规范为准；如果冲突来自"两边对同一字段理解不同"，在留言板写清楚再定。

## 留言板

`D:\learn-data\nightcodex-board\SYNC.md`，只追加。三方都必须在每次心跳时看一眼。

## 提交约定

- 提交信息：`<范围>: <做了什么>`，例如 `sim: 修复换人后行动顺序错乱`。
- 一个提交只做一件事。
- 不 force push，不 `--no-verify`。
