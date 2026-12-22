import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import test from 'node:test'
import mc from 'minecraft-protocol'
import minecraftData from 'minecraft-data'
import prismarineChunk from 'prismarine-chunk'
import { Vec3 } from 'vec3'
import { options, clientOptions, simulate, step } from './client.mjs'

const env = { GAME_PORT: '25565', PLAYERS: '2', DURATION_SECONDS: '10', MC_VERSION: '1.21.1' }

test('only exact supported Minecraft protocols, loopback and bounded offline identities', () => {
  for (const [key, value] of [
    ['GAME_PORT', '0'], ['GAME_PORT', '65536'], ['GAME_PORT', '25565.5'],
    ['PLAYERS', '0'], ['PLAYERS', '17'], ['PLAYERS', '1e1'],
    ['DURATION_SECONDS', '9'], ['DURATION_SECONDS', '301'], ['MC_VERSION', '26.4'], ['MC_VERSION', 'latest']
  ]) assert.throws(() => options({ ...env, [key]: value }))
  for (const version of ['1.20', '1.21', '26.1', '26.1.1', '26.1.2',
    ...Array.from({ length: 6 }, (_, i) => '1.20.' + (i + 1)),
    ...Array.from({ length: 11 }, (_, i) => '1.21.' + (i + 1))]) {
    const cfg = options({ ...env, MC_VERSION: version, HOST: 'example.invalid', PLAYERS: '16', DURATION_SECONDS: '300' })
    const bot = clientOptions(cfg, 15)
    assert.equal(bot.host, '127.0.0.1')
    assert.equal(bot.auth, 'offline')
    assert.equal(bot.username, 'HelixLoad16')
    assert.equal(bot.chat, 'disabled')
    assert.equal(minecraftData.versionsByMinecraftVersion.pc[version].version, minecraftData(bot.version).version.version)
  }
})

test('the movement pattern includes both rest and activity', () => {
  const controls = {}
  const bot = { setControlState (key, enabled) { controls[key] = enabled } }
  step(bot, 1)
  assert.deepEqual(controls, { forward: true, back: false, jump: true })
  step(bot, 6)
  assert.deepEqual(controls, { forward: false, back: true, jump: false })
  step(bot, 13)
  assert.deepEqual(controls, { forward: false, back: false, jump: false })
})

test('a failed or incomplete join never starts measurement', async () => {
  const bot = Object.assign(new EventEmitter(), { end () {} })
  const pending = simulate(options(env), () => assert.fail('incomplete load'), () => bot)
  bot.emit('spawn')
  bot.emit('physicsTick')
  bot.emit('end')
  const { stats, success } = await pending
  assert.equal(success, false)
  assert.equal(stats.joined, 1)
  assert.equal(stats.disconnected, 1)
  assert.equal(stats.player_seconds, 0)
})

test('an early disconnect during a sample fails and closes every client', async () => {
  let ready = false
  let closed = false
  const bot = Object.assign(new EventEmitter(), { end () { closed = true }, setControlState () {} })
  const pending = simulate(options({ ...env, PLAYERS: '1' }), () => { ready = true }, () => bot)
  bot.emit('spawn')
  assert.equal(ready, false)
  bot.emit('physicsTick')
  assert.equal(ready, true)
  bot.emit('kicked')
  bot.emit('end')
  const { stats, success } = await pending
  assert.equal(success, false)
  assert.equal(stats.disconnected, 1)
  assert.equal(closed, true)
})

test('exit codes tell a failed load from a client that never tried to join', async () => {
  // Hold a port that accepts connections and drops them, so no real server is involved.
  const closed = createServer(socket => socket.destroy()).listen(0, '127.0.0.1')
  await once(closed, 'listening')
  try {
    const run = async extra => {
      const worker = spawn(process.execPath, ['client.mjs'], {
        env: { ...env, PLAYERS: '1', GAME_PORT: String(closed.address().port), ...extra },
        windowsHide: true, timeout: 20000, stdio: 'ignore'
      })
      return (await once(worker, 'close'))[0]
    }
    assert.deepEqual(await Promise.all([run({}), run({ MC_VERSION: 'latest' })]), [20, 1])
  } finally {
    closed.close()
  }
})

test('two real offline clients walk and jump on a disposable 1.21.1 protocol fixture', { timeout: 24000 }, async t => {
  const version = '1.21.1'
  const server = mc.createServer({ version, host: '127.0.0.1', port: 0, 'online-mode': false, encryption: false, hideErrors: true })
  t.after(() => server.close())
  const data = minecraftData(version)
  const Chunk = prismarineChunk(version)
  const chunk = new Chunk()
  for (let x = 0; x < 16; ++x) {
    for (let z = 0; z < 16; ++z) chunk.setBlockStateId(new Vec3(x, 63, z), data.blocksByName.stone.defaultState)
  }
  const walked = new Set()
  const jumped = new Set()
  server.on('playerJoin', client => {
    client.write('login', { ...data.loginPacket, entityId: client.id, viewDistance: 3, enforceSecureChat: false })
    client.write('map_chunk', {
      x: 0, z: 0, heightmaps: { type: 'compound', name: '', value: {} }, chunkData: chunk.dump(),
      blockEntities: [], skyLightMask: [], blockLightMask: [], emptySkyLightMask: [], emptyBlockLightMask: [], skyLight: [], blockLight: []
    })
    client.write('position', { x: 8, y: 64, z: 8, yaw: 0, pitch: 0, flags: 0, teleportId: 1 })
    client.write('update_health', { health: 20, food: 20, foodSaturation: 5 })
    client.on('position', p => {
      if (Math.abs(p.z - 8) > 0.2) walked.add(client.username)
      if (p.y > 64.3) jumped.add(client.username)
    })
  })
  await once(server, 'listening')
  const worker = spawn(process.execPath, ['--max-old-space-size=384', 'client.mjs'], {
    env: { ...env, GAME_PORT: String(server.socketServer.address().port) },
    windowsHide: true, timeout: 20000
  })
  t.after(() => worker.kill())
  let stdout = ''
  let stderr = ''
  worker.stdout.on('data', value => { stdout += value })
  worker.stderr.on('data', value => { stderr += value })
  const [code] = await once(worker, 'close')
  assert.equal(code, 0, stderr + stdout)
  const lines = stdout.trim().split('\n')
  assert.equal(lines.length, 2)
  assert.equal(lines[0], 'HELIX_LOAD_READY')
  assert.deepEqual(JSON.parse(lines[1]), {
    joined: 2, requested: 2, active_peak: 2, disconnected: 0, duration_seconds: 10, player_seconds: 20
  })
  assert.equal(walked.size, 2)
  assert.equal(jumped.size, 2)
})
