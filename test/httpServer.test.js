/* eslint-env mocha */
const assert = require('node:assert/strict')
const { once } = require('node:events')
const { generateKeyPairSync } = require('node:crypto')
const JWT = require('jsonwebtoken')
const { Client, Server, pingHttp, ErrorCode } = require('nethernet')
const { verifyServerIdentity } = require('../src/signalling/sdpIdentity')

const newKey = () => generateKeyPairSync('ec', { namedCurve: 'secp384r1' })

describe('Nethernet HTTP server', function () {
  this.timeout(10000)
  let server
  const clients = []
  afterEach(async () => {
    for (const client of clients.splice(0)) client.close()
    server?.close()
    server = undefined
  })

  async function listen (http = {}, options = {}) {
    server = new Server({ http: { host: '127.0.0.1', port: 0, ...http }, ...options })
    await server.listen()
    return `http://127.0.0.1:${server.httpServer.address().port}`
  }

  function createClient (url, onServerKey = () => true) {
    const { privateKey, publicKey } = newKey()
    const token = JWT.sign({ cpk: publicKey.export({ format: 'jwk' }) }, privateKey, { algorithm: 'ES384' })
    const client = new Client(0n, '127.0.0.1', { http: { url, onServerKey }, identity: { privateKey, token } })
    clients.push(client)
    return client
  }

  it('connects clients and carries data both ways, without LAN discovery', async () => {
    const url = await listen()
    assert.equal(server.socket, undefined)
    server.on('openConnection', connection => connection.send('from server'))
    const received = once(server, 'encapsulated')
    const all = [createClient(url), createClient(url)]
    for (const client of all) {
      client.on('connected', () => client.send('from client'))
      const answer = once(client, 'encapsulated')
      client.connect()
      assert.equal((await answer)[0].toString(), 'from server')
    }
    assert.equal((await received)[0].toString(), 'from client')
    assert.equal(server.connections.size, 2)
  })

  it('describes itself with the advertisement, or with an empty body', async () => {
    const url = await listen()
    assert.deepEqual(await pingHttp(url), { raw: '' })
    server.setAdvertisement({ name: 'Test', protocol: 2259 })
    const { raw, ...data } = await pingHttp(url)
    assert.deepEqual(data, { name: 'Test', protocol: 2259 })
  })

  it('keeps its identity when given the same key', async () => {
    const { privateKey } = newKey()
    const seen = []
    for (const key of [privateKey, privateKey.export({ type: 'pkcs8', format: 'pem' }), undefined]) {
      const client = createClient(await listen({ privateKey: key }), fingerprint => { seen.push(fingerprint); return true })
      const connected = once(client, 'connected')
      client.connect()
      await connected
      server.close()
    }
    assert.equal(seen[0], seen[1])
    assert.notEqual(seen[0], seen[2])
  })

  it('answers a complete offer whatever the client calls itself', async () => {
    const url = await listen()
    const client = createClient(url)
    let offer
    const { fetch } = globalThis
    globalThis.fetch = async (target, init) => { offer = init.body; return new Response('0') }
    try {
      const failed = once(client, 'error')
      client.connect()
      await failed
    } finally {
      globalThis.fetch = fetch
    }
    const response = await fetch(`${url}/v1/join/any-text`, { method: 'POST', body: offer })
    assert.equal(response.headers.get('content-type'), 'application/sdp')
    const answer = await response.text()
    verifyServerIdentity(answer)
    assert.match(answer, /^a=candidate:/m)
    assert(answer.indexOf('a=identity:') < answer.indexOf('m='))
  })

  it('refuses bad offers with an error code, and other requests with a status', async () => {
    const url = await listen()
    const post = body => fetch(`${url}/v1/join/1`, { method: 'POST', body })
    const refused = await post('not an SDP')
    assert.deepEqual([refused.status, await refused.text()], [200, String(ErrorCode.FailedToSetRemoteDescription)])
    assert.equal(server.connections.size, 0)
    assert.equal((await post('v'.repeat(100_000))).status, 413)
    assert.equal((await fetch(`${url}/v1/join/1`)).status, 404)
    assert.equal((await fetch(`${url}/`)).status, 404)
  })

  it('frees its port when closed while it starts', async () => {
    server = new Server({ http: { host: '127.0.0.1', port: 0 } })
    const listening = server.listen()
    server.close()
    await listening
    assert.equal(server.httpServer.listening, false)
  })

  it('reports a port in use, and frees its port when closed', async () => {
    const url = await listen()
    const { port } = new URL(url)
    const second = new Server({ http: { host: '127.0.0.1', port: Number(port) } })
    await assert.rejects(second.listen(), { code: 'EADDRINUSE' })
    second.close()
    const closed = once(server, 'close')
    server.close()
    await closed
    await listen({ port: Number(port) })
  })
})
