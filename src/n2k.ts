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

// Parses a 0xe5 property payload (after the command byte), trailer at fixed offsets.
export function parsePropertyPayload(payload: Buffer | null): PropertyMessage | null {
  const groupId = extractGroupIdFromPayload(payload, 0xe5)
  if (!groupId || !payload || payload.length < 14) return null
  const strLen = payload[13]
  const valueOffset = 14 + strLen + 3
  const t = valueOffset + 1
  if (strLen < 1 || payload.length < t + 7) return null
  return {
    groupId,
    name: payload.toString('ascii', 14, 14 + strLen - 1),
    value: payload[valueOffset],
    fingerprint: [payload[t + 3], payload[t + 4]],
    seq: decodeCounter(payload[t + 5], payload[t + 6])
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
// Counter space is 10-bit (0-1023), wrapping at 1024.
// Bytes 5-6 encode counter C as: byte5 = 0x8e + (C & 7) * 0x10, byte6 = C >> 3.
// T6 must stay in 0x00-0x7f range (max counter 1023); displays silently
// reject messages with T6 >= 0x80.
const propertyCounters = new Map<string, number>()
const MAX_SEQ = 0x3FF  // 1023 — maximum valid counter value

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

// Returns null for bytes that are not a valid counter encoding (T5 = 0x8e..0xfe step 0x10, T6 <= 0x7f).
export function decodeCounter(t5: number, t6: number): number | null {
  if (t5 < 0x8e || (t5 & 0x0f) !== 0x0e || t6 > 0x7f) return null
  return (t6 << 3) | ((t5 - 0x8e) >> 4)
}

// Next buildTrailing call will send (stored + 1) & MAX_SEQ.
// shortcut: a stored 1023 makes the next send wrap to 0; whether displays accept the wrap is unverified on hardware.
export function ensureCounterAbove(property: string, minSeq: number): void {
  const current = propertyCounters.get(property) ?? -1
  const clamped = minSeq & MAX_SEQ
  if (current < clamped) {
    propertyCounters.set(property, clamped)
  }
}

// Keypad fingerprint bytes — must match the fingerprint stored on the GNX
// displays for the property being set.  Displays persist the fingerprint of
// the last keypad that successfully changed each property and reject commands
// from a different fingerprint, so it is tracked per property and refreshed
// from every property message.  A manual config value overrides all of them.
const fingerprints = new Map<string, [number, number]>()
let manualFingerprint: [number, number] | null = null

export function setFingerprint(fp: [number, number], property?: string): void {
  if (property === undefined) manualFingerprint = fp
  else fingerprints.set(property, fp)
}

function buildTrailing(property: string): Buffer {
  const fp = manualFingerprint ?? fingerprints.get(property)
  const prev = propertyCounters.get(property) ?? -1
  const seq = (prev + 1) & MAX_SEQ
  propertyCounters.set(property, seq)
  const buf = Buffer.alloc(7)
  buf[0] = 0x2e
  buf[1] = 0x80 | (Math.random() * 128 | 0)  // T1: random nonce, bit 7 must be set or displays reject
  buf[2] = 0xb0         // T2: 1-bit state flag — 0xb0 is safe constant
  buf[3] = fp?.[0] ?? 0  // T3: keypad fingerprint byte 1
  buf[4] = fp?.[1] ?? 0  // T4: keypad fingerprint byte 2
  buf[5] = 0x8e + (seq & 7) * 0x10  // T5: counter low bits
  buf[6] = (seq >> 3) & 0x7f         // T6: counter high bits (must be 0x00-0x7f)
  return buf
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


