# Multi-session / multi-agent workflow

## When starting
1. Read `PROGRESS.md` (find `TODO` tasks with no pending dependency).
2. Read `CONVENTIONS.md`, then the code of everything the task touches: only the code is used as reference (`DECISIONS.md` and `ARCHITECTURE.md` are records kept in line with it, not a source; when they contradict the code, the code is right and they are fixed).
3. Claim the task: set its status to `DOING` and fill in `Owner` (e.g. `session-2026-09-30-a`).

## While working
- Work on one task at a time; respect the files listed in the task to avoid conflicts between parallel agents.
- Tasks from different phases can only run in parallel if they do not share files (`Files` column).
- Every change must put performance and low use of hardware first; any UI or design change (styles, animations, visual effects, components) follows the rules of **Performance first** in `CONVENTIONS.md` (no infinite animation, only `transform`/`opacity`, no filter/blur/mask, no decorative JavaScript work).
- New decision or change of direction → new entry in `DECISIONS.md`.
- New yt-dlp error mapped → `ERRORS.md`.

## When finishing
1. Run the checks from `CONVENTIONS.md` (tsc, eslint, vitest) and, for any UI/design change, verify that it keeps the interface light (no new loop, filter, blur or mask; see **Performance first** in `CONVENTIONS.md`).
2. Mark the task `DONE` in `PROGRESS.md` with a handoff note (what was done, what is missing, pitfalls).
3. Append an entry to `LOG.md` (date, owner, summary, files).

## Allowed statuses
`TODO` · `DOING` · `BLOCKED` (explain why) · `DONE`

## Suggested parallelization
- Phase 2: `ytdlpArgsBuilder`, `progressParser`, `errorMapper` and the stores are independent → separate agents.
- Phase 4: UI components are independent once Phase 3 is done (preload contract closed).
