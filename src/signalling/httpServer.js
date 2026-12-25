const http = require('node:http')
const { once } = require('node:events')
const { getRandomUint64 } = require('../util')
const { ErrorCode, SignalStructure, SignalType } = require('./messages')
const { attachIdentity, createServerIdentity } = require('./sdpIdentity')

const MAX_OFFER_SIZE = 64 * 1024
const GATHERING_TIMEOUT_MS = 5_000

async function readOffer (request) {
  let offer = ''
  for await (const chunk of request.setEncoding('utf8')) {
    offer += chunk
    if (offer.length > MAX_OFFER_SIZE) return
  }
  return offer
}

// The whole answer to a whole offer: neither side sends candidates later. A refusal is an error code.
async function answerOffer (server, offer, identity) {
  // The client's own ID in the URL is opaque, and not needed to answer it
  const connectionId = getRandomUint64()
  const sdp = offer.split(/\r?\n/).filter(line => !line.startsWith('a=identity:')).join('\r\n')
  let reply
  await server.handleOffer(new SignalStructure(SignalType.ConnectRequest, connectionId, sdp), signal => {
    if (signal.type !== SignalType.CandidateAdd) reply ??= signal
  })
  if (reply?.type !== SignalType.ConnectResponse) return reply?.data ?? String(ErrorCode.SignalingUnknownError)

  const rtc = server.connections.get(connectionId).rtcConnection
  const signal = AbortSignal.timeout(GATHERING_TIMEOUT_MS)
  while (rtc.iceGatheringState !== 'complete') await once(rtc, 'icegatheringstatechange', { signal })
  return attachIdentity(rtc.localDescription.sdp, identity)
}

/** Answers /v1/join for a server, which 1.26.70 clients use to join by address. */
function createHttpServer (server, { privateKey, domain } = {}) {
  const identity = createServerIdentity(privateKey, domain)

  async function respond (request, response) {
    const { pathname } = new URL(request.url, 'http://localhost')
    response.shouldKeepAlive = false
    if (request.method === 'GET' && pathname === '/v1/join') {
      response.setHeader('Content-Type', 'application/json')
      response.end(server.advertisement && JSON.stringify(server.advertisement))
    } else if (request.method === 'POST' && /^\/v1\/join\/[^/]+$/.test(pathname)) {
      const offer = await readOffer(request)
      if (offer === undefined) return response.writeHead(413).end()
      response.setHeader('Content-Type', 'application/sdp')
      response.end(await answerOffer(server, offer, identity))
    } else {
      response.writeHead(404).end()
    }
  }

  const httpServer = http.createServer((request, response) => {
    respond(request, response).catch(() => response.destroy())
  })
  // Clients try TLS first, and plain HTTP when that fails
  httpServer.on('clientError', (error, socket) => socket.destroy(error))
  return httpServer
}

module.exports = { createHttpServer }
