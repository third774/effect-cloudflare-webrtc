# Develop effect-cloudflare-webrtc

The guide to the library is the
[README of the repository](../../README.md). Edit that file, not a
`README.md` in this folder: `pnpm pack` and `pnpm publish` make this
folder's `README.md` from it (`scripts/readme.ts`), and change its relative
links to GitHub links. Git ignores the copy.

The guide to the Effect API is [`docs/effect-api.md`](./docs/effect-api.md).
Edit it when the Effect API changes. The design, the behavior list, and the
decisions are in [`wiki/`](./wiki).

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

## Publish to npm

In the npm settings for `effect-cloudflare-webrtc`, add a
[trusted publisher](https://docs.npmjs.com/trusted-publishers/) for GitHub Actions.
Use owner `third774`, repository `effect-cloudflare-webrtc`, and workflow
filename `publish.yml`. Leave the environment blank and use stage-only
permissions.
If the package does not exist yet, complete npm's initial package setup
before configuring trust. No npm token is needed in GitHub.

In GitHub Settings → Actions → General, allow GitHub Actions to create
pull requests. The version workflow uses the built-in GitHub token.

1. For a library change, run `pnpm changeset` at the repository root.
   Choose the version bump and describe the change for users. Commit the
   generated Markdown file with the change. Skip this for app-only changes.
2. On pushes to `main`, Changesets opens or updates a version pull request
   with the accumulated version bump and changelog. Merge it when ready.
3. After the version PR merges, the workflow on `main` builds the library
   during typechecking, runs unit tests, and stages the packed version on npm.
4. Review and approve the version with 2FA in
   [npm Staged Packages](https://www.npmjs.com/settings/third774/staged-packages).
   Once approved, stable versions publish under the `latest` npm tag.
