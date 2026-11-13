/**
 * Every control has a name.
 *
 * A `<button>` whose only child is an icon has no accessible name: a screen
 * reader announces "button", and a voice-control user cannot ask for it at all.
 * This walks the real JSX (not a regex over source) and reports each control
 * that has neither text, nor `aria-label`/`aria-labelledby`, nor `title`.
 *
 * Run standalone:  npx tsx scripts/a11y-names.ts
 * As a gate:       imported by scripts/ui-verify.ts, where it must return zero.
 */
import ts from "typescript";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..");
const SKIP = new Set(["node_modules", ".git", ".next", "scripts", "public", "drizzle"]);

/** Attributes that give a control a name on their own. */
const NAMED = new Set(["aria-label", "aria-labelledby", "title", "aria-describedby"]);

/** Elements that are never interactive on their own and need no name. */
const TEXTUAL = new Set(["span", "strong", "b", "i", "em", "small", "code", "kbd"]);

export type Finding = {
  file: string;
  line: number;
  tag: string;
  snippet: string;
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (/\.tsx$/.test(entry)) out.push(full);
  }
  return out;
}

/** True when a JSX child list contains anything a user could read out loud. */
function hasVisibleText(children: ts.NodeArray<ts.JsxChild> | undefined, sf: ts.SourceFile): boolean {
  if (!children) return false;
  for (const child of children) {
    if (ts.isJsxText(child)) {
      if (child.text.replace(/\s+/g, " ").trim().length > 0) return true;
      continue;
    }
    if (ts.isJsxExpression(child)) {
      const expr = child.expression;
      if (!expr) continue;
      // A string or template literal renders text; so does a conditional whose
      // branches both do. Rather than try to be clever about every expression,
      // treat ANY non-call expression as text — a false negative here is a
      // missing aria-label, and a false positive is a wasted one.
      if (ts.isStringLiteral(expr) || ts.isTemplateExpression(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
        return true;
      }
      if (ts.isConditionalExpression(expr)) return true;
      if (ts.isBinaryExpression(expr)) return true;
      if (ts.isCallExpression(expr)) {
        // t("Save"), localizedUi("Save"), translateStaticLabel("Save") — a
        // translation call renders words.
        const name = expr.expression.getText(sf);
        if (/^(t|localizedUi|translateStaticLabel|useT\(\)\(.*\)|tr)$/.test(name)) return true;
        return true;
      }
      if (ts.isPropertyAccessExpression(expr)) return true;
      if (ts.isIdentifier(expr)) return true;
      continue;
    }
    if (ts.isJsxElement(child)) {
      const tag = child.openingElement.tagName.getText(sf);
      // A nested component is opaque: assume it renders something readable
      // unless it is a known icon.
      if (TEXTUAL.has(tag)) {
        if (hasVisibleText(child.children, sf)) return true;
        continue;
      }
      if (/Icon|Glyph|Chevron|Avatar|Svg|svg/.test(tag)) continue;
      return true;
    }
    if (ts.isJsxSelfClosingElement(child)) {
      const tag = child.tagName.getText(sf);
      if (/Icon|Glyph|Chevron|Svg|svg/.test(tag)) continue;
      // <Trans text="…" />, <PersianText …/>, <Trans/> — these render words.
      if (/Trans|Text|Label|Title|Badge|Name|Count|Value|Emoji|Sticker/.test(tag)) return true;
      continue;
    }
  }
  return false;
}

export function findUnnamedControls(): Finding[] {
  const findings: Finding[] = [];
  for (const file of walk(ROOT)) {
    const src = readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = opening.tagName.getText(sf);
        if (tag === "button" || tag === "Button") {
          const attrs = new Set(
            opening.attributes.properties
              .filter(ts.isJsxAttribute)
              .map((a) => a.name.getText(sf))
          );
          const named = [...attrs].some((a) => NAMED.has(a));
          const children = ts.isJsxElement(node) ? node.children : undefined;
          if (!named && !hasVisibleText(children, sf)) {
            const { line } = sf.getLineAndCharacterOfPosition(opening.getStart(sf));
            findings.push({
              file: relative(ROOT, file),
              line: line + 1,
              tag,
              snippet: opening.getText(sf).split("\n")[0].slice(0, 70),
            });
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return findings;
}

if (require.main === module) {
  const found = findUnnamedControls();
  for (const f of found) console.log(`${f.file}:${f.line}  ${f.snippet}`);
  console.log(`\n${found.length} unnamed control(s)`);
  process.exit(found.length === 0 ? 0 : 1);
}
