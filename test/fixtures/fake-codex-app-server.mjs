let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let newline = buffer.indexOf('\n')
  while (newline !== -1) {
    const line = buffer.slice(0, newline)
    buffer = buffer.slice(newline + 1)
    if (!line.trim()) {
      newline = buffer.indexOf('\n')
      continue
    }
    const message = JSON.parse(line)
    if (message.id === undefined) {
      newline = buffer.indexOf('\n')
      continue
    }
    const results = {
      initialize: { protocolVersion: '1' },
      'account/read': { account: { type: 'chatgpt' } },
      'account/rateLimits/read': {
        rateLimits: {
          limitId: 'codex',
          primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1796495712 },
          secondary: { usedPercent: 50, windowDurationMins: 10080, resetsAt: 1796909616 },
        },
      },
    }
    const result = results[message.method]
    if (result === undefined) {
      process.stdout.write(
        `${JSON.stringify({ id: message.id, error: { code: -32601, message: 'Method not found' } })}\n`,
      )
    } else {
      process.stdout.write(`${JSON.stringify({ id: message.id, result })}\n`)
    }
    newline = buffer.indexOf('\n')
  }
})
