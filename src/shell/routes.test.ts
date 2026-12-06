import { describe, expect, test } from 'bun:test'
import { resolve } from './routes'

describe('routes', () => {
  test('each tool has its own path', () => {
    expect(resolve('/swap', '')).toEqual({ id: 'swap' })
    expect(resolve('/debug', '')).toEqual({ id: 'debug' })
    expect(resolve('/recover', '')).toEqual({ id: 'recover' })
    expect(resolve('/token', '')).toEqual({ id: 'token' })
    expect(resolve('/book', '')).toEqual({ id: 'book' })
    expect(resolve('/book/ch04', '')).toEqual({ id: 'book' })
    expect(resolve('/book/ch04/', '#dleq')).toEqual({ id: 'book', redirect: '/book/ch04#dleq' })
  })

  test('/ opens Swap', () => {
    expect(resolve('/', '')).toEqual({ id: 'swap', redirect: '/swap' })
    expect(resolve('/nowhere', '')).toEqual({ id: 'swap', redirect: '/swap' })
  })

  test('/restore is Recover', () => {
    expect(resolve('/restore', '')).toEqual({ id: 'recover', redirect: '/recover' })
    expect(resolve('/restore/', '#/recover')).toEqual({ id: 'recover', redirect: '/recover' })
  })

  test("Cashu Recovery's #/clean-token is the Token tab, from any path", () => {
    expect(resolve('/', '#/clean-token')).toEqual({ id: 'token', redirect: '/token' })
    expect(resolve('/recover', '#/clean-token')).toEqual({ id: 'token', redirect: '/token' })
    expect(resolve('/restore/', '#/clean-token')).toEqual({ id: 'token', redirect: '/token' })
  })

  test("Debug keeps what's after its #", () => {
    expect(resolve('/debug', '#lnbc1...')).toEqual({ id: 'debug' })
    expect(resolve('/debug/', '#lnbc1...')).toEqual({ id: 'debug', redirect: '/debug#lnbc1...' })
  })
})
