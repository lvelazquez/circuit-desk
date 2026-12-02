# Contributing

Thanks for helping. Bug reports, format findings and pull requests are all welcome.

## Setup

Node.js 22.18 or later (see `.nvmrc`), then:

```sh
npm install
npm run typecheck
npm test
npm run app        # build and open the app
npm run app:smoke  # drive the real app on a synthetic project (needs a desktop session)
```

Tests that need private data (a copy of an SD card, Ableton Live, a CIRCUIT-HACKS clone) skip themselves when it is missing; the README lists the environment variables that turn them on.

## Ground rules

- **Evidence over guesses.** Every `.ncs` field the app reads lives in `packages/ncs/src/registry.ts` with a status (`verified`, `partial`, `unknown`) and its evidence. Raise a status only with evidence: a device save diff, a MIDI recording, or a survey of real projects. Say which in the registry entry.
- **Edits only change what they mean to.** Edits go through `packages/ncs/src/edit.ts` / `settings.ts`, which validate ranges, and every edit is undoable. The app never overwrites the original project or anything on a card.
- **Devices are read-only by default.** Anything that sends to a Circuit sends only allowlisted messages (`packages/patch/src/device.ts`, `transfer.ts`), dry-runs by default and needs an explicit `--yes`. One exception: File › Switch Firmware… opens CIRCUIT-HACKS' own installer page (the user's copy) in a separate window, the only one allowed SysEx, with the app's MIDI output paused; the app itself builds and sends no firmware (`app/electron/installer.ts`).
- **No proprietary data in the repo.** No firmware, firmware-derived tables, wavetables, factory samples, patches, projects, manuals or recordings. Tests use synthetic projects (`packages/ncs/src/testing.ts`). Local tools may read such files from your own machine, but never commit their output.
- **TypeScript strict**, design tokens over literals in the app (`app/src/tokens.css`), keyboard access and reduced motion for every UI change.
- **Commits:** one subject line in conventional-commit form, e.g. `fix(ncs): Read the swing sync rate as a step count`.

## Where to start

See "Where to start reading" in the README, and `docs/PLAN.md` for what is planned and why.
