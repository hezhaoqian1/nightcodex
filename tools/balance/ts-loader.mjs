import { statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

function isFile(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

const RELATIVE_SPECIFIER_RE = /^\.\.?(?:$|[/?#])/;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (RELATIVE_SPECIFIER_RE.test(specifier)) {
      const parentURL = context.parentURL;
      if (parentURL !== undefined) {
        try {
          const resolved = new URL(specifier, parentURL);
          if (resolved.protocol === 'file:') {
            const { pathname } = resolved;
            if (
              !pathname.endsWith('.ts') &&
              !pathname.endsWith('.js') &&
              !pathname.endsWith('.mjs')
            ) {
              if (!pathname.endsWith('/')) {
                const tsUrl = new URL(resolved.href);
                tsUrl.pathname = `${pathname}.ts`;
                if (isFile(fileURLToPath(tsUrl))) {
                  return { url: tsUrl.href, shortCircuit: true };
                }
                const indexTsUrl = new URL(resolved.href);
                indexTsUrl.pathname = `${pathname}/index.ts`;
                if (isFile(fileURLToPath(indexTsUrl))) {
                  return { url: indexTsUrl.href, shortCircuit: true };
                }
              } else {
                const indexTsUrl = new URL(resolved.href);
                indexTsUrl.pathname = `${pathname}index.ts`;
                if (isFile(fileURLToPath(indexTsUrl))) {
                  return { url: indexTsUrl.href, shortCircuit: true };
                }
              }
            }
          }
        } catch {
          // Fall through to default Node resolver.
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
