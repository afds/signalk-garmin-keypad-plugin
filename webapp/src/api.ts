const API_BASE = '/plugins/signalk-garmin-keypad'

export interface KeypadState {
  sleeping: boolean
  displayCount: number
  activeDisplay: number
  backlight: number | null   // 0 = full, 1 = dim (to brightness), 2 = off; null until seen on the bus
  brightness: number | null  // percent, 10-100; null until seen on the bus
  color: number | null       // index into COLORS; null until seen on the bus
}

// Display color modes, indexed by gnx_color_id value.
export const COLORS = [
  { name: 'White', css: '#f5f5f5' },
  { name: 'Red', css: '#e53935' },
  { name: 'Green', css: '#43a047' },
  { name: 'Blue', css: '#1e88e5' },
  { name: 'Orange', css: '#fb8c00' },
  { name: 'Amber', css: '#ffc107' },
  { name: 'Magenta', css: '#d81b60' }
]

export const BACKLIGHT_LABELS = ['full', 'dim', 'off']

// Throws with the server's {error} message, or the HTTP status for non-JSON (e.g. 401 HTML) bodies.
async function checked(res: Response): Promise<Response> {
  if (res.ok) return res
  let message = `${res.status} ${res.statusText}`.trim()
  try {
    message = (await res.json()).error || message
  } catch { /* non-JSON body */ }
  throw new Error(message)
}

async function post(path: string, body: Record<string, unknown>): Promise<Response> {
  return checked(await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body)
  }))
}

export async function getState(): Promise<KeypadState> {
  const res = await checked(await fetch(`${API_BASE}/state`, { credentials: 'include' }))
  return res.json()
}

export async function selectPreset(index: number): Promise<void> {
  await post('/preset/select', { index })
}

export async function savePreset(index: number): Promise<void> {
  await post('/preset/save', { index })
}

export async function pageNavigate(direction: 'next' | 'previous'): Promise<void> {
  await post('/page', { direction })
}

export async function cycleDisplay(direction: 'up' | 'down'): Promise<{ ok: boolean, displayIndex: number }> {
  return (await post('/display/cycle', { direction })).json()
}

export async function power(action: 'sleep' | 'wake'): Promise<void> {
  await post('/power', { action })
}

export async function cycleBacklight(): Promise<{ ok: boolean, level: number }> {
  return (await post('/backlight/cycle', {})).json()
}

export async function setBrightness(percent: number): Promise<{ ok: boolean, percent: number }> {
  return (await post('/brightness', { percent })).json()
}

export async function setColor(color: number): Promise<{ ok: boolean, color: number }> {
  return (await post('/color', { color })).json()
}
