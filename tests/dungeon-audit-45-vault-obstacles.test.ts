import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  advanceEncounters,
  alertEncountersNear,
  findPath,
  generateDungeonFloor,
  markVaultOpened,
  validateDungeonFloor,
  type DungeonConfig,
  type DungeonFloor,
  type DungeonRng,
  type EncounterNode,
  type Point,
  type TileKind,
} from '../src/sim/dungeon';
import { createRngCursor, createRngState } from '../src/sim/rng';

const ALL_SIX_FLAGS: DungeonConfig = {
  includeSanctuary: true,
  includeVault: true,
  includeAltar: true,
  includeEliteTrial: true,
  includeTraps: true,
  includeSecretRoom: true,
};

function makeGrid(rows: readonly string[]): {
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly TileKind[];
} {
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      if (ch === '#') tiles.push('wall');
      else if (ch === '>') tiles.push('stairs_down');
      else if (ch === '+') tiles.push('corridor');
      else tiles.push('floor');
    }
  }
  return { width, height, tiles };
}

function makeEncounter(
  overrides: Partial<EncounterNode> & { readonly id: string; readonly pos: Point },
): EncounterNode {
  return {
    id: overrides.id,
    speciesId: overrides.speciesId ?? 'night_hound',
    pos: overrides.pos,
    tier: overrides.tier ?? 'common',
    resolved: overrides.resolved ?? false,
    aiState: overrides.aiState ?? 'idle',
    aggroRadius: overrides.aggroRadius ?? 4,
  };
}

function makeSyntheticFloor(
  rows: readonly string[],
  overrides: Partial<DungeonFloor> = {},
): DungeonFloor {
  const { width, height, tiles } = makeGrid(rows);
  const total = width * height;
  return {
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: true,
    width,
    height,
    tiles,
    rooms: [],
    playerPos: { x: 1, y: 1 },
    stairsPos: { x: 1, y: height - 2 },
    encounters: [],
    shrines: [],
    explored: new Array<boolean>(total).fill(true),
    visible: new Array<boolean>(total).fill(true),
    visionRadius: 6,
    ...overrides,
  };
}

function pointInRoom(
  p: Point,
  room: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): boolean {
  return (
    p.x >= room.x &&
    p.x < room.x + room.width &&
    p.y >= room.y &&
    p.y < room.y + room.height
  );
}

