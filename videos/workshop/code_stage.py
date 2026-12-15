"""TypeScript shown in the film. Each browser has a separate scope."""
# Scenes 14–17 rewind to the two devices behind Alice's push. The paired
# request and individual requests are alternatives, never consecutive.
MEDIA = 'const media = createMediaSources();'
BOTH = 'await media.acquire();'
DEVICES = 'const { microphone: mic, camera } = media;'
MIC = 'await mic.acquire();'
CAMERA = 'await camera.acquire();'
PREVIEW = 'camera.localMonitorTrack'
SHARE = 'await camera.startBroadcasting()'
PUBLISH = (
    'const published = client.push(camera.broadcastTrack);',
    '',
    'const unsubscribe =',
    '  published.metadata.subscribe(m => {',
    '    if (!m) return;',
    '    if (socket.readyState === WebSocket.OPEN) {',
    '      socket.send(JSON.stringify(m));',
    '    }',
    '  });',
)
RECEIVE = (
    ('const remoteCamera =',
     '  writable<TrackMetadata | undefined>(undefined);',
     '',
     'const received = client.pull(remoteCamera);'),
    ('socket.addEventListener("message", event => {',
     '  const metadata = JSON.parse(event.data);',
     '  remoteCamera.set(metadata);',
     '});'),
    ('const detach =',
     '  received.track.subscribe(track => {',
     '    video.srcObject = track',
     '      ? new MediaStream([track])',
     '      : null;',
     '  });'),
)
# A separate example in Bob's browser, with one address per camera.
PULL_BATCH = 'const pulls = metadataList.map(m => client.pull(m));'
FIFTH_STATE = 'pulls[4].state.get()._tag'
