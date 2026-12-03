# effect-cloudflare-realtime

A pnpm workspace with two projects:

| Folder                                                                 | What it is                                                                                         |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| [`apps/effect-cloudflare-realtime`](./apps/effect-cloudflare-realtime) | A video conferencing app on Cloudflare Workers, Durable Objects and the Realtime SFU, with Effect. |
| [`packages/partytracks-effect`](./packages/partytracks-effect)         | partytracks on Effect: push and pull media tracks with the Realtime SFU. The app imports it.       |

The app imports the build of the package (`packages/partytracks-effect/dist`).
The root scripts build the package first:

```sh
pnpm install
pnpm dev              # builds the package, then runs the app at http://localhost:5173
pnpm typecheck        # builds the package, then type-checks all projects
pnpm test             # the tests of all projects
pnpm build            # builds all projects
pnpm build:packages   # builds only the packages
```

See the README of each project for more.
