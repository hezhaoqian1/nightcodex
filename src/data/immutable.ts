/**
 * Determinism-hardening immutability primitives for exported `src/data/**` singletons.
 *
 * - `deepFreezeData`: cycle-safe recursive `Object.freeze` for plain objects and arrays.
 * - `createImmutableReadonlyMap`: slotless `ReadonlyMap` wrapper (`Object.create(Map.prototype)`)
 *   with a private closure-scoped `Map` backing, non-writable/non-configurable descriptors,
 *   throwing mutator traps, and immunity to `Map.prototype.{set,delete,clear}.call(...)` bypasses.
 */

function deepFreezeDataInternal<T>(value: T, visited: WeakSet<object>): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const obj = value as unknown as object;
  if (ArrayBuffer.isView(obj) || obj instanceof Map || obj instanceof Set) {
    return value;
  }
  if (visited.has(obj)) {
    return value;
  }
  visited.add(obj);

  const keys = Reflect.ownKeys(obj);
  const isArr = Array.isArray(obj);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (isArr && key === 'length') {
      continue;
    }
    const desc = Object.getOwnPropertyDescriptor(obj, key);
    if (desc !== undefined && 'value' in desc) {
      deepFreezeDataInternal(desc.value, visited);
    }
  }

  if (!Object.isFrozen(obj)) {
    Object.freeze(obj);
  }
  return value;
}

export function deepFreezeData<T>(value: T): T {
  return deepFreezeDataInternal(value, new WeakSet<object>());
}

const rejectReadonlyMapMutation = (): never => {
  throw new TypeError('Cannot mutate readonly Map');
};

export function createImmutableReadonlyMap<K, V>(
  entries: Iterable<readonly [K, V]>,
): ReadonlyMap<K, V> {
  const visited = new WeakSet<object>();
  const backing = new Map<K, V>();
  for (const [key, value] of entries) {
    backing.set(
      deepFreezeDataInternal(key, visited),
      deepFreezeDataInternal(value, visited),
    );
  }

  const exposed = Object.create(Map.prototype) as Map<K, V>;
  const entriesFn = () => backing.entries();

  Object.defineProperties(exposed, {
    size: {
      get: () => backing.size,
      enumerable: false,
      configurable: false,
    },
    get: {
      value: (key: K) => backing.get(key),
      writable: false,
      enumerable: false,
      configurable: false,
    },
    has: {
      value: (key: K) => backing.has(key),
      writable: false,
      enumerable: false,
      configurable: false,
    },
    keys: {
      value: () => backing.keys(),
      writable: false,
      enumerable: false,
      configurable: false,
    },
    values: {
      value: () => backing.values(),
      writable: false,
      enumerable: false,
      configurable: false,
    },
    entries: {
      value: entriesFn,
      writable: false,
      enumerable: false,
      configurable: false,
    },
    [Symbol.iterator]: {
      value: entriesFn,
      writable: false,
      enumerable: false,
      configurable: false,
    },
    forEach: {
      value: (
        callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void,
        thisArg?: unknown,
      ): void => {
        if (typeof callbackfn !== 'function') {
          throw new TypeError('Map.prototype.forEach callback must be a function');
        }
        backing.forEach((value, key) => {
          callbackfn.call(thisArg, value, key, exposed);
        });
      },
      writable: false,
      enumerable: false,
      configurable: false,
    },
    set: {
      value: rejectReadonlyMapMutation,
      writable: false,
      enumerable: false,
      configurable: false,
    },
    delete: {
      value: rejectReadonlyMapMutation,
      writable: false,
      enumerable: false,
      configurable: false,
    },
    clear: {
      value: rejectReadonlyMapMutation,
      writable: false,
      enumerable: false,
      configurable: false,
    },
    getOrInsert: {
      value: rejectReadonlyMapMutation,
      writable: false,
      enumerable: false,
      configurable: false,
    },
    getOrInsertComputed: {
      value: rejectReadonlyMapMutation,
      writable: false,
      enumerable: false,
      configurable: false,
    },
    [Symbol.toStringTag]: {
      value: 'ReadonlyMap',
      writable: false,
      enumerable: false,
      configurable: false,
    },
  });

  return Object.freeze(exposed);
}
