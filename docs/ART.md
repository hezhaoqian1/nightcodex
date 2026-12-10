# 夜谱（Nightcodex）—— 美术指导与视听表现规范 (`docs/ART.md`)

> **文档版本**：`v1.4`（Stage 5 R7 画布合成对比度硬化 & 全模块真值同步）  
> **文档归属**：【夜谱 · 界面组】 (`dev-ui`)  
> **单一真值同步**：严格对齐 [DESIGN.md](../DESIGN.md)、[TEAM.md](../TEAM.md)、[API.md](./API.md)、[`src/sim/index.ts`](../src/sim/index.ts)、[`src/render/palette.ts`](../src/render/palette.ts)、[`src/render/coords.ts`](../src/render/coords.ts)、[`src/render/emblems.ts`](../src/render/emblems.ts)、[`src/render/creatures.ts`](../src/render/creatures.ts)、[`src/render/tiles.ts`](../src/render/tiles.ts)、[`src/render/floorThemes.ts`](../src/render/floorThemes.ts)、[`src/render/bossStage.ts`](../src/render/bossStage.ts)、[`src/render/statusAura.ts`](../src/render/statusAura.ts)、[`src/render/vfx.ts`](../src/render/vfx.ts)、[`src/render/vfxElements.ts`](../src/render/vfxElements.ts)、[`src/render/battleEntrance.ts`](../src/render/battleEntrance.ts)、[`src/render/fxSkillCatalog.ts`](../src/render/fxSkillCatalog.ts)、[`src/scenes/ExploreScene.ts`](../src/scenes/ExploreScene.ts)、[`src/ui/viewModel.ts`](../src/ui/viewModel.ts)、[`src/ui/previewAdapter.ts`](../src/ui/previewAdapter.ts)、[`src/ui/hud.ts`](../src/ui/hud.ts)、[`src/ui/codexModal.ts`](../src/ui/codexModal.ts)、[`src/ui/styles.css`](../src/ui/styles.css) 与 [`src/audio/synth.ts`](../src/audio/synth.ts)  
> **纪律要求**：所有配色、对比度、字号或坐标规范改动**必须**同步更新本文档并记录理由；所有色板、CSS 变量、合成对比度与尺寸约束均纳入自动化单测守卫。

---

## 1. 美术愿景、主题基调与原创性红线

### 1.1 主题意象：东方幻想 · 夜色 · 废墟
**夜谱（Nightcodex）** 的视觉基调是一座在深沉夜幕下静默呼吸的**东方古老石庭废墟**：
- **核心材质**：月光漫反射下的深靛条石、风化残缺的回纹砖棱、层叠墨色与温润刻玉构筑的几何兽影、悬于檐廊的旧纸灯笼、青铜浑仪与星盘刻环、以及在暗色石面上晕开的微淡墨影。
- **情绪氛围**：清冷、克制、幽微而有秩序感。紧张感源于灯火与迷雾的明暗边界、前后排承伤压力与透明的结契博弈，而非喧闹刺眼的高饱和闪烁。
- **多小时护眼原则**：
  - 严禁纯黑 `#000000`（防止暗室/OLED 屏幕下的高反差文字晕光）与纯白 `#FFFFFF`（防止长时阅读眩光）。
  - **面积克制法则**：至少 **75%** 画面为低饱和深靛与墨色暗场（`bgAbyss` / `bgIndigo`）；**15%~20%** 为冷调石青面板与地砖中间层（`bgPanel` / `bgElevated`）；暖琥珀焦点、玉缘高光与矿彩语义色严格控制在 **<= 10%** 屏幕面积，仅服务于灯火、交互焦点、兽影母题与关键战报。

### 1.2 原创性红线（零容忍）
1. **完全原创**：严禁模仿或影射任何既有收集类或冒险类游戏的角色形象、剪影轮廓、收藏编号体系、界面排布、图标、术语或旋律。本文档及全项目代码、注释与数据文件统一仅使用《夜谱》原创世界观术语：**兽、兽谱、结契、族系、五行、词条、遗物**。
2. **100% 程序化视听资产**：**零外部图片、零外部字体文件、零外部音频文件**。所有场景地块、几何兽影、五行印章、UI 纹样与特效均由代码通过 Phaser 3.90 `Graphics` / Canvas 2D / 内联 SVG / CSS 绘制；全部音效与夜色氛围由 WebAudio API 程序化合成。
3. **「兽」的墨与玉层叠几何美学**：所有「兽」以**墨与玉的层叠几何（Layered Ink-and-Jade Geometry）**构形——由玄墨剪影、刻玉夹层与族系结构性母题及少量缓慢浮动符文组成，拒绝任何具象写实或卡通动物造型。
4. **「结契」的东方篆印共鸣意象**：「结契」完全原创为**东方印篆共鸣与墨锁星环**——以同心青铜琥珀符环收束、引线锁纹与篆印落章构成，绝不采用投掷容器类意象。
5. **只读表现层与隔离预览架构**（见 §6.1）：表现与 UI 严格通过 [`src/ui/viewModel.ts`](../src/ui/viewModel.ts) 消费不可变只读快照，禁止在渲染、UI 或预览适配器中渗入一行游戏逻辑。

---

## 2. 锁死调色板与 WCAG 2.1 AA 数学验证

> 本节 32 个 Token 名称与十六进制色值与 [`src/render/palette.ts`](../src/render/palette.ts) 保持 **100% 一致**，并经 Node.js 实算验证全部相对亮度与 WCAG 2.1 对比度（同时验证线性化阈值 `0.03928` 与 `0.04045` 结果差异为 `0`）。

### 2.1 配色设计理由
- **深靛暗场四阶（`bgAbyss` `#0B0F1A` → `bgIndigo` `#12192B` → `bgPanel` `#192238` → `bgElevated` `#222E4A`）**：
  以约 `220°–224°` 极低饱和度靛墨色平滑递升亮度（`L = 0.0049 → 0.0100 → 0.0164 → 0.0279`），无需厚重投影即可清晰划分“深渊/迷雾 → 地牢舞台 → 常驻 HUD 面板 → 悬浮卡片/弹层”四重空间层级，有效降低暗室眼压。
- **结构边框双轨（`borderStrong` `#657BA8` vs `borderSubtle` `#324264`）**：
  所有交互控件外框、焦点底框、进度条槽框与地牢墙体可行走边界必须使用 `borderStrong`（在全部 4 档暗底上均达到 `3.18:1 – 4.51:1`，稳定通过 WCAG 2.1 SC 1.4.11 `>= 3.0:1`）；`borderSubtle` 严格限定为卡片内部纯装饰细线，禁止单独承担控件边界识别。
- **墨与玉层叠材质阶梯（`inkDeep` `#0E1422` / `inkMid` `#1F2B44` / `inkWash` `#2B3A5C` + `jadeDark` `#234E52` / `jadeMid` `#3C7E7B` / `jadeBright` `#7AD4C8`）**：
  专用于「兽」的几何躯体与雕花石庭。低明度玄墨提供厚重剪影压舱感，中暗古玉（`jadeDark`/`jadeMid`）构筑东方器物雕琢层次，玉缘亮棱 `jadeBright` 在 `inkDeep` 上高达 `10.58:1`，即便缩至 `32×32px` 也能让层叠关系纤毫毕现。
- **古宣与月霭字阶（`textPrimary` `#EDE6D6` / `textSecondary` `#B9C4D8` / `textMuted` `#8F9EB8` / `textOnAmber` `#101522`）**：
  主文选用微暖旧宣纸色 `#EDE6D6`（全基底 `10.84:1 – 15.39:1` AAA），柔化蓝光对比眩光；次文 `textSecondary` 全基底 `7.67:1 – 10.89:1` AAA；弱化标注 `textMuted` 在最浅 `bgElevated` 上依然守住 `4.98:1` AA；实心琥珀按钮反字采用 `textOnAmber` `#101522`（`8.38:1` AAA）。
- **暖琥珀主焦与无障碍语义矿彩（`amberPrimary` `#E2A44F` / `amberBright` `#F2C57C` / `amberMuted` `#A97434` / `allyTeal` `#68C3B7` / `foeOchre` `#DF8466` / `dangerCoral` `#E68D80` / `weaknessViolet` `#B79AE8`）**：
  以纸灯笼暖琥珀作为唯一高频视觉焦点；敌我与状态避开刺眼纯红纯绿，转向冷青玉（`allyTeal`）、陶赭（`foeOchre`）、暖珊瑚（`dangerCoral`）与幽紫（`weaknessViolet`），并在亮度、外框与方位上建立多重冗余。
  - **使用护栏**：`amberMuted` (`#A97434`) 正常视力对比度为 `3.36:1 – 4.77:1`，但在最浅面板 `bgElevated` (`#222E4A`) 上红色盲实测降至 `2.93:1`（低于 `3.0:1`），故限定用于 `bgPanel` (`3.48:1` 红盲) 及更暗基底的装饰铜环、内阴影细线与次级刻度，禁止作为正文色或 `bgElevated` 上的独立交互边框；`jadeMid` (`#3C7E7B`) 仅作玉片材质面填充，须配合 `jadeBright` 描边使用。

### 2.2 全量 Token 词典与相对亮度（100% 同步 `src/render/palette.ts` & `src/ui/styles.css`）

> **命名空间纪律**：DOM 样式表 [`src/ui/styles.css`](../src/ui/styles.css) 全部使用 `--nc-*` CSS 变量与 `.nc-*` 类名前缀，彻底避免与 Phaser 画布或外部样式冲突。

| 分类 | `PALETTE` Key | CSS 变量名 (`styles.css`) | 中文意象 | Hex | 相对亮度 `L` | 核心用途与使用约束 |
|---|---|---|---|---|---:|---|
| 暗底 | `bgAbyss` | `--nc-bg-abyss` | 墨渊 | `#0B0F1A` | `0.0049` | 视口黑边、未探索迷雾、深渊槽底 |
| 暗底 | `bgIndigo` | `--nc-bg-indigo` | 深靛 | `#12192B` | `0.0100` | 地牢主画布与战斗夜庭基底 |
| 暗底 | `bgPanel` | `--nc-bg-panel` | 石青面板 | `#192238` | `0.0164` | 常驻 HUD 顶/底栏、小地图框、弹层主面 |
| 暗底 | `bgElevated` | `--nc-bg-elevated` | 抬阶青石 | `#222E4A` | `0.0279` | 悬浮卡片、技能卡/兽谱选中项、Tooltip |
| 边框 | `borderSubtle` | `--nc-border-subtle` | 细砌砖缝 | `#324264` | `0.0549` | **仅纯装饰内部分割线**（非交互界线） |
| 边框 | `borderStrong` | `--nc-border-strong` | 刻石界线 | `#657BA8` | `0.1976` | **控件外框、血条槽框、墙沿高光棱（全基底>=3:1）** |
| 墨玉 | `inkDeep` | `--nc-ink-deep` | 浓墨 | `#0E1422` | `0.0071` | 兽影主剪影暗底、进度条墨槽、深度投影 |
| 墨玉 | `inkMid` | `--nc-ink-mid` | 润墨 | `#1F2B44` | `0.0244` | 兽影中层几何切面、废墟墙体立面 |
| 墨玉 | `inkWash` | `--nc-ink-wash` | 淡墨 | `#2B3A5C` | `0.0431` | 兽影受光折面、雕花墙顶石面 |
| 墨玉 | `jadeDark` | `--nc-jade-dark` | 暗翠玉 | `#234E52` | `0.0642` | 兽影深层刻玉嵌片、残碑暗玉底 |
| 墨玉 | `jadeMid` | `--nc-jade-mid` | 古玉青 | `#3C7E7B` | `0.1731` | 兽影中层玉纹填面（须配 `jadeBright` 棱线） |
| 墨玉 | `jadeBright` | `--nc-jade-bright` | 映月玉光 | `#7AD4C8` | `0.5539` | 兽影玉缘高光棱、32px 核心识别玉线、HUD 护盾斜纹段与玉坛亮纹 |
| 文字 | `textPrimary` | `--nc-text-primary` | 古宣 | `#EDE6D6` | `0.7945` | 一级正文、标题、兽名、核心数值（全基底 AAA） |
| 文字 | `textSecondary` | `--nc-text-secondary` | 月霭 | `#B9C4D8` | `0.5475` | 二级正文、技能与遗物说明、HUD 字段（全基底 AAA） |
| 文字 | `textMuted` | `--nc-text-muted` | 碑灰 | `#8F9EB8` | `0.3375` | 快捷键提示、次要注释、未识标注（全基底 AA） |
| 文字 | `textOnAmber` | `--nc-text-on-amber` | 墨印反字 | `#101522` | `0.0076` | 实心琥珀/矿彩主按钮与实心印章内深色文字 |
| 语义 | `amberPrimary` | `--nc-amber-primary` | 暖琥珀 | `#E2A44F` | `0.4328` | 灯火核心、主行动 CTA、主战高亮框、结契主条 |
| 语义 | `amberBright` | `--nc-amber-bright` | 旧烛 | `#F2C57C` | `0.6026` | 键盘焦点环、结契主百分比、克制/暴击跳字、篆印亮纹 |
| 语义 | `amberMuted` | `--nc-amber-muted` | 沉铜 | `#A97434` | `0.2117` | 内嵌铜环与次级刻度（仅限 `bgPanel` 及更暗底 >=3:1 图形用） |
| 语义 | `allyTeal` | `--nc-ally-teal` | 己方青玉 | `#68C3B7` | `0.4539` | 己方血条、遗物正向收益、结契利好因子、安全标记 |
| 语义 | `foeOchre` | `--nc-foe-ochre` | 敌方陶赭 | `#DF8466` | `0.3315` | 敌方血条/外框/遭遇地标、敌意惩罚（见 §3.3 护栏） |
| 语义 | `dangerCoral` | `--nc-danger-coral` | 警世珊瑚 | `#E68D80` | `0.3743` | 高危告警文字、遗物负面代价文字、结契失败激怒字 |
| 语义 | `weaknessViolet` | `--nc-weakness-violet` | 虚弱幽紫 | `#B79AE8` | `0.3900` | 虚弱层数徽标、虚弱叠加跳字、状态减益标识 |
| 五行 | `elMetal` | `--nc-el-metal` | 金 · 铭银 | `#D6DCE8` | `0.7131` | 五行 `metal`（金）印章、标签与内嵌辉线 |
| 五行 | `elWood` | `--nc-el-wood` | 木 · 竹青 | `#88C999` | `0.4931` | 五行 `wood`（木）印章、标签与内嵌辉线 |
| 五行 | `elWater` | `--nc-el-water` | 水 · 沧溟 | `#6DBAE0` | `0.4375` | 五行 `water`（水）印章、地牢遗物类别纹与霜盾破碎粒子 |
| 五行 | `elFire` | `--nc-el-fire` | 火 · 烬橙 | `#EB955B` | `0.3991` | 五行 `fire`（火）印章、标签与内嵌辉线 |
| 五行 | `elEarth` | `--nc-el-earth` | 土 · 陶金 | `#CBB27A` | `0.4594` | 五行 `earth`（土）印章、标签与内嵌辉线 |
| 族系 | `clanCorrode` | `--nc-clan-corrode` | 蚀渊 · 铜绿 | `#8AC7A4` | `0.4893` | `corrode`（蚀渊族）裂缺弧辉线与侵蚀浮珠 |
| 族系 | `clanSeal` | `--nc-clan-seal` | 刻印 · 篆金 | `#E2A44F` | `0.4328` | `seal`（刻印族）方印重框与悬矩玉符点缀 |
| 族系 | `clanEcho` | `--nc-clan-echo` | 幽鸣 · 月蓝 | `#8CB4EC` | `0.4427` | `echo`（幽鸣族）双弦月环与共鸣音片 |
| 族系 | `clanEmber` | `--nc-clan-ember` | 残薪 · 残烬 | `#E68C67` | `0.3656` | `ember`（残薪族）三棱残炬裂隙与升腾火星 |

