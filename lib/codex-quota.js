import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

const APP_SERVER_ARGS = [
  'app-server',
  '--listen',
  'stdio://',
  '-c',
  'cli_auth_credentials_store="file"',
]
const MAX_BUFFER_BYTES = 8 * 1024 * 1024
const ENV_ALLOWLIST =
  /^(PATH|PATHEXT|HOME|USERPROFILE|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|APPDATA|LOCALAPPDATA|LANG|LC_.*|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS)$/i

export class CodexQuotaError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
    this.name = 'CodexQuotaError'
  }
}

async function executable(path) {
  try {
    const info = await stat(path)
    if (!info.isFile()) return false
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function findCodexBinary(configured) {
  const explicit =
    configured?.trim() ||
    process.env.DSH_MODEL_ALLOWANCE_CODEX_BINARY?.trim() ||
    process.env.DSH_CHATGPT_CODEX_BINARY?.trim()
  if (explicit) {
    if (isAbsolute(explicit) && (await executable(explicit))) return explicit
    throw new CodexQuotaError('unconfigured', `Codex binary is unusable: ${explicit}`)
  }

  const candidates = []
  const pathEntries = (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')
  for (const directory of pathEntries.filter(Boolean)) {
    candidates.push(
      process.platform === 'win32' ? join(directory, 'codex.exe') : join(directory, 'codex'),
    )
  }
  if (process.platform === 'win32') {
    const codexHome = join(homedir(), '.codex')
    candidates.push(
      join(codexHome, 'plugins', '.plugin-appserver', 'codex.exe'),
      join(codexHome, '.sandbox-bin', 'codex.exe'),
    )
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Codex.app/Contents/Resources/codex',
      '/Applications/ChatGPT.app/Contents/Resources/codex',
    )
  }
  for (const candidate of candidates) {
    if (await executable(candidate)) return candidate
  }
  throw new CodexQuotaError(
    'unconfigured',
    'Codex CLI not found; install Codex or set DSH_MODEL_ALLOWANCE_CODEX_BINARY',
  )
}

function childEnvironment(home) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => ENV_ALLOWLIST.test(key)),
  )
  return { ...env, CODEX_HOME: home }
}

class CodexAppServer {
  constructor(binary, home, args = APP_SERVER_ARGS) {
    this.binary = binary
    this.home = home
    this.args = args
    this.sequence = 0
    this.buffer = ''
    this.pending = new Map()
    this.closed = false
    this.closing = undefined
  }

  async start(signal) {
    this.child = spawn(this.binary, this.args, {
      cwd: this.home,
      env: childEnvironment(this.home),
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    /** @type {Promise<void>} */
    this.exited = new Promise((resolve) => {
      const finish = (error) => {
        this.closed = true
        this.fail(error)
        resolve()
      }
      this.child.once('close', () => finish(new Error('Codex app-server connection closed')))
      this.child.once('error', (error) => finish(error))
    })
    this.child.stdin.on('error', (error) => this.fail(error))
    this.child.stdout.on('error', (error) => this.fail(error))
    this.child.stderr.resume()
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk) => this.receive(chunk))
    await this.request(
      'initialize',
      {
        clientInfo: { name: 'dsh-model-allowance', title: 'DSH Model Allowance', version: '1' },
        capabilities: { experimentalApi: true },
      },
      signal,
    )
    this.write({ method: 'initialized' })
  }

  request(method, params, signal) {
    if (this.closed || this.closing) {
      return Promise.reject(new Error('Codex app-server connection closed'))
    }
    if (signal.aborted) return Promise.reject(signal.reason)
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const settle = (callback, value) => {
        this.pending.delete(id)
        signal.removeEventListener('abort', onAbort)
        callback(value)
      }
      const onAbort = () => this.pending.get(id)?.reject(signal.reason)
      this.pending.set(id, {
        resolve: (value) => settle(resolve, value),
        reject: (error) => settle(reject, error),
      })
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        this.write({ id, method, ...(params === undefined ? {} : { params }) })
      } catch (error) {
        settle(reject, error)
      }
    })
  }

  write(value) {
    if (this.closed || this.closing) throw new Error('Codex app-server connection closed')
    this.child.stdin.write(`${JSON.stringify(value)}\n`)
  }

  receive(chunk) {
    if (this.closed) return
    this.buffer += chunk
    if (Buffer.byteLength(this.buffer) > MAX_BUFFER_BYTES) {
      this.fail(new Error('Codex app-server returned oversized output'))
      void this.close()
      return
    }
    let newline = this.buffer.indexOf('\n')
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      if (!line.trim()) {
        newline = this.buffer.indexOf('\n')
        continue
      }
      try {
        this.dispatch(JSON.parse(line))
      } catch (error) {
        this.fail(error)
        void this.close()
        return
      }
      newline = this.buffer.indexOf('\n')
    }
  }

  dispatch(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      throw new Error('Codex app-server returned invalid data')
    }
    if (typeof message.method === 'string') {
      if (message.id !== undefined) {
        this.write({ id: message.id, error: { code: -32601, message: 'Method not found' } })
      }
      return
    }
    const pending = this.pending.get(message.id)
    if (!pending) return
    if (message.error !== undefined) {
      pending.reject(new CodexQuotaError('failed', 'Codex rejected the rate-limit query'))
    } else if ('result' in message) {
      pending.resolve(message.result)
    } else {
      pending.reject(new Error('Codex app-server returned invalid data'))
    }
  }

  fail(error) {
    for (const pending of [...this.pending.values()]) pending.reject(error)
  }

  close() {
    this.closing ??= (async () => {
      this.fail(new Error('Codex app-server connection closed'))
      const child = this.child
      if (!child || this.closed) return
      if (child.exitCode === null && child.signalCode === null) child.kill()
      const force = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {}
      }, 1000)
      force.unref?.()
      try {
        await this.exited
      } finally {
        clearTimeout(force)
      }
    })()
    return this.closing
  }
}

export async function queryCodexRateLimits({ binary, home, signal, args = APP_SERVER_ARGS }) {
  const client = new CodexAppServer(binary, home, args)
  try {
    await client.start(signal)
    const result = await client.request('account/read', { refreshToken: false }, signal)
    if (result?.account?.type !== 'chatgpt') {
      throw new CodexQuotaError(
        'unconfigured',
        'Official Codex is not signed in with a ChatGPT account',
      )
    }
    return await client.request('account/rateLimits/read', undefined, signal)
  } finally {
    await client.close()
  }
}

export async function readLocalCodexRateLimits({ signal }) {
  const binary = await findCodexBinary()
  const home = process.env.CODEX_HOME || join(homedir(), '.codex')
  try {
    await access(join(home, 'auth.json'))
  } catch {
    throw new CodexQuotaError(
      'unconfigured',
      'Official Codex login not found; sign in to Codex first',
    )
  }
  return await queryCodexRateLimits({ binary, home, signal })
}
