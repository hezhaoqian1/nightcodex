import Phaser from 'phaser';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type Input,
  type RunState,
} from './sim/index';

const KEY_TO_DIR: Readonly<Record<string, Direction>> = {
  ArrowUp: 'up',
  KeyW: 'up',
  ArrowDown: 'down',
  KeyS: 'down',
  ArrowLeft: 'left',
  KeyA: 'left',
  ArrowRight: 'right',
  KeyD: 'right',
};

const DEFAULT_SEED = 20261128;

class BootScene extends Phaser.Scene {
  private runState: RunState;
  private statusText: Phaser.GameObjects.Text | null = null;

  constructor() {
    super({ key: 'BootScene' });
    this.runState = createRun(DEFAULT_SEED, {
      starterParty: [{ speciesId: 'starter_echo' }],
    });
  }

  public create(): void {
    const centerX = this.scale.width / 2;
    const centerY = this.scale.height / 2;

    this.add
      .text(centerX, centerY - 104, '夜谱 · Nightcodex', {
        fontFamily: '"Songti SC", "Noto Serif SC", Georgia, serif',
        fontSize: '42px',
        color: '#e6e2d8',
      })
      .setOrigin(0.5);

    this.statusText = this.add
      .text(centerX, centerY + 4, '', {
        fontFamily: 'ui-monospace, Consolas, monospace',
        fontSize: '18px',
        color: '#9aa8bd',
        align: 'center',
        lineSpacing: 8,
      })
      .setOrigin(0.5);

    this.add
      .text(
        centerX,
        centerY + 136,
        'WASD / Arrows: Move   Space: Wait   E: Interact / Descend   F: Flee   R: Restart',
        {
          fontFamily: 'ui-monospace, Consolas, monospace',
          fontSize: '14px',
          color: '#6b7a90',
        },
      )
      .setOrigin(0.5);

    this.input.keyboard?.on('keydown', (event: KeyboardEvent) => {
      const input = this.mapKeyToInput(event.code);
      if (input !== null) {
        this.dispatch(input);
      }
    });

    this.renderTelemetry();
  }

  private mapKeyToInput(code: string): Input | null {
    const dir = KEY_TO_DIR[code];
    if (dir !== undefined) {
      return { type: 'move', dir };
    }
    if (code === 'Space') {
      return { type: 'wait' };
    }
    if (code === 'KeyE' || code === 'Enter') {
      return { type: 'interact' };
    }
    if (code === 'KeyF') {
      return { type: 'flee' };
    }
    if (code === 'KeyR') {
      return { type: 'restart' };
    }
    return null;
  }

  private dispatch(input: Input): void {
    this.runState = step(this.runState, input);
    this.renderTelemetry();
  }

  private renderTelemetry(): void {
    if (this.statusText === null) {
      return;
    }
    const { dungeon } = this.runState;
    const activeEncounters = dungeon.encounters.filter((e) => !e.resolved).length;
    const lastEventType = this.runState.lastEvents[this.runState.lastEvents.length - 1]?.type ?? 'none';
    const hash = stateHash(this.runState);

    this.statusText.setText(
      [
        `seed: ${String(this.runState.seed)}   floor: ${String(this.runState.floor)}/${String(this.runState.maxFloors)}   phase: ${this.runState.phase}`,
        `pos: (${String(dungeon.playerPos.x)}, ${String(dungeon.playerPos.y)})   stairs: (${String(dungeon.stairsPos.x)}, ${String(dungeon.stairsPos.y)})   unlocked: ${String(dungeon.stairsUnlocked)}`,
        `beasts: ${String(activeEncounters)}   hostility: ${String(this.runState.floorHostility)}   tick: ${String(this.runState.tick)}   event: ${lastEventType}`,
        `hash: ${hash}`,
      ].join('\n'),
    );
  }
}

const config: Phaser.Types.Core.GameConfig = {
  type: Phaser.AUTO,
  parent: 'app',
  width: 1280,
  height: 720,
  backgroundColor: '#0b0e14',
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
  scene: [BootScene],
};

new Phaser.Game(config);