### 2.3 WCAG 2.1 对比度实测矩阵（Node.js 实算）

#### A. 全部前景与边框 Token × 四档暗底
| Token | Hex | vs `bgAbyss` (`#0B0F1A`) | vs `bgIndigo` (`#12192B`) | vs `bgPanel` (`#192238`) | vs `bgElevated` (`#222E4A`) | 判定与适用域 |
|---|---|---:|---:|---:|---:|---|
| `textPrimary` | `#EDE6D6` | **15.39:1** (AAA) | **14.08:1** (AAA) | **12.73:1** (AAA) | **10.84:1** (AAA) | 全基底 AAA 主正文 |
| `textSecondary` | `#B9C4D8` | **10.89:1** (AAA) | **9.96:1** (AAA) | **9.00:1** (AAA) | **7.67:1** (AAA) | 全基底 AAA 次正文 |
| `textMuted` | `#8F9EB8` | **7.06:1** (AAA) | **6.46:1** (AA) | **5.84:1** (AA) | **4.98:1** (AA) | 全基底 AA 辅助字 |
| `borderStrong` | `#657BA8` | **4.51:1** (AA) | **4.13:1** (UI) | **3.73:1** (UI) | **3.18:1** (UI) | 全基底 >=3.0:1 结构边框 |
| `borderSubtle` | `#324264` | 1.91:1 (装饰) | 1.75:1 (装饰) | 1.58:1 (装饰) | 1.35:1 (装饰) | **仅内部纯装饰细线** |
| `amberPrimary` | `#E2A44F` | **8.80:1** (AAA) | **8.05:1** (AAA) | **7.28:1** (AAA) | **6.20:1** (AA) | 全基底 AA+ 焦点字/图标 |
| `amberBright` | `#F2C57C` | **11.89:1** (AAA) | **10.88:1** (AAA) | **9.83:1** (AAA) | **8.38:1** (AAA) | 全基底 AAA 焦点环/大数 |
| `amberMuted` | `#A97434` | **4.77:1** (AA) | **4.36:1** (UI) | **3.94:1** (UI) | **3.36:1** (UI) | 仅 `bgPanel` 及更暗底图形/铜环（`bgElevated` 红盲 `2.93:1`） |
| `allyTeal` | `#68C3B7` | **9.18:1** (AAA) | **8.40:1** (AAA) | **7.59:1** (AAA) | **6.47:1** (AA) | 全基底 AA+ 己方/利好 |
| `foeOchre` | `#DF8466` | **6.95:1** (AA) | **6.36:1** (AA) | **5.75:1** (AA) | **4.90:1** (AA) | 全基底 AA（浅底红盲见 §3.3） |
| `dangerCoral` | `#E68D80` | **7.73:1** (AAA) | **7.07:1** (AAA) | **6.39:1** (AA) | **5.45:1** (AA) | 全基底 AA+（全色盲 AA） |
| `weaknessViolet` | `#B79AE8` | **8.02:1** (AAA) | **7.34:1** (AAA) | **6.63:1** (AA) | **5.65:1** (AA) | 全基底 AA+（全色盲 AA） |
| `jadeBright` | `#7AD4C8` | **11.01:1** (AAA) | **10.07:1** (AAA) | **9.10:1** (AAA) | **7.75:1** (AAA) | 全基底 AAA 玉缘/亮纹 |
| `jadeMid` | `#3C7E7B` | **4.07:1** (UI) | **3.72:1** (UI) | **3.36:1** (UI) | 2.86:1 (材质) | 仅作层叠玉片材质面 |
| `elMetal` | `#D6DCE8` | **13.91:1** (AAA) | **12.72:1** (AAA) | **11.50:1** (AAA) | **9.80:1** (AAA) | 全基底 AAA 金属性 |
| `elWood` | `#88C999` | **9.90:1** (AAA) | **9.05:1** (AAA) | **8.18:1** (AAA) | **6.97:1** (AA) | 全基底 AA+ 木属性 |
| `elWater` | `#6DBAE0` | **8.88:1** (AAA) | **8.13:1** (AAA) | **7.35:1** (AAA) | **6.26:1** (AA) | 全基底 AA+ 水属性/护盾 |
| `elFire` | `#EB955B` | **8.18:1** (AAA) | **7.49:1** (AAA) | **6.77:1** (AA) | **5.77:1** (AA) | 全基底 AA+ 火属性 |
| `elEarth` | `#CBB27A` | **9.28:1** (AAA) | **8.49:1** (AAA) | **7.68:1** (AAA) | **6.54:1** (AA) | 全基底 AA+ 土属性 |
| `clanCorrode` | `#8AC7A4` | **9.83:1** (AAA) | **8.99:1** (AAA) | **8.13:1** (AAA) | **6.92:1** (AA) | 全基底 AA+ 蚀渊族 |
| `clanSeal` | `#E2A44F` | **8.80:1** (AAA) | **8.05:1** (AAA) | **7.28:1** (AAA) | **6.20:1** (AA) | 全基底 AA+ 刻印族 |
| `clanEcho` | `#8CB4EC` | **8.98:1** (AAA) | **8.21:1** (AAA) | **7.42:1** (AAA) | **6.33:1** (AA) | 全基底 AA+ 幽鸣族 |
| `clanEmber` | `#E68C67` | **7.57:1** (AAA) | **6.93:1** (AA) | **6.26:1** (AA) | **5.34:1** (AA) | 全基底 AA+ 残薪族 |

#### B. 实心强调按钮 / 印章反字（`textOnAmber` `#101522`）
| 实心底色 Token | `textOnAmber` (`#101522`) 对比度 | 合规等级 | 适用组件 |
|---|---:|---|---|
| `amberPrimary` (`#E2A44F`) | **8.38:1** | AAA | 主 CTA（「入夜下潜」「执行结契」「主战」实心印） |
| `amberBright` (`#F2C57C`) | **11.33:1** | AAA | 稀有结契条件已达成徽章、激活态焦点按钮 |
| `allyTeal` (`#68C3B7`) | **8.75:1** | AAA | 正向确认印、完成度满格徽章 |
| `foeOchre` (`#DF8466`) | **6.62:1** | AA+ | 敌方实心阵营角标 |
| `dangerCoral` (`#E68D80`) | **7.36:1** | AAA | 首领高危/激怒实心告警印 |
| `weaknessViolet` (`#B79AE8`) | **7.64:1** | AAA | 虚弱层数实心徽标 |
| `jadeBright` (`#7AD4C8`) | **10.48:1** | AAA | 遗物/圣坛激活徽章 |
| `elMetal` (`#D6DCE8`) | **13.24:1** | AAA | 金属性实心标签 |

#### C. 墨玉层叠兽体、进度条与图形元件对比度（WCAG 1.4.11 >= 3.0:1）
| 图形对比组合 | 精确对比度 | 作用与结论 |
|---|---:|---|
| 玉缘亮线 `jadeBright` vs 浓墨 `inkDeep` / 润墨 `inkMid` / 暗玉 `jadeDark` | **10.58:1** / **8.12:1** / **5.29:1** | 墨玉层叠边缘在 32px 下依然锋利可读 |
| 四族系母题 `clanCorrode/Seal/Echo/Ember` vs `inkDeep` | **9.45 / 8.46 / 8.63 / 7.28:1** | 兽影本体上的族系结构纹与浮符极高清晰度 |
| 四族系母题 `clanCorrode/Seal/Echo/Ember` vs `inkMid` | **7.25 / 6.49 / 6.63 / 5.59:1** | 叠在中层润墨面上仍全面超过 AA |
| 结构边 `borderStrong` vs `inkDeep` / `inkMid` | **4.34:1** / **3.33:1** | 血条槽框、地牢墙棱与卡片外缘清晰分离 |
| 血条/状态条 `allyTeal` / `foeOchre` / `dangerCoral` / `weaknessViolet` / `jadeBright` vs `inkDeep` | **8.83 / 6.68 / 7.43 / 7.71 / 10.58:1** | 所有战斗条与护盾斜纹段在深墨槽底上瞬时可读 |
| 受击暖闪 `textPrimary` (`#EDE6D6`) / `amberBright` (`#F2C57C`) vs `inkDeep` | **14.79:1** / **11.43:1** | 2 帧暖光受击反馈干脆且零纯白眩光 |

#### D. `src/ui/styles.css` 半透明徽章叠加态实测对比度（Alpha 合成后）
| 组件选择器 | 前景色 | 叠加底色（合成后等效 Hex） | 精确对比度 | 判定 |
|---|---|---|---:|---|
| `.nc-preview-badge` | `amberBright` (`#F2C57C`) | `amberPrimary@14%` 叠 `bgIndigo` (`#2F2C30`) | **8.57:1** | AAA |
| `.nc-condition-pill--met` | `jadeBright` (`#7AD4C8`) | `allyTeal@16%` 叠 `bgIndigo` (`#203441`) | **7.42:1** | AAA |
| `.nc-condition-pill--unmet` | `dangerCoral` (`#E68D80`) | `dangerCoral@14%` 叠 `bgIndigo` / `bgPanel` (`#302937` / `#363142`) | **5.66:1** / **5.07:1** | AA |
| `.nc-bond-hint-box` | `textPrimary` (`#EDE6D6`) | `amberPrimary@12%` 叠 `bgPanel` (`#31323B`) | **10.24:1** | AAA |
| `.nc-btn--amber:hover` | `amberBright` (`#F2C57C`) | `amberPrimary@16%` 叠最浅基底 `bgElevated`（保守下界 `#41414B`，顶栏 `bgIndigo` 实测 `8.2:1`） | **6.27:1** | AA+ |

#### E. R7 Canvas2D 合成态对比度与 Machado (2009) P/D/T 色觉障碍实测矩阵（`tests/art-r7-composited-contrast.test.ts`）
> 以下数据基于真实 Canvas2D 绘制指令采集 + sRGB Alpha-Over 合成 + Machado et al. (2009) 严重度 `1.0` 红/绿/蓝色盲线性 RGB 矩阵实算验证：

