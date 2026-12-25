/* eslint-env mocha */
const assert = require('node:assert/strict')
const { Server, SignalStructure, SignalType } = require('nethernet')

describe('data received while a connection opens', () => {
  it('is delivered after openConnection, in order', async () => {
    const server = new Server()
    let rtc
    server.webrtc = {
      RTCPeerConnection: class {
        constructor () { rtc = this }
        connectionState = 'new'
        localDescription = { sdp: 'v=0' }
        async setRemoteDescription () {}
        async createAnswer () {}
        async setLocalDescription () {}
        close () {}
      }
    }
    try {
      const events = []
      server.on('openConnection', connection => events.push(['open', connection.address]))
      server.on('encapsulated', (data, address) => events.push([data.toString(), address]))
      await server.handleOffer(new SignalStructure(SignalType.ConnectRequest, 5n, 'v=0'), () => {})
      const reliable = { label: 'ReliableDataChannel', close () {} }
      rtc.connectionState = 'connected'
      rtc.ondatachannel({ channel: reliable })
      reliable.onmessage({ data: Buffer.from('\0first') })
      reliable.onmessage({ data: Buffer.from('\0second') })
      assert.deepEqual(events, [])
      rtc.ondatachannel({ channel: { label: 'UnreliableDataChannel', close () {} } })
      reliable.onmessage({ data: Buffer.from('\0third') })
      assert.deepEqual(events, [['open', 5n], ['first', 5n], ['second', 5n], ['third', 5n]])
    } finally {
      server.close()
    }
  })
})
