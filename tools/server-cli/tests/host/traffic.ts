// Visit a site the way new visitors arrive, until the file named STOP exists.
// Every answer must come from the site itself: a 5xx or no answer is a failure.
export {}
const [host, stop] = Bun.argv.slice(2)
if (!host || !stop) throw new Error('Expected a hostname and a file to wait for')
let visits = 0
let longest = 0
const failures: string[] = []

async function visit(...extra: string[]) {
  const start = Date.now()
  const child = Bun.spawn(
    [
      'curl', '-sk', '-o', '/dev/null', '--max-time', '60', '-w', '%{http_code} %{errormsg}',
      '--resolve', host + ':443:127.0.0.1', ...extra, `https://${host}/health?visit=${++visits}`,
    ],
    { stdout: 'pipe' },
  )
  const answer = await new Response(child.stdout).text()
  if (!/^[234]/.test(answer)) failures.push(new Date().toISOString() + ' ' + extra.join(' ').slice(0, 20) + ' ' + answer)
  longest = Math.max(longest, Date.now() - start)
}

const body = 'x'.repeat(20_000)
await Promise.all(
  Array.from({ length: 9 }, async (_, i) => {
    while (!(await Bun.file(stop).exists())) {
      await (i % 3 ? visit() : visit('--data', body))
      await Bun.sleep(20)
    }
  }),
)
console.log(JSON.stringify({ visits, failed: failures.length, longest, failures: failures.slice(0, 10) }))
process.exit(failures.length || visits < 50 ? 1 : 0)