| 渲染组件（源码） | 前景 / 叠加层规范 | 基底与最差工况 | 修复前（Normal / P / D / T） | R7 修复后（Normal / P / D / T） | 判定与守卫 |
|---|---|---|---|---|---|
| **首领血条阈值胶囊**（`bossStage.ts` `THRESHOLD_PILL_BG = inkDeep@0.88`） | `amberBright` 绘于预烘焙 `inkDeep@0.88` 胶囊上（`pillX = lx - 2`, `pillW = pctW + 4`, `pillY = barY + 1`, `pillH = max(8, barH - 2)`，严守 `[barX+2, barX+barW-4]` 零越界与防相撞） | P1/P2 `foeOchre` 血条底 | `1.71 / 1.85 / 1.63 / 1.68:1` | **`9.72 / 9.10 / 10.10 / 9.49:1`** | **AAA（全视力 >= 7.0:1）** |
| **首领血条阈值胶囊**（同上） | 同上 | P3 终阶 `dangerCoral` 血条底 | `1.54 / 1.64 / 1.48 / 1.51:1` | **`9.58 / 8.96 / 9.96 / 9.34:1`** | **AAA（全视力 >= 7.0:1）** |
| **首领血条阈值胶囊**（同上） | 同上 | 护盾覆盖 `jadeBright` 段 / 空槽 `inkDeep` | `1.08 / 1.06 / 1.18 / 1.06:1` | **`9.03 / 8.23 / 9.55 / 8.80:1`**（空槽 `11.43:1`） | **AAA（零 `withAlpha` 抖动）** |
| **低血危机底座断环**（`statusAura.ts` `drawLowHpCrisisUnderlay`） | `breathAlpha >= 0.86`，`CRISIS_INK_BACKING_STYLE = inkDeep@0.78`，`CRISIS_RING_CORAL_DENSE_STYLE = dangerCoral@0.80`（严守 `calmDense <= 0.80`） | 动画最差波谷 `sin = -1` × `dense = true` 叠 `bgIndigo` 舞台底 | `3.02 / 2.74 / 3.21 / 3.01:1` | **`3.93 / 3.50 / 4.21 / 3.90:1`**（对墨底 `4.06 / 3.63`） | **全 CVD >= 3.5:1** |
| **低血危机底座断环**（同上） | 同上 | 同上，叠 `bgPanel` 底座台面 | `2.80 / 2.53 / 2.99 / 2.78:1` | **`3.59 / 3.18 / 3.87 / 3.56:1`**（对墨底 `4.00 / 3.57`） | **全 CVD >= 3.18:1** |
| **低血危机肩部折角**（`statusAura.ts` `drawLowHpCrisisOverlay`） | `breathAlpha >= 0.86`（`inkDeep@0.88` + `dangerCoral@0.92`；`calmDense` 锁定 `0.76 / 0.78 <= 0.80`，对 `bgElevated` 全视力 `>= 3.19:1`） | 动画最差波谷 `sin = -1` / `calmDense` 叠 `bgPanel` / `bgElevated` | `3.18 / 2.79 / 3.44 / 3.14:1`（`bgElevated`） | **`3.76 / 3.26 / 4.10 / 3.72:1`**（`calmDense` `3.68 / 3.19 / 4.01 / 3.64:1`） | **全 CVD >= 3.19:1** |
| **护盾结界外六角框**（`statusAura.ts` `drawShieldBarrierUnderlay`） | `calmDense` 外框 `elWater` Alpha 提至 `0.68 + strength * 0.12`（`∈ [0.704, 0.800]`，保 `<= 0.80` 上限且恒低于单状态冷静态） | `strength = 0.2`（`0.704`）叠 `bgElevated` 及自身半透填充 `elWater@0.116` | `2.82 / 2.91 / 2.76 / 2.82:1`（对内填） | **`3.31 / 3.42 / 3.23 / 3.31:1`**（对基底 `3.90 / 4.08 / 3.78 / 3.91`） | **全 CVD >= 3.23:1** |
| **探索悬停路径步点与语义角框**（`ExploreScene.ts` Pass A1.5b） | 预烘焙 `inkDeep@0.92`（冷静 `0.90/0.88`）衬底 + `safe` `amberPrimary@0.94/0.86`、`interact` `amberBright@0.96/0.88`、`hazard` `dangerCoral@0.98/0.94`；`dotR = 0.058/0.052× tileSize`、`inkR = 0.082/0.076× tileSize`，角框 `3.6/3.2px` 墨底 + `1.8/1.55px` 前景 | `1F–5F` 暗探索格（`expFloor`）与最亮灯照格（`floorWash + amberPrimary@0.209`）× `safe/interact/hazard` × 全动/冷静 | 全动对墨底 `1.99–4.87:1`（冷静 `1.69–3.48:1`；对亮砖最低 `1.22:1`） | **全动对墨底暗探索 `7.02–10.42:1` AAA / 亮灯 `6.82–10.10:1`（P/D/T `>= 5.92:1`）；冷静对墨底 `6.22–9.03:1`（P/D/T `>= 5.53:1`）；即使忽略墨底直对最亮灯照砖全量 `>= 3.06:1`** | **全量 >= 4.5:1（零 `withAlpha` 抖动）** |
| **11 类地牢房间地标基线锁**（`emblems.ts` + `tiles.ts`） | 全部 11 枚有效 `RoomMarker`（见 §5.3），地面圆槽 `abyssBg@0.34` / 墙顶暗槽 `abyssBg@0.56` / 探索态 `globalAlpha = 0.78` | `1F–5F` × 可见/探索 × 地面/墙体及无暗槽原始石面 | 只读基线锁定（零改动） | **全局最保守下界 `3.39:1`**（无暗槽 `1F rawWallCap` 上 `encounter`/`elite` 红盲；有槽全量 `>= 4.5:1`） | **全量 >= 3.0:1 锁定** |

---

## 3. 色盲友好与四通道冗余视觉编码

### 3.1 硬性准则
**严禁仅靠红/绿颜色差异区分任何游戏语义**（敌我、增益/减益、五行克制/被克、结契成败、遗物收益/代价、安全/危险）。所有关键状态必须同时启用以下 **4 个独立视觉通道**：
1. **通道 1 · 亮度与冷暖分离**：暖琥珀/古宣高明度 vs 冷青玉/水蓝 vs 陶赭/珊瑚 vs 幽紫。
2. **通道 2 · 几何外框与形态**：己方圆润微倒角双线印框 vs 敌方尖锐切角菱棱框；实心印 vs 空心锁框。
3. **通道 3 · 空间方位与朝向**：己方恒居左面右、站位安定；敌方恒居右面左、锋棱前倾；遗物卡固定「上收益 / 下代价」。
4. **通道 4 · 图案纹理与文字符号**：实心填充 vs 45° 斜线纹、向上/向下三角箭头（`▲` / `▼`）、1-bit 独立几何印及单字汉字标（`克` / `阻` / `盾` / `弱` / `怒`）。

### 3.2 语义四通道冗余编码对照表

| 语义对比 | 通道 1（色相/亮度） | 通道 2（几何形态） | 通道 3（方位/朝向） | 通道 4（纹理/符号/字标） |
|---|---|---|---|---|
| **己方 vs 敌方** | `allyTeal` / `amberPrimary` vs `foeOchre` | 己方微倒角双线方框；敌方尖角切边菱框 | 己方位于左侧面朝右；敌方位于右侧面朝左 | 己方血条实心纯填充；敌方血条带右斜暗纹 + 敌意值数字标 |
| **护盾 vs 血量** | HUD 队伍槽 `jadeBright` (`#7AD4C8`)、舞台破盾冰晶 `elWater` (`#6DBAE0`) vs 血条 `allyTeal` / `foeOchre` | 护盾段左侧加 `1px inkDeep` 清晰分界线，战斗舞台外沿叠加 `1.5px` 冰玉亮框 | 护盾段紧接血条右端续接（见 `.nc-bar-shield`）并配护盾徽记 `+N` 读数 | **强制 `135°` 暗墨斜纹（`repeating-linear-gradient`）** + 六角盾徽记与等宽 `+N`（因色盲与常态下青玉/水蓝极近，斜纹为首要区分通道） |
| **虚弱层数** | `weaknessViolet` (`#B79AE8`) | 裂口空心环 + 向下裂纹折角徽标（`emblems.ts` `weakness`） | 紧贴血条下方状态栏首位（0 层时不渲染降噪） | 强制文字 `虚弱 N`（并同步显示在结契三因子中） |
| **增益/利好 vs 减益/代价** | `allyTeal` / `amberPrimary` vs `dangerCoral` / `foeOchre` | 利好为上指尖角印；代价为下指锯齿/倒梯形印 | 遗物卡恒定上区增益、下区代价；结契面板正项在左、敌意负项在右 | 强制前缀 `▲ +` vs `▼ -`；配清晰中文短句 |
| **五行克制 (`1.35x`) vs 被克 (`0.75x`)** | `amberBright` 高亮 vs `textMuted` 暗灰 | 实心双菱星辉 vs 空心单线斜杠盾 | 克制跳字 `24px` 高扬；被克 `16px` 低沉 | 1-bit 五行独立几何印 + `克 ▲` vs `阻 ▼` |
| **结契成功 vs 失败激怒** | `amberBright` 暖金 vs `dangerCoral` / `foeOchre` | 闭合双环方印向内落章 vs 符环三处骤裂外崩 | 成功流金片飞入兽谱；失败残弧向外炸散 | 明确浮字「结契成功 · 入谱」vs「结契失败 · 激怒（攻防↑）」 |
| **稀有结契条件：达成 vs 未达成** | `jadeBright` (`allyTeal@16%`) 实线框 vs `dangerCoral` 虚线框 | 实线解锁徽章 vs 虚线未满徽章 | 位于结契面板底行右侧（与三因子并列） | 对称前缀 `✓ 条件达成：{条件}` vs `✕ 未满足：{条件}` |

### 3.3 色觉障碍（Protanopia / Deuteranopia / Tritanopia）定量验证矩阵
基于 Machado et al. (2009) 严重度 `1.0` 线性 RGB 模拟矩阵实测：

#### A. 全量前景与结构 Token 在 `bgElevated` (`#222E4A`) 与 `bgPanel` (`#192238`) 下的三类色盲对比度
| Token | `bgElevated` 正常 | `bgElevated` 红色盲 | `bgElevated` 绿色盲 | `bgElevated` 蓝色盲 | `bgPanel` 红色盲 | 工程使用规则 |
|---|---:|---:|---:|---:|---:|---|
| `textPrimary` | `10.84:1` | `10.40:1` | `11.12:1` | `10.72:1` | `12.34:1` | 全类型 AAA |
| `textSecondary` | `7.67:1` | `7.58:1` | `7.73:1` | `7.63:1` | `8.98:1` | 全类型 AAA |
| `textMuted` | `4.98:1` | `4.96:1` | `4.98:1` | `4.96:1` | `5.88:1` | 全类型 AA |
| `borderStrong` | `3.18:1` | `3.24:1` | `3.14:1` | `3.19:1` | `3.84:1` | 全类型 >=3.0:1 结构边框 |
| `amberPrimary` / `clanSeal` | `6.20:1` | `5.42:1` | `6.71:1` | `6.07:1` | `6.43:1` | 全类型 AA |
| `amberBright` | `8.38:1` | `7.59:1` | `8.89:1` | `8.12:1` | `8.99:1` | 全类型 AAA |
| `amberMuted` | `3.36:1` | **`2.93:1`** | `3.64:1` | `3.29:1` | **`3.48:1`** | **护栏**：`bgElevated` 红色盲 `<3.0:1`；独立铜环/图形限定用于 `bgPanel` (`3.48:1`)、`bgIndigo` (`3.87:1`)、`bgAbyss` (`4.27:1`) 或 `inkDeep` |
| `allyTeal` | `6.47:1` | `6.75:1` | `6.26:1` | `6.40:1` | `8.00:1` | 全类型 AA |
| `jadeBright` | `7.75:1` | `8.06:1` | `7.52:1` | `7.67:1` | `9.56:1` | 全类型 AAA |
| `dangerCoral` | `5.45:1` | **`4.62:1`** | `6.01:1` | `5.38:1` | `5.48:1` | **全类型 AA（`bgElevated` 上小号告警字首选）** |
| `weaknessViolet` | `5.65:1` | `5.48:1` | `5.78:1` | `5.70:1` | `6.50:1` | 全类型 AA |
| `elMetal` | `9.80:1` | `9.59:1` | `9.92:1` | `9.73:1` | `11.37:1` | 全类型 AAA |
| `elWood` | `6.97:1` | `7.08:1` | `6.87:1` | `6.86:1` | `8.39:1` | 全类型 AA+ |
| `elWater` | `6.26:1` | `6.59:1` | `6.03:1` | `6.26:1` | `7.81:1` | 全类型 AA |
| `elFire` | `5.77:1` | **`4.87:1`** | `6.37:1` | `5.66:1` | `5.77:1` | 全类型 AA |
| `elEarth` | `6.54:1` | `6.06:1` | `6.85:1` | `6.42:1` | `7.19:1` | 全类型 AA |
| `clanCorrode` | `6.92:1` | `7.03:1` | `6.83:1` | `6.82:1` | `8.33:1` | 全类型 AA+ |
| `clanEcho` | `6.33:1` | `6.52:1` | `6.20:1` | `6.36:1` | `7.74:1` | 全类型 AA |
| `foeOchre` | `4.90:1` | **`4.09:1`** | `5.44:1` | `4.82:1` | **`4.85:1`** | **护栏**：`bgPanel` 及更暗底可作正文；在最浅 `bgElevated` 上仅作 >=3:1 图标/边框/血条，小号告警文字改用 `dangerCoral` (`4.62:1`) 或 `textPrimary` |
| `clanEmber` | `5.34:1` | **`4.48:1`** | `5.91:1` | `5.25:1` | **`5.31:1`** | **护栏**：在 `inkDeep`/`bgPanel` 及更暗底全色盲 AA；在 `bgElevated` 卡片中文字标签配 `textPrimary` + `clanEmber` 徽标 |

> **实心按钮反字 `textOnAmber` (`#101522`) 全色盲复验**：在全部 8 组实心强调底上（`amberPrimary` / `amberBright` / `allyTeal` / `foeOchre` / `dangerCoral` / `weaknessViolet` / `jadeBright` / `elMetal`），三类色盲最低对比度为 `textOnAmber / foeOchre` 红色盲 **`5.65:1`**（其余 `6.38:1 – 13.25:1`），全量稳过 AA+ / AAA。

