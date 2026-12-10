/**
 * Shared CSS structural & visual-redline auditor for `src/ui/styles.css`.
 *
 * Single source of truth imported by both:
 * - `tests/r65-c-defensive-and-ux-polish.test.ts`
 * - `tests/onboard-audit-r1-boundary-fixes.test.ts`
 */

export interface CssBraceBalanceResult {
  readonly balanced: boolean;
  readonly finalDepth: number;
  readonly firstErrorOffset: number | null;
  readonly reason: string | null;
}

export interface CssRedlineAuditResult {
  readonly fontScaleTokenCount: number;
  readonly fontSizeDeclCount: number;
  readonly fontShorthandDeclCount: number;
  readonly violations: readonly string[];
}

interface ParsedCssDeclaration {
  readonly prop: string;
  readonly rawValue: string;
  readonly rawDecl: string;
  readonly isRootRule: boolean;
}

const FONT_SHORTHAND_PREFIX_RE =
  /^(?:normal|italic|oblique|small-caps|bold|bolder|lighter|[1-9]\d{0,2}|1000|ultra-condensed|extra-condensed|condensed|semi-condensed|semi-expanded|expanded|extra-expanded|ultra-expanded)$/i;

// Symmetric 3/4/6/8-digit pure black/white hex tokens (#000, #fff, #0000..#000f, #fff0..#ffff, #000000..#000000ff, #ffffff..#ffffffff)
const PURE_BLACK_WHITE_HEX_RE =
  /#(?:000[0-9a-f]?|fff[0-9a-f]?|000000(?:[0-9a-f]{2})?|ffffff(?:[0-9a-f]{2})?)(?![0-9a-f])/gi;

// Pure black (0,0,0 / 0%,0%,0%) or pure white (255,255,255 / 100%,100%,100%) in rgb()/rgba() (comma or CSS Color 4 space/slash syntax)
const PURE_BLACK_WHITE_RGB_RE =
  /\brgba?\s*\(\s*(?:(?:0+(?:\.0+)?%?)\s*(?:,\s*|\s+)(?:0+(?:\.0+)?%?)\s*(?:,\s*|\s+)(?:0+(?:\.0+)?%?)|(?:255(?:\.0+)?|100(?:\.0+)?%)\s*(?:,\s*|\s+)(?:255(?:\.0+)?|100(?:\.0+)?%)\s*(?:,\s*|\s+)(?:255(?:\.0+)?|100(?:\.0+)?%))(?:\s*(?:,|\/)\s*[^)]+)?\s*\)/gi;

/**
 * Strips CSS block comments (`/* ... *\/`) and empties quoted string literals
 * (`"..."` / `'...'`) in a single CSS-lexer-ordered pass so braces, semicolons,
 * or tokens inside comments/strings cannot confuse structural or regex audits.
 */
export function stripCssCommentsAndStrings(css: string): string {
  const out: string[] = [];
  let i = 0;
  const len = css.length;
  while (i < len) {
    const ch = css[i]!;
    if (ch === '/' && i + 1 < len && css[i + 1] === '*') {
      i += 2;
      while (i < len && !(css[i] === '*' && i + 1 < len && css[i + 1] === '/')) {
        i += 1;
      }
      if (i + 1 < len) {
        i += 2;
      }
      out.push(' ');
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out.push(quote);
      i += 1;
      while (i < len) {
        const inner = css[i]!;
        if (inner === '\\') {
          i += i + 2 < len && css[i + 1] === '\r' && css[i + 2] === '\n' ? 3 : 2;
          continue;
        }
        if (inner === quote) {
          out.push(quote);
          i += 1;
          break;
        }
        if (inner === '\n' || inner === '\r') {
          break;
        }
        i += 1;
      }
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join('');
}

/**
 * Checks CSS brace balance on an already comment-and-string-stripped CSS string.
 */
export function checkStrippedCssBraceBalance(stripped: string): CssBraceBalanceResult {
  let depth = 0;
  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i];
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth < 0) {
        return {
          balanced: false,
          finalDepth: depth,
          firstErrorOffset: i,
          reason: `Unbalanced closing brace at stripped offset ${i}`,
        };
      }
    }
  }
  if (depth !== 0) {
    return {
      balanced: false,
      finalDepth: depth,
      firstErrorOffset: stripped.length,
      reason: `Unclosed CSS brace (remaining depth ${depth})`,
    };
  }
  return {
    balanced: true,
    finalDepth: 0,
    firstErrorOffset: null,
    reason: null,
  };
}

/**
 * Checks CSS brace balance on comment-and-string-stripped CSS so braces inside
 * comments or quoted strings (e.g. `content: "}"`) do not confuse balance checking.
 */
export function checkCssBraceBalance(css: string): CssBraceBalanceResult {
  return checkStrippedCssBraceBalance(stripCssCommentsAndStrings(css));
}

