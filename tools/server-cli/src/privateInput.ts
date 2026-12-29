export async function boundedInput(limit = 4096) {
  if (process.stdin.isTTY) throw new Error('Expected private input via stdin')
  const timer = setTimeout(() => process.exit(1), 10000)
  try {
    let count = 0
    const chunks: Buffer[] = []
    for await (const chunk of process.stdin) {
      count += chunk.length
      if (count > limit) throw new Error('Request too large')
      chunks.push(chunk)
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally {
    clearTimeout(timer)
  }
}

export async function boundedBytes(stream: ReadableStream<Uint8Array>, limit: number) {
  const reader = stream.getReader()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    void reader.cancel()
  }, 60_000)
  const parts: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (timedOut) throw new Error('Input timed out')
      if (done) return Buffer.concat(parts, length)
      length += value.byteLength
      if (length > limit) {
        void reader.cancel()
        throw new Error('Input too large')
      }
      parts.push(value)
    }
  } finally {
    clearTimeout(timer)
    reader.releaseLock()
  }
}
