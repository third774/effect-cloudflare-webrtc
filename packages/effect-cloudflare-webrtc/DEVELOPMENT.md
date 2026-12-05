# Develop effect-cloudflare-webrtc

The guide to the library is the
[README of the repository](../../README.md). Edit that file, not a
`README.md` in this folder: `pnpm pack` and `pnpm publish` make this
folder's `README.md` from it (`scripts/readme.ts`), and change its relative
links to GitHub links. Git ignores the copy.

The guide to the Effect API is [`docs/effect-api.md`](./docs/effect-api.md).
Edit it when the Effect API changes. The design, the behavior list, and the
decisions are in [`wiki/`](./wiki).

## Design philosophy

The plain client and the Effect client share a design goal. Common tasks
should take little code, and applications with different needs should be
able to use the same low-level operations.

For example, the microphone source handles device selection and mute.
The client only needs a track to push. Most calls can push the microphone's
`broadcastTrack` directly. An application that mixes several microphones
can push the mixed track just as easily, without wrapping it in a source.

## Commands

Run these commands in this folder:

```sh
pnpm build              # dist/, which the app in apps/ imports
pnpm test               # unit tests
pnpm typecheck
pnpm check:format       # oxfmt; `pnpm format` corrects the files
pnpm check:lint         # oxlint
pnpm check:browser      # tests that need a real browser (Playwright)
pnpm live               # push and pull on a real SFU app (needs live/.env, see below)
pnpm size               # the bundle size of each entry point
```

`live/.env` has `SFU_APP_ID` and `SFU_APP_TOKEN` (see `live/.env.example`).
Git ignores it. Run `pnpm setup:realtime` in the repository root to write
it. The script creates an SFU app with the Cloudflare CLI, or uses the one
in the app's `.dev.vars`, and never shows the secret. See
[Set up the SFU app and the TURN key](../../apps/effect-cloudflare-realtime/README.md#set-up-the-sfu-app-and-the-turn-key).
