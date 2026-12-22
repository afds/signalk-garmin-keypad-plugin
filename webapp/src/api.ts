const API_BASE = '/plugins/signalk-garmin-keypad'

export interface KeypadState {
  sleeping: boolean
  displayCount: number
  activeDisplay: number
}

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

