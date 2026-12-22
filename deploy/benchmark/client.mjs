import { writeSync } from 'node:fs'
import mineflayer from 'mineflayer'
import minecraftData from 'minecraft-data'

const HOST = '127.0.0.1'
const CONNECT_LIMIT_MS = 100_000

function integer (raw, low, high) {
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,4}$/.test(raw) || Number(raw) < low || Number(raw) > high) {
    throw new Error('Invalid benchmark limit')
  }
  return Number(raw)
}

export function options (env) {
  const version = env.MC_VERSION
  if (typeof version !== 'string' || !/^(?:1\.20(?:\.[1-6])?|1\.21(?:\.(?:[1-9]|1[01]))?|26\.1(?:\.[12])?)$/.test(version)) {
    throw new Error('Unsupported Minecraft version')
  }
  // minecraft-data may fall back to an older minor version on some patch
  // releases. Only select a tested client with exactly the same wire protocol.
  const protocol = minecraftData.versions.pc.find(row => row.minecraftVersion === version)?.version
  const clientVersion = mineflayer.testedVersions.find(v => minecraftData.versionsByMinecraftVersion.pc[v]?.version === protocol)
  if (!protocol || !clientVersion) throw new Error('Unsupported Minecraft protocol')
  return {
    requested: integer(env.PLAYERS, 1, 16),
    seconds: integer(env.DURATION_SECONDS, 10, 300),
    port: integer(env.GAME_PORT, 1024, 65535),
    version: clientVersion
  }
}

export function clientOptions ({ port, version }, index) {
  return {
    host: HOST, port, version,
    username: 'HelixLoad' + String(index + 1).padStart(2, '0'),
    auth: 'offline', profilesFolder: false,
    viewDistance: 3,
    chat: 'disabled',
    plugins: { chat: false, resource_pack: false },
    hideErrors: true, logErrors: false
  }
}

// A short walk, jump, return, and pause. Rotate phases to avoid a burst of
// identical packets from every client at the start of a sample.
export function step (bot, phase) {
  bot.setControlState('forward', phase < 3)
  bot.setControlState('jump', phase === 1)
  bot.setControlState('back', phase >= 5 && phase < 8)
}

export function simulate (config, ready, create = mineflayer.createBot) {
  return new Promise(resolve => {
    const stats = { joined: 0, requested: config.requested, active_peak: 0, disconnected: 0, duration_seconds: 0, player_seconds: 0 }
    const bots = []
    let started = null
    let finished = false
    let launch, motion, end
    const deadline = setTimeout(() => finish(false), CONNECT_LIMIT_MS)

    function finish (success) {
      if (finished) return
      finished = true
      clearTimeout(deadline)
      clearTimeout(launch)
      clearInterval(motion)
      clearTimeout(end)
      if (started !== null) {
        stats.duration_seconds = success ? config.seconds : Math.min(config.seconds, Math.floor((performance.now() - started) / 1000))
        stats.player_seconds = stats.duration_seconds * config.requested
      }
      for (const bot of bots) {
        try { bot.end() } catch { /* Already closed. */ }
      }
      resolve({ stats, success })
    }

    function join () {
      const index = bots.length
      let bot
      try {
        bot = create(clientOptions(config, index))
      } catch {
        return finish(false)
      }
      bots.push(bot)
      function lost () {
        if (finished) return
        stats.disconnected++
        finish(false)
      }
      bot.on('error', lost)
      bot.once('kicked', lost)
      bot.once('end', lost)
      bot.once('spawn', () => {
        // Require the spawn position and local chunk to be loaded, not merely
        // a TCP connection or even a successful login.
        bot.once('physicsTick', () => {
          if (finished) return
          stats.joined++
          stats.active_peak = stats.joined
          if (stats.joined !== config.requested) return
          clearTimeout(deadline)
          ready()
          started = performance.now()
          let tick = 0
          function move () {
            for (let i = 0; i < bots.length; i++) step(bots[i], (tick + i * 3) % 16)
            tick++
          }
          move()
          motion = setInterval(move, 250)
          end = setTimeout(() => finish(true), config.seconds * 1000)
        })
      })
      if (bots.length < config.requested) launch = setTimeout(join, 500)
    }
    join()
  })
}

if (import.meta.main) {
  // The only stdout contract is the fixed readiness marker and final counters.
  // Protocol diagnostics may contain arbitrary server-supplied strings.
  console.log = console.error = console.warn = () => {}
  // The broker tells a failed load (20) from a client that never got that far.
  // Keep this in step with FAILED_LOAD in benchmark.rs.
  let exitCode = 1
  function fail () {
    writeSync(2, 'Minecraft simulation could not sustain the full player load.\n')
    process.exit(exitCode)
  }
  process.on('uncaughtException', fail)
  process.on('unhandledRejection', fail)
  const config = options(process.env)
  exitCode = 20
  const result = await simulate(config, () => writeSync(1, 'HELIX_LOAD_READY\n'))
  writeSync(1, JSON.stringify(result.stats) + '\n')
  if (!result.success) fail()
  process.exit(0)
}
