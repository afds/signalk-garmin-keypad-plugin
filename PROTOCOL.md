# Garmin GNX Keypad — NMEA 2000 Protocol

This document describes the Garmin-proprietary NMEA 2000 messages used by this plugin
to emulate a GNX keypad and control GNX instrument displays.

## Overview

Two PGNs are used, both Garmin-proprietary (Manufacturer Code 229, Industry Code 4 / Marine):

| PGN | Type | Purpose |
|-----|------|---------|
| 61184 | Single frame (7 bytes) | Button events — preset select/save, page navigation |
| 126720 | Fast packet (multi-frame) | Property commands (display selection, sleep/wake) and heartbeat |

Default transport parameters: source 0, destination 255 (broadcast), priority 7.

---

## PGN 61184 — Button Events

Single-frame CAN messages (7 data bytes). Three command variants share a common header.

### Wire layout

| Byte | Bits | Field | Value |
|------|------|-------|-------|
| 0–1 | 0–10 | Manufacturer Code | 229 (Garmin) |
| 0–1 | 11–12 | Reserved | — |
| 0–1 | 13–15 | Industry Code | 4 (Marine) |
| 2 | — | Command | varies (see below) |
| 3 | — | Product ID | 0x17 |
| 4 | — | Unknown 1 | 0x02 |
| 5 | — | Unknown 2 | 0x02 |
| 6 | — | Parameter | varies (see below) |

Bytes 0–1 on the wire are `e5 98` (Manufacturer Code 229 packed little-endian with
Industry Code 4).

### Commands

#### 0x84 — Select Preset (short press)

Recalls a saved preset on the active display.

- **Byte 6**: Preset Index (0–3)
- Example: `e5 98 84 17 02 02 00` — select preset 1

#### 0x85 — Save Preset (long press)

Saves the current display state to a preset slot.

- **Byte 6**: Preset Index (0–3)
- Example: `e5 98 85 17 02 02 02` — save preset 3

#### 0x49 — Page Navigation

Navigates between pages on the active display.

- **Byte 6**: Direction — 0 = next (down), 1 = previous (up)
- Example: `e5 98 49 17 02 02 00` — page down

---

## PGN 126720 — Property Commands & Heartbeat

Fast-packet messages using NMEA 2000 multi-frame transport. All variants share the
standard proprietary header in bytes 0–1 (Manufacturer Code 229, Industry Code 4),
followed by a command byte at offset 2.

### 0xe5 — Property Command

Variable-length message used to set device properties. Displays validate the
fingerprint and per-property sequence counter before accepting the command.

#### Wire layout (after fast-packet reassembly)

```
 Offset  Bytes  Field
 ──────  ─────  ──────────────────────────────────────────
  0–1      2    NMEA 2000 proprietary header (mfr 229, industry 4)
  2        1    Command: 0xe5
  3–5      3    Protocol version: 08 0a 0a
  6–9      4    Device field: 05 01 03 0d
 10–13     4    Group ID (4-byte binding token)
 14–15     2    Message subtype: 08 1f
 16        1    String length (property name + null terminator)
 17–N      var  Property name (null-terminated ASCII)
  +0       3    Property separator: 23 09 01
  +3       1    Value (unsigned byte)
  +4       7    Trailing signature (see below)
```

Total on-wire size depends on property name length:
`3 (mfr+cmd) + 13 (header) + 1 (strlen) + (name_len + 1) + 3 (separator) + 1 (value) + 7 (trailing)`

For 17-char names (`gnx_sleep_mode_id`, `gnx_selected_disp`): 46 bytes.

#### Known properties

| Property name | Values | Purpose |
|---------------|--------|---------|
| `gnx_sleep_mode_id` | 0 = sleep, 1 = wake | Display power control |
| `gnx_selected_disp` | 0-based display index | Active display selection |
| `gnx_disp_cnt` | integer (e.g. 3 for 3 displays) | Display count (broadcast by displays, not set by keypad) |
| `gnx_intensity_state_id` | 0 = full, 1 = dim, 2 = off | Keypad backlight button; each short press cycles 0 → 1 → 2 → 0. Dim is the `gnx_intensity_id` percent |
| `gnx_intensity_id` | percent, 10–100 in steps of 10 | Backlight brightness: applied at once whatever the level, and the level used by dim |
| `gnx_color_id` | see below | Display color mode |
| `gnx_custon_color_id` | multi-byte RGB (spelled this way by the firmware) | Custom color for `gnx_color_id` = 7. Not decoded, not supported by this plugin |

