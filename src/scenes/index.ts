import '../ui/styles.css';
import Phaser from 'phaser';
import { VIEWPORT } from '../render/coords';
import { PALETTE } from '../render/palette';
import { ExploreScene } from './ExploreScene';

export { ExploreScene, type ExploreSceneOptions } from './ExploreScene';

export interface NightcodexAppHandle {
  readonly game: Phaser.Game;
  readonly scene: ExploreScene;
  destroy(): void;
}

/**
 * Mounts the full Nightcodex (夜谱) Phaser + permanent HUD + Codex + WebAudio experience
 * into `rootElement` (typically `#app`). Keeps `src/main.ts` a thin single-call entry point.
 */
export function mountNightcodexApp(rootElement: HTMLElement | null): NightcodexAppHandle | null {
  if (!(rootElement instanceof HTMLElement)) {
    return null;
  }

  rootElement.replaceChildren();

  const shell = document.createElement('div');
  shell.className = 'nc-stage-shell';
  shell.style.backgroundColor = PALETTE.bgAbyss;

  const canvasHost = document.createElement('div');
  canvasHost.className = 'nc-stage-canvas-host';
  shell.appendChild(canvasHost);
  rootElement.appendChild(shell);

  const scene = new ExploreScene({ uiContainer: shell });

  const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.CANVAS,
    parent: canvasHost,
    width: VIEWPORT.width,
    height: VIEWPORT.height,
    backgroundColor: PALETTE.bgAbyss,
    audio: {
      noAudio: true,
    },
    render: {
      clearBeforeRender: false,
    },
    scale: {
      mode: Phaser.Scale.FIT,
      autoCenter: Phaser.Scale.CENTER_BOTH,
    },
    scene: [scene],
  };

  const game = new Phaser.Game(config);

  return {
    game,
    scene,
    destroy(): void {
      scene.dispose();
      game.destroy(true);
      shell.remove();
    },
  };
}
