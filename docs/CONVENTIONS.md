# Conventions

## Code
- Strict TypeScript; no unnecessary `any`; types/interfaces in `src/shared/` (or a dedicated types file), never inline when an interface fits.
- Arrow functions always use a block body with an explicit `return` (no implicit returns).
- Conditionals always use `{}` (avoid `if (x) return y;`).
- Small, focused functions; extract when one takes on too many responsibilities; no duplication.
- No comments in the code (any file type): names, types and small functions carry the meaning. Only these are allowed: legal/license headers, documentation comments of a public API, tool directives (`// prettier-ignore`, `eslint-disable-*`, `@ts-expect-error`, `// @vitest-environment`, `/// <reference>`, shebangs), links to issues/RFCs that explain a constraint the code cannot express, and non-obvious behavior forced by an external dependency. A comment-only body that exists only to satisfy a lint rule (an empty `catch {}`) is tolerated.
- Only the code is used as reference: every check (behavior, rules, architecture, constants, file names, flags) is made in the code, never in the documentation. When a document contradicts the code, the code is right and the document is fixed.
- Modify only what the task requires; out-of-scope observations go in notes, untouched.
- No two files in a folder may differ only in casing (`MangaSearch.tsx` and `mangaSearch.ts`): it is fine on Linux and breaks the build on Windows (found in 0.21.3).

## Performance first (mandatory for every change)
Pullwave has one interface, the light one: there is no visual mode to switch and no setting for it. Every implementation, of any kind (UI, CSS, React, main process, services, scripts), must put performance and low use of hardware (CPU, GPU, memory, disk, network) first. When a choice trades a visual or a convenience for hardware cost, the cheaper option wins.

For the interface this means:
1. **No infinite animation.** Only short animations that play once (an entrance, a press, a section icon), and only the loading spinners that turn while something loads.
2. **Animate only `transform` and `opacity`** (and colours in short transitions). Never animate `width`/`height`/`top`/`left` for a decorative effect, `box-shadow`, `filter`, `background-position` or `mask`.
3. **No `backdrop-filter`, no `filter`/`drop-shadow`, no `mask-image`, no `mix-blend-mode`** anywhere. A glow is at most one still `box-shadow`; a "glass" surface is a solid or translucent `color-mix` background.
4. **No decorative JavaScript work**: no `requestAnimationFrame` loop, pointer tracking (parallax, tilt, halo), ripple, particle/confetti burst, counter that counts up, flying element or View Transition. Data is shown in its final state at once.
5. **No animation library** in the renderer (`motion`, `canvas-confetti` and the like were removed); a light effect is plain CSS.
6. Effects are still welcome when they are cheap: a fade of a new section or a toast, a short `transform` on hover or on the active icon, a still gradient, a static outline. If an effect cannot be made cheap, it is left out.

## Tests
- Every module has a complete test: definition, every if/else, loops, calls with exact parameters, success, failure and edge cases.
- Unit **and** e2e are both evaluated whenever production code changes.
- Any UI/design change that adds an animation or a visual effect must be tested to prove it stays light: it plays once (or is a loading spinner), animates only `transform`/`opacity`, and uses no filter, blur or mask (the CSS tests of `test/renderer/theme/` and `test/e2e/lightweight-ui.e2e-spec.ts` check this).
- e2e: verify the result/status, relevant headers (if HTTP) and the full payload/shape.
- Assertions use concrete values (`toEqual`, `toMatchObject`); no `any`/`expect.anything()` (exception: `expect.any(Date)`).
- `describe`/`it` names and test comments are written in **English**.

## Mandatory verification at the end of any task
```
npx tsc --noEmit --project tsconfig.json
npx eslint src/ test/ --max-warnings=0
npx vitest run
```
Fix everything before considering the task done.

## Screenshots
- `docs/screenshots` is made by `npm run screenshots` (`scripts/screenshots`, D-144): invented titles, fake programs and servers, a temporary user-data folder. Never take them from an installed app. After a change of design, run it again and look at every image.

## Git
- Commit messages in English; no AI attribution in any file, commit or PR.
- Never push or deploy without explicit confirmation.

## Confirmations
Before deleting files, overwriting on a large scale, removing dependencies or making irreversible external calls: list the impact and ask for an explicit "yes".

## Final summary of each task
Files changed · what changed (one line per file) · files intentionally left untouched · follow-ups.