#### B. 仿真低色差收敛对（全量扫描 CIE76 `ΔE < 20` 风险对）与强制非色彩补偿
| 色对（业务含义） | 正常 ΔE | 红色盲 ΔE | 绿色盲 ΔE | 蓝色盲 ΔE | 强制非色彩判别手段 |
|---|---:|---:|---:|---:|---|
| `allyTeal` vs `jadeBright`（HUD 血量 vs 护盾） | **`6.1`** | **`6.1`** | **`6.1`** | **`6.1`** | **全视力强制依赖 `135°` 暗墨斜纹 + `1px inkDeep` 分界线 + `盾 N` 文字** |
| `allyTeal` vs `elWater`（舞台血量 vs 破盾冰晶） | `29.2` | `25.2` | `23.9` | **`5.1`** | **蓝色盲极度收敛：强制依赖斜纹护盾段、六角盾徽与 `盾 N` 文字** |
| `clanCorrode` vs `clanEcho`（蚀渊族 vs 幽鸣族） | `51.6` | `46.0` | `43.4` | **`9.4`** | **全族系最低蓝色盲色差：强制依赖 32px 剪影（单侧缺口双弧+浮珠 vs 贯通中空双弦月环）+ 简称 `蚀`/`鸣`** |
| `elFire` vs `elEarth`（火 vs 土） | `28.6` | **`10.4`** | **`13.9`** | `32.9` | **强制依赖 1-bit 双舌镂焰印 vs 三阶重坛印 + 单字 `火`/`土`** |
| `elWood` vs `elEarth`（**木克土**直接克制对） | `34.9` | **`11.4`** | **`17.1`** | `43.0` | **红绿色盲收敛于直接克制对：强制依赖 1-bit 一干双叶印 vs 三阶重坛印 + `木`/`土` + `克 ▲`/`阻 ▼`** |
| `clanSeal` vs `clanEmber`（刻印族 vs 残薪族） | `24.5` | `23.4` | **`16.1`** | **`13.3`** | **强制依赖 32px 结构剪影（倒角方碑+双悬符 vs 悬浮三棱冠+平炉）+ 简称 `印`/`烬`** |
| `amberPrimary` vs `foeOchre`（结契主色 vs 敌方） | `28.2` | `27.5` | **`19.6`** | **`14.8`** | 结契成功改用 `amberBright`（与 `dangerCoral` 蓝色盲 ΔE=`25.5`）并配合闭合落印 vs 符环崩裂形态 |
| `elWater` vs `elWood`（水 vs 木） | `47.3` | `45.3` | `44.6` | **`15.9`** | **强制依赖 1-bit 悬滴叠波印 vs 一干双叶印 + 单字 `水`/`木`** |
| `allyTeal` vs `dangerCoral`（遗物/词条 收益 vs 代价） | `67.1` | **`18.0`** | `30.0` | `87.0` | **红盲偏近：强制固定「上收益 `▲ +` / 下代价 `▼ -`」分栏 + 实线/虚线极性徽章** |
| `clanCorrode` vs `clanEmber`（蚀渊族 vs 残薪族） | `62.5` | **`19.9`** | `28.4` | `76.5` | **强制依赖 32px 结构剪影（开口裂缺双弧 vs 尖锋三棱残炬）+ 简称 `蚀`/`烬`** |
| `allyTeal` vs `foeOchre`（己方 vs 敌方基准对） | `71.2` | `28.3` | `39.8` | `90.5` | 全类型色差 >28；仍叠加左右站位 + 圆/尖框 + 实心/斜纹 |
| `amberPrimary` vs `weaknessViolet`（焦点 vs 虚弱） | `88.3` | `89.4` | `87.8` | `38.8` | 全类型极高分离度 |

---

## 4. 字体排版、字号理由与标准坐标栅格

### 4.1 原生系统字体栈（零外部字体文件，同步 `src/ui/styles.css`）
- **标题/印篆衬线栈 (`--nc-font-serif`)**：`"Noto Serif SC", "Source Han Serif SC", "Songti SC", "Microsoft YaHei", serif`（场景主标、层数徽章、兽名、小地图与遗物栏标题、首领名牌、结算印文）
- **界面无衬线栈 (`--nc-font-sans`)**：`"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif`（全部 HUD 控件、兽谱正文、技能与遗物说明）
- **等宽数值栈 (`--nc-font-mono`)**：`"JetBrains Mono", "Cascadia Mono", "Consolas", ui-monospace, monospace` + 强制 `.nc-num { font-variant-numeric: tabular-nums; }`（全部 HP、护盾、伤害、充能、结契百分比、回合与层数）

### 4.2 字号阶梯与设计理由（硬性下限：`12px`）
> **硬性红线**（同步 `VIEWPORT.minFontPx = 12` 与 `styles.css` `--nc-fs-xs: 12px`）：任何 DOM、SVG、Canvas 文本（含小地图图例、词条徽章、状态角标、快捷键提示）渲染字号**严禁小于 `12px`**。

| 层级 | CSS Token / 渲染域 | 字号 | 行高 | 字重 | 典型用途 | 设计与可读性理由 |
|---|---|---:|---:|---:|---|---|
| `caption` | `--nc-fs-xs` | **12px** | `1.35–1.4` | 500–600 | 词条芯片、快捷键 `[C]`/`[M]`、状态层数、小地图图例、站位微标、充能角标 | 常见复杂中文笔画（蚀、印、弱、契、盾）在 1x DPI 屏幕上低于 12px 必然并笔发糊，12px 是可辨识的物理下限 |
| `compact` | `--nc-fs-sm` | **13px** | `1.25–1.45` | 500–600 | 紧凑工具按钮（`.nc-btn`）、遗物/小地图小标题、紧凑说明行 | 在 12px 徽标与 14px 正文间提供微幅呼吸阶差，确保常驻紧凑控件不显局促也不溢出 |
| `body` | `--nc-fs-base` | **14px** | `1.45–1.55` | 400–700 | 常驻 HUD 字段、队伍槽兽名、技能效果、遗物正负说明、兽谱志异正文 | 1280×720 与 1024×640 视口下兼顾战术信息密度与多小时阅读舒适度的最优平衡点 |
| `label` | `--nc-fs-md` | **16px** | `1.4` | 600–700 | 层名标题、结契目标兽名、技能名、遗物弹卡标题、主行动按钮 | 与 14px 正文形成 1.14× 字号与字重双层级，扫视瞬间锚定核心决策项 |
| `heading` | `--nc-fs-lg` | **20px** | `1.3` | 600–700 | 兽谱弹层主标题、详情兽名、结契主百分比（DOM 紧凑态）、普通战斗跳字 | 无需重底色条即可在暗靛面上确立结构分区；作为标准跳字清晰不挡兽影 |
| `display` | `--nc-fs-xl` / Canvas | **26px–28px** | `1.2` | 700 | DOM 结算大标（`26px`）、Canvas 结契核心大数与克制/暴击跳字（`24–28px`） | 关键概率与高光反馈的绝对视觉重心，等宽/衬线字形在深靛底上呈现碑刻感 |
| `seal` | Canvas / 舞台印章 | **36px** | `1.15` | 700 | 5 层战役第 3 层（双阶守坛首领）与第 5 层（终夜三阶首领）登场印章名牌、标题主标「夜谱」 | 克制出现频率，通过大幅尺度反差营造东方仪式感 |

### 4.3 间距规则与标准坐标系统（同步 `src/render/coords.ts` & `src/ui/styles.css`）
- **画布坐标系**：左上角原点 `(0, 0)`，`+X` 向右，`+Y` 向下；基准分辨率 `VIEWPORT = 1280×720`（16:9），外围安全边距 `safePadding = 16px`（`--nc-safe-pad`）。
- **间距阶梯**：4px 基数（`4 / 8 / 12 / 16 / 24px`）；卡片采用 `3px` 微倒角（`--nc-radius: 3px`）或切角石碑轮廓；常规点击热区最小 `34×34px`（遗物槽 `44–46px`；兽谱顶部横向筛选芯片允许紧凑态 `min-height: 28px` 以防双行挤压），主行动按钮高 `>= 40px`；键盘聚焦环统一 `2px solid --nc-amber-bright` (`#F2C57C`) + `2px` 偏移。
- **锁定逻辑基准（`HUD_BANDS` in `coords.ts`）与 DOM 容器规格（`styles.css`）对照**：
  - 顶栏高度：`topBarHeight = 48px`（`--nc-topbar-h: 48px`，紧凑断点 `44px`）
  - 底部常驻停靠栏：`bottomDockHeight = 112px`（含底部 `12px` 留白与主战槽上浮空间；DOM 面板高 `~104px`）
  - 常驻小地图：固定画布容器 `164×126px`（紧凑断点 `152×112px`），格网按纵横比等比居中自适应缩放；含标头与 3×2（6 项）12px 图例外框宽 `188px`（紧凑 `172px`）
  - 3 格常驻队伍槽：`coords.ts` 最小可渲染下限 `168×92px`；DOM 默认展开 `212×104px`（`1024×640` 紧凑断点 `186×94px`）
  - 常驻遗物槽：基准 `relicSlotSize = 44px`（DOM 含 `1px` 边框实占 `46×46px`，停靠于底部右栏 `.nc-relic-panel`，向上展开 `288px` 详情弹卡，列表限高可滚动防溢出）
  - **无遮挡中央舞台矩形**：`stageRect = { x: 16, y: 60, width: 1248, height: 536 }`
- **多分辨率适配（`1024×640` ~ `1920×1080`）**：
  - Phaser 画布 `Scale.FIT` 居中渲染，溢余边填 `bgAbyss` `#0B0F1A`；纹理烘焙按 `Math.min(devicePixelRatio || 1, 2)` 采样以保证高分屏锐利。
  - `1024×640` 紧凑断点（`@media (max-width: 1120px), (max-height: 680px)`）：顶栏 `44px`、安全边 `12px`、队伍槽 `186×94px`、小地图外框 `172px`（画布 `152×112px`）、兽谱详情栏缩至 `320px`，**全站字号仍严格 >= 12px**，并由无头 Chrome 双视口实拍验算零重叠。

---

## 5. 程序化图形语言

### 5.1 墨与玉的层叠几何兽影与 32×32px 辨识铁律 (`src/render/creatures.ts`)

所有「兽」采用**墨与玉的层叠几何（Layered Ink-and-Jade Geometry）**程序化绘制，严格遵循 [`src/render/coords.ts`](../src/render/coords.ts) 的局部归一化坐标系：
- **三档标准烘焙尺寸（`SPRITE_SIZES`）**：`icon = 32px`（常驻队伍栏/小图/遭遇预览）、`card = 64px`（兽谱网格/遭遇卡）、`portrait = 128px`（战斗主舞台/兽谱详情；首领在同画布内按 `bodyScale = 0.70`（`<= 40px`）/`0.74`（`> 40px`）收束主体并外挂青铜双拱光环与顶冠篆印，或于舞台上分配 `160px` 画布）。
- **归一化局部空间（`SPRITE_NORMALIZED`）**：画布中心为 `(0, 0)`，单位框 `[-1, +1]` 按 `radius = size * 0.44` 缩放。以最严苛的 `32×32px` 档位为例：中心 `(16, 16)`、`radius = 14.08px`（四周预留安全边，实测 5,392 次多尺寸多时刻渲染 `0` 裁切）、接地阴影基线 `groundY = +0.84`（`<= 40px` 自动省略阴影防糊底）、躯体视觉中心 `bodyCenterY = +0.04`、外围浮动符文轨道上限 `runeOrbitRadius = 0.86`。

#### 四层墨玉叠加画法
1. **层 1 · 接地墨影（`y = +0.84`，`size > 40`）**：扁椭圆半透 `bgAbyss` 影线锚定地面（`echo` 幽鸣族阴影收窄更淡，凸显悬空漂浮）。
2. **层 2 · 玄墨主剪影（`inkDeep` → `inkMid` → `inkWash`）**：由外向内层叠几何多边形或弧片，配高对比玉缘/族系描边确保在深靛暗底永不隐没。
3. **层 3 · 刻玉夹层（`jadeDark` → `jadeMid` + `jadeBright` 玉缘棱线）**：嵌入核心与折角处的玉石切片，以高对比 `jadeBright`（对 `inkDeep` 达 `10.58:1`）勾勒受光玉棱，并复用 `drawElementEmblem` 呈现五行矿彩内嵌徽记。
4. **层 4 · 族系结构性母题与缓慢浮动符文（`clanCorrode / clanSeal / clanEcho / clanEmber`）**：绑定四族机制语言的核心结构形态与缓慢浮动的几何符文点缀（符文正弦轻浮，绝不干扰 32px 轮廓识别）。

#### 四族系结构性母题与 32×32px 硬性验收指标（对齐 `src/render/creatures.ts`）
> **硬性验收指标**：在 **`32×32px`** 最小头像尺寸下，剥离名称与文字标签后，玩家必须能够**一眼（<= 0.5 秒）分辨出该「兽」属于哪一个族系**。四族 32×32 1-bit 剪影两两 IoU 实测均 `<= 0.52`。

| 族系 `ClanId` | 中文名（简称）与机制 | 锁定结构性母题 (`CLAN_LABELS.motif`) | 32×32px 必保结构识别特征（硬性验收规则） | 64px / 128px 展开层与待机微动 |
|---|---|---|---|---|
| `corrode` | **蚀渊族**（`蚀` · `*蚀兽` · 腐蚀） | **裂缺双弧与侵蚀浮珠** | **外拓扑 = 裂缺开口 C 形月弧**：非对称残缺墨玉月弧，右侧留出宽阔负空间豁口（严禁闭合），豁口外侧固定浮动 **2 枚清晰脱离的 `clanCorrode` 侵蚀浮珠/菱粒** | 64/128px 展开刻玉内肋、物种专属颚齿/背棘变体与内嵌五行纹；浮珠错相沉浮 |
| `seal` | **刻印族**（`印` · `*印兽` · 叠印） | **方印重框与悬矩玉符** | **外拓扑 = 倒角方碑 + 左右双悬符**：八角微倒角墨玉方印主体，内嵌亮边方孔，**左右对称**悬停 2 枚竖向矩形 `clanSeal` 玉符（中间留 `2–3px` 纯透明气道） | 64/128px 展开回字暗框、冠座变体（高碑/重檐/双角）与青铜铆点；端庄微浮 |
| `echo` | **幽鸣族**（`鸣` · `*鸣兽` · 回声） | **双弦月环与共鸣音片** | **外拓扑 = 同心双月环 + 中轴菱梭**：底部开口的玄墨外环套同心青玉内环，正中悬垂竖向菱形音梭，外侧辅以弧形音纹（环间保留纯透明隔离沟） | 64/128px 展开外围浮动音片、侧弦弧变体与轻盈呼吸漂浮 |
| `ember` | **残薪族**（`烬` · `*烬兽` · 薪火） | **三棱残炬与升腾火星** | **外拓扑 = 悬浮三棱尖冠 + 独立平炉底座**：锐利三尖向上残炬冠悬停于平底雕花墨玉炉座上方（中间留 `2–3px` 悬浮气隙），顶峰上方升腾 `amberBright` 菱形火星 | 64/128px 展开玉金菱形炉心、炉足/双角变体与循环缓升的角形火星 |

