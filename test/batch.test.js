/* eslint-env mocha */
const assert = require('node:assert/strict')
const { Client, Server, SignalStructure, SignalType } = require('nethernet')
const { createSerializer, createDeserializer } = require('../src/transforms/serializer')
const { createPacketData, processSecurePacket } = require('../src/signalling/lan')
const { calculateChecksum, decrypt, encrypt } = require('../src/crypto')

const GAME = 111n
const LOCAL = 222n
const SESSION = 333n
const RINFO = { address: '127.0.0.1', port: 7551 }
const serializer = createSerializer()

function batchHeader (type, sender, recipient, sequence, length = 44) {
  const header = Buffer.alloc(44)
  header.writeUInt16LE(length, 0)
  header.writeUInt16LE(type, 2)
  header.writeBigUInt64LE(sender, 4)
  header.writeUInt8(1, 12)
  header.writeBigUInt64LE(recipient, 20)
  header.writeBigUInt64LE(SESSION, 28)
  header.writeBigUInt64LE(sequence, 36)
  return header
}

function gameBatch (signals, { recipient = LOCAL, sequence = 1n } = {}) {
  const messages = signals.map(signal => serializer.createPacketBuffer(createPacketData('discovery_message', 2, GAME, { recipient_id: recipient, data: signal.toString() })))
  const length = 44 + messages.reduce((total, message) => total + message.length, 0)
  const packet = Buffer.concat([batchHeader(3, GAME, recipient, sequence, length), ...messages])
  return Buffer.concat([calculateChecksum(packet), encrypt(packet)])
}

function withoutSocket (peer) {
  const sent = []
  const send = (data, port, address) => sent.push({ ...processSecurePacket(data, createDeserializer()), bytes: decrypt(data.subarray(32)), port, address })
  if (peer.socket) peer.socket.send = send
  else peer.socket = { send, close: done => done?.() }
  return sent
}

describe('1.26.70 discovery batches', () => {
  let peer
  afterEach(() => peer?.close())

  const offer = new SignalStructure(SignalType.ConnectRequest, 5n, 'v=0')
  const candidate = new SignalStructure(SignalType.CandidateAdd, 5n, 'candidate:1')

  it('hands every message of a batch to the server and acknowledges the batch', () => {
    peer = new Server({ networkId: LOCAL })
    const sent = withoutSocket(peer)
    const received = []
    peer.handleOffer = signal => received.push(signal)
    peer.handleCandidate = signal => received.push(signal)
    peer.processPacket(gameBatch([offer, candidate], { sequence: 7n }), RINFO)
    assert.deepEqual(received.map(signal => signal.toString()), [offer.toString(), candidate.toString()])
    assert.equal(BigInt(received[0].networkId), GAME)
    assert.equal(sent.length, 1)
    assert.equal(sent[0].name, 'discovery_batch_ack')
    assert.deepEqual(sent[0].bytes, batchHeader(4, LOCAL, GAME, 7n), 'the game accepts no other bytes')
    assert.deepEqual([sent[0].address, sent[0].port], [RINFO.address, RINFO.port])
  })

  it('hands an answer in a batch to the client and acknowledges the batch', () => {
    peer = new Client(GAME, '127.0.0.1', { networkId: LOCAL, connectionId: 5n })
    const sent = withoutSocket(peer)
    const received = []
    peer.handleAnswer = signal => received.push(signal.data)
    peer.processPacket(gameBatch([new SignalStructure(SignalType.ConnectResponse, 5n, 'v=0')]), RINFO)
    assert.deepEqual(received, ['v=0'])
    assert.deepEqual(sent.map(packet => packet.name), ['discovery_batch_ack'])
  })

  it('keeps the end of a long message, of which the game counts only 1140 bytes', () => {
    peer = new Server({ networkId: LOCAL })
    const sent = withoutSocket(peer)
    const received = []
    peer.handleOffer = signal => received.push(signal.data)
    const long = new SignalStructure(SignalType.ConnectRequest, 5n, 'v=0\r\n'.repeat(250))
    const packet = decrypt(gameBatch([long]).subarray(32))
    packet.writeUInt16LE(1172, 44)
    packet.writeUInt32LE(1140, 72)
    peer.processPacket(Buffer.concat([calculateChecksum(packet), encrypt(packet)]), RINFO)
    assert.deepEqual(received, [long.data])
    assert.deepEqual(sent.map(packet => packet.name), ['discovery_batch_ack'])
  })

  it('ignores batches for another recipient, acknowledgements and truncated batches', () => {
    peer = new Server({ networkId: LOCAL })
    const sent = withoutSocket(peer)
    peer.handleOffer = () => assert.fail('must not be handled')
    peer.processPacket(gameBatch([offer], { recipient: 999n }), RINFO)
    const ack = batchHeader(4, GAME, LOCAL, 1n)
    peer.processPacket(Buffer.concat([calculateChecksum(ack), encrypt(ack)]), RINFO)
    const truncated = Buffer.concat([batchHeader(3, GAME, LOCAL, 1n), Buffer.from([1, 2, 3])])
    peer.processPacket(Buffer.concat([calculateChecksum(truncated), encrypt(truncated)]), RINFO)
    assert.deepEqual(sent, [])
  })

  it('applies a repeated answer once', async () => {
    peer = new Client(GAME, '127.0.0.1', { networkId: LOCAL, connectionId: 5n })
    withoutSocket(peer)
    let applied = 0
    peer.rtcConnection = { signalingState: 'have-local-offer', setRemoteDescription: async () => { applied++; peer.rtcConnection.signalingState = 'stable' }, close () {} }
    const answer = gameBatch([new SignalStructure(SignalType.ConnectResponse, 5n, 'v=0')])
    peer.on('disconnect', (id, reason) => assert.fail(reason))
    peer.processPacket(answer, RINFO)
    peer.processPacket(answer, RINFO)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(applied, 1)
  })
})
