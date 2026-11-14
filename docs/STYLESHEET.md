# The stylesheet

`app/globals.css` is the entry point and stays the entry point: Tailwind v4's
`@import "tailwindcss"`, then the `@theme` token block, then the base layer, then
the app's own rules. What changed in wave 7 is that it is no longer the only
file.

## Why a split, and why not cascade layers

`app/styles/games.css` holds the games chrome — the Estates city, the tables,
the racks, the dice, 2,545 lines of it. It sits at the same cascade level as the
rest of the app's rules and is pulled in with a plain `@import "./styles/games.css";`
at the end of `globals.css`.

The tempting version of this job is "wrap the sections in `@layer` and prune the
dead rules". Both are wrong here:

- **Layers change the winner.** Every existing override in those 2,545 lines is a
  plain class selector at one level of specificity, and a good number of them win
  by *order* — a phone block that comes later, a day-mode block that comes later
  again. Putting them in a layer below or above the utilities would quietly
  reorder those fights, and the failure mode is a board that looks fine on a
  laptop and breaks on a phone at 390 px, which no static check would catch.
- **"Dead" is not decidable from the text.** The games rules are addressed from
  class strings assembled in board components, `data-testid` selectors, and
  `@media` overrides of rules defined hundreds of lines earlier. A regex sweep
  reports plenty of live rules as dead. Pruning on that evidence would delete
  working styles.

So the split is by **subject**, not by cascade semantics: the part of the sheet
that only a `/games` visit ever needs lives in its own file, the chat and
component rules stay in the root sheet, and nothing about which rule wins has
changed.

## Reading the sheet in checks

Anything that inspects CSS (contrast maths, motion budgets, class coverage,
the parse check) must read the whole thing, not the entry file. `ui-verify.ts`
exposes `readStyles()`, which follows `@import "./…"` and concatenates; use it
instead of `readFileSync("app/globals.css")`. `verify.ts` concatenates the root
and games sheets inline where it needs the same view.

If you add another subject sheet, add it to `readStyles()`'s follow rule (it is
automatic for `@import "./…"`) and to the two inline reads in `verify.ts`.
