import { useState, useEffect } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { UR, UREncoder } from '@gandlaf21/bc-ur'
import { Buffer } from 'buffer'

/** Up to here a token is one still QR code by default. */
export const SINGLE_QR_MAX = 2000
/** The most a single QR code holds with room to spare (2,953 bytes at the lowest correction). */
export const STATIC_QR_LIMIT = 2900
/** From here a still code is dense enough that the animated one is worth offering. */
export const ANIMATED_QR_FROM = 700

export type QRMode = 'static' | 'animated'

interface Props {
  value: string
  size?: number
  mode?: QRMode
}

/** Always black on white, whatever the theme: that's what scanners read. */
const colours = { bgColor: '#ffffff', fgColor: '#000000' }

export function TokenQR({ value, size = 200, mode = value.length <= SINGLE_QR_MAX ? 'static' : 'animated' }: Props) {
  if (mode === 'static' && value.length <= STATIC_QR_LIMIT) {
    // A short token can afford more error correction; a long one needs the room.
    return <QRCodeSVG value={value} size={size} level={value.length <= 400 ? 'M' : 'L'} {...colours} />
  }

  return <AnimatedQR key={value} value={value} size={size} />
}

function createAnimatedEncoder(value: string): UREncoder {
  const messageBuffer = Buffer.from(value)
  const ur = UR.fromBuffer(messageBuffer)
  return new UREncoder(ur, 150, 0)
}

function AnimatedQR({ value, size }: { value: string; size: number }) {
  const [fragment, setFragment] = useState(() => createAnimatedEncoder(value).nextPart())

  useEffect(() => {
    const encoder = createAnimatedEncoder(value)
    encoder.nextPart()

    const interval = setInterval(() => {
      setFragment(encoder.nextPart())
    }, 250)

    return () => {
      clearInterval(interval)
    }
  }, [value])

  if (!fragment) return null

  return <QRCodeSVG value={fragment.toUpperCase()} size={size} level="L" {...colours} />
}
