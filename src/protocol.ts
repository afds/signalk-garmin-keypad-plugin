export const PLUGIN_ID = 'signalk-garmin-keypad'

// PGN numbers
export const PGN_SINGLE = 61184
export const PGN_FAST = 126720

// PGN 61184 command bytes
export const CMD_SELECT_PRESET = 0x84
export const CMD_SAVE_PRESET = 0x85
export const CMD_PAGE_NAV = 0x49

// Device identification bytes (constant in all PGN 61184 messages)
export const PRODUCT_ID = 0x17
export const UNK1 = 0x02
export const UNK2 = 0x02

// PGN 126720 property names
export const PROP_SLEEP = 'gnx_sleep_mode_id'
export const PROP_DISPLAY = 'gnx_selected_disp'
export const PROP_DISP_CNT = 'gnx_disp_cnt'
// Keypad backlight button: 0 = full, 1 = dim (to the PROP_BRIGHTNESS percent), 2 = off.
// The button cycles 0 -> 1 -> 2 -> 0.
export const PROP_BACKLIGHT = 'gnx_intensity_state_id'
export const BACKLIGHT_LEVELS = 3
export const BACKLIGHT_DIM = 1
// Brightness percent in 10% steps, 10-100: applied at once, and the level used by BACKLIGHT_DIM
export const PROP_BRIGHTNESS = 'gnx_intensity_id'
// Display color mode: see COLORS. 7 = custom RGB (gnx_custon_color_id), not supported.
export const PROP_COLOR = 'gnx_color_id'
export const COLORS = ['white', 'red', 'green', 'blue', 'orange', 'amber', 'magenta'] as const

// Sleep/wake values
export const SLEEP = 0
export const WAKE = 1

// Minimum gap between messages the plugin sends. A property command is 7-8 CAN
// frames; some gateways (an MCP2515 SocketCAN interface defaults to a 10-frame
// transmit queue) silently drop the tail of a second message sent back to back.
export const SEND_GAP_MS = 50

// N2K defaults
export const DEFAULT_SRC = 0
export const DEFAULT_DST = 255
export const DEFAULT_PRIO = 7

// Property command header layout (14 bytes total):
//   [0]     0xe5            — command byte (consumed by canboatjs PGN Match, NOT in Payload)
//   [1-3]   08 0a 0a        — protocol version
//   [4-7]   05 01 03 0d     — shared device field
//   [8-11]  [groupId]       — GROUP ID: 4-byte binding token for this GNX group
//   [12-13] 08 1f           — message subtype (property commands)
export function buildPropertyHeader(groupId: Buffer): Buffer {
  return Buffer.from([
    0xe5, 0x08, 0x0a, 0x0a, 0x05, 0x01,
    0x03, 0x0d, groupId[0], groupId[1], groupId[2], groupId[3],
    0x08, 0x1f
  ])
}

// Accepts "80d99efc", "0x80d99efc", "80 d9 9e fc" etc.
export function parseHexBytes(hexStr: string, bytes: number, name: string): Buffer {
  const cleaned = hexStr.trim().replace(/^0x/i, '').replace(/[^0-9a-fA-F]/g, '')
  if (cleaned.length !== bytes * 2) {
    throw new Error(`${name} must be exactly ${bytes} bytes (${bytes * 2} hex digits), got: "${hexStr}"`)
  }
  return Buffer.from(cleaned, 'hex')
}

export function parseGroupId(hexStr: string): Buffer {
  return parseHexBytes(hexStr, 4, 'groupId')
}

export const PROPERTY_SEPARATOR = Buffer.from([0x23, 0x09, 0x01])
