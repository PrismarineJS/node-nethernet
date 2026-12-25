const { ProtoDefCompiler } = require('protodef').Compiler
const { FullPacketParser, Serializer } = require('protodef')
const protocol = require('../datatypes/protocol.json')

const PACKET_TYPE = {
  DISCOVERY_REQUEST: 0,
  DISCOVERY_RESPONSE: 1,
  DISCOVERY_MESSAGE: 2,
  DISCOVERY_BATCH: 3,
  DISCOVERY_BATCH_ACK: 4
}

function createProtocol () {
  const compiler = new ProtoDefCompiler()
  compiler.addTypesToCompile(protocol.types)
  compiler.addTypes(require('../datatypes/compiler'))

  const compiledProto = compiler.compileProtoDefSync()
  return compiledProto
}

function createSerializer () {
  const proto = createProtocol()
  return new Serializer(proto, 'nethernet_packet')
}

function createDeserializer () {
  const proto = createProtocol()
  return new FullPacketParser(proto, 'nethernet_packet')
}

module.exports = {
  PACKET_TYPE,
  createDeserializer,
  createSerializer,
  createProtocol
}
