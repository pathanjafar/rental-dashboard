import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KEEP_AWAKE_INTERVAL_MS, pingSelf, startKeepAwake } from '../src/lib/keep-awake'

let server: Server | undefined
let timer: NodeJS.Timeout | undefined

async function listen(status: number) {
  const paths: (string | undefined)[] = []
  server = createServer((req, res) => {
    paths.push(req.url)
    res.writeHead(status).end('{}')
  })
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, paths }
}

afterEach(async () => {
  clearInterval(timer)
  timer = undefined
  const open = server
  server = undefined
  if (open) {
    open.closeAllConnections()
    await new Promise((done) => open.close(done))
  }
})

describe('keep-awake ping', () => {
  it('leaves room for two missed pings inside the 15-minute limit', () => {
    expect(KEEP_AWAKE_INTERVAL_MS * 3).toBeLessThanOrEqual(15 * 60 * 1000)
  })

  it('stays off when there is no public URL', () => {
    expect(startKeepAwake(undefined)).toBeUndefined()
  })

  it('requests /health again and again', async () => {
    const { url, paths } = await listen(200)
    timer = startKeepAwake(url, 20)
    await vi.waitFor(() => expect(paths.length).toBeGreaterThanOrEqual(3))
    expect(new Set(paths)).toEqual(new Set(['/health']))
  })

  it('reports an error answer without throwing', async () => {
    const { url } = await listen(503)
    await expect(pingSelf(url)).resolves.toBe(false)
  })

  it('survives an unreachable or malformed address', async () => {
    const { url } = await listen(200)
    server!.closeAllConnections()
    await new Promise((done) => server!.close(done))
    server = undefined
    await expect(pingSelf(url)).resolves.toBe(false)
    await expect(pingSelf('not a url')).resolves.toBe(false)
  })
})
