import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !specifier.endsWith('.ts') &&
      !specifier.endsWith('.js') &&
      !specifier.endsWith('.mjs')
    ) {
      const parentURL = context.parentURL;
      if (parentURL !== undefined) {
        try {
          const tsUrl = new URL(`${specifier}.ts`, parentURL);
          if (existsSync(fileURLToPath(tsUrl))) {
            return { url: tsUrl.href, shortCircuit: true };
          }
          const indexTsUrl = new URL(`${specifier}/index.ts`, parentURL);
          if (existsSync(fileURLToPath(indexTsUrl))) {
            return { url: indexTsUrl.href, shortCircuit: true };
          }
        } catch {
          // Fall through to default Node resolver.
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
