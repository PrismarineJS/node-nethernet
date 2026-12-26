const { encrypt, calculateChecksum, decrypt } = require('../crypto')
const { PACKET_TYPE } = require('../transforms/serializer')

// Outer length + type + sender + reserved + recipient + string length.
const DISCOVERY_MESSAGE_DATA_OFFSET = 2 + 2 + 8 + 8 + 8 + 4

const createPacketData = (packetName, packetId, senderId, additionalParams = {}) => {
  return {
    name: packetName,
    params: {
      sender_id: senderId,
      reserved: Buffer.alloc(8),
      ...additionalParams
    }
  }
}

const securePacket = (buf) => Buffer.concat([calculateChecksum(buf), encrypt(buf)])

const prepareSecurePacket = (serializer, packetData) => {
  return securePacket(serializer.createPacketBuffer(packetData))
}

const processSecurePacket = (buffer, deserializer) => {
  if (buffer.length < 32) {
    throw new Error('Packet is too short')
  }

  const decryptedData = decrypt(buffer.slice(32))

  const checksum = calculateChecksum(decryptedData)
  if (Buffer.compare(buffer.slice(0, 32), checksum) !== 0) {
    throw new Error('Checksum mismatch')
  }

  const packet = deserializer.parsePacketBuffer(decryptedData)
  const { name, params } = packet.data

  // The game counts at most 1140 bytes of an inline-candidate SDP offer or answer
  // (#23). Recover its tail from this checksum-validated datagram only.
  if (name === 'discovery_message' && /^CONNECTRE(QUEST|SPONSE) /.test(params.data) && packet.metadata.size < decryptedData.length) {
    const data = decryptedData.subarray(DISCOVERY_MESSAGE_DATA_OFFSET)
    // SDP has no NUL bytes. An appended discovery frame does (its uint16 type),
    // so do not absorb binary framing into the SDP. This is not batch parsing.
    if (!data.includes(0)) params.data = data.toString('utf8')
  }

  return { name, params }
}

// 1.26.70 repeats a batch until it is acknowledged
const handleBatch = (peer, { params }, rinfo) => {
  if (BigInt(params.recipient_id) !== BigInt(peer.networkId)) return
  const messages = []
  for (let rest = params.packets; rest.length;) {
    const { data, metadata } = peer.deserializer.parsePacketBuffer(rest)
    rest = rest.subarray(metadata.size)
    if (data.name !== 'discovery_message') continue
    messages.push(data)
    // The game counts at most 1140 bytes of a message, see processSecurePacket
    if (!rest.includes(0)) {
      data.params.data += rest
      break
    }
  }

  // The game requires this reserved byte, and a length that counts itself
  const ack = peer.serializer.createPacketBuffer(createPacketData('discovery_batch_ack', PACKET_TYPE.DISCOVERY_BATCH_ACK, peer.networkId, {
    reserved: Buffer.from([1, 0, 0, 0, 0, 0, 0, 0]),
    recipient_id: params.sender_id,
    session_id: params.session_id,
    sequence: params.sequence
  }))
  ack.writeUInt16LE(ack.length)
  peer.socket.send(securePacket(ack), rinfo.port, rinfo.address)
  for (const message of messages) peer.handleMessage(message, rinfo)
}

module.exports = { handleBatch, createPacketData, prepareSecurePacket, processSecurePacket }
