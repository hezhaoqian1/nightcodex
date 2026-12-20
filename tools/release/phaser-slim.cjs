/**
 * Build-only minimal Phaser 3.90.0 entry for Nightcodex production builds.
 *
 * Keeps the exact Phaser CANVAS + Scale + Scene + Image + Pointer Input runtime
 * required by `src/scenes/index.ts` and `src/scenes/ExploreScene.ts` while omitting
 * 157 unused CJS modules (including `LoaderPlugin` + 13 `FileTypes`, `TweenManager`,
 * `Time/Clock`, `GamepadPlugin`, `KeyboardPlugin`, `Graphics`/`Text`/`Sprite`/`Layer`
 * classes/factories/creators, `DataManagerPlugin`, `polyfills/requestVideoFrame`, and
 * unused top-level `Phaser.*` namespace barrels).
 *
 * Wired ONLY when `command === 'build'` in `vite.config.ts` (`vite dev` and `vitest`
 * keep unaliased `phaser`), and continuously verified against unaliased `vite dev`
 * via 3-way 5-floor live Chrome `npm run smoke:preview`.
 */

'use strict';

// CoreScene plugins (all 7 registered in DefaultPlugins.CoreScene)
var EventEmitter = require('phaser/src/events/EventEmitter');
require('phaser/src/cameras/2d/CameraManager');
require('phaser/src/gameobjects/DisplayList');
require('phaser/src/gameobjects/GameObjectCreator');
require('phaser/src/gameobjects/GameObjectFactory');
require('phaser/src/gameobjects/UpdateList');
require('phaser/src/scene/ScenePlugin');

// DefaultScene plugin used by Nightcodex (pointer input only; mouse/touch via InputManager)
require('phaser/src/input/InputPlugin');

// GameObject factory used by Nightcodex (`this.add.image(...)`)
require('phaser/src/gameobjects/image/ImageFactory');

var CONST = require('phaser/src/const');
var Extend = require('phaser/src/utils/object/Extend');

var Phaser = {
  Events: {
    EventEmitter: EventEmitter,
  },
  Game: require('phaser/src/core/Game'),
  Scale: require('phaser/src/scale'),
  Scene: require('phaser/src/scene/Scene'),
  Scenes: {
    Events: require('phaser/src/scene/events'),
  },
};

Phaser = Extend(false, Phaser, CONST);

module.exports = Phaser;
globalThis.Phaser = Phaser;
