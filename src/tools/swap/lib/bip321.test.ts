import { describe, expect, test } from 'bun:test'
import { bip321Uri, satsToBtcString } from './bip321'

describe('satsToBtcString', () => {
  test('formats decimal BTC without exponent or trailing zeros', () => {
    expect(satsToBtcString(51_389)).toBe('0.00051389')
    expect(satsToBtcString(100_000_000)).toBe('1')
    expect(satsToBtcString(150_000_000)).toBe('1.5')
    expect(satsToBtcString(1)).toBe('0.00000001')
    expect(satsToBtcString(0)).toBe('0')
  })
  test('rejects non-integer amounts', () => {
    expect(() => satsToBtcString(1.5)).toThrow()
    expect(() => satsToBtcString(-1)).toThrow()
  })
})

describe('bip321Uri', () => {
  test('mainnet address in the body with encoded label and message', () => {
    expect(bip321Uri('bc1qexample', { sats: 50_000, label: 'Cashu Swap', message: 'Send exactly 50,000 sats' })).toBe(
      'bitcoin:bc1qexample?amount=0.0005&label=Cashu%20Swap&message=Send%20exactly%2050%2C000%20sats',
    )
  })
  test('testnet and regtest addresses go in their HRP key', () => {
    expect(bip321Uri('tb1qexample', { sats: 1 })).toBe('bitcoin:?tb=tb1qexample&amount=0.00000001')
    expect(bip321Uri('bcrt1qexample')).toBe('bitcoin:?bcrt=bcrt1qexample')
  })
})