`gnx_color_id` values (confirmed on hardware): 0 = white, 1 = red, 2 = green, 3 = blue,
4 = orange, 5 = amber, 6 = magenta, 7 = custom.

Backlight behavior (verified on hardware): level 0 is full brightness whatever
`gnx_intensity_id` says, level 2 is off, and level 1 uses the `gnx_intensity_id` percent,
so with brightness at 100% level 1 looks the same as full. Setting `gnx_intensity_id`
changes the backlight at once even at level 0, without changing the level. The real
keypad sends `gnx_intensity_id` then `gnx_intensity_state_id` = 1 when adjusting
brightness; the plugin does the same.

A display's brightness menu shows the effective level: 100% at level 0, the
`gnx_intensity_id` percent at level 1. Changing brightness from a display menu sends
`gnx_intensity_id` and `gnx_intensity_state_id` = 1 under that display's fingerprint,
one `gnx_intensity_id` per 10% step.

A color change (from a display menu or a keypad) makes every display rebroadcast
`gnx_intensity_id` with its own fingerprint and writer nibble, until they agree on one.

#### Trailing signature (7 or 9 bytes)

All property commands end with a trailer that starts with marker `0x2e` (7 bytes) or,
once the counter passes 1023, `0x2f 0x07` (9 bytes):

```
2e    T1 T2 FP FP C0 C1        counter C <= 1023
2f 07 T1 T2 FP FP C0 C1 C2     counter C >= 1024
```

| Field | Encoding |
|-------|----------|
| T1 | Random nonce: 0x80 \| (random 0–127). **Bit 7 must be set**, displays reject values < 0x80. |
| T2 | State flag: 0xb0 or 0xb1, only bit 0 changes. Alternates between presses. |
| FP FP | Keypad fingerprint (2 bytes) |
| C0.. | Sequence counter as a varint |

**Sequence counter**: maintained independently per property name. Displays reject
commands unless the counter is strictly greater than the last accepted value. Counters
persist in display NVM across reboots.

The counter bytes are a little-endian varint (7 bits per byte, bit 7 set on every byte
but the last) of `V = (C << 4) | 0x0e`:

- C <= 1023: 2 bytes, `C0 = 0x8e + (C & 7) * 0x10`, `C1 = C >> 3` (0x00–0x7f), marker `0x2e`
- C >= 1024: 3 bytes, marker `2f 07` (seen from the real keypad and the displays)

Decoding: `V = (C0 & 0x7f) | (C1 & 0x7f) << 7 | C2 << 14`, `C = V >> 4`.

The low nibble of `V` is not part of the counter: it identifies the writer. Keypads
always send `0xe`; displays changing a setting from their own menu write other values
(`0x0`, `0x2`, `0x6` seen). A keypad command with counter `C + 1` and nibble `0xe` is
accepted whatever nibble the stored counter `C` has.

A 2-byte counter with C1 >= 0x80 is invalid and displays silently drop it. A property
whose counter has passed 1023 can only be changed with the `2f 07` form: earlier plugin
versions capped the counter at 1023 and could not read 3-byte counters, so they stopped
working on a property once its counter passed 1023 (observed on `gnx_selected_disp` at 1039).

