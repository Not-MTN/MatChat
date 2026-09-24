# Estates / Monopoly playability review — 2026-09-24

## Findings and changes

- **Missing remote moves:** the shared SSE client's generic cross-instance fallback invalidated chat/message queries but not game queries. It now invalidates mounted games and game lists too. A stream-ready transition also reconciles games, covering truncated replay after disconnects. No game timer or new stream was added.
- **Response races:** game GETs now consume the query cancellation signal and bypass browser caching. Both query reconciliation and mutation cache writes reject lower move counts, and reject older lifecycle timestamps at equal move counts.
- **Dice:** the former animation faded/scaled the cube from zero rather than visibly rolling it. Cubes now tumble through multiple rotations and land at the authoritative face. The animation key is the roll event, not the latest arbitrary log event: purchases and bids no longer replay a roll. The second die is staggered; reduced-motion CSS still applies. A caption names the roller, total, and doubles.
- **Ownership:** printed property-set bands remain unchanged. A separate player-colored inset outline, larger mascot badge, accessible owner name, and player-rail deed buttons identify ownership. Rail/utility bands are neutral rather than using unrelated player colors. Mortgages are included in accessible labels. Player rows also name their current board location.
- **Controls:** removed duplicate Buy/End and ambiguous global build actions. Manage properties opens the portfolio; construction is selected-property-specific. The inspector no longer silently builds on some other eligible deed. Trade navigation is disabled when unavailable. Changing tabs clears unrelated panels; tile selection opens the mobile inspector. The end phase now says to manage/end rather than to roll.
- **Context:** the inspector defaults to the offered/auctioned or last-landed space, not the most expensive property. The read-only Settings tab is now Rules, with actual configured auctions, even-building, jail, parking and ending behavior. Cards (which opened the log) is now Activity.

## Rules and interface research

This was a code audit and desk review, not hands-on competitive playtesting. Useful references:

- [1](https://www.dicebreaker.com/games/monopoly/how-to/how-to-play-monopoly): buying vs auctioning, complete-set building, even construction, mortgage and trade rules. These support explicit phase actions and keeping set colors distinct from ownership.
- [2](https://en.wikipedia.org/wiki/Monopoly_(game)): classic rules, including jail, doubles, auctions and property management. Classic Monopoly permits some management between other players' turns; this engine deliberately serializes actions by actor.
- [3](https://www.gamevgames.com/game/richup-io): Richup interface/gameplay overview describes property upgrades, live trades and private lobbies. Clear portfolio access and discoverable trading are useful patterns; this is a third-party description, not a claim of personally testing Richup.

This remains MatChat's original Estates ruleset, not a claim of exact Hasbro rules compliance. No engine economics or game outcomes were changed in this pass. Existing intentional differences include sequential auctions, own-turn management, original maps/cards, and configurable endings. Bank-creditor liquidation, finite building supply, mortgage-transfer interest, and precise speed-die variants deserve a separate compatibility audit before advertising official-rule parity. Rules UI describes existing behavior rather than silently changing running games.

## Verification

- `npm run verify`: 3,362 checks passed (engine/session harness).
- `npm run verify:ui`: regression coverage added for SSE connection/reconnection, targeted game frames, cross-instance fallback, out-of-order responses, owner labels/colors, end-turn prompts, mobile inspector opening, and accidental fallback building.
- `npm run typecheck`: passed.
- ESLint on changed TypeScript files: passed.
- `git diff --check`: passed.

The SSE tests drive the actual client listeners using a simulated EventSource; these are not a substitute for a deployed two-browser soak. No real-browser visual/layout or multi-device test was completed in this pass. Especially validate a phone reconnecting after sleep, proxy buffering, reduced motion, eight-seat density, and overlapping moves on two deployed instances before calling the game production-polished. Existing token transitions interpolate between authoritative positions; replaying every intermediate tile/card movement through a queued animation timeline remains future work.


## Follow-up: useful navigation panels

- Rules and Activity now replace unrelated inspector/summary content instead of being buried underneath it.
- Properties opens directly to a portfolio, supports switching between every player's holdings, and opens rent inspection from deed names. Other players' and finished-game portfolios are read-only; off-turn management is explained.
- Trade remains navigable when unavailable and explains the current restriction (off-turn, current phase, eliminated/spectating, or finished). Legal trades still open the composer. An obsolete open draft no longer hides a live incoming offer when the phase changes.
- Activity and final portfolios remain available after the game ends. Recent-history retention is explicit rather than implying a full permanent transcript.
- Navigation buttons expose selected state; Board/back/inspector-close and toolbar shortcuts use consistent panel behavior.
- Verification: 1,380 UI checks passed, including ten new navigation assertions; TypeScript and touched-file ESLint passed. This follow-up does not claim real-browser layout testing.