#### 三档 LOD 细粒度裁切与物种确定性派生
- **`32px` 图标档（`size <= 40`）**：线宽强化、省略接地阴影与细碎纹理，确保四族拓扑气道（`2–3px` 纯净负空间）与核心浮符绝对锐利。
- **`64px` 卡片档 & `128px` 立绘档**：完整展开刻玉折面、物种专属构型变体、五行矿彩徽记（直接复用 `emblems.ts` `drawElementEmblem`）与外缘最多 `2` 枚词条微点（`size >= 64`）。
- **未遇见剪影（`undiscovered: true`）**：严格保留同族同种轮廓，填充 `inkDeep` 并描 `borderStrong` 边线与弱内轮廓（零亮玉/亮琥珀填充）。
- **受击暖闪（`hitFlash: 0..1`）**：优先经复用离屏画布 `source-atop` 在兽影轮廓内叠加暖古宣/旧烛柔光（绝不污染背景与阴影），无 DOM 环境自动退化为按层序绘制的矢量暖闪。
- **确定性纯表现派生**：通过 `hashVisualSeed(speciesId)` + `createVisualRng` 派生连续长宽比扰动与离散冠饰/侧翼/核心/子构型组合，保证跨物种差异明显且完全独立于模拟 RNG。
- **R4/R6 `OffscreenCanvas` 兽影 LRU 位图缓存（对齐 `src/render/creatures.ts`）**：
  - 缓存预算严格受限于 `MAX_CREATURE_CACHE_ENTRIES = 192` 与 `MAX_CREATURE_CACHE_BYTES = Math.floor(3.8 * 1024 * 1024)`（**`< 3.8 MB`** RGBA 显存上限），逻辑盒 `<= 128px`、物理像素盒 `<= 384px`；
  - 静态离屏缓存上限 `MAX_CREATURE_CACHE_SIZE = 84`（覆盖 32px 队伍槽 / 64px 兽谱网格 / 缩略图），量化微动离屏缓存上限 `MAX_CREATURE_ANIM_CACHE_SIZE = 48`；
  - 按 `lodTier` 量化键分层（`size <= 40 → 0`、`40 < size < 64 → 1`、`size >= 64 → 2`）以防不同 LOD 误复用，并提供连续失败熔断 `MAX_CONSECUTIVE_OFFSCREEN_FAILURES = 5`（按 `OffscreenCanvas` 构造器 `WeakMap` 隔离，异常自动降级矢量直绘）与 `disposeCreatureCaches()` 场景卸载释缓。

### 5.2 五行 (`ElementId`: `metal | wood | water | fire | earth`) 1-Bit 单色印章（对齐 `src/render/emblems.ts`）
> **1-Bit 单色验收标准**：剥离色彩仅以单色轮廓绘于 `16px / 24px / 32px` 框内，5 枚印章必须 100% 一眼可辨；`src/render/creatures.ts` 统一复用 `drawElementEmblem`，全仓仅维护一套五行几何真值。

| `ElementId` | 中文 | 矿彩 Token | 1-Bit 独立几何构图 (`emblems.ts`) | 形态识别核心 |
|---|---|---|---|---|
| `metal` | 金 | `elMetal` `#D6DCE8` | 竖向修长菱刃外框 + 下段水平剑格横线 | **竖菱剑格 · 刚锐斩锋** |
| `wood` | 木 | `elWood` `#88C999` | 中轴竖干 + 上下两对对称斜上叶折角（`V` 形生发） | **一干双叶 · 向上舒展** |
| `water` | 水 | `elWater` `#6DBAE0` | 上方实心水滴核 + 下方波浪折弧（`<=18px` 精简为单道粗波防挤底，`>18px` 为双层波浪） | **悬滴叠波 · 柔流汇水** |
| `fire` | 火 | `elFire` `#EB955B` | 圆底双舌灯焰外廓 + `evenodd` 真透明镂空焰心 | **双舌镂焰 · 暖灯明火** |
| `earth` | 土 | `elEarth` `#CBB27A` | 三阶梯形古祭坛（宽底座 + 中石块 + 顶盖石） | **三阶重坛 · 沉稳厚土** |

- **五行克制微图**：`金 → 木 → 土 → 水 → 火 → 金`（克制 `1.35x` / `13500 bp` 标 `克 ▲`；被克 `0.75x` / `7500 bp` 标 `阻 ▼`）。
- **R4/R6 `OffscreenCanvas` 印章 LRU 位图缓存（对齐 `src/render/emblems.ts`）**：
  - 覆盖全部 5 类程序化印章（`clan` / `elem` / `room` / `status` / `relic`），硬预算锁定 `MAX_EMBLEM_CACHE_ENTRIES = 160` 与 `MAX_EMBLEM_CACHE_BYTES = Math.floor(1.2 * 1024 * 1024)`（**`< 1.2 MB`** RGBA 显存上限），单印章上限 `256px` 逻辑盒 / `512px` 物理像素；
  - 键名显式量化四档 `lodTier`（`size < 8 → 0`、`size < 12 → 1`、`size * 0.42 < 7.8 → 2`、其余 `3`）、线宽桶、颜色模式与缩放倍数；同样配备 `MAX_CONSECUTIVE_OFFSCREEN_FAILURES = 5` 熔断器、`bypassCache: true` 矢量直绘开关与 `disposeEmblemCaches()` 显式清理。

### 5.3 地牢废墟地块、5 层视觉主题、R2 纵深照明与悬停路径（对齐 `src/render/tiles.ts`、`floorThemes.ts`、`emblems.ts` & `ExploreScene.ts`）
所有参数对齐 `TILE_METRICS`（默认单瓦片 `48px`，墙面高、石缝与提灯半径见 `coords.ts`）：
1. **5 层地牢递进视觉主题（对齐 `src/render/floorThemes.ts` `FLOOR_THEMES`）**：
   - `1F` `courtyard`（**残灯外庭** · `flagstone`）：100% 锁死 `PALETTE` 基准深靛青石（`bgIndigo`/`bgPanel`/`inkWash`）与暗玉苔斑；
   - `2F` `cloister`（**残碑回廊** · `stele_slab`）：冷灰碑石基调（`#111112` / `#1B1D20` / `#393B3F`）+ 雕碑角槽与铜绿苔纹（`#587A6D` / `#8CB5A4`）；
   - `3F` `seal_court`（**镇碑古庭** · `seal_grid` · **3F 双阶首领层**）：暗赭古陶与青铜符格（`#180F08` / `#251911` / `#48372A`）+ `amberPrimary` 封印金线；
   - `4F` `aqueduct`（**蚀渊暗渠** · `aqueduct_grate`）：幽碧石渠栅格（`#041413` / `#0F2220` / `#21403C`）+ `clanCorrode` 蚀潮水位三态（`calm` / `warning` / `surge`）；
   - `5F` `bell_gallery`（**幽鸣钟廊** · `bell_arc` · **5F 终夜三阶首领层**）：深紫古铜弧阶（`#130D1F` / `#20172D` / `#433358`）+ `clanEcho` 钟声弦纹；
   - 全部 2F–5F 色板与小地图调色在模块初始化时调用 `registerAlphaTableHexes()` 预注册入 Tier-1 `PALETTE_ALPHA_TABLES`，消除 `withAlpha()` Tier-2 LRU 抖动。
2. **青石地砖与 2.5D 雕花石墙（R2 纵深与定向投影，`src/render/tiles.ts`）**：
   - **地砖（`walkable = true`）**：由零分配 `hashGridSeed` 确定性派生 3 档低饱和石板明暗、风化裂纹、残苔与各层专属几何母题；
   - **墙体（`walkable = false`）**：顶部 `68%` 高度雕石盖面（`wallCap`）+ 暴露南侧 `32%` 立面（`y >= 0.68 * tileSize` 立体砖面暗洗与墙脚落影）+ 月光高光棱边；北墙向南投射 `0.28× tileSize` 四段梯度影（`northShadow`）、西侧投射 `0.10× tileSize` 三段柔影（`westShadow`）、东侧零阴影保持统一月光方位。
3. **北墙壁灯溢光、提灯行者与 Pass-3 防反色（R2，`src/render/tiles.ts`）**：
   - 北墙灯盏在可行走剪裁通道内将暖光池向下投射 `+0.24 * tileSize` 铺洒至走廊石面，同时保留 `0.34x` 墙面擦光锚点；提灯行者光晕放宽至 `1.04x`；
   - 全 5 层强制满足 Pass-3 防反色铁律 `L(litWallCap) > L(litFloorWash)`（峰值 `alpha = 0.209`），且 Pass-3 采用横向连续区间批处理（减少 `>= 65%` `ctx.rect()` 调用），线性梯度缓存硬上限 `256` 零驱逐。
4. **三段战争迷雾与 R2 两级雾边柔化（对齐 `FogState`: `'hidden' | 'explored' | 'visible'`）**：
   - `'hidden'`：填充当层 `abyssBg` 浓墨虚空，四邻可见/已探索格边界先绘 `0.34× tileSize` 外层深渊半影（`abyss`）再绘 `0.14× tileSize` 内层轻岚（`mist`），严格先于 Pass 2a 墙面暗室裂缝绘制；
   - `'explored'`：墙体覆 `EXPLORED_WALL_FOG_ALPHA = 0.30`、地面覆 `EXPLORED_FLOOR_FOG_ALPHA = 0.50`（确保已探索墙/地明度差 `>= 1.34:1`），`visible -> explored` 视界边界叠加 `0.28× tileSize` 微光羽化（`twilight`）；门坎阈值以 `0.62` 透显，已探索地标以 `globalAlpha = 0.78` 绘于迷雾罩之上；
   - `'visible'`：完整照明、动态灯火与悬停路径反馈。
5. **探索悬停路径预览（R73 / Stage 5 R7 高对比升级，`src/scenes/ExploreScene.ts` Pass A1.5b & `classifyExploreHoverTileKind`）**：
   - 仅返回 `'none' | 'safe' | 'interact' | 'hazard'` 四态，严格执行**视野诚实原则**（未见游荡遭遇、未显暗室墙与隐藏机关绝不泄露或绕行）；
   - 沿最短可达路径绘制预烘焙 Tier-1 高对比步点与语义目标角框（零运行时 `withAlpha` 分配）：`inkDeep` 衬底（全动 `0.92` / 冷静步点 `0.90`、角框 `0.88`）+ 语义前景（`safe` `amberPrimary@0.94/0.86`、`interact` `amberBright@0.96/0.88`、`hazard` `dangerCoral@0.98/0.94`；全动附 `0.24` 步点晕环与 `0.12–0.14` 角框内洗，冷静模式严格省略）；步点半径 `haloR = 0.115× tileSize`、`inkR = 0.082/0.076× tileSize`、`dotR = 0.058/0.052× tileSize`，角框线宽 `3.6/3.2px` 墨底 + `1.8/1.55px` 前景（全 5 层暗探索格 `>= 7.0:1` AAA、最亮灯照格对墨底 `>= 6.82:1` 且全 CVD `>= 5.53:1`，直对最亮灯照地砖全量 `>= 3.06:1`）；同格移动缓存命中（零冗余 `stageDirty` 重绘，静止零空闲重绘），自动寻路启动、键盘操作、开弹窗或切战时立即清除。
6. **全量 11 类房间/地块地标符号表（对齐 `RoomMarker` in `src/render/coords.ts` 与 `src/render/emblems.ts`，大地图与小地图 1:1 形状同步，R7 全 5 层 Normal + P/D/T >= 3.0:1 基线锁定）**：

| `RoomMarker` | 配色 Token | 独立几何形状（1-bit 单色可辨） |
|---|---|---|
| 玩家（提灯行者） | `amberPrimary` / `amberBright` | 视口为戴兜帽棱形提灯人 + 方位光环；小地图为暖琥珀棱钻 |
| `'entrance'`（入口） | `textPrimary` | 平顶双柱方梁石门（`Π` 形双梁门，12px 下与出口弧门清晰区分） |
| `'encounter'`（遭遇） | `foeOchre` | 向下尖锐折角外框 + 上方双交错斜刃 |
| `'relic'`（遗物坛） | `jadeBright` | 空心旋转方菱框 + 中心发光实心圆核 |
| `'sanctuary'`（憩息灯台） | `allyTeal` | 完整细圆环内嵌四角星灯印 |
| `'exit'`（下潜石阶） | `amberBright` | 拱形门框内嵌三阶递降阶梯（可见态附脉动琥珀光晕） |
| `'boss'`（首领封印） | `dangerCoral` + `amberPrimary` 核 | 双角六边形祭坛印 + 中心暖琥珀菱核（可见态附四段外冠与脉动光晕） |
| `'vault'`（秘匣库） | `amberBright` | 双室秘匣方框 + 水平盖扣梁 + 居中倒梯形实心锁芯 |
| `'trap'`（机关阵） | `dangerCoral` | 左右对称内指三角夹颚 + 底部水平踏板基线 |
| `'altar'`（古祭坛） | `weaknessViolet` | 梯形石座 + 仰月祭杯弧 + 居中悬浮菱形供珠 |
| `'elite'`（试炼精英） | `foeOchre` + `amberBright` 冠心 | 顶部三锋试炼冠徽 + 下方交叉双戟杆与外展戟耳 |
| `'secret'`（秘室暗墙） | `jadeBright` | 三段显式断口拱门框（零 `setLineDash` 依赖）+ 门心菱形星火；墙体态叠加放射暗裂隙与玉光折棱 |