**Fingerprint** — 2-byte device identifier. Displays persist the fingerprint of the
last device that modified each property. They accept commands carrying the fingerprint
of any device of the group (a keypad's, or a display's), not only the stored one, and
reject `00 00` (verified on hardware). Discovered from bus traffic (see
[Auto-Discovery](#auto-discovery)).

### 0xe7 — Heartbeat

Fixed-length (17 bytes total) periodic heartbeat exchanged between keypads and displays.

#### Wire layout (after fast-packet reassembly)

```
 Offset  Bytes  Field
 ──────  ─────  ──────────────────────────────────────────
  0–1      2    NMEA 2000 proprietary header (mfr 229, industry 4)
  2        1    Command: 0xe7
  3–5      3    Protocol version: 08 0a 0a
  6–9      4    Device field: 03 01 03 0d
 10–13     4    Group ID (4-byte binding token)
 14–15     2    Message subtype: 08 11
 16        1    Direction: 0x00 = request (from keypad), 0x01 = response (from display)
```

The Group ID is at wire offsets 10–13, the same position as in property commands.

Note the header differs from property commands: device field byte 6 is `0x03` (vs `0x05`
in 0xe5), and subtype is `08 11` (vs `08 1f` in 0xe5).

---

## Group ID

A 4-byte binding token shared by all devices in a GNX display group. Configured during
Garmin group setup and persisted in device NVM. Found at wire bytes 10–13 of any
PGN 126720 message (both 0xe5 and 0xe7 variants).

All keypad commands must use the group ID that matches the target display group.

---

## Display Acceptance / Rejection (NACK/ACK)

When a display **rejects** a property command (wrong T1, counter too low, or unknown
fingerprint), it broadcasts its **current stored state** as a PGN 126720 cmd 0xe5 message
(dst=255). The broadcast contains the stored value, counter, and fingerprint from the
last accepted command. All displays in the group echo the same stored state.

When a display **accepts** a property command, it responds with PGN 61184 cmd 0x48
(acknowledgement, broadcast to dst=255). No 0xe5 broadcast occurs on acceptance.

### Display cooldown after rejection

After rejecting a command, displays may enter a brief cooldown period during which they
silently ignore subsequent commands from the same source address. This means progressive
counter bumping (send N, get NACK, try N+1, …) does **not** work reliably.

The plugin works around this with a single-retry approach: send speculatively, sync
counter/fingerprint from the NACK, then retry once after 250 ms. This avoids the
cooldown because only one retry is attempted after a short delay.

---

## Auto-Discovery

The plugin discovers protocol parameters from bus traffic rather than requiring manual
configuration. All discovery is optional — values can be set manually in plugin config.

| Parameter | Source | Mechanism |
|-----------|--------|-----------|
| Group ID | Any PGN 126720 (0xe5 or 0xe7) with a valid GNX header (08 0a 0a … 08 1f / 08 11) | Extract bytes 10–13 from first valid message; property commands are not sent until known |
| Display count | `gnx_disp_cnt` property value in 0xe5 responses | Read value byte from property response payload |
| Keypad fingerprint | Trailer FP bytes of 0xe5 messages | Tracked per property, refreshed from every 0xe5 of our group. A property not seen yet uses a fingerprint learned from another property; with none learned the first command goes out with `00 00`, the display NACKs with its stored fingerprint, and the retry uses it |
| Per-property counter | Trailer counter bytes of 0xe5 responses | Display rejects stale counters; counter from rejection is decoded and used for retry |
| Display addresses | 0xe7 heartbeat with direction 0x01 | Source address of heartbeat sender is recorded |

The plugin uses a lazy retry pattern: the first property command for each property is
sent speculatively (with potentially stale counter/fingerprint). If the display NACKs,
the rejection carries the correct values. The plugin syncs from the NACK and retries
250 ms later.

---

## Message Direction

| Message | Direction | Notes |
|---------|-----------|-------|
| PGN 61184 — Select Preset (0x84) | Plugin → Bus | Broadcast |
| PGN 61184 — Save Preset (0x85) | Plugin → Bus | Broadcast |
| PGN 61184 — Page Nav (0x49) | Plugin → Bus | Broadcast |
| PGN 126720 — Property Command (0xe5) | Plugin → Bus | With retry on NACK |
| PGN 126720 — Property Response (0xe5) | Bus → Plugin | Display NACK broadcast; used for counter/fingerprint sync |
| PGN 126720 — Heartbeat (0xe7) | Bus → Plugin | Display presence; used for group ID and display discovery |
