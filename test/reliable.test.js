/* eslint-env mocha */
const assert = require('node:assert/strict')
const { Client, Server, SignalStructure, SignalType } = require('nethernet')
const { createSerializer, createDeserializer } = require('../src/transforms/serializer')
const { createPacketData, processSecurePacket } = require('../src/signalling/lan')
const { calculateChecksum, decrypt, encrypt } = require('../src/crypto')

const GAME = 111n
const LOCAL = 222n
const NONCE = 333n
const RINFO = { address: '127.0.0.1', port: 7551 }
const serializer = createSerializer()

function reliableHeader (type, sender, recipient, sequence, length = 44) {
  const header = Buffer.alloc(44)
  header.writeUInt16LE(length, 0)
  header.writeUInt16LE(type, 2)
  header.writeBigUInt64LE(sender, 4)
  header.writeBigUInt64LE(1n, 12)
  header.writeBigUInt64LE(recipient, 20)
  header.writeBigUInt64LE(NONCE, 28)
  header.writeBigUInt64LE(sequence, 36)
  return header
}

function plaintext (signal, { recipient = LOCAL, sequence = 1n } = {}) {
  const message = serializer.createPacketBuffer(createPacketData('discovery_message', 2, GAME, { recipient_id: recipient, data: signal.toString() }))
  return Buffer.concat([reliableHeader(3, GAME, recipient, sequence, 44 + message.length), message])
}

const secure = packet => Buffer.concat([calculateChecksum(packet), encrypt(packet)])
const fromGame = (signal, options) => secure(plaintext(signal, options))

function withoutSocket (peer) {
  const sent = []
  const send = (data, port, address) => sent.push({ ...processSecurePacket(data, createDeserializer()), bytes: decrypt(data.subarray(32)), port, address })
  if (peer.socket) peer.socket.send = send
  else peer.socket = { send, close: done => done?.() }
  return sent
}

describe('1.26.70 reliable discovery messages', () => {
  let peer
  afterEach(() => peer?.close())

  const offer = new SignalStructure(SignalType.ConnectRequest, 5n, 'v=0')
  const candidate = new SignalStructure(SignalType.CandidateAdd, 5n, 'candidate:1')

  it('hands the message to the server and acknowledges it', () => {
    peer = new Server({ networkId: LOCAL })
    const sent = withoutSocket(peer)
    const received = []
    peer.handleOffer = signal => received.push(signal)
    peer.handleCandidate = signal => received.push(signal)
    peer.processPacket(fromGame(offer, { sequence: 7n }), RINFO)
    peer.processPacket(fromGame(candidate, { sequence: 8n }), RINFO)
    assert.deepEqual(received.map(signal => signal.toString()), [offer.toString(), candidate.toString()])
    assert.equal(BigInt(received[0].networkId), GAME)
    assert.deepEqual(sent.map(packet => packet.name), ['discovery_ack', 'discovery_ack'])
    assert.deepEqual(sent.map(packet => packet.bytes), [reliableHeader(4, LOCAL, GAME, 7n), reliableHeader(4, LOCAL, GAME, 8n)], 'the game accepts no other bytes')
    assert.deepEqual([sent[0].address, sent[0].port], [RINFO.address, RINFO.port])
  })

  it('reads and writes the same bytes', () => {
    const packet = plaintext(offer, { sequence: 53n })
    const { data } = createDeserializer().parsePacketBuffer(packet)
    assert.equal(data.name, 'discovery_reliable')
    assert.deepEqual([data.params.version, data.params.nonce, data.params.sequence].map(BigInt), [1n, NONCE, 53n])
    assert.equal(data.params.packet.params.data, offer.toString())
    assert.deepEqual(serializer.createPacketBuffer(data), packet)
  })

  it('counts the length prefix in the length of every packet', () => {
    for (const [name, params] of [['discovery_request'], ['discovery_response', { data: '00' }], ['discovery_message', { recipient_id: LOCAL, data: 'Ping' }]]) {
      const packet = serializer.createPacketBuffer(createPacketData(name, 0, GAME, params))
      assert.equal(packet.readUInt16LE(0), packet.length, name)
    }
  })

  it('hands an answer to the client and acknowledges it', () => {
    peer = new Client(GAME, '127.0.0.1', { networkId: LOCAL, connectionId: 5n })
    const sent = withoutSocket(peer)
    const received = []
    peer.handleAnswer = signal => received.push(signal.data)
    peer.processPacket(fromGame(new SignalStructure(SignalType.ConnectResponse, 5n, 'v=0')), RINFO)
    assert.deepEqual(received, ['v=0'])
    assert.deepEqual(sent.map(packet => packet.name), ['discovery_ack'])
  })

  it('keeps the end of a long message, of which the game counts only 1140 bytes', () => {
    peer = new Server({ networkId: LOCAL })
    const sent = withoutSocket(peer)
    const received = []
    peer.handleOffer = signal => received.push(signal.data)
    const long = new SignalStructure(SignalType.ConnectRequest, 5n, 'v=0\r\n'.repeat(250))
    const packet = plaintext(long)
    packet.writeUInt16LE(1172, 44)
    packet.writeUInt32LE(1140, 72)
    peer.processPacket(secure(packet), RINFO)
    assert.deepEqual(received, [long.data])
    assert.deepEqual(sent.map(packet => packet.name), ['discovery_ack'])
  })

  it('ignores messages for another recipient, acknowledgements, truncated and other packets', () => {
    peer = new Server({ networkId: LOCAL })
    const sent = withoutSocket(peer)
    peer.handleOffer = () => assert.fail('must not be handled')
    peer.processPacket(fromGame(offer, { recipient: 999n }), RINFO)
    const ack = reliableHeader(4, GAME, LOCAL, 1n)
    peer.processPacket(secure(ack), RINFO)
    const truncated = Buffer.concat([reliableHeader(3, GAME, LOCAL, 1n), Buffer.from([1, 2, 3])])
    peer.processPacket(secure(truncated), RINFO)
    const request = serializer.createPacketBuffer(createPacketData('discovery_request', 0, GAME))
    peer.processPacket(secure(Buffer.concat([reliableHeader(3, GAME, LOCAL, 1n, 44 + request.length), request])), RINFO)
    assert.deepEqual(sent, [])
  })

  it('ignores a message that names another sender or recipient than its packet', () => {
    peer = new Server({ networkId: LOCAL })
    const sent = withoutSocket(peer)
    peer.handleOffer = () => assert.fail('must not be handled')
    for (const offset of [4, 20]) {
      const packet = plaintext(offer)
      packet.writeBigUInt64LE(999n, 44 + offset)
      peer.processPacket(secure(packet), RINFO)
    }
    assert.deepEqual(sent, [])
  })

  it('applies a repeated answer once', async () => {
    peer = new Client(GAME, '127.0.0.1', { networkId: LOCAL, connectionId: 5n })
    withoutSocket(peer)
    let applied = 0
    peer.rtcConnection = { signalingState: 'have-local-offer', setRemoteDescription: async () => { applied++; peer.rtcConnection.signalingState = 'stable' }, close () {} }
    const answer = fromGame(new SignalStructure(SignalType.ConnectResponse, 5n, 'v=0'))
    peer.on('disconnect', (id, reason) => assert.fail(reason))
    peer.processPacket(answer, RINFO)
    peer.processPacket(answer, RINFO)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(applied, 1)
  })
})