---

## 6. 常驻紧凑 HUD、只读适配层架构与各场景蓝图

### 6.1 架构铁律：只读 ViewModel 适配层与隔离预览开关 (`src/ui/viewModel.ts`, `liveAdapter.ts`, `previewAdapter.ts`)
1. **单向只读边界（[`src/ui/viewModel.ts`](../src/ui/viewModel.ts)）**：
   - 严格仅从 [`src/sim/index.ts`](../src/sim/index.ts) 导入类型契约（严禁深导入 `src/sim/*` 内部文件）；
   - 一切 HUD、场景表现层与弹层组件**只消费不可变快照 `UiViewModel`**，用户操作仅经由 `UiActionHandlers` 向上传递意图；
   - 表现与 UI 层**严禁出现任何战斗公式、概率重算**：结契概率直接将 `RunState.battle.pactFactors.chanceBp`（整数基点 `10000 = 100%`）按展示精度格式化显示。
2. **严格隔离的预览开关（[`src/ui/previewAdapter.ts`](../src/ui/previewAdapter.ts)）**：
   - `'live'` 模式：由 `src/ui/liveAdapter.ts` 只读投影 `RunState`（配合可选 `ContentPack` 解析文案）；对 `sim` 尚未暴露的展示字段（如 `maxCharge`）绝不在渲染层推算，显式回退空态并在 `SYNC.md` 提报核心组。
   - `'preview'` 模式：彻底隔离在实现 `UiViewModelSource` 的 `createPreviewViewModelSource(scenario)` 之后，仅返回 `deepFreeze` 冻结的静态展示快照，**零模拟公式、零 RNG、零游戏逻辑**；URL 开关识别 `?preview=ui | dungeon | battle | settlement`；处于预览模式时，顶栏**右侧**显示 `12px` 虚线琥珀徽标 `.nc-preview-badge`（「预览态」）。

### 6.2 常驻紧凑 HUD 布局（已拍板：随时可知“身在何处、还剩什么”，同步 `src/ui/styles.css` & `src/ui/hud.ts`）
无论处于地牢探索还是战斗切换中，**队伍栏（3 格）、地牢小地图、遗物条**三大核心信息模块**常驻屏幕、永不藏进二级菜单**；**兽谱（Codex）与深度详情检查一律做成居中模态弹层（Modal Overlay）**（暗幕 `rgba(11, 15, 26, 0.90)` + `backdrop-filter: blur(4px)`，支持 `ESC` 或点击遮罩速关，内建 `Tab` 焦点陷阱）：

- **顶栏（`.nc-topbar`, 高 `48px` / 紧凑 `44px`）**：左侧固定层数篆印（`amberPrimary` 双框）+ 层名（`16px` 衬线）+ 回合数与低权重种子标签；右侧固定预览态徽标（仅 preview 显示）、`兽谱 (bound/total) XX% [C]` 与 `音效/静音 [M]` 按钮。
- **常驻 3 格队伍栏（底部左侧 `.nc-party-strip`，CSS 默认 `212×104px` / 紧凑 `186×94px`）**：
  - 当前主战（`isActive = true`）槽配 `amberPrimary` 亮框与顶部 `textOnAmber` 实心「主战」小印；
  - 每槽恒定展示：**`32×32px` 墨玉几何兽影** + 兽名(`14px`) + **前/后排角标**(`前排`/`后排`) + 16px 五行 1-bit 印 + 族系简称(`蚀/印/鸣/烬`) + **双段生命/护盾条**（`allyTeal` 实心血条 + `jadeBright` `135°` 暗墨斜纹护盾段 + 等宽数值与盾徽记 `+N`）+ 虚弱标（`weakness > 0` 时展示 `虚弱 N`，`0` 时降噪隐藏）与充能标。
- **常驻地牢小地图（右上 `.nc-minimap-panel`，宽 `188px` / 紧凑 `172px`）**：
  - 画布默认 `164×126px`、紧凑断点缩小为 `152×112px`，格网自动等比居中缩放以容纳大尺寸地图零裁切；底部排布 3×2 共 6 项 `12px` 图例（`我方 / 遭遇 / 遗物 / 憩息 / 出口 / 首领`）。
- **常驻遗物条（底部右侧 `.nc-relic-panel`，单槽 `46×46px`）**：
  - 顶边 `3px` 类别色条（`combat` 战斗 `amberPrimary` / `dungeon` 地牢 `elWater` / `pact` 结契 `weaknessViolet`）+ 内嵌程序化类别几何印（`drawRelicCategoryEmblem`）；非激活/耗尽态保留类别顶色，余三边改虚线 `borderStrong`（`>= 3:1`），`0` 充能角标改用 `textSecondary` 暗底清晰区分；列表限高滚动，向上展开 `288px` 遗物详情弹卡（强制「上区 `▲` 增益 / 下区 `▼` 代价」）。

### 6.3 战斗舞台、双后排站位、R3 三层舞台与首领/状态光环系统
- **舞台站位坐标（严格对齐 `BATTLE_STAGE_SLOTS` in `src/render/coords.ts`）**：
  - 己方前排 `(430, 312)`；己方双后排独立错落站位 `allyBackSlots = [(196, 222), (256, 318)]`（彻底杜绝 3 兽小队后排 2 兽堆叠）；
  - 敌方前排 `(780, 312)`；敌方双后排独立横向站位 `foeBackSlots = [(966, 334), (1156, 334)]`（严格避开右上小地图与敌前排铭牌区，零碰撞）。
  - **色盲冗余底座与状态牌**：己方石台为八角倒角青玉双环（`drawOctagonalPlinth`），敌方石台为尖角切边陶赭菱框（`drawDiamondPlinth`，首领外挂琥珀金环，阵亡态切换暗靛裂印底座）；前排实线重座、后排虚线护弧；敌方单位带精简状态牌（兽名 / 血条 / 135° 斜纹护盾 / 虚弱 / 敌意 / 回合意图预告）。
- **R3 三层战斗舞台分层架构（对齐 `src/scenes/ExploreScene.ts`）**：
  1. **层 1 · 夜墟景深背景与三层聚光暗幕**：`bakeBattleBackdropCanvas` 以冻结 `{ skipPlayerToken: true }` 烘焙当前楼层废墟背景（彻底移除探索态提灯人残影），叠以 `ensureBattleSpotlightCanvas` 三段暗渊渐变幕（顶 `0.88` → 视平线 `0.76` → 底 `0.85`）与椭圆暗角（`0.22–0.68`），压暗周边噪点聚焦中央战场；
  2. **层 2 · 对弈石庭与仪式底座**：绘制双环石庭盘面（`BATTLE_COURT_TRAY_*` / `BATTLE_DAIS_*`）、己方青玉/敌方陶赭微光沿、首领二阶与蓄力地坛外纹，以及各槽位八角/菱形石台；
  3. **层 3 · 角色与双层状态光环**：按「阵营微背光（`FACTION_RIM_*`）→ `statusAura` `underlay`（底座光环 + 护盾六角结晶底）→ 墨玉几何兽影 → `statusAura` `overlay`（躯体前层状态徽纹）→ `vfx` / `bossStage` 舞台特效与 HUD」顺序严格分层，保障角色核心 `0.75 * r` 面部区永不被状态覆盖。
- **首领专属舞台 HUD 与仪式系统（对齐 `src/render/bossStage.ts`）**：
  - 覆盖 5 层战役全部 5 名首领目录（3F 双阶 `[5000]`：`f3_abyss` 渊蚀守坛、`f3_kiln` 古窑残主、`f3_fume` 赤瘴荆坛；5F 终夜三阶：`f5_warden_brazier` 镇渊古炉 `[6500, 3000]`、`f5_abyss_fume` 双瘴渊主 `[7000, 4500]`）；
  - 顶中首领血条（`resolveBossHudLayout`：`1280×720` `x=240, y=102, w=700, barH=54`；`1024×640` `x=220, y=102, w=600`）内置阶段篆印（`Ⅰ/Ⅱ`～`Ⅲ/Ⅲ`）、相克提示徽标、状态芯片、护盾斜纹段与 **R7 暗墨阈值胶囊**（`THRESHOLD_PILL_BG = inkDeep@0.88` + `amberBright`，全阶段与护盾段均达 `9.03–11.43:1` AAA），下方 `y=158` 接 `28px` 高蓄力打断警告条（零运行时 `withAlpha` 分配，多路径打断自动紧凑防溢出）；
  - `BossStageDirector` 统筹 6 类首领阶段仪式（转阶破势横幅、五行转相、唤援落阵、蓄力打断反噬、绝技倾泻、伏诛/终夜破晓落印），全线兼容 `reducedMotion` 与 `reducedStimulus`。
- **角色在身状态光环系统（对齐 `src/render/statusAura.ts`）**：
  - 全 8 类战斗状态 + 低血危机（`LOW_HP_CRISIS_THRESHOLD = 0.30`）均采用独立空间锚区与色盲安全几何形态：底座层承载残薪暖光、蚀渊断弧、刻印减速锁环、低血双断弧（R7 提至 `breathAlpha >= 0.86`、`inkDeep@0.78`、`dangerCoral@0.80`）与护盾六角冰玉底（R7 `calmDense` 提至 `0.68 + strength * 0.12 ∈ [0.704, 0.800]`）；前景层承载护盾 135° 刻纹、幽鸣侧翼声波弧、蚀渊滴液、残薪火舌、刻印方符、封能十字锁、易伤破甲锯齿、虚弱裂冠与低血肩部警示折角，确保多状态叠加（`dense >= 3`）时清晰降噪且全 CVD `>= 3.0:1`。
- **战斗四项固定锚位铁律（对齐 `BATTLE_FIXED_ANCHORS` in `src/render/coords.ts`，每场战斗永不漂移）**：
  1. **出手顺序轨（`turnOrderRail: { x: 640, y: 68 }`）**：永久固定于顶栏下方居中偏上，横向排布当前与后续行动者（我方青碧方框、敌方赤赭菱框、内嵌 22px 兽影；当前行动者统一加琥珀金框并下探 `3px`）。
  2. **血条铭牌位（`foePrimaryPlate: { cx: 780, y: 104, w: 268, h: 90 }`）**：我方主战与后备血条/护盾永久锚定于左下常驻 3 槽队伍栏（绝不在舞台重复画两套我方血条）；敌方主战铭牌与回合意图预告永久锚定于敌前排正上方固定矩形内（底部 `y=194`，距敌兽头顶保留充裕跳字空域，零碰撞），敌后排随从若有则紧贴其脚下紧凑微型条。
  3. **伤害数字锚点（`calloutOffsetY: -52`）**：所有伤害、回复、破盾、虚弱、结契成败飘字统一自受击底座正上方浮起并做确定性防重叠错层，普通模式 0ms 即全对比度弹出。
  4. **换人反馈路径（`swapLanding: { x: 430, y: 312 }`）**：离场兽 150ms 抛物线缩退至后排，入场兽 190ms 落位固定 `allyFront (430, 312)` 底座并同步激发琥珀落印波纹、`换阵` 舞台浮字、`unit-swap` 音效与队伍栏 `[1]/[2]/[3]` 琥珀金激活印切换。
- **结契决策面板（M0/M1 已落地左对齐 `.nc-binding-bar`，Round 2 规划扩展左技能卡 + 右结契双栏指令带）**：
  - 顶行展示目标名、回合标签与等宽显式 `结契成功率 XX%` 暖琥珀主徽章 + 进度条；
  - 底行展示三因子透明拆解芯片（`▲ 虚弱 +X%` / `▲ 同族×N +Y%` / `▼ 敌意 -Z%` 虚线框）与对称双态稀有条件徽章（`✓ 条件达成：{条件}` vs `✕ 未满足：{条件}`）；
  - *(Round 2 规划)*：在战斗行动卡落地时，补齐 `执行结契` 行动按钮、失败激怒规则提示行及技能触发/代价徽章（对齐 `src/sim/index.ts` 已锁定的 `SkillTrigger` 与 `SkillCost` 枚举）。

### 6.4 兽谱模态弹层、地面据点与结算界面
- **兽谱（Codex）模态弹层（对齐 `src/ui/codexModal.ts`）**：
  - 顶栏筛选项：四族系（`全部 / 蚀渊 / 刻印 / 幽鸣 / 残薪`）、五行（`全部 / 金 / 木 / 水 / 火 / 土`）、收录态（`全部 / 已结契 / 未结契`）；右侧实时展示完成度进度条与 `globalBonusSummary`；
  - 左侧网格（`64×64px` 实时 Canvas 兽影卡）：未发现显示 `undiscovered: true` 暗墨剪影 + `未知之兽`；已发现显示完整墨玉兽影 + 族系/五行 16px 印 + 右上角 `契×N`（已结契）或 `未契` 徽标 + `稀有` / `首领` 印记；
  - 右侧详情栏：`128×128px` 实时 Canvas 兽影、族系母题说明、夜谱志异短文、特征词条（`positive` 增益 / `tradeoff` 权衡 / `cursed` 代价）与稀有结契条件档案（`bondHint`）。*(post-M1 规划：待 `CodexEntry` 暴露已收录个体列表后扩展个体词条切换。)*
- **地面据点（`base_camp`）、遭遇分叉与单局结算（`settlement`）**：
  - 地面据点提供 3 兽编队、兽谱入口与「入夜下潜」主按钮；单局结算区分「破晓归亭」（通关）与「夜沉返庭」（战败），高亮本局新入谱兽种与完成度增量，强化“死了回地面，兽谱留下”的核心循环。

---

## 7. 战斗反馈（Juice）时序与动效预算 (`src/render/vfx.ts`)

