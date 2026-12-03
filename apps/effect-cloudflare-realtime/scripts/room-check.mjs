// Checks the room's presence rules against a running dev server (pnpm dev).
// Usage: node scripts/room-check.mjs <basic | extra | timeout | restart>
// For `restart`, stop and start the dev server while the script waits.

const base = process.env.BASE ?? "ws://localhost:5173"
const room = process.env.ROOM ?? "presence-check"

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

const open = (name, { resume, ping = true } = {}) =>
  new Promise((resolve, reject) => {
    const url = new URL(`${base}/api/rooms/${room}/ws`)
    url.searchParams.set("name", name)
    const protocols = ["effect-cloudflare-realtime", ...(resume ? [`resume.${resume.participantId}.${resume.token}`] : [])]
    const ws = new WebSocket(url, protocols)
    const client = { name, ws, messages: [], welcome: null, closed: null, timer: null }
    ws.onmessage = (e) => {
      if (e.data === "pong") return
      const m = JSON.parse(e.data)
      m.receivedAt = Date.now()
      client.messages.push(m)
      if (m._tag === "Welcomed") {
        client.welcome = m
        resolve(client)
      }
    }
    ws.onclose = (e) => {
      client.closed = { code: e.code, reason: e.reason }
      clearInterval(client.timer)
    }
    ws.onerror = (e) => reject(new Error(`socket error for ${name}: ${e.message ?? e.type}`))
    if (ping) client.timer = setInterval(() => ws.readyState === 1 && ws.send("ping"), 10_000)
  })

const lastList = (c) => c.messages.filter((m) => m._tag === "ChangedParticipants").at(-1)?.participants
const show = (list) => (list ?? []).map((p) => `${p.name}${p.connected ? "" : "(away)"}`).join(", ")
const resumeOf = (c) => ({ participantId: c.welcome.selfId, token: c.welcome.resumeToken })
const assert = (ok, msg) => {
  if (!ok) {
    console.error("FAIL:", msg)
    process.exit(1)
  }
  log("ok:", msg)
}

const phase = process.argv[2]

if (phase === "basic") {
  const alice = await open("Alice")
  const bob = await open("Bob")
  await sleep(300)
  assert(show(lastList(alice)) === "Alice, Bob", `Alice sees: ${show(lastList(alice))}`)

  // A network drop: any close code other than 1000/1001.
  alice.ws.close(4100, "network drop")
  await sleep(500)
  assert(show(lastList(bob)) === "Alice(away), Bob", `after drop Bob sees: ${show(lastList(bob))}`)

  const alice2 = await open("Alice", { resume: resumeOf(alice) })
  await sleep(300)
  assert(alice2.welcome.selfId === alice.welcome.selfId, "reconnect keeps the participant id")
  assert(show(lastList(bob)) === "Alice, Bob", `after reconnect Bob sees: ${show(lastList(bob))}`)

  alice2.ws.send(JSON.stringify({ _tag: "PostedChat", text: "still me" }))
  await sleep(300)
  const chat = bob.messages.filter((m) => m._tag === "PostedChat").at(-1)?.message
  assert(chat?.authorId === alice.welcome.selfId, "chat after reconnect has the same author id")

  // A wrong token joins as a new participant.
  const fake = await open("Mallory", { resume: { participantId: alice.welcome.selfId, token: "nope" } })
  assert(fake.welcome.selfId !== alice.welcome.selfId, "a wrong token gets a new participant")
  fake.ws.close(1000)

  // Leaving on purpose removes at once.
  alice2.ws.close(1000, "Left the room")
  await sleep(500)
  assert(show(lastList(bob)) === "Bob", `after Alice leaves Bob sees: ${show(lastList(bob))}`)
  bob.ws.close(1000)
  await sleep(300)
  log("basic: all passed")
  process.exit(0)
}

if (phase === "extra") {
  const bob = await open("Bob")
  // A client that offers no subprotocol still connects.
  const plain = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}/api/rooms/${room}/ws?name=Plain`)
    ws.onmessage = (e) => resolve({ ws, m: JSON.parse(e.data), protocol: ws.protocol })
    ws.onerror = () => reject(new Error("plain client failed"))
  })
  assert(plain.m._tag === "Welcomed" && plain.protocol === "", "a client without subprotocols connects")
  assert(bob.ws.protocol === "effect-cloudflare-realtime", "the room selects effect-cloudflare-realtime when offered")
  plain.ws.close(1000)
  bob.ws.close(1000)
  await sleep(300)
  process.exit(0)
}

if (phase === "timeout") {
  const watcher = await open("Watcher")
  const silent = await open("Silent", { ping: false })
  const start = Date.now()
  await sleep(300)
  assert(show(lastList(watcher)) === "Watcher, Silent", `Watcher sees: ${show(lastList(watcher))}`)
  while (Date.now() - start < 60_000 && show(lastList(watcher)) !== "Watcher") await sleep(200)
  log(`server removed Silent after ${((Date.now() - start) / 1000).toFixed(1)}s`)
  while (Date.now() - start < 70_000 && silent.closed === null) await sleep(500)
  const secs = ((Date.now() - start) / 1000).toFixed(1)
  assert(silent.closed?.code === 4001, `silent socket closed with ${silent.closed?.code} after ${secs}s`)
  assert(show(lastList(watcher)) === "Watcher", `Watcher sees after timeout: ${show(lastList(watcher))}`)
  log(`Watcher's lists: ${watcher.messages.filter((m) => m._tag === "ChangedParticipants").map((m) => show(m.participants)).join(" | ")}`)
  watcher.ws.close(1000)
  await sleep(300)
  process.exit(0)
}

if (phase === "restart") {
  // Keeps two pinging clients open; when the server goes away, reconnects
  // each with its resume token until the server is back.
  const clients = [await open("Ann"), await open("Ben")]
  const ids = clients.map((c) => c.welcome.selfId)
  await sleep(300)
  log("before restart:", show(lastList(clients[0])))
  while (clients.every((c) => c.closed === null)) await sleep(200)
  log("sockets closed:", clients.map((c) => c.closed?.code).join(", "))
  const back = []
  for (const c of clients) {
    for (;;) {
      try {
        back.push(await open(c.name, { resume: resumeOf(c) }))
        break
      } catch {
        await sleep(1000)
      }
    }
  }
  await sleep(500)
  assert(back.map((c) => c.welcome.selfId).join() === ids.join(), "both keep their participant ids after the restart")
  const list = back[1].welcome.participants
  log("after restart Ben's welcome:", show(list))
  await sleep(500)
  assert(show(lastList(back[0]) ?? back[0].welcome.participants) === "Ann, Ben", `Ann sees: ${show(lastList(back[0]) ?? back[0].welcome.participants)}`)
  for (const c of back) c.ws.close(1000)
  await sleep(300)
  process.exit(0)
}

console.error("unknown phase", phase)
process.exit(2)