describe('[WORLD-AUD-4.5][P1] Align alertEncountersNear & Step 9 Vault Guard BFS with advanceEncounters obstacle mask', () => {
  describe('1. alertEncountersNear obstacle-aware BFS (movement.ts)', () => {
    // 1-tile corridor connecting origin (1,1) to sentinel (5,1) through chokepoint (3,1).
    // Stairs tucked into a separate cell (1,3) so it does not interfere unless tested.
    const CORRIDOR_ROWS = [
      '#######',
      '#+++++#',
      '#######',
      '#.#...#',
      '#######',
    ] as const;

    it('blocks alerting through an unused Sanctuary and allows alerting once used (and advances closer)', () => {
      const origin: Point = { x: 1, y: 1 };
      const chokepoint: Point = { x: 3, y: 1 };
      const sentinelPos: Point = { x: 5, y: 1 };

      const blockedFloor = makeSyntheticFloor(CORRIDOR_ROWS, {
        playerPos: origin,
        stairsPos: { x: 5, y: 3 },
        vaults: [{ id: 'v0', pos: origin, opened: true, alertRadius: 9 }],
        sanctuaries: [{ id: 's0', pos: chokepoint, used: false }],
        encounters: [makeEncounter({ id: 'sent_0', pos: sentinelPos })],
      });

      const blockedRes = alertEncountersNear(blockedFloor, origin, 9);
      expect(blockedRes.alertedIds).toEqual([]);
      expect(blockedRes.floor.encounters[0]?.aiState).toBe('idle');

      // Once Sanctuary is used, sentinel is alerted and actively steps closer on advanceEncounters.
      const usedFloor: DungeonFloor = {
        ...blockedFloor,
        sanctuaries: [{ id: 's0', pos: chokepoint, used: true }],
      };
      const openRes = alertEncountersNear(usedFloor, origin, 9);
      expect(openRes.alertedIds).toEqual(['sent_0']);
      expect(openRes.floor.encounters[0]?.aiState).toBe('chasing');

      const stepRes = advanceEncounters(openRes.floor);
      expect(stepRes.movedEncounters.length).toBe(1);
      expect(stepRes.movedEncounters[0]?.to).toEqual({ x: 4, y: 1 });
    });

    it('blocks alerting through an unclaimed Shrine and allows alerting once claimed', () => {
      const origin: Point = { x: 1, y: 1 };
      const chokepoint: Point = { x: 3, y: 1 };
      const sentinelPos: Point = { x: 5, y: 1 };

      const blockedFloor = makeSyntheticFloor(CORRIDOR_ROWS, {
        playerPos: origin,
        stairsPos: { x: 5, y: 3 },
        shrines: [{ id: 'sh0', pos: chokepoint, claimed: false }],
        encounters: [makeEncounter({ id: 'sent_sh', pos: sentinelPos })],
      });

      expect(alertEncountersNear(blockedFloor, origin, 9).alertedIds).toEqual([]);

      const claimedFloor: DungeonFloor = {
        ...blockedFloor,
        shrines: [{ id: 'sh0', pos: chokepoint, claimed: true }],
      };
      expect(alertEncountersNear(claimedFloor, origin, 9).alertedIds).toEqual(['sent_sh']);
    });

    it('blocks alerting through an armed Trap and allows alerting once disarmed or triggered', () => {
      const origin: Point = { x: 1, y: 1 };
      const chokepoint: Point = { x: 3, y: 1 };
      const sentinelPos: Point = { x: 5, y: 1 };

      const armedFloor = makeSyntheticFloor(CORRIDOR_ROWS, {
        playerPos: origin,
        stairsPos: { x: 5, y: 3 },
        traps: [
          {
            id: 't0',
            pos: chokepoint,
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
        encounters: [makeEncounter({ id: 'sent_trap', pos: sentinelPos })],
      });

      expect(alertEncountersNear(armedFloor, origin, 9).alertedIds).toEqual([]);

      const disarmedFloor: DungeonFloor = {
        ...armedFloor,
        traps: [
          {
            id: 't0',
            pos: chokepoint,
            kind: 'spike_plate',
            triggered: false,
            disarmed: true,
            visible: true,
          },
        ],
      };
      expect(alertEncountersNear(disarmedFloor, origin, 9).alertedIds).toEqual(['sent_trap']);

      const triggeredFloor: DungeonFloor = {
        ...armedFloor,
        traps: [
          {
            id: 't0',
            pos: chokepoint,
            kind: 'spike_plate',
            triggered: true,
            disarmed: false,
            visible: true,
          },
        ],
      };
      expect(alertEncountersNear(triggeredFloor, origin, 9).alertedIds).toEqual(['sent_trap']);
    });

    it('blocks alerting through stairsPos, unopened vault, unused altar, unresolved eliteTrial, and revealed unclaimed secretRoom (and unblocks once resolved/used/opened/claimed or unrevealed)', () => {
      const origin: Point = { x: 1, y: 1 };
      const chokepoint: Point = { x: 3, y: 1 };
      const sentinelPos: Point = { x: 5, y: 1 };
      const base = makeSyntheticFloor(CORRIDOR_ROWS, {
        playerPos: origin,
        stairsPos: { x: 5, y: 3 },
        encounters: [makeEncounter({ id: 'sent_poi', pos: sentinelPos })],
      });

      // stairsPos at chokepoint
      expect(
        alertEncountersNear({ ...base, stairsPos: chokepoint }, origin, 9).alertedIds,
      ).toEqual([]);

      // Unopened vault at chokepoint vs opened vault
      expect(
        alertEncountersNear(
          { ...base, vaults: [{ id: 'v_mid', pos: chokepoint, opened: false, alertRadius: 9 }] },
          origin,
          9,
        ).alertedIds,
      ).toEqual([]);
      expect(
        alertEncountersNear(
          { ...base, vaults: [{ id: 'v_mid', pos: chokepoint, opened: true, alertRadius: 9 }] },
          origin,
          9,
        ).alertedIds,
      ).toEqual(['sent_poi']);

      // Unused altar vs used altar
      expect(
        alertEncountersNear(
          {
            ...base,
            altars: [{ id: 'a0', pos: chokepoint, kind: 'vitality_pact', used: false, hpCostPct: 20 }],
          },
          origin,
          9,
        ).alertedIds,
      ).toEqual([]);
      expect(
        alertEncountersNear(
          {
            ...base,
            altars: [{ id: 'a0', pos: chokepoint, kind: 'vitality_pact', used: true, hpCostPct: 20 }],
          },
          origin,
          9,
        ).alertedIds,
      ).toEqual(['sent_poi']);

      // Unresolved eliteTrial vs resolved eliteTrial
      expect(
        alertEncountersNear(
          {
            ...base,
            eliteTrials: [
              {
                id: 'et0',
                pos: chokepoint,
                kind: 'iron_gauntlet',
                rewardKind: 'rare_relic',
                resolved: false,
              },
            ],
          },
          origin,
          9,
        ).alertedIds,
      ).toEqual([]);
      expect(
        alertEncountersNear(
          {
            ...base,
            eliteTrials: [
              {
                id: 'et0',
                pos: chokepoint,
                kind: 'iron_gauntlet',
                rewardKind: 'rare_relic',
                resolved: true,
              },
            ],
          },
          origin,
          9,
        ).alertedIds,
      ).toEqual(['sent_poi']);

      // Revealed unclaimed secretRoom blocks; unrevealed or claimed does not block
      expect(
        alertEncountersNear(
          {
            ...base,
            secretRooms: [
              {
                id: 'sr0',
                pos: chokepoint,
                crackedWallPos: { x: 3, y: 0 },
                chamberTiles: [chokepoint],
                kind: 'relic_cache',
                revealed: true,
                claimed: false,
              },
            ],
          },
          origin,
          9,
        ).alertedIds,
      ).toEqual([]);
      expect(
        alertEncountersNear(
          {
            ...base,
            secretRooms: [
              {
                id: 'sr0',
                pos: chokepoint,
                crackedWallPos: { x: 3, y: 0 },
                chamberTiles: [chokepoint],
                kind: 'relic_cache',
                revealed: false,
                claimed: false,
              },
            ],
          },
          origin,
          9,
        ).alertedIds,
      ).toEqual(['sent_poi']);
      expect(
        alertEncountersNear(
          {
            ...base,
            secretRooms: [
              {
                id: 'sr0',
                pos: chokepoint,
                crackedWallPos: { x: 3, y: 0 },
                chamberTiles: [chokepoint],
                kind: 'relic_cache',
                revealed: true,
                claimed: true,
              },
            ],
          },
          origin,
          9,
        ).alertedIds,
      ).toEqual(['sent_poi']);
    });

    it('leaves origin and encounter endpoint tiles passable while forbidding traversal through blocked intermediate tiles', () => {
      const origin: Point = { x: 1, y: 1 };
      const midPoi: Point = { x: 3, y: 1 };
      const behindPoi: Point = { x: 5, y: 1 };

      // Origin itself sits on an unopened vault; enc_on_poi sits ON an active shrine;
      // enc_behind sits past that shrine.
      const floor = makeSyntheticFloor(CORRIDOR_ROWS, {
        playerPos: origin,
        stairsPos: { x: 5, y: 3 },
        vaults: [{ id: 'v_origin', pos: origin, opened: false, alertRadius: 9 }],
        shrines: [{ id: 'sh_mid', pos: midPoi, claimed: false }],
        encounters: [
          makeEncounter({ id: 'enc_on_poi', pos: midPoi }),
          makeEncounter({ id: 'enc_behind', pos: behindPoi }),
        ],
      });

      // Matches findPath(..., { avoidTraps: true, avoidStaticPois: true }):
      // origin -> midPoi has NO intermediate blocked tiles (dist 2), so enc_on_poi alerts;
      // origin -> behindPoi MUST cross midPoi, so enc_behind does NOT alert!
      expect(
        findPath(floor, midPoi, origin, { avoidTraps: true, avoidStaticPois: true })?.length,
      ).toBe(3);
      expect(
        findPath(floor, behindPoi, origin, { avoidTraps: true, avoidStaticPois: true }),
      ).toBeNull();

      const res = alertEncountersNear(floor, origin, 9);
      expect(res.alertedIds).toEqual(['enc_on_poi']);
    });

    it('alerts via a valid obstacle-free detour within maxWalkDistance and respects avoidTraps/avoidStaticPois opt-outs', () => {
      // Short path (1,1)->(5,1) is 4 steps through (3,1).
      // Detour path goes down to y=4: (1,1)->(1,4)->(5,4)->(5,1) = 3 + 4 + 3 = 10 steps.
      const DETOUR_ROWS = [
        '#######',
        '#+++++#',
        '#+###+#',
        '#+###+#',
        '#+++++#',
        '#######',
      ] as const;
      const origin: Point = { x: 1, y: 1 };
      const chokepoint: Point = { x: 3, y: 1 };
      const sentinelPos: Point = { x: 5, y: 1 };

      const floorWithSancAndTrap = makeSyntheticFloor(DETOUR_ROWS, {
        playerPos: origin,
        stairsPos: { x: 1, y: 1 },
        sanctuaries: [{ id: 's0', pos: chokepoint, used: false }],
        traps: [
          {
            id: 't_detour',
            pos: { x: 3, y: 4 },
            kind: 'spike_plate',
            triggered: false,
            disarmed: false,
            visible: true,
          },
        ],
        encounters: [makeEncounter({ id: 'sent_detour', pos: sentinelPos })],
      });

      // Both short path (sanctuary) and detour (trap) blocked -> not alerted
      expect(alertEncountersNear(floorWithSancAndTrap, origin, 9).alertedIds).toEqual([]);

      // Opting out of avoidTraps opens the 10-step detour:
      // within maxWalkDistance=13 -> alerted; within maxWalkDistance=9 -> NOT alerted!
      expect(
        alertEncountersNear(floorWithSancAndTrap, origin, 9, { avoidTraps: false }).alertedIds,
      ).toEqual(['sent_detour']);
      expect(
        alertEncountersNear(floorWithSancAndTrap, origin, 9, {
          avoidTraps: false,
          maxWalkDistance: 9,
        }).alertedIds,
      ).toEqual([]);

      // Opting out of avoidStaticPois opens the 4-step short path through sanctuary:
      expect(
        alertEncountersNear(floorWithSancAndTrap, origin, 9, {
          avoidStaticPois: false,
          maxWalkDistance: 4,
        }).alertedIds,
      ).toEqual(['sent_detour']);

      // Removing trap on detour leaves the 10-step detour cleanly open under default options:
      const openDetourFloor: DungeonFloor = { ...floorWithSancAndTrap, traps: [] };
      expect(alertEncountersNear(openDetourFloor, origin, 9).alertedIds).toEqual(['sent_detour']);
      expect(
        alertEncountersNear(openDetourFloor, origin, 9, { maxWalkDistance: 9 }).alertedIds,
      ).toEqual([]);
    });
  });

  describe('2. generator.ts + runtime end-to-end Vault obstacle-safe guardability', () => {
    it('eliminates Step 9 obstacle-blocked freebie Vaults on concrete profiled repros (18x14 F2 s=7905 and 22x16 F2 s=10711) with zero RNG drift and toggle parity', () => {
      const repros: readonly {
        readonly label: string;
        readonly width: number;
        readonly height: number;
        readonly floorIndex: number;
        readonly seed: number;
      }[] = [
        { label: '18x14 F2 s=7905', width: 18, height: 14, floorIndex: 2, seed: 7905 },
        { label: '22x16 F2 s=10711', width: 22, height: 16, floorIndex: 2, seed: 10711 },
      ];

      for (const tc of repros) {
        const rngSancVault = createRngCursor(createRngState(tc.seed));
        const rngAll6 = createRngCursor(createRngState(tc.seed));
        const rngBase = createRngCursor(createRngState(tc.seed));

        const baseFloor = generateDungeonFloor(rngBase, {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          useFloorProfile: true,
        });
        const sancVaultFloor = generateDungeonFloor(rngSancVault, {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          useFloorProfile: true,
          includeSanctuary: true,
          includeVault: true,
        });
        const all6Floor = generateDungeonFloor(rngAll6, {
          width: tc.width,
          height: tc.height,
          floorIndex: tc.floorIndex,
          useFloorProfile: true,
          ...ALL_SIX_FLAGS,
        });

        // Zero extra RNG & exact vault toggle parity across downstream flags
        const baseProbe = rngBase.nextInt(0, 1_000_000);
        expect(rngSancVault.nextInt(0, 1_000_000), `${tc.label} sanc+vault zero RNG`).toBe(
          baseProbe,
        );
        expect(rngAll6.nextInt(0, 1_000_000), `${tc.label} all6 zero RNG`).toBe(baseProbe);
        expect(all6Floor.vaults, `${tc.label} vault toggle parity`).toEqual(sancVaultFloor.vaults);
        expect(sancVaultFloor.tiles, `${tc.label} tile parity`).toEqual(baseFloor.tiles);

        for (const [variant, floor] of [
          ['sanc+vault', sancVaultFloor],
          ['all6', all6Floor],
        ] as const) {
          const val = validateDungeonFloor(floor, { requireBossHall: true });
          expect(val.ok, `${tc.label} [${variant}]: ${val.errors.join(' | ')}`).toBe(true);

          const vault = floor.vaults?.[0];
          expect(vault, `${tc.label} [${variant}] vault exists`).toBeDefined();
          if (vault === undefined) continue;

          const vaultRoom = floor.rooms.find((r) => pointInRoom(vault.pos, r));
          const hasInRoomGuard =
            vaultRoom !== undefined &&
            floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, vaultRoom));

          const opened: DungeonFloor = {
            ...markVaultOpened(floor, vault.id),
            playerPos: vault.pos,
          };
          const maxWalk = vault.alertRadius + 4;
          const alerted = alertEncountersNear(opened, vault.pos, vault.alertRadius);

          if (!hasInRoomGuard) {
            expect(
              alerted.alertedIds.length,
              `${tc.label} [${variant}] must wake >=1 obstacle-safe sentinel`,
            ).toBeGreaterThanOrEqual(1);

            for (const encId of alerted.alertedIds) {
              const enc = opened.encounters.find((e) => e.id === encId);
              expect(enc).toBeDefined();
              if (enc === undefined) continue;
              const safePath = findPath(opened, enc.pos, vault.pos, {
                avoidTraps: true,
                avoidStaticPois: true,
              });
              expect(
                safePath !== null ? safePath.length - 1 : -1,
                `${tc.label} [${variant}] ${encId} obstacle-safe dist <= ${maxWalk}`,
              ).toBeLessThanOrEqual(maxWalk);
              expect(safePath).not.toBeNull();
            }

            // Runtime chase proof: sentinel must actively step closer or engage without freezing/de-aggroing
            const stepRes = advanceEncounters(alerted.floor);
            const engaged =
              stepRes.triggeredEncounterId !== undefined &&
              alerted.alertedIds.includes(stepRes.triggeredEncounterId);
            const anyMoved = stepRes.movedEncounters.some((m) =>
              alerted.alertedIds.includes(m.encounterId),
            );
            const anyStillChasing = stepRes.floor.encounters.some(
              (e) => alerted.alertedIds.includes(e.id) && e.aiState === 'chasing',
            );
            expect(
              engaged || (anyMoved && anyStillChasing),
              `${tc.label} [${variant}] alerted sentinel must step closer or engage`,
            ).toBe(true);
          }
        }
      }
    });

    it('guarantees every Vault across profiled 18x14, 22x16, 28x20, and 44x28 floors (F1..F5) has an in-room guard or >=1 alerted sentinel with a real obstacle-safe chase path that actively closes distance', () => {
      const dims: readonly (readonly [number, number, number])[] = [
        [18, 14, 60],
        [22, 16, 60],
        [28, 20, 60],
        [44, 28, 40],
      ];

      const failures: string[] = [];
      let checkedVaults = 0;

      for (const [width, height, seedsPerFloor] of dims) {
        for (let floorIndex = 1; floorIndex <= 5; floorIndex++) {
          for (let s = 1; s <= seedsPerFloor; s++) {
            const seed = s * 97 + floorIndex * 31 + width * 7 + height * 3;
            const floor = generateDungeonFloor(createRngCursor(createRngState(seed)), {
              width,
              height,
              floorIndex,
              useFloorProfile: true,
              ...ALL_SIX_FLAGS,
            });
            const vault = floor.vaults?.[0];
            if (vault === undefined) continue;
            checkedVaults += 1;

            const label = `${width}x${height} F${floorIndex} s=${seed} r=${vault.alertRadius}`;
            const vaultRoom = floor.rooms.find((r) => pointInRoom(vault.pos, r));
            const hasInRoomGuard =
              vaultRoom !== undefined &&
              floor.encounters.some((e) => !e.resolved && pointInRoom(e.pos, vaultRoom));

            const openedBase = markVaultOpened(floor, vault.id);
            const openedAtVault: DungeonFloor = {
              ...openedBase,
              playerPos: vault.pos,
            };
            const maxWalk = vault.alertRadius + 4;
            const alertRes = alertEncountersNear(openedAtVault, vault.pos, vault.alertRadius);

            // Invariant A: every alerted sentinel must have a real obstacle-safe path <= maxWalk.
            let validAlertedSentinels = 0;
            const preSafeDistById = new Map<string, number>();
            for (const encId of alertRes.alertedIds) {
              const enc = openedAtVault.encounters.find((e) => e.id === encId);
              if (enc === undefined) continue;
              const safePath = findPath(openedAtVault, enc.pos, vault.pos, {
                avoidTraps: true,
                avoidStaticPois: true,
              });
              const safeDist = safePath !== null ? safePath.length - 1 : -1;
              if (safeDist < 0 || safeDist > maxWalk) {
                failures.push(
                  `${label} FALSE ALERT ${encId} safeDist=${safeDist} > maxWalk=${maxWalk}`,
                );
              } else {
                validAlertedSentinels += 1;
                preSafeDistById.set(encId, safeDist);
              }
            }

            if (hasInRoomGuard) continue;

            // Invariant B: without an in-room guard, >= 1 external sentinel must alert AND have valid path.
            if (validAlertedSentinels === 0) {
              failures.push(
                `${label} FREEBIE VAULT: alertedIds=${JSON.stringify(alertRes.alertedIds)} validSafe=0`,
              );
              continue;
            }

            // Invariant C: on advanceEncounters, at least 1 alerted sentinel engages or steps strictly closer
            // without freezing or snapping back to 'idle'.
            const stepRes = advanceEncounters(alertRes.floor);
            const engaged =
              stepRes.triggeredEncounterId !== undefined &&
              alertRes.alertedIds.includes(stepRes.triggeredEncounterId);
            if (!engaged) {
              let anySteppedCloser = false;
              let anyStillChasing = false;
              for (const encId of alertRes.alertedIds) {
                const postEnc = stepRes.floor.encounters.find((e) => e.id === encId);
                if (postEnc === undefined || postEnc.aiState !== 'chasing') continue;
                anyStillChasing = true;
                const preDist = preSafeDistById.get(encId);
                const postPath = findPath(stepRes.floor, postEnc.pos, vault.pos, {
                  avoidTraps: true,
                  avoidStaticPois: true,
                });
                const postDist = postPath !== null ? postPath.length - 1 : -1;
                if (preDist !== undefined && postDist >= 0 && postDist < preDist) {
                  anySteppedCloser = true;
                  break;
                }
              }
              if (!anyStillChasing || !anySteppedCloser) {
                failures.push(
                  `${label} FROZEN/DEAGGROED: alerted=${JSON.stringify(alertRes.alertedIds)} stillChasing=${anyStillChasing} steppedCloser=${anySteppedCloser}`,
                );
              }
            }
          }
        }
      }

      expect(checkedVaults).toBeGreaterThan(1000);
      expect(
        failures,
        `Found ${failures.length} Vault obstacle-BFS violations (first 15):\n${failures.slice(0, 15).join('\n')}`,
      ).toEqual([]);
    });
  });

  describe('3. Legacy useFloorProfile: false zero-drift parity (LEGACY_HASH_50)', () => {
    it('keeps Bucket B (50 legacy 44x28 all-6-features floors) 100% bit-identical with zero extra RNG', () => {
      const hasher = createHash('sha256');
      for (let f = 1; f <= 5; f++) {
        for (let s = 1; s <= 10; s++) {
          const seed = s * 1009 + f * 13 + 7;
          const rng: DungeonRng = createRngCursor(createRngState(seed));
          const floor = generateDungeonFloor(rng, {
            width: 44,
            height: 28,
            floorIndex: f,
            useFloorProfile: false,
            ...ALL_SIX_FLAGS,
          });
          const postRng = [rng.nextInt(0, 1_000_000), rng.nextFloat()];
          hasher.update(`44x28_leg_F${f}_s${seed}`);
          hasher.update(':');
          hasher.update(JSON.stringify({ floor, postRng }));
          hasher.update('\n');

          const val = validateDungeonFloor(floor);
          expect(val.errors).toEqual([]);
        }
      }
      expect(hasher.digest('hex')).toBe(
        '3cc3edf531253199d8eb997efe35b4bf583269ed5a92c8af112fcbe73253b908',
      );
    });
  });
});
