# React Compiler trial

The compiler is opt-in at build time via `MATCHAT_REACT_COMPILER=1`; normal
builds remain unchanged. Install dependencies and run `MATCHAT_REACT_COMPILER=1
npx next build` to reproduce. Switching it on requires a new build, not merely a
runtime environment change.

A local trial on 2026-11-13 with Next 16.4.6 and React 19.2.8 completed an
optimized production build and TypeScript validation. Static chunks occupied
about 3.7 MB versus 3.3 MB in a subsequent non-compiler build. Compilation was
65 seconds versus 17.8 seconds, but these were sequential builds with different
cache states, so the timings are **not** a reliable benchmark. Both builds logged
missing local database/auth configuration; no production database was used.

This establishes build compatibility, not a runtime speedup or complete browser
coverage. Before enabling by default, compare cold builds and representative
interaction profiles (long conversations, music and games), and run browser
regression tests against both builds. Roll back by unsetting the variable and
rebuilding.
