import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const PHASER_SLIM_ENTRY = fileURLToPath(
  new URL('./tools/release/phaser-slim.cjs', import.meta.url),
);

export default defineConfig(({ command }) => {
  const isBuild = command === 'build';

  return {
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
    ...(isBuild
      ? {
          resolve: {
            alias: [
              {
                find: /^phaser$/,
                replacement: PHASER_SLIM_ENTRY,
              },
            ],
          },
          define: {
            global: 'globalThis',
            'typeof CANVAS_RENDERER': JSON.stringify(true),
            'typeof WEBGL_RENDERER': JSON.stringify(false),
            'typeof WEBGL_DEBUG': JSON.stringify(false),
            'typeof EXPERIMENTAL': JSON.stringify(false),
            'typeof PLUGIN_3D': JSON.stringify(false),
            'typeof PLUGIN_CAMERA3D': JSON.stringify(false),
            'typeof PLUGIN_FBINSTANT': JSON.stringify(false),
            'typeof FEATURE_SOUND': JSON.stringify(false),
          },
        }
      : {}),
    build: {
      manifest: true,
      license: true,
      chunkSizeWarningLimit: 550,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-phaser',
                priority: 100,
                test: /(?:(?:^|[\\/])node_modules[\\/](?:phaser|eventemitter3)[\\/]|^(?!.*(?:^|[\\/])node_modules[\\/])(?:.*[\\/])?tools[\\/]release[\\/]phaser-slim\.cjs(?:$|\?))/,
              },
              {
                name: 'data-codex',
                priority: 90,
                test: /^(?!.*(?:^|[\\/])node_modules[\\/])(?:.*[\\/])?src[\\/]data[\\/]/,
              },
              {
                name: 'sim-core',
                priority: 80,
                test: /^(?!.*(?:^|[\\/])node_modules[\\/])(?:.*[\\/])?src[\\/]sim[\\/]/,
              },
              {
                name: 'save-meta',
                priority: 70,
                test: /^(?!.*(?:^|[\\/])node_modules[\\/])(?:.*[\\/])?src[\\/]save[\\/]/,
              },
              {
                name: 'audio-synth',
                priority: 65,
                test: /^(?!.*(?:^|[\\/])node_modules[\\/])(?:.*[\\/])?src[\\/]audio[\\/]/,
              },
              {
                name: 'render-world',
                priority: 60,
                test: /^(?!.*(?:^|[\\/])node_modules[\\/])(?:.*[\\/])?src[\\/]render[\\/](?:coords|palette|emblems|floorThemes|tiles|creatures)\./,
              },
              {
                name: 'render-fx',
                priority: 55,
                test: /^(?!.*(?:^|[\\/])node_modules[\\/])(?:.*[\\/])?src[\\/]render[\\/]/,
              },
              {
                name: 'ui-adapters',
                priority: 45,
                test: /^(?!.*(?:^|[\\/])node_modules[\\/])(?:.*[\\/])?src[\\/](?:ui[\\/](?:liveAdapter|previewAdapter|baseCampView)|scenes[\\/]sceneHelpers)\./,
              },
              {
                name: 'ui-hud',
                priority: 40,
                test: /^(?!.*(?:^|[\\/])node_modules[\\/])(?:.*[\\/])?src[\\/]ui[\\/].*\.[cm]?[jt]sx?(?:$|\?)/,
              },
              {
                name: 'scenes-explore',
                priority: 20,
                test: /^(?!.*(?:^|[\\/])node_modules[\\/])(?:.*[\\/])?src[\\/]scenes[\\/]ExploreScene\./,
              },
            ],
          },
        },
      },
    },
  };
});