### 7.1 手感与光敏安全原则
- 单次常规攻击完整节奏严格控制在 `380–450ms`，干脆有重量而不拖慢回合操作；长演出（结契/首领入场）支持点击加速或跳过。
- 严禁全屏高亮度闪烁或 `> 3Hz` 频闪；提供全局「减弱动效」开关（开启后震屏幅度降低 70%，跳字改为原地缓显）。

### 7.2 精确毫秒时序预算表（对应 `BattleEventKind`）

| 反馈阶段 / 事件 | 时长预算 | 视觉与运动参数 |
|---|---:|---|
| **起手预警 (Telegraph)** | `60–90ms` | 攻击者后撤蓄力 `8px` + 族系母题与浮符瞬亮 + 地面闪过细指向引线 |
| **突进撞击 (Lunge)** | `70–110ms` | 急加速（`cubic-bezier(0.22, 1, 0.36, 1)`）前冲 `32–44px`；幽鸣族改为 `95ms` 双弦弧波弹道 |
| **受击闪亮 (Hit-Flash)** | **33ms（严格 2 帧 @60fps）** | 仅覆盖受击者兽影轮廓，使用暖古宣 `textPrimary` `#EDE6D6` / `amberBright` `#F2C57C`（**绝不使用 `#FFFFFF`、绝不闪屏**） |
| **顿帧 (Hitstop)** | `hit`: `45ms` / `crit` 或五行克制: `75ms` / `shield_break` 或致命: `95ms` | 冻结攻防双方实体动画与爆发粒子；HUD 与输入缓存保持响应 |
| **击退与阻尼微震 (Recoil & Shake)** | 击退 `160ms`；震屏 普 `110ms` / 暴·克 `160ms` / 破盾·首领 `220ms` | 受击后移 `10–18px` 阻尼回位；相机指数衰减微震：普 `±2px`、暴/克 `±4px`、破盾/首领 `±6px` |
| **浮动数值跳字 (Callouts)** | `720ms` | `0–120ms` 缩放 `0.8→1.12→1.0` 抛物线上弹（`Y: -36px`, `X: ±12px` 防重叠），`120–520ms` 缓悬，`520–720ms` 淡出。编码：普伤 `20px textPrimary`、克制/暴击 `24px amberBright` + 1-bit 五行印 + `克▲`、被克 `16px textMuted` + `阻▼`、护盾 `18px elWater` + `盾`、虚弱 `16px weaknessViolet` + `弱+N`、回复 `18px allyTeal` + `+N`、闪避 `16px textMuted` + `闪避` |
| **闪避 (`miss`)** | `140ms` | 受击目标向侧后轻避 `14px` 并留下一道 `30%` 透明 `inkWash` 残影，原位弹出 `16px textMuted` `闪避` 跳字（无震屏、无顿帧） |
| **虚弱叠加 (`weakness_add`)** | `220ms` | 一枚倒置裂棱 `weaknessViolet` 菱印自目标上方 `24px` 压落嵌入状态栏，迸散 `6` 枚细碎幽紫微菱，同步跳字 `弱+N` |
| **回复 (`heal`)** | `360ms` | 目标脚底泛起一圈柔和 `allyTeal` 涟漪，升起 `8–10` 枚竖向飘散的 `jadeBright` 玉光微粒，同步跳字 `18px allyTeal` `+N` |
| **换阵 (`swap`)** | `340ms` | 离场主战 `150ms` 沿弧线退回后排并渐缩至 `78%`；接替者 `190ms` 切入前排石台并触发一圈 `amberPrimary` 落位刻纹，弹出 `16px textSecondary` `换阵` 提示 |
| **几何粒子池 (Particles)** | `280–460ms` | 预分配对象池，纯几何菱片/墨滴/六棱碎玉：普攻 `6–8` 粒(`280ms`)、暴/克 `12–16` 粒(`380ms`)、破盾 `18–22` 粒 `elWater` 冰水六棱(`460ms`)；**全屏活跃粒子硬上限 `80` 粒** |

### 7.3 「结契」三阶段仪式编排（`bind_attempt` → `bind_success` / `bind_fail_rage`，总计 `~1150ms`）
1. **阶段一 · 篆环聚拢 (`0–420ms`)**：舞台中轴浮现双层同心青铜琥珀符环（外环 `amberMuted` 八方位刻度、内环 `amberPrimary` 反向旋转收缩至敌兽周围），4 道墨锁引线自四角收束，三因子光点汇入内环。
2. **阶段二 · 共鸣锁停 (`420–720ms`)**：符环紧锁停顿 `300ms`，目标兽影伴随 `±1.5px` 低频共鸣震颤，内环判定弧顺时针蓄满至对应概率节点。
3. **阶段三 A · 结契成功 (`bind_success`, `720–1150ms`)**：中心绽开 `amberBright` 实心篆印纹（`16` 枚暖金碎菱柔和散开），目标墨玉剪影凝为 `12` 枚流金菱片飞向顶栏「兽谱」按钮，触发兽谱按钮 `260ms` 暖琥珀双环涟漪，弹出「结契成功 · 入谱」。
4. **阶段三 B · 结契失败激怒 (`bind_fail_rage`, `720–1120ms`)**：青铜符环在 3 处骤裂为 `dangerCoral` / `foeOchre` 尖锐残弧向外崩飞（附 `±4px / 140ms` 短震），敌兽周身升起向上尖棱怒气角标并弹出「结契失败 · 激怒（攻防↑）」。

### 7.4 遇敌入场与首领登场序列（对齐 `src/render/battleEntrance.ts` & `src/render/bossStage.ts`，第 3 层 / 第 5 层首领触发）
- **三段式入场导演（`battleEntrance.ts` `BATTLE_ENTRANCE_MS`）**：`normalTotal = 1020ms`（常规遭遇）、`bossTotal = 1560ms`（3F/5F 首领）、`reducedTotal = 840ms`（减弱动效）；按 `alert`（遭遇叹号篆菱 + 探索镜头微推）→ `wipe`（7 带水墨残烬拉幕，于 `wipeProgress = 0.5` 无缝切场）→ `arrive`（己/敌错峰滑入 + 顶部状态牌落位 + 「第 1 回合」/「镇守遭遇 · 第 1 回合」墨印名牌）顺滑衔接。
- **3F / 5F 首领仪式演出（`bossStage.ts`）**：
  1. **夜幕压暗与预警横幅**：边缘暗角收束，入场后于安全视域展示首领机制预警条（3F 双阶：`f3_abyss` / `f3_kiln` / `f3_fume`；5F 终夜三阶：`f5_warden_brazier` / `f5_abyss_fume`），严格避让顶栏 `drawBossHudBar` 与底部结契条；
  2. **阶段转换与蓄力打断**：突破血量阈值（3F `50%`；5F `65%/30%` 或 `70%/45%`）触发转阶印章横幅与护卫唤援落阵；成功打断首领蓄力触发 `打断成功 · 反噬 -N · 易伤 +1` 碎印反馈；
  3. **伏诛落章**：击破或结契首领触发「镇守伏诛 · 古庭解封」（3F）或「终夜伏诛 · 破晓归亭」（5F）结算仪式，支持点击加速或跳过。

### 7.5 Stage 3 R5 五行元素色觉安全特效与升级仪式（对齐 `src/render/vfxElements.ts` & `src/render/vfx.ts`）
1. **五行克制突破 vs 被克阻滞的独立几何通道（`vfxElements.ts`）**：
   - **克制突破（`isAdvantageStrike`）**：在元素受击主形上叠加纯描边前向穿刺折角（`>`，`drawAdvantageBreakthroughAccent`）+ 非对称双出射裂隙射线（`dirAngle ± 0.38 rad`），并在 Phase 4 残余阶段附加双前穿切口（`drawAdvantageResidueNotches`），高对比 `amberBright` 强化穿透感；
   - **被克阻滞（`isResistedStrike`）**：衰减元素填充与描边强度（`RESISTED_FILL_FACTOR = 0.68`、`RESISTED_STROKE_FACTOR = 0.74`），并在来袭侧绘制钝形折返挡条与双弹开碎裂短刺（`drawResistedFractureAccent`，与独立 `resisted_deflect` 阶段特效严格互斥防叠画），即便全色盲也能凭几何方向瞬间区分「穿破」与「受阻」。
2. **全元素 `PALETTE.inkDeep` 暗墨衬底描边**：
   - 施法阵（`drawCastSigil`）、弹道（`drawElementProjectile`）、群体扫击（`drawAoeSweepEffect`）、受击与残余（`drawElementResidue`）全部先绘加宽 `PALETTE.inkDeep` 衬底描边再绘五行矿彩色线，确保在复杂舞台与粒子叠层上边缘锐利。
3. **`reducedMotion` / `reducedStimulus` 静态化护栏**：
   - `reducedMotion` 下零时变旋转、零暖象牙闪光（`WARM_IVORY_GLOW = '#FFF6DF'` Alpha 归 `0`，填充上限 `<= 0.25`），`drawElementResidue` 呈现 5 枚两两形状互异、带 `inkDeep` 衬底的静态五行印章；
   - `reducedStimulus` 冻结几何相位并将暖象牙高光压缩至 `REDUCED_STIMULUS_IVORY_FACTOR = 0.35`，维持舒适视觉刺激度且零 `WITH_ALPHA_CACHE` 抖动。
4. **兽影升级仪式（`vfx.ts` `level_up`, `durationMs = 1150ms`）**：
   - 战斗升级触发 `amberBright` + `jadeBright` 双色升阶光环与上升玉金微粒，弹出 `Lv.N` 专属防遮挡浮字（自动规避顶栏、敌方铭牌与底栏遗物槽，并与全屏闪光光敏冷却阀联动节流）。

---

## 8. 程序化 WebAudio 听觉美学与合成配方 (`src/audio/`)

### 8.1 声景方向与东方五声音阶
- **听觉基调**：清冷、克制、有空间留白的古庭夜色——以青石、竹木、古铜磬、古琴散音与低沉微风构建，绝不使用未经重滤的刺耳高频方/锯齿电音或高频洗脑循环，保障多小时游玩不耳疲劳。
- **东方五声音阶（宫商角徵羽，按 A4 = 440Hz 十二平均律精确标定）**：
  - **主夜色音阶 · D 小调五声音阶（即 D 羽调式 · F 宫系统：`羽 D · 宫 F · 商 G · 角 A · 徵 C`）**（常规地牢、据点与战斗默认调式）：
    - 低音：`D2 (73.42Hz)` · `A2 (110.00Hz)`
    - 中音：`D3 (146.83Hz)` · `F3 (174.61Hz)` · `G3 (196.00Hz)` · `A3 (220.00Hz)` · `C4 (261.63Hz)`
    - 清音：`D4 (293.66Hz)` · `F4 (349.23Hz)` · `G4 (392.00Hz)` · `A4 (440.00Hz)` · `C5 (523.25Hz)` · `D5 (587.33Hz)`
  - **深层/首领转调音阶 · A 小调五声音阶（即 A 羽调式 · C 宫系统：`羽 A · 宫 C · 商 D · 角 E · 徵 G`）**（用于第 3 层 / 第 5 层首领战或深层微调，提供清冽转调张力且保持与主调 4 音共脉）：
    - 核心清音：`A3 (220.00Hz)` · `C4 (261.63Hz)` · `D4 (293.66Hz)` · `E4 (329.63Hz)` · `G4 (392.00Hz)` · `A4 (440.00Hz)` · `C5 (523.25Hz)` · `E5 (659.26Hz)`

### 8.2 增益分级与安全解锁
- 首次用户交互（`pointerdown` / `keydown`）安全解锁 `AudioContext`；未解锁时静默无异常。
- 分组混音：`sfxGain (0.70)` + `ambienceGain (0.25)` → `masterGain (默认 0.55)` → `DynamicsCompressorNode (threshold -12dB, knee 18dB, ratio 4:1, attack 5ms, release 150ms)`，硬性杜绝多音叠爆削波。
- 高频重复音效（脚步/普攻）强制 `45ms` 节流去重 + `±3%` 音高微漂；首领登场与破盾时环境夜风自动平滑压低 `6dB`（Ducking `200ms`），随后 `800ms` 缓升回位；常驻顶栏 `[M]` 一键静音。

### 8.3 音效合成配方表

