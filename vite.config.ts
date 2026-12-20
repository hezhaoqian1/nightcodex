import { defineConfig, type Rolldown } from 'vite';

type CodeSplittingOptionsObject = Exclude<Rolldown.OutputOptions['codeSplitting'], boolean | undefined>;
type CodeSplittingGroup = NonNullable<CodeSplittingOptionsObject['groups']>[number];

const UI_TS_MODULE_RE = /[\\/]src[\\/]ui[\\/].*\.ts$/;

/**
 * Acyclic, cache-stable chunk groups for Vite 8 / Rolldown production builds.
 *
 * Dependency direction (strict DAG, zero circular chunk initialization):
 *   vendor-phaser / vendor-deps (leaf)
 *   game-data (leaf)
 *   sim-dungeon (leaf)
 *     <- sim-core
 *   audio-synth (leaf)
 *   render-stage (leaf: coords, palette, emblems, creatures, floorThemes)
 *     <- render-tiles (tiles.ts)
 *     <- render-fx (vfx / boss stage / battle entrance / status auras)
 *   game-data + sim-core
 *     <- save-layer
 *   game-data + render-stage + render-fx + save-layer
 *     <- ui-adapter (liveAdapter, floorTelemetry)
 *   game-data + render-stage
 *     <- ui-core (hud.ts)
 *   game-data + render-stage + render-fx + save-layer + ui-adapter
 *     <- scene-helpers (sceneHelpers, eliteTrialAndSynergyOverlay, exploreSceneHelpers)
 *       <- ui-modals (static modals/overlays/previewAdapter; dynamic-only imports stay lazy)
 *   index entry (src/main.ts, src/scenes/index.ts, ExploreScene.ts)
 */
export const NIGHTCODEX_CODE_SPLITTING_GROUPS: CodeSplittingGroup[] = [
  {
    name: 'vendor-phaser',
    test: /[\\/]node_modules[\\/]phaser[\\/]/,
    priority: 50,
  },
  {
    name: 'vendor-deps',
    test: /[\\/]node_modules[\\/]/,
    priority: 45,
  },
  {
    name: 'game-data',
    test: /[\\/]src[\\/]data[\\/]/,
    priority: 40,
  },
  {
    name: 'sim-dungeon',
    test: /[\\/]src[\\/]sim[\\/]dungeon[\\/]/,
    priority: 42,
  },
  {
    name: 'sim-core',
    test: /[\\/]src[\\/]sim[\\/]/,
    priority: 40,
  },
  {
    name: 'audio-synth',
    test: /[\\/]src[\\/]audio[\\/]/,
    priority: 40,
  },
  {
    name: 'save-layer',
    test: /[\\/]src[\\/]save[\\/]/,
    priority: 35,
  },
  {
    name: 'render-tiles',
    test: /[\\/]src[\\/]render[\\/]tiles\.ts$/,
    priority: 36,
  },
  {
    name: 'render-stage',
    test: /[\\/]src[\\/]render[\\/](coords|palette|emblems|creatures|floorThemes)\.ts$/,
    priority: 35,
  },
  {
    name: 'render-fx',
    test: /[\\/]src[\\/]render[\\/]/,
    priority: 30,
  },
  {
    name: 'ui-adapter',
    test: /[\\/]src[\\/]ui[\\/](liveAdapter|floorTelemetry)\.ts$/,
    priority: 32,
  },
  {
    name: 'scene-helpers',
    test: /[\\/]src[\\/]scenes[\\/](sceneHelpers|eliteTrialAndSynergyOverlay|exploreSceneHelpers)\.ts$/,
    priority: 31,
  },
  {
    name: 'ui-core',
    test: /[\\/]src[\\/]ui[\\/]hud\.ts$/,
    priority: 30,
  },
  {
    debugName: 'ui-modals',
    test: UI_TS_MODULE_RE,
    tags: ['$initial'],
    name(moduleId, ctx) {
      if (!UI_TS_MODULE_RE.test(moduleId)) {
        return null;
      }
      const info = ctx.getModuleInfo(moduleId);
      // Allow dynamically-imported-only modals (and their transitive helpers via tags: ['$initial'])
      // to emit as on-demand async chunks in follow-up R5-B.
      if (info != null && info.importers.length === 0 && info.dynamicImporters.length > 0) {
        return null;
      }
      return 'ui-modals';
    },
    priority: 20,
  },
];

export default defineConfig({
  base: './',
  server: {
    host: '127.0.0.1',
    port: 16780,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 16780,
    strictPort: true,
  },
  build: {
    manifest: true,
    license: true,
    // Accommodates pre-bundled monolithic phaser@3.90 (~1,194 kB) in vendor-phaser.
    // All first-party chunks stay strictly < 500 kB (enforced by perf-r5-bundle-split.test.ts).
    chunkSizeWarningLimit: 1250,
    rolldownOptions: {
      output: {
        codeSplitting: {
          includeDependenciesRecursively: false,
          groups: NIGHTCODEX_CODE_SPLITTING_GROUPS,
        },
      },
    },
  },
});
