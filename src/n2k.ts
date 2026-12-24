import {
  CMD_SELECT_PRESET,
  CMD_SAVE_PRESET,
  CMD_PAGE_NAV,
  PRODUCT_ID,
  UNK1,
  UNK2,
  PROPERTY_SEPARATOR,
  PGN_SINGLE,
  PGN_FAST,
  DEFAULT_SRC,
  DEFAULT_DST,
  DEFAULT_PRIO,
  PROP_SLEEP,
  PROP_DISPLAY,
  PROP_BACKLIGHT,
  PROP_BRIGHTNESS,
  PROP_COLOR,
  BACKLIGHT_LEVELS,
  COLORS,
  SLEEP,
  WAKE,
  buildPropertyHeader
} from './protocol'

export interface PgnMessage {
  pgn: number
  dst: number
  prio: number
  src: number
  [key: string]: any
}

// Null until configured or discovered: property commands are refused without it.
let currentGroupId: Buffer | null = null

export function setGroupId(groupId: Buffer | null): void {
  currentGroupId = groupId
}

export function getGroupId(): Buffer | null {
  return currentGroupId
}

// Payload = wire bytes after the command byte. Checks the GNX header
// (08 0a 0a ... 08 1f for 0xe5, 08 11 for 0xe7) and returns group ID bytes 7-10.
export function extractGroupIdFromPayload(payload: Buffer | null, cmd: number): Buffer | null {
  if (!payload || !Buffer.isBuffer(payload) || payload.length < 13) return null
  if (payload[0] !== 0x08 || payload[1] !== 0x0a || payload[2] !== 0x0a) return null
  if (payload[11] !== 0x08 || payload[12] !== (cmd === 0xe5 ? 0x1f : 0x11)) return null
  const id = payload.slice(7, 11)
  if (id.every(b => b === 0)) return null
  return id
}

export interface PropertyMessage {
  groupId: Buffer
  name: string
  value: number
  fingerprint: [number, number]
  seq: number | null  // null when T5/T6 are not a valid counter encoding
}

// Parses a 0xe5 property payload (after the command byte). The trailer follows the value byte.
export function parsePropertyPayload(payload: Buffer | null): PropertyMessage | null {
  const groupId = extractGroupIdFromPayload(payload, 0xe5)
  if (!groupId || !payload || payload.length < 14) return null
  const strLen = payload[13]
  const valueOffset = 14 + strLen + 3
  const t = valueOffset + 1
  if (strLen < 1 || payload.length < t + 7) return null
  const extended = payload[t] === TRAILER_EXT[0] && payload[t + 1] === TRAILER_EXT[1]
  if (extended && payload.length < t + 9) return null
  const fp = extended ? t + 4 : t + 3
  const counter = extended ? [payload[t + 6], payload[t + 7], payload[t + 8]] : [payload[t + 5], payload[t + 6]]
  return {
    groupId,
    name: payload.toString('ascii', 14, 14 + strLen - 1),
    value: payload[valueOffset],
    fingerprint: [payload[fp], payload[fp + 1]],
    seq: decodeCounter(...counter)
  }
}

// --- PGN 61184 builders (field-based, encoded by canboatjs) ---

function buildButtonPgn(
  command: number,
  paramName: string,
  paramValue: number,
  src: number
): PgnMessage {
  return {
    pgn: PGN_SINGLE,
    dst: DEFAULT_DST,
    prio: DEFAULT_PRIO,
    src,
    'Manufacturer Code': 229,
    'Industry Code': 4,
    'Command': command,
    'Product ID': PRODUCT_ID,
    'Unknown 1': UNK1,
    'Unknown 2': UNK2,
    [paramName]: paramValue
  }
}

export function buildSelectPreset(index: number, src: number = DEFAULT_SRC): PgnMessage {
  if (!Number.isInteger(index) || index < 0 || index > 3) {
    throw new Error(`Preset index must be 0-3, got ${index}`)
  }
  return buildButtonPgn(CMD_SELECT_PRESET, 'Preset Index', index, src)
}

export function buildSavePreset(index: number, src: number = DEFAULT_SRC): PgnMessage {
  if (!Number.isInteger(index) || index < 0 || index > 3) {
    throw new Error(`Preset index must be 0-3, got ${index}`)
  }
  return buildButtonPgn(CMD_SAVE_PRESET, 'Preset Index', index, src)
}

export function buildPageNav(direction: 'next' | 'previous', src: number = DEFAULT_SRC): PgnMessage {
  const param = direction === 'next' ? 0 : 1
  return buildButtonPgn(CMD_PAGE_NAV, 'Direction', param, src)
}

// --- PGN 126720 builders (payload as pre-built Buffer) ---

// Per-property sequence counters (mimics real keypad behavior).
// Each property name maintains its own independent counter.
// On the wire the counter C is the varint (7 bits per byte, bit 7 = more follows)
// of V = (C << 4) | 0x0e. Up to C = 1023 it fits 2 bytes and the trailer starts
// with 0x2e; from 1024 it takes 3 bytes and the trailer starts with 2f 07
// (seen from the real keypad and the displays once a property passes 1023).
const propertyCounters = new Map<string, number>()
const MAX_SEQ = 0x1FFFF  // largest counter a 3-byte varint holds
const TRAILER = [0x2e]
const TRAILER_EXT = [0x2f, 0x07]

export function resetCounters(): void {
  propertyCounters.clear()
}

// Clears everything learned from the bus or config (called on plugin start).
export function resetDiscovery(): void {
  propertyCounters.clear()
  fingerprints.clear()
  manualFingerprint = null
  currentGroupId = null
}