function splitTopLevelSelectorList(selectorList: string): readonly string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let start = 0;
  for (let i = 0; i < selectorList.length; i += 1) {
    const ch = selectorList[i]!;
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === ',' && depthParen === 0 && depthBracket === 0) {
      parts.push(selectorList.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(selectorList.slice(start));
  return parts;
}

function selectorTargetsRoot(selectorList: string, parentIsRoot = false): boolean {
  const parts = splitTopLevelSelectorList(selectorList);
  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (part.length === 0 || part.startsWith('@')) {
      continue;
    }
    let depthParen = 0;
    let depthBracket = 0;
    let lastCombinatorIdx = -1;
    for (let i = 0; i < part.length; i += 1) {
      const ch = part[i]!;
      if (ch === '(') depthParen += 1;
      else if (ch === ')') depthParen = Math.max(0, depthParen - 1);
      else if (ch === '[') depthBracket += 1;
      else if (ch === ']') depthBracket = Math.max(0, depthBracket - 1);
      else if (depthParen === 0 && depthBracket === 0 && /[\s>+~]/.test(ch)) {
        lastCombinatorIdx = i;
      }
    }
    const subject = part.slice(lastCombinatorIdx + 1).trim();
    if (subject.length === 0) {
      continue;
    }

    let topLevelSubject = '';
    const nestedPseudoArgs: string[] = [];
    let pDepth = 0;
    let bDepth = 0;
    let i = 0;
    while (i < subject.length) {
      const ch = subject[i]!;
      if (pDepth === 0 && bDepth === 0) {
        if (ch === ':' && (i === 0 || subject[i - 1] !== ':')) {
          const pseudoMatch = /^:(?:is|where|matches)\(/i.exec(subject.slice(i));
          if (pseudoMatch) {
            const argStart = i + pseudoMatch[0].length;
            let scan = argStart;
            let nestedParen = 1;
            while (scan < subject.length && nestedParen > 0) {
              const innerCh = subject[scan]!;
              if (innerCh === '(') nestedParen += 1;
              else if (innerCh === ')') nestedParen -= 1;
              scan += 1;
            }
            const argEnd = nestedParen === 0 ? scan - 1 : scan;
            nestedPseudoArgs.push(subject.slice(argStart, argEnd));
            topLevelSubject += `${pseudoMatch[0]})`;
            i = scan;
            continue;
          }
        }
        if (ch === '(') {
          pDepth = 1;
          topLevelSubject += '(';
        } else if (ch === '[') {
          bDepth = 1;
          topLevelSubject += '[';
        } else {
          topLevelSubject += ch;
        }
      } else {
        if (ch === '(') pDepth += 1;
        else if (ch === ')') {
          pDepth = Math.max(0, pDepth - 1);
          if (pDepth === 0 && bDepth === 0) topLevelSubject += ')';
        } else if (ch === '[') bDepth += 1;
        else if (ch === ']') {
          bDepth = Math.max(0, bDepth - 1);
          if (pDepth === 0 && bDepth === 0) topLevelSubject += ']';
        }
      }
      i += 1;
    }

    if (
      /^html(?=$|[.#:\[)])/i.test(topLevelSubject) ||
      /(?:^|[^:]):root(?=$|[.#:\[)])/i.test(topLevelSubject) ||
      (parentIsRoot && /^&(?=$|[.#:\[)])/.test(topLevelSubject))
    ) {
      return true;
    }
    for (const innerArg of nestedPseudoArgs) {
      if (selectorTargetsRoot(innerArg, parentIsRoot)) {
        return true;
      }
    }
  }
  return false;
}

function parseDeclarations(strippedCss: string): readonly ParsedCssDeclaration[] {
  const declarations: ParsedCssDeclaration[] = [];
  const blockStack: Array<{ readonly isRootRule: boolean }> = [];
  let buffer = '';
  let parenDepth = 0;

  const flushDeclaration = (rawSegment: string): void => {
    const trimmed = rawSegment.trim();
    if (trimmed.length === 0 || trimmed.startsWith('@')) {
      return;
    }
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) {
      return;
    }
    const rawProp = trimmed.slice(0, colonIdx).trim();
    const prop = rawProp.startsWith('--') ? rawProp : rawProp.toLowerCase();
    const rawValue = trimmed.slice(colonIdx + 1).trim();
    const top = blockStack[blockStack.length - 1];
    declarations.push({
      prop,
      rawValue,
      rawDecl: trimmed,
      isRootRule: top?.isRootRule ?? false,
    });
  };

  for (let i = 0; i < strippedCss.length; i += 1) {
    const ch = strippedCss[i]!;
    if (ch === '(') {
      parenDepth += 1;
      buffer += ch;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      buffer += ch;
      continue;
    }
    if (ch === ';' && parenDepth === 0) {
      flushDeclaration(buffer);
      buffer = '';
      continue;
    }
    if (ch === '{' && parenDepth === 0) {
      const header = buffer.trim();
      const parentIsRoot = blockStack[blockStack.length - 1]?.isRootRule ?? false;
      const isRootRule = header.startsWith('@')
        ? parentIsRoot && /^@(?:media|supports|layer|container|starting-style)\b/i.test(header)
        : selectorTargetsRoot(header, parentIsRoot);
      blockStack.push({ isRootRule });
      buffer = '';
      continue;
    }
    if (ch === '}' && parenDepth === 0) {
      flushDeclaration(buffer);
      buffer = '';
      if (blockStack.length > 0) {
        blockStack.pop();
      }
      continue;
    }
    buffer += ch;
  }
  flushDeclaration(buffer);

  return declarations;
}

function extractFontShorthandSizeToken(rawExpr: string): string | null {
  const rawValue = rawExpr.replace(/\s*!important\s*$/i, '').trim();
  if (/^(?:inherit|initial|unset|revert|revert-layer)$/i.test(rawValue)) {
    return null;
  }
  const tokens =
    rawValue.match(/(?:var\([^)]*\)|calc\([^)]*\)|clamp\([^)]*\)|"[^"]*"|'[^']*'|\S+)/gi) ?? [];
  let idx = 0;
  while (idx < tokens.length && FONT_SHORTHAND_PREFIX_RE.test(tokens[idx]!)) {
    idx += 1;
  }
  const rawSizeToken = tokens[idx] ?? '';
  return rawSizeToken.split('/')[0] ?? '';
}

export function auditStylesCssRedlines(css: string, preStripped?: string): CssRedlineAuditResult {
  const violations: string[] = [];
  const stripped = preStripped ?? stripCssCommentsAndStrings(css);

  // 0. Brace balance on comment-and-string-stripped CSS
  const braceCheck = checkStrippedCssBraceBalance(stripped);
  if (!braceCheck.balanced && braceCheck.reason !== null) {
    violations.push(braceCheck.reason);
  }

  const declarations = parseDeclarations(stripped);
  const fontScaleTokenMinPx = new Map<string, number>();

  // 1. Validate EVERY --nc-fs-* token definition & redefinition (including inside @media blocks)
  for (const decl of declarations) {
    if (!/^--nc-fs-[a-z0-9-]+$/i.test(decl.prop)) {
      continue;
    }
    const rawValue = decl.rawValue.replace(/\s*!important\s*$/i, '').trim();
    const literalMatch = /^([0-9]*\.?[0-9]+)(px|rem)$/i.exec(rawValue);
    if (!literalMatch) {
      violations.push(`Non-px/rem typography token ${decl.prop}: ${decl.rawDecl}`);
      continue;
    }
    const value = Number(literalMatch[1]);
    const unit = literalMatch[2]!.toLowerCase();
    if (unit === 'px' && value < 12) {
      violations.push(`Typography token ${decl.prop} below 12px floor: ${decl.rawDecl}`);
      continue;
    }
    if (unit === 'rem' && value < 0.75) {
      violations.push(`Typography token ${decl.prop} below 0.75rem floor: ${decl.rawDecl}`);
      continue;
    }
    const pxEquivalent = unit === 'px' ? value : value * 16;
    const prevMin = fontScaleTokenMinPx.get(decl.prop);
    fontScaleTokenMinPx.set(
      decl.prop,
      prevMin === undefined ? pxEquivalent : Math.min(prevMin, pxEquivalent),
    );
  }

  const validateSizeExpr = (rawExpr: string, context: string): void => {
    const rawValue = rawExpr.replace(/\s*!important\s*$/i, '').trim();
    const literalMatch = /^([0-9]*\.?[0-9]+)(px|rem)$/i.exec(rawValue);
    if (literalMatch) {
      const value = Number(literalMatch[1]);
      const unit = literalMatch[2]!.toLowerCase();
      if (unit === 'px' && value < 12) {
        violations.push(`${context} below 12px floor: ${rawValue}`);
      } else if (unit === 'rem' && value < 0.75) {
        violations.push(`${context} below 0.75rem floor: ${rawValue}`);
      }
      return;
    }
    const varMatch =
      /^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([0-9]*\.?[0-9]+)(px|rem))?\s*\)$/i.exec(rawValue);
    if (!varMatch) {
      violations.push(`Unsupported or unchecked ${context}: ${rawValue}`);
      return;
    }
    const tokenName = varMatch[1]!;
    if (!fontScaleTokenMinPx.has(tokenName)) {
      violations.push(`Unchecked ${context} token var(${varMatch[1]!}): ${rawValue}`);
    }
    if (varMatch[2] && varMatch[3]) {
      const fbValue = Number(varMatch[2]);
      const fbUnit = varMatch[3].toLowerCase();
      if (fbUnit === 'px' && fbValue < 12) {
        violations.push(`${context} fallback below 12px floor: ${rawValue}`);
      } else if (fbUnit === 'rem' && fbValue < 0.75) {
        violations.push(`${context} fallback below 0.75rem floor: ${rawValue}`);
      }
    }
  };

  // Validate html / :root font-size floor (>= 16px / >= 100% / >= 1rem / >= 1em) so 0.75rem stays >= 12px
  const validateRootSizeExpr = (rawExpr: string, context: string): void => {
    const rawValue = rawExpr.replace(/\s*!important\s*$/i, '').trim();
    const literalMatch = /^([0-9]*\.?[0-9]+)(px|%|rem|em)$/i.exec(rawValue);
    if (literalMatch) {
      const value = Number(literalMatch[1]);
      const unit = literalMatch[2]!.toLowerCase();
      if (unit === 'px' && value < 16) {
        violations.push(`Root ${context} below 16px floor: ${rawValue}`);
      } else if (unit === '%' && value < 100) {
        violations.push(`Root ${context} below 100% floor: ${rawValue}`);
      } else if ((unit === 'rem' || unit === 'em') && value < 1) {
        violations.push(`Root ${context} below 1${unit} floor: ${rawValue}`);
      }
      return;
    }
    const varMatch =
      /^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([0-9]*\.?[0-9]+)(px|%|rem|em))?\s*\)$/i.exec(rawValue);
    if (!varMatch) {
      violations.push(`Unsupported or unchecked root ${context}: ${rawValue}`);
      return;
    }
    const tokenName = varMatch[1]!;
    const tokenMinPx = fontScaleTokenMinPx.get(tokenName);
    if (tokenMinPx === undefined) {
      violations.push(`Unchecked root ${context} token var(${varMatch[1]!}): ${rawValue}`);
    } else if (tokenMinPx < 16) {
      violations.push(
        `Root ${context} token var(${varMatch[1]!}) (${tokenMinPx}px) below 16px floor: ${rawValue}`,
      );
    }
    if (varMatch[2] && varMatch[3]) {
      const fbValue = Number(varMatch[2]);
      const fbUnit = varMatch[3].toLowerCase();
      if (fbUnit === 'px' && fbValue < 16) {
        violations.push(`Root ${context} fallback below 16px floor: ${rawValue}`);
      } else if (fbUnit === '%' && fbValue < 100) {
        violations.push(`Root ${context} fallback below 100% floor: ${rawValue}`);
      } else if ((fbUnit === 'rem' || fbUnit === 'em') && fbValue < 1) {
        violations.push(`Root ${context} fallback below 1${fbUnit} floor: ${rawValue}`);
      }
    }
  };

  // 2 & 3. Validate EVERY font-size and font shorthand declaration
  let fontSizeDeclCount = 0;
  let fontShorthandDeclCount = 0;
  for (const decl of declarations) {
    if (decl.prop === 'font-size') {
      fontSizeDeclCount += 1;
      if (decl.isRootRule) {
        validateRootSizeExpr(decl.rawValue, `font-size (${decl.rawDecl})`);
      } else {
        validateSizeExpr(decl.rawValue, `font-size (${decl.rawDecl})`);
      }
    } else if (decl.prop === 'font') {
      fontShorthandDeclCount += 1;
      const sizeToken = extractFontShorthandSizeToken(decl.rawValue);
      if (sizeToken === null) {
        continue;
      }
      if (decl.isRootRule) {
        validateRootSizeExpr(sizeToken, `font shorthand (${decl.rawDecl})`);
      } else {
        validateSizeExpr(sizeToken, `font shorthand (${decl.rawDecl})`);
      }
    }
  }

  // 4. Reject symmetric 3/4/6/8-digit pure black/white hex tokens & pure black/white rgb()/rgba()
  for (const match of stripped.matchAll(PURE_BLACK_WHITE_HEX_RE)) {
    violations.push(`Forbidden pure black/white hex: ${match[0]}`);
  }
  for (const match of stripped.matchAll(PURE_BLACK_WHITE_RGB_RE)) {
    violations.push(`Forbidden pure black/white rgb/rgba: ${match[0]}`);
  }

  // 5. Reject ANY blur( usage (both filter: and backdrop-filter:)
  for (const match of stripped.matchAll(/\bblur\s*\(/gi)) {
    violations.push(`Forbidden blur() call: ${match[0]}`);
  }

  // 6. Reject forbidden star symbol anywhere in stylesheet (including comments/strings)
  if (css.includes('\u2605')) {
    violations.push('Forbidden star glyph (U+2605)');
  }

  return {
    fontScaleTokenCount: fontScaleTokenMinPx.size,
    fontSizeDeclCount,
    fontShorthandDeclCount,
    violations,
  };
}
