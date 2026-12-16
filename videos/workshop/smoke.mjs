import assert from 'node:assert/strict'
import { publishCamera,receiveCamera } from './camera-example.ts'
import { writable } from 'effect-cloudflare-webrtc/client'
globalThis.WebSocket={ OPEN:1 }
globalThis.MediaStream=class {constructor([track]){this.track=track}}
class Channel extends EventTarget {
 readyState=0
 sent=[]
 open(){this.readyState=1;this.dispatchEvent(new Event('open'))}
 send(data){this.sent.push(JSON.parse(data));this.dispatchEvent(new MessageEvent('message',{data}))}
}
const socket=new Channel(),metadata=writable(undefined),track=writable(undefined),video={}
let pushes=0,pulls=0
const client={push(){pushes++;return {metadata}},pull(input){pulls++;return {track,close:input.subscribe(m=>track.set(m?.sessionId))}}}
const alice=publishCamera(client,{}),bob=receiveCamera(client,video)
const unbind=bob.bind(socket),unsubscribe=alice.bind(socket)
const a={sessionId:'A',location:'remote',trackName:'camera'}
metadata.set(a)
assert.equal(socket.sent.length,0)
socket.open()
assert.equal(video.srcObject.track,'A')
metadata.set(undefined)
metadata.set({...a,sessionId:'B'})
assert.equal(video.srcObject.track,'B')
assert.equal(socket.sent.length,2)
unsubscribe();unbind()
const next=new Channel()
next.open()
const unbind2=bob.bind(next),unsubscribe2=alice.bind(next)
assert.equal(next.sent[0].sessionId,'B')
assert.equal(pushes,1);assert.equal(pulls,1)
unsubscribe2();unbind2();await bob.close()
assert.equal(video.srcObject,null)
console.log('Passed delayed open, A to B, rebind, cleanup')

// Run the actual inserts too. The channel here is already open and only
// relays validated camera tickets. Simulate a new track after each address.
const { alice: sender, bob: receiver, pullGrid } = await import('./panels.ts')
const channel = new Channel()
channel.open()
const input = writable(undefined)
const tickets = writable(undefined)
const incoming = writable(undefined)
const screen = {}
let address
let publishCount = 0, pullCount = 0
const demo = {
  push(source) {
    assert.equal(source, input)
    publishCount++
    return { metadata: tickets }
  },
  pull(value) {
    pullCount++
    address = value
    return { track: incoming }
  },
}
const viewer = receiver(demo, channel, screen)
const publisher = sender(demo, { broadcastTrack: input }, channel)
assert.equal(address.get(), undefined)
assert.equal(screen.srcObject, null)
assert.deepEqual(channel.sent, [])
const first = { location: 'remote', sessionId: 'A', trackName: 'cam' }
const second = { ...first, sessionId: 'B' }
input.set('USB')
tickets.set(first)
incoming.set('first track')
assert.deepEqual(address.get(), first)
assert.equal(screen.srcObject.track, 'first track')
input.set('laptop')
tickets.set(undefined)
assert.deepEqual(channel.sent, [first])
tickets.set(second)
assert.deepEqual(address.get(), second)
incoming.set(undefined)
assert.equal(screen.srcObject, null)
incoming.set('fresh track')
assert.equal(screen.srcObject.track, 'fresh track')
assert.equal(publishCount, 1)
assert.equal(pullCount, 1)
channel.readyState = 3
tickets.set(first)
assert.deepEqual(channel.sent, [first, second])
publisher.unsubscribe()
viewer.detach()
incoming.set('ignored')
assert.equal(screen.srcObject.track, 'fresh track')
console.log('Passed film panels, one push and pull, socket guard and track replacement')

const addresses = Array.from({ length: 6 }, (_, i) => ({ ...first, trackName: 'cam' + i }))
const closed = []
const grid = pullGrid({
  pull(m) {
    return {
      state: writable({ _tag: m === addresses[4] ? 'Retrying' : 'Live' }),
      async close() { closed.push(m) },
    }
  },
}, addresses)
assert.equal(grid.fifthState(), 'Retrying')
assert.equal(grid.pulls.filter(p => p.state.get()._tag === 'Live').length, 5)
await grid.close()
assert.deepEqual(closed, addresses)
console.log('Passed six separate mock pull handles, fifth state and cleanup')
