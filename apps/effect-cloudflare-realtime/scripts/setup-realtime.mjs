// Creates the Realtime SFU app and the TURN key that the app needs, with the
// Cloudflare CLI (cf), and writes their IDs and secrets to .dev.vars. It
// also writes the SFU values to the package's live/.env, for `pnpm live`.
//
// The script never prints a secret, so a coding agent can run it.
//
// Usage, from the repository root:
//   pnpm setup:realtime                    # the cf login of this folder
//   pnpm setup:realtime --profile <name>   # another cf auth profile
//
// The script captures the output of cf, so cf cannot ask which account to
// use. If your login can access more than one account, set
// CLOUDFLARE_ACCOUNT_ID:
//   CLOUDFLARE_ACCOUNT_ID=<account id> pnpm setup:realtime
//
// The script creates only what .dev.vars does not have yet, so you can run
// it again after a failure. Cloudflare shows a secret only when it creates
// the app or the key, so the script writes each one as soon as it gets it.

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const devVars = path.join(app, ".dev.vars")
const liveEnv = path.join(app, "../../packages/effect-cloudflare-webrtc/live/.env")
const name = "effect-cloudflare-realtime"
const cfOptions = process.argv.slice(2)

const resources = [
  { label: "Realtime SFU app", command: ["realtime", "sfu", "apps", "create"], id: "SFU_APP_ID", secret: "SFU_APP_TOKEN" },
  {
    label: "TURN key",
    command: ["realtime", "turn", "keys", "create"],
    id: "TURN_SERVER_APP_ID",
    secret: "TURN_SERVER_APP_TOKEN"
  }
]

const fail = (message) => {
  console.error(`setup-realtime: ${message}`)
  process.exit(1)
}

// The values of a file of NAME=value lines.
const readVars = (file) => {
  if (!fs.existsSync(file)) return new Map()
  const vars = new Map()
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const match = /^\s*([A-Z0-9_]+)\s*=(.*)$/.exec(line)
    if (match !== null && match[2].trim() !== "") vars.set(match[1], match[2].trim())
  }
  return vars
}

// Only the owner can read the file.
const appendVars = (file, entries) => {
  const exists = fs.existsSync(file)
  const text = exists ? fs.readFileSync(file, "utf8") : ""
  const separator = text === "" || text.endsWith("\n") ? "" : "\n"
  const lines = entries.map(([key, value]) => `${key}=${value}\n`).join("")
  fs.appendFileSync(file, separator + lines, { mode: 0o600 })
  fs.chmodSync(file, 0o600)
}

// cf writes the result to standard output as JSON, and its messages and
// errors to standard error. Only standard error goes to the terminal.
const create = (resource) => {
  let output
  try {
    output = execFileSync("cf", [...resource.command, "--name", name, ...cfOptions], {
      cwd: app,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"]
    })
  } catch (error) {
    if (error.code === "ENOENT") {
      fail("cf is not installed. Run `pnpm install`, or see https://developers.cloudflare.com/cf/")
    }
    fail(
      `cf could not create the ${resource.label} (exit ${error.status}). See the message above. ` +
        "If you are not logged in, run `cf auth login`. If cf lists more than one account, " +
        "run the script again with CLOUDFLARE_ACCOUNT_ID=<account id>. A 403 error means that " +
        "your login has no access to that account."
    )
  }
  let result
  try {
    result = JSON.parse(output)
  } catch {
    result = null
  }
  const uid = result?.uid
  const secret = result?.secret
  if (typeof uid !== "string" || typeof secret !== "string" || uid === "" || secret === "") {
    fail(
      `cf created the ${resource.label}, but its output has no uid and secret. ` +
        `Delete the ${resource.label} "${name}" in the Cloudflare dashboard, then run the script again.`
    )
  }
  return { uid, secret }
}

const existing = readVars(devVars)
// Check all the pairs before cf creates anything.
for (const resource of resources) {
  if (existing.has(resource.id) !== existing.has(resource.secret)) {
    fail(
      `.dev.vars has only one of ${resource.id} and ${resource.secret}. ` +
        "Remove the line, or add the missing value, then run the script again."
    )
  }
}
for (const resource of resources) {
  if (existing.has(resource.id)) {
    console.log(`.dev.vars has ${resource.id} and ${resource.secret}. No new ${resource.label}.`)
    continue
  }
  console.log(`Creating a ${resource.label} "${name}"…`)
  const { uid, secret } = create(resource)
  appendVars(devVars, [[resource.id, uid], [resource.secret, secret]])
  console.log(`Wrote ${resource.id} and ${resource.secret} to .dev.vars.`)
}

const written = readVars(devVars)
const live = readVars(liveEnv)
if (!fs.existsSync(path.dirname(liveEnv))) {
  console.log("No live/ folder of the package. No live/.env.")
} else if (live.has("SFU_APP_ID") || live.has("SFU_APP_TOKEN")) {
  console.log("live/.env has SFU values. It stays the same.")
} else {
  appendVars(liveEnv, [["SFU_APP_ID", written.get("SFU_APP_ID")], ["SFU_APP_TOKEN", written.get("SFU_APP_TOKEN")]])
  console.log("Wrote SFU_APP_ID and SFU_APP_TOKEN to packages/effect-cloudflare-webrtc/live/.env.")
}

console.log("Done. Restart `pnpm dev`, so that it reads the new values.")
