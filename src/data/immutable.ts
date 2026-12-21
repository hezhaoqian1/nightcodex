/**
 * Determinism-hardening immutability primitives for exported `src/data/**` singletons.
 *
 * - `deepFreezeData`: cycle-safe recursive `Object.freeze` for plain objects and arrays.
 * - `createImmutableReadonlyMap`: slotless `ReadonlyMap` wrapper (`Object.create(Map.prototype)`)
 *   with a private closure-scoped `Map` backing, non-writable/non-configurable descriptors,
 *   throwing mutator traps, and immunity to `Map.prototype.{set,delete,clear}.call(...)` bypasses.
 */

const MAP_SIZE_GETTER = Object.getOwnPropertyDescriptor(Map.prototype, 'size')?.get;
const SET_SIZE_GETTER = Object.getOwnPropertyDescriptor(Set.prototype, 'size')?.get;

function isGenuineMapOrSet(obj: object): boolean {
  if (MAP_SIZE_GETTER !== undefined) {
    try {
      MAP_SIZE_GETTER.call(obj);
      return true;
    } catch {
      // Not a genuine Map with [[MapData]] internal slot
    }
  }
  if (SET_SIZE_GETTER !== undefined) {
    try {
      SET_SIZE_GETTER.call(obj);
      return true;
    } catch {
      // Not a genuine Set with [[SetData]] internal slot
    }
  }
  return false;
}

function deepFreezeDataInternal<T>(value: T, visited: WeakSet<object>): T {
  const stack: unknown[] = [value];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === null || typeof current !== 'object') {
      continue;
    }
    const obj = current as object;
    if (visited.has(obj)) {
      continue;
    }
    visited.add(obj);

    // Unspoofable internal-slot checks (never invoke getPrototypeOf or Symbol.hasInstance)
    if (ArrayBuffer.isView(obj) || isGenuineMapOrSet(obj)) {
      continue;
    }

    let keys: (string | symbol)[];
    let isArr: boolean;
    try {
      isArr = Array.isArray(obj);
      keys = Reflect.ownKeys(obj);
    } catch {
      continue;
    }

    for (let i = keys.length - 1; i >= 0; i -= 1) {
      const key = keys[i]!;
      if (isArr && key === 'length') {
        continue;
      }
      let desc: PropertyDescriptor | undefined;
      try {
        desc = Object.getOwnPropertyDescriptor(obj, key);
      } catch {
        continue;
      }
      if (desc !== undefined && 'value' in desc && desc.value !== null && typeof desc.value === 'object') {
        stack.push(desc.value);
      }
    }

    try {
      if (!Object.isFrozen(obj)) {
        Object.freeze(obj);
      }
    } catch {
      // Revoked Proxy or hostile preventExtensions/isFrozen trap: fail safely.
    }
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