| 音效 ID | 听觉意象 | 音源与合成拓扑 | 滤波与包络 | 峰值 Gain |
|---|---|---|---|---:|
| `footstep` | 青石轻步（极轻） | 白噪声短冲 + 正弦低钝核 (`110→65Hz`) | 噪声 Bandpass `420–680Hz (Q=2.2, 35ms)`；正弦 `25ms` 衰减 | `0.03` |
| `ui-click` | 竹筹/玉扣轻叩 | 正弦瞬击（焦点 `D4 293.66Hz`；确认 `D4→A4` 间隔 `35ms`） | Attack `3ms` / 指数衰减 `45–85ms` | `0.14` |
| `hit-light` | 轻击石木（近耳语） | 三角波快降频 (`280→95Hz`) + 短窄带木质咔嗒噪 | 噪声 Bandpass `1200Hz (Q=3.0, 20ms)`；三角波 `65ms`（久听几乎不扰） | `0.04` |
| `hit-heavy` | 常规重击（克制微感） | 正弦低鼓核 (`160→48Hz`) + 粉红噪声冲击 | 噪声 Lowpass `650Hz`，Attack `2ms` / Decay `125ms` | `0.06` |
| `hit-crit` | 暴击/克制清磬（轻态） | `hit-heavy` + 非谐波青铜磬双正弦 (`A4 440.00Hz` + `2.76× = 1214.40Hz`) | 磬音 Attack `4ms` / Decay `320ms`，Lowpass `1800Hz` 柔化 | `0.09` |
| `shield-break` | 霜盾玉碎（中轻） | 高通白噪碎裂 + 3 枚交错下行玉磬 (`D5 587.33Hz → C5 523.25Hz → A4 440.00Hz`, 间隔 `28ms`) | 噪声 Highpass `2400Hz (90ms)`；玉磬正弦微添 2 次谐波，尾韵 `360ms` + 环境压低 | `0.12` |
| `weakness-add` | 虚弱暗印落石（极轻） | 下行两音暗石叩击 (`G3 196.00Hz → D3 146.83Hz`, 三角波) | Lowpass `700Hz`，Attack `4ms` / Decay `150ms` | `0.05` |
| `heal` | 玉露回息（极轻） | 柔和双音上行玉铃 (`F4 349.23Hz → A4 440.00Hz`, 间隔 `55ms`, 纯正弦) | Attack `12ms` / 指数衰减 `380ms` | `0.08` |
| `unit-swap` | 换阵拂袖（极轻） | 粉红噪声掠风扫频 + 单音竹磬 (`G4 392.00Hz`) | 噪声 Bandpass `320→920Hz (140ms)`；竹磬 `120ms` 衰减 | `0.07` |
| `unit-defeat` | 倒下沉钟（**三大重音之一**） | 三音下行暗铜沉钟 (`G3 → D3 → A2`, 间隔 `75/85ms`, 三角波微降频) + 低通暗息 | Lowpass `620Hz`，尾韵 `680ms` + 环境压低 `-6dB` | `0.34` |
| `bind-cast` | 篆环聚拢起印（轻态） | 双正弦五度和声 (`D4 293.66Hz + A4 440.00Hz`) 共鸣起振 | Lowpass `300Hz → 1400Hz` 平滑上扫，`420ms` | `0.09` |
| `bind-success` | 结契落印入谱（**三大重音之一**） | 四音五声上行古琴感琶音 (`D4 → G4 → A4 → D5`, 间隔 `65ms`) | 基频正弦 + `0.3×` 2 次谐波 + `8ms` 极轻拨弦噪，尾韵 `820ms` + 环境压低 `-6dB` | `0.36` |
| `bind-fail` | 符环崩裂激怒（低沉节制） | 低沉不协和三全音双铜震 (`A2 110.00Hz + Eb3 155.56Hz` 暗三角/低通重滤锯齿波) + 砂砾碎噪 | 严格 Lowpass `480Hz (Q=1.5)` 切除全部高频刺音，Decay `380ms` | `0.16` |
| `boss-gong` | 首领镇庭铜锣（**三大重音之一**） | 5 路非谐波金属加法簇 (`D2 73.42Hz` × `1.00 / 1.41 / 2.13 / 2.91 / 3.85`) | Attack `45ms` 缓涌，Lowpass `240→1100→320Hz`，余响 `1800ms` + 环境压低 `-6dB` | `0.40` |
| `ambience-night` | 深夜古庭微风孤琴 | 粉红噪声双极带通慢 LFO (`180–420Hz`, 14s) + 稀疏随机五声泛音（每 `6–14s` 一音） | 泛音 Attack `30ms` / Decay `1400ms`，极低背景铺底 | 风 `0.035` / 琴 `0.05` |

---

## 9. 工程实现映射、自动化守卫与视觉变更日志

### 9.1 模块落地映射
| 规范章节 | 对应代码文件（`dev-ui` 辖区） | 状态与核心职责 |
|---|---|---|
| §2 色板与对比度 | [`src/render/palette.ts`](../src/render/palette.ts) | **已落盘**：32 色锁死常量、Tier-1 零抖动 `PALETTE_ALPHA_TABLES`、五行/族系映射与 WCAG 对比度函数 |
| §4 坐标与尺度 | [`src/render/coords.ts`](../src/render/coords.ts) | **已落盘**：视口、常驻 HUD 区划、48px 瓦片、32/64/128 兽影坐标、11 类 `RoomMarker` 与 `BATTLE_STAGE_SLOTS` |
| §5.1–5.3 图形与地牢渲染 | [`src/render/creatures.ts`](../src/render/creatures.ts) / [`emblems.ts`](../src/render/emblems.ts) / [`tiles.ts`](../src/render/tiles.ts) / [`floorThemes.ts`](../src/render/floorThemes.ts) | **已落盘**：墨玉层叠兽影（`< 3.8 MB` LRU）、1-bit 印章（`< 1.2 MB` LRU）、5 层废墟材质、R2 两级迷雾/2.5D 墙深/北墙溢光与 11 类地标 |
| §6.1 只读视图与预览 | [`src/ui/viewModel.ts`](../src/ui/viewModel.ts) / [`liveAdapter.ts`](../src/ui/liveAdapter.ts) / [`previewAdapter.ts`](../src/ui/previewAdapter.ts) | **已落盘**：只读 `UiViewModel` 投影、`deepFreeze` 静态预览快照与 `?preview=ui\|dungeon\|battle\|settlement` 隔离开关 |
| §6.2–6.4 界面与场景舞台 | [`src/ui/styles.css`](../src/ui/styles.css) / [`hud.ts`](../src/ui/hud.ts) / [`codexModal.ts`](../src/ui/codexModal.ts) / [`src/scenes/ExploreScene.ts`](../src/scenes/ExploreScene.ts) | **已落盘**：常驻紧凑 HUD、兽谱弹层、R3 三层战斗舞台、探索悬停路径预览（R73）与双视口响应式样式 |
| §6.3 / §7 首领舞台与状态光环 | [`src/render/bossStage.ts`](../src/render/bossStage.ts) / [`statusAura.ts`](../src/render/statusAura.ts) / [`battleEntrance.ts`](../src/render/battleEntrance.ts) | **已落盘**：3F/5F 5 名首领 HUD/蓄力条/R7 阈值胶囊与 6 类仪式、双层 8 状态+低血光环（R7 全 CVD >= 3:1）、三段式入场导演 |
| §7–8 战斗特效与五声音效 | [`src/render/vfx.ts`](../src/render/vfx.ts) / [`vfxElements.ts`](../src/render/vfxElements.ts) / [`fxSkillCatalog.ts`](../src/render/fxSkillCatalog.ts) / [`src/audio/synth.ts`](../src/audio/synth.ts) | **已落盘**：80 粒对象池、R5 五行克制突破/被克阻滞几何编码与 `inkDeep` 衬底、升级仪式、WebAudio 五声程序化合成器 |

### 9.2 自动化验收测试清单（已接入 Vitest）
1. **WCAG 对比度、合成态与三类色盲守卫（`tests/render-palette.test.ts`、`tests/art-r7-composited-contrast.test.ts`）**：遍历 `PALETTE` 全前景 × 4 暗底、`textOnAmber` × 强调底、`styles.css` 半透明叠加态，以及 **R7 真实 Canvas2D 合成态**（首领血条阈值胶囊 AAA >= 7.0:1 / CVD >= 4.5:1、低血危机波谷与 `calmDense` 肩角 >= 3.0:1、`calmDense` 护盾 >= 3.0:1 且 `<= 0.80` 上限、全部 11 类房间地标 × 1F–5F >= 3.0:1、探索悬停路径步点与角框 × 1F–5F 暗探索/亮灯照全动与冷静双达标），并守卫 `--nc-*` CSS 变量 100% 同步。
2. **最小字号与原创性守卫（`tests/render-palette.test.ts`、`tests/boss-stage-render.test.ts`）**：断言 `VIEWPORT.minFontPx >= 12`，CSS/DOM/Canvas 零 `< 12px` 字号、零 `#000000`/`#FFFFFF`、零 `shadowBlur`、零 `Math.random()` 与全仓零违禁词。
3. **32px 剪影辨识、缓存预算与场景纵深守卫（`tests/render-creature-cache.test.ts`、`tests/render-emblem-cache.test.ts`、`tests/art-r2-explore-fog-wall-depth.test.ts`、`tests/art-r1-battle-stage-layering.test.ts`、`tests/art-r1-status-aura-layering.test.ts`、`tests/art-r5-element-vfx-readability.test.ts`）**：校验 `creatures.ts < 3.8 MB` / `emblems.ts < 1.2 MB` LRU 与 5 次失败熔断、R2 两级迷雾与 5 层防反色、R3 三层舞台与双层状态光环面部区零侵入、R5 五行克制/被克几何与 `reducedMotion` 静态印章。
4. **双视口零重叠与交互确定性守卫**：在 `1280×720` 与 `1024×640` 双视口验证地牢常驻 HUD、探索悬停路径预览（`tests/r73-explore-hover-path-preview.test.ts`）、战斗双栏指令+结契、首领 HUD 与兽谱模态零重叠、零控制台报错。

### 9.3 配色与字号变更理由日志
> 规则：此后任何对 `PALETTE` 色值、`VIEWPORT.minFontPx` 或字号阶梯的改动，须先在此记录变更理由与复测数据。

| 日期 | 版本 | 变更项 | 变更理由与验证依据 |
|---|---|---|---|
| 2026-11-29 | `v1.0` | 初版美术规范建立 | 确立深靛夜底 + 暖琥珀焦色 + 12px 最小字号 + 四通道色盲冗余编码 + 五声 WebAudio 合成框架 |
| 2026-11-29 | `v1.1` | 同步锁死色板、墨玉层叠兽影（32px 验收）、常驻紧凑 HUD 与只读 ViewModel 隔离规范 | 对齐人类导演 4 项终审决定及三方锁定枚举与已落盘的 `palette.ts` / `coords.ts` / `viewModel.ts`；经 Node.js 对 32 色全量复算：全部前景文字对 4 暗底 `>= 4.90:1`（主/次正文全 AAA），`borderStrong` `>= 3.18:1`；针对 `foeOchre` 在 `bgElevated` 红色盲下 `4.09:1` 增设护栏规则 |
| 2026-11-29 | `v1.2` | 全量复审纠偏与工程对齐 | (1) 32 个 CSS 变量、3 套字体栈与 `--nc-fs-*` 字号阶梯（含 `13px` / `26px`）100% 同步 [`src/ui/styles.css`](../src/ui/styles.css) 并补充 5 组半透明徽章叠加对比度（`5.07–10.24:1`）；(2) 补全全部色盲漏测项：`amberMuted` 在 `bgElevated` 红盲 `2.93:1` 护栏，以及 `clanCorrode/clanEcho` 蓝盲 `ΔE=9.4`、`elWood/elEarth` 红盲 `ΔE=11.4`、`allyTeal/elWater` 蓝盲 `ΔE=5.1`、`allyTeal/jadeBright` `ΔE=6.1`（同步护盾 `jadeBright`+`135°` 斜纹规则）与 `allyTeal/dangerCoral` 红盲 `ΔE=18.0`；(3) 统一常驻遗物条落位底部右栏并完成 `1280×720` & `1024×640` 战斗双栏指令+结契 2D 包围盒零重叠验算；(4) 补全 `previewAdapter.ts` 隔离协议与 `miss`/`weakness_add`/`heal`/`swap` 战斗动效及音效配方；(5) 修正 §8.1 乐理错误：将 D 小调五声音阶（D 羽调式 `D-F-G-A-C`）与 A 小调五声音阶（A 羽调式 `A-C-D-E-G`）准确分列 |
| 2026-11-29 | `v1.3` | 对齐核心 `8cffaba` 契约与首轮实画/红队审查修订 | 同步 `src/sim/index.ts` 枚举与 `RelicCategory`/`WuXingRelation`，统一 §3.3/§5.1–5.3/§6.1–6.4 与已落盘渲染及 UI 源码（含 16px 单色印优化、双后排防重叠坐标 `allyBackSlots`/`foeBackSlots`、遗物类别程序化印与 0 充能高对比态、Vitest 自动化守卫） |
| 2026-12-10 | `v1.4` | Stage 5 R7 合成态对比度硬化与全模块真值同步 | (1) 新增 §2.3 E 与 `tests/art-r7-composited-contrast.test.ts`：为 `bossStage.ts` 血条阈值文字增设 `THRESHOLD_PILL_BG = inkDeep@0.88` 胶囊（对比度由 `1.06–1.71:1` 跃升至 `9.03–11.43:1` AAA，P/D/T 全量 `>= 8.23:1`）；提升 `statusAura.ts` 低血危机波谷 `breathAlpha >= 0.86`、`CRISIS_INK_BACKING_STYLE = 0.78`、`CRISIS_RING_CORAL_DENSE_STYLE = 0.80`（全 CVD `>= 3.18:1`，`calmDense` 肩角锁定 `>= 3.19:1`）及 `calmDense` 护盾外框至 `0.68 + strength * 0.12 ∈ [0.704, 0.800]`（对内填全 CVD `>= 3.23:1` 且严守 `<= 0.80` 上限）；升级 `ExploreScene.ts` Pass A1.5b 探索悬停路径步点与语义角框至预烘焙高对比常数与加粗线宽/半径（对墨底暗探索 `7.02–10.42:1` AAA、亮灯 `6.82–10.10:1`、冷静 `6.22–9.03:1`，直对最亮灯照地砖全 CVD `>= 3.06:1`）；锁定全部 11 类房间地标 × 1F–5F >= 3.0:1 基线；(2) 全量对齐 5 层地牢主题与 3F/5F 首领节奏（§4.2/§5.3/§7.4/§8.1）、修正 §6.3 过时双后排坐标 `allyBackSlots[1]=(256,318)` / `foeBackSlots[1]=(1156,334)`，校准 `BossStageDirector` 6 类仪式与 §5.3 `tileSize` 尺度标注；(3) 补齐 R2 迷雾/墙深/北墙溢光、R3 三层战斗舞台、R4/R6 `OffscreenCanvas` LRU 缓存（`emblems.ts < 1.2 MB`、`creatures.ts < 3.8 MB`）、R5 五行克制/被克几何与升级仪式、R73/R7 悬停路径预览及完整模块清单（`bossStage.ts`/`statusAura.ts`/`vfxElements.ts`/`battleEntrance.ts`/`floorThemes.ts`） |