// Decodes the 2- or 3-byte counter varint; null for bytes that are not a valid
// varint. The low nibble is not part of the counter: it identifies the writer
// (0xe for keypads, other values for displays changing a setting from their menu).
export function decodeCounter(...bytes: number[]): number | null {
  if (bytes.length < 2 || bytes.length > 3) return null
  let v = 0
  for (let i = 0; i < bytes.length; i++) {
    const last = i === bytes.length - 1
    if (last ? bytes[i] > 0x7f : bytes[i] < 0x80) return null
    v |= (bytes[i] & 0x7f) << (7 * i)
  }
  return v >> 4
}

// Always at least 2 bytes: the 0x2e trailer has a fixed 2-byte counter (C = 0 is 8e 00).
function encodeCounter(seq: number): number[] {
  let v = (seq << 4) | 0x0e
  const out: number[] = []
  while (v > 0x7f || out.length === 0) {
    out.push(0x80 | (v & 0x7f))
    v >>>= 7
  }
  out.push(v)
  return out
}

// Next buildTrailing call will send (stored + 1) & MAX_SEQ.
// shortcut: a stored MAX_SEQ makes the next send wrap to 0; whether displays accept the wrap is unverified on hardware.
export function ensureCounterAbove(property: string, minSeq: number): void {
  const current = propertyCounters.get(property) ?? -1
  const clamped = minSeq & MAX_SEQ
  if (current < clamped) {
    propertyCounters.set(property, clamped)
  }
}

// Keypad fingerprint bytes. Displays store the fingerprint of the last writer
// of each property. They accept a fingerprint of any device of the group (a
// keypad's or a display's, not necessarily the stored one) but reject 00 00.
// Tracked per property and refreshed from every property message; for a
// property not seen yet, any learned fingerprint is used. A manual config
// value overrides all of them.
const fingerprints = new Map<string, [number, number]>()
let manualFingerprint: [number, number] | null = null

export function setFingerprint(fp: [number, number], property?: string): void {
  if (property === undefined) manualFingerprint = fp
  else fingerprints.set(property, fp)
}

function buildTrailing(property: string): Buffer {
  const fp = manualFingerprint ?? fingerprints.get(property) ?? fingerprints.values().next().value
  const prev = propertyCounters.get(property) ?? -1
  const seq = (prev + 1) & MAX_SEQ
  propertyCounters.set(property, seq)
  const counter = encodeCounter(seq)
  return Buffer.from([
    ...(counter.length > 2 ? TRAILER_EXT : TRAILER),
    0x80 | (Math.random() * 128 | 0),  // T1: random nonce, bit 7 must be set or displays reject
    0xb0,                               // T2: 1-bit state flag — 0xb0 is safe constant
    fp?.[0] ?? 0,                       // keypad fingerprint byte 1
    fp?.[1] ?? 0,                       // keypad fingerprint byte 2
    ...counter
  ])
}

function buildPropertyPayload(property: string, value: number): Buffer {
  if (!currentGroupId) throw new Error('GNX group ID not known yet')
  const strLen = property.length + 1
  const strBuf = Buffer.from(property + '\0', 'ascii')
  const valueBuf = Buffer.from([value])

  // Skip first byte of header (command byte 0xe5) — canboatjs writes it from PGN Match
  return Buffer.concat([
    buildPropertyHeader(currentGroupId).slice(1),
    Buffer.from([strLen]),
    strBuf,
    PROPERTY_SEPARATOR,
    valueBuf,
    buildTrailing(property)
  ])
}

function buildPropertyPgn(property: string, value: number, src: number): PgnMessage {
  return {
    pgn: PGN_FAST,
    dst: DEFAULT_DST,
    prio: DEFAULT_PRIO,
    src,
    'Manufacturer Code': 229,
    'Industry Code': 4,
    'Command': 0xe5,
    'Payload': buildPropertyPayload(property, value)
  }
}

export function buildSleepWake(sleep: boolean, src: number = DEFAULT_SRC): PgnMessage {
  return buildPropertyPgn(PROP_SLEEP, sleep ? SLEEP : WAKE, src)
}

export function buildDisplaySelect(index: number, src: number = DEFAULT_SRC): PgnMessage {
  if (!Number.isInteger(index) || index < 0 || index > 255) {
    throw new Error(`Display index must be an integer 0-255, got ${index}`)
  }
  return buildPropertyPgn(PROP_DISPLAY, index, src)
}

export function buildBacklight(level: number, src: number = DEFAULT_SRC): PgnMessage {
  if (!Number.isInteger(level) || level < 0 || level >= BACKLIGHT_LEVELS) {
    throw new Error(`Backlight level must be 0-${BACKLIGHT_LEVELS - 1}, got ${level}`)
  }
  return buildPropertyPgn(PROP_BACKLIGHT, level, src)
}

export function isValidBrightness(percent: unknown): percent is number {
  return Number.isInteger(percent) && (percent as number) >= 10 && (percent as number) <= 100 && (percent as number) % 10 === 0
}

export function buildBrightness(percent: number, src: number = DEFAULT_SRC): PgnMessage {
  if (!isValidBrightness(percent)) {
    throw new Error(`Brightness must be 10-100 in steps of 10, got ${percent}`)
  }
  return buildPropertyPgn(PROP_BRIGHTNESS, percent, src)
}

export function buildColor(color: number, src: number = DEFAULT_SRC): PgnMessage {
  if (!Number.isInteger(color) || color < 0 || color >= COLORS.length) {
    throw new Error(`Color must be 0-${COLORS.length - 1}, got ${color}`)
  }
  return buildPropertyPgn(PROP_COLOR, color, src)
}
