const { encrypt, calculateChecksum, decrypt } = require('../crypto')
const { PACKET_TYPE } = require('../transforms/serializer')

// Outer length + type + sender + reserved + recipient + string length.
const DISCOVERY_MESSAGE_DATA_OFFSET = 2 + 2 + 8 + 8 + 8 + 4
// Outer length + type + sender + version + recipient + nonce + sequence.
const DISCOVERY_RELIABLE_PACKET_OFFSET = 2 + 2 + 8 + 8 + 8 + 8 + 8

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

const prepareSecurePacket = (serializer, packetData) => {
  const buf = serializer.createPacketBuffer(packetData)

  const checksum = calculateChecksum(buf)
  const encryptedData = encrypt(buf)

  return Buffer.concat([checksum, encryptedData])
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
  const reliable = name === 'discovery_reliable'
  const message = reliable ? params.packet : packet.data

  // The game counts at most 1140 bytes of an inline-candidate SDP offer or answer
  // (#23). Recover its tail from this checksum-validated datagram only.
  if (message.name === 'discovery_message' && /^CONNECTRE(QUEST|SPONSE) /.test(message.params.data) && packet.metadata.size < decryptedData.length) {
    const data = decryptedData.subarray((reliable ? DISCOVERY_RELIABLE_PACKET_OFFSET : 0) + DISCOVERY_MESSAGE_DATA_OFFSET)
    // SDP has no NUL bytes. An appended discovery frame does (its uint16 type),
    // so do not absorb binary framing into the SDP. This is not batch parsing.
    if (!data.includes(0)) message.params.data = data.toString('utf8')
  }

  return { name, params }
}

// 1.26.70 repeats a message until it is acknowledged
const handleReliable = (peer, { params }, rinfo) => {
  if (BigInt(params.recipient_id) !== BigInt(peer.networkId) || params.packet.name !== 'discovery_message') return
  const { sender_id: sender, recipient_id: recipient } = params.packet.params
  if (BigInt(sender) !== BigInt(params.sender_id) || BigInt(recipient) !== BigInt(params.recipient_id)) return

  const ack = createPacketData('discovery_ack', PACKET_TYPE.DISCOVERY_ACK, peer.networkId, {
    version: params.version,
    recipient_id: params.sender_id,
    nonce: params.nonce,
    sequence: params.sequence
  })
  peer.socket.send(prepareSecurePacket(peer.serializer, ack), rinfo.port, rinfo.address)
  peer.handleMessage(params.packet, rinfo)
}

module.exports = { handleReliable, createPacketData, prepareSecurePacket, processSecurePacket }
