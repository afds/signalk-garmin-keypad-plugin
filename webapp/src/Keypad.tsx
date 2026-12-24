import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  getState,
  selectPreset,
  savePreset,
  pageNavigate,
  cycleDisplay,
  power,
  cycleBacklight,
  setBrightness,
  setColor,
  COLORS,
  BACKLIGHT_LABELS,
  KeypadState
} from './api'
import './Keypad.css'

const LONG_PRESS_MS = 500

function PresetButton({ index, onSelect, onSave }: {
  index: number
  onSelect: () => void
  onSave: () => void
}) {
  const [isLongPress, setIsLongPress] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pressedRef = useRef(false)  // pointerdown started on this button

  const handlePointerDown = () => {
    pressedRef.current = true
    setIsLongPress(false)
    timerRef.current = setTimeout(() => {
      setIsLongPress(true)
      onSave()
    }, LONG_PRESS_MS)
  }

  const handlePointerUp = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    if (pressedRef.current && !isLongPress) {
      onSelect()
    }
    pressedRef.current = false
    setIsLongPress(false)
  }

  const handlePointerLeave = () => {
    pressedRef.current = false
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setIsLongPress(false)
  }

  return (
    <button
      className={`keypad-btn preset-btn ${isLongPress ? 'long-press' : ''}`}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      // detail === 0: click came from keyboard (Enter/Space), pointer clicks are handled above
      onClick={e => { if (e.detail === 0) onSelect() }}
      aria-label={`Preset ${index + 1} (long press to save)`}
    >
      {index + 1}
    </button>
  )
}

export function Keypad() {
  const [state, setState] = useState<KeypadState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const feedbackTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const errorTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  useEffect(() => () => {
    clearTimeout(feedbackTimer.current)
    clearTimeout(errorTimer.current)
  }, [])

  const showFeedback = (msg: string) => {
    setFeedback(msg)
    clearTimeout(feedbackTimer.current)
    feedbackTimer.current = setTimeout(() => setFeedback(null), 1000)
  }

  const handleError = (err: unknown) => {
    const msg = err instanceof Error ? err.message : 'Unknown error'
    setError(msg)
    clearTimeout(errorTimer.current)
    errorTimer.current = setTimeout(() => setError(null), 3000)
  }

  const refreshState = useCallback(async () => {
    try {
      const s = await getState()
      setState(s)
      setError(null)
    } catch (err) {
      handleError(err)
    }
  }, [])

  useEffect(() => {
    refreshState()
    const id = setInterval(refreshState, 5000)
    return () => clearInterval(id)
  }, [refreshState])

  const handleSelectPreset = async (index: number) => {
    try {
      await selectPreset(index)
      showFeedback(`Preset ${index + 1}`)
    } catch (err) {
      handleError(err)
    }
  }

  const handleSavePreset = async (index: number) => {
    try {
      await savePreset(index)
      showFeedback(`Saved preset ${index + 1}`)
    } catch (err) {
      handleError(err)
    }
  }

  const handleDisplayNav = async (direction: 'up' | 'down') => {
    try {
      const result = await cycleDisplay(direction)
      setState(prev => prev ? { ...prev, activeDisplay: result.displayIndex } : prev)
      showFeedback(`Display ${result.displayIndex + 1}`)
    } catch (err) {
      handleError(err)
    }
  }

  const handlePageNav = async (direction: 'next' | 'previous') => {
    try {
      await pageNavigate(direction)
      showFeedback(`Page ${direction}`)
    } catch (err) {
      handleError(err)
    }
  }

  const handlePower = async (action: 'sleep' | 'wake') => {
    try {
      await power(action)
      setState(prev => prev ? { ...prev, sleeping: action === 'sleep' } : prev)
      showFeedback(action === 'sleep' ? 'Sleep' : 'Wake')
    } catch (err) {
      handleError(err)
    }
  }

  const handleBacklightCycle = async () => {
    try {
      const result = await cycleBacklight()
      setState(prev => prev ? { ...prev, backlight: result.level } : prev)
      showFeedback(`Backlight ${BACKLIGHT_LABELS[result.level]}`)
    } catch (err) {
      handleError(err)
    }
  }

  const handleBrightness = async (delta: number) => {
    const current = state?.brightness ?? 100
    const percent = Math.min(100, Math.max(10, current + delta))
    try {
      const result = await setBrightness(percent)
      setState(prev => prev ? { ...prev, brightness: result.percent, backlight: 1 } : prev)
      showFeedback(`Brightness ${result.percent}%`)
    } catch (err) {
      handleError(err)
    }
  }

  const handleColor = async (color: number) => {
    try {
      const result = await setColor(color)
      setState(prev => prev ? { ...prev, color: result.color } : prev)
      showFeedback(COLORS[result.color].name)
    } catch (err) {
      handleError(err)
    }
  }

  const handlePowerToggle = () => {
    handlePower(state?.sleeping ? 'wake' : 'sleep')
  }

  if (!state) {
    return <div className="keypad-container"><div className="keypad-loading">{error ?? 'Loading...'}</div></div>
  }

  return (
    <div className="keypad-container">
      <div className="keypad-body">
        {/* Status bar */}
        <div className="status-bar">
          <span className="status-label">GNX Keypad</span>
          {feedback && <span className="feedback">{feedback}</span>}
          {error && <span className="error">{error}</span>}
        </div>

        {/* Backlight and power buttons */}
        <div className="power-row">
          <button
            className="keypad-btn power-btn backlight-btn"
            onClick={handleBacklightCycle}
            aria-label="Backlight (full / dim / off)"
            title={state.backlight === null ? 'Backlight' : `Backlight ${BACKLIGHT_LABELS[state.backlight]}`}
          >
            <svg viewBox="0 0 24 24" width="22" height="22">
              <circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" strokeWidth="2" />
              {[0, 45, 90, 135, 180, 225, 270, 315].map(a => (
                <line key={a} x1="12" y1="2.5" x2="12" y2="5" stroke="currentColor" strokeWidth="2"
                  strokeLinecap="round" transform={`rotate(${a} 12 12)`} />
              ))}
            </svg>
          </button>
          <button className="keypad-btn power-btn" onClick={handlePowerToggle} aria-label="Power">
            <svg viewBox="0 0 24 24" width="20" height="20">
              <line x1="12" y1="3" x2="12" y2="12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              <path
                d="M6.3 7.7a8 8 0 1 0 11.4 0"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>

        {/* Preset buttons 2x2 */}
        <div className="preset-grid">
          {[0, 1, 2, 3].map(i => (
            <PresetButton
              key={i}
              index={i}
              onSelect={() => handleSelectPreset(i)}
              onSave={() => handleSavePreset(i)}
            />
          ))}
        </div>

        {/* Display navigation */}
        <div className="control-row display-row">
          <button className="keypad-btn arrow-btn" onClick={() => handleDisplayNav('up')}>
            <svg viewBox="0 0 24 24" width="25" height="25">
              <path d="M12 8l-6 6h12z" fill="currentColor" />
            </svg>
          </button>
          <div className="row-icon">
            <svg viewBox="0 0 24 24" width="28" height="28">
              <rect x="2" y="3" width="20" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="2" />
              <line x1="8" y1="21" x2="16" y2="21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              <line x1="12" y1="17" x2="12" y2="21" stroke="currentColor" strokeWidth="2" />
            </svg>
          </div>
          <button className="keypad-btn arrow-btn" onClick={() => handleDisplayNav('down')}>
            <svg viewBox="0 0 24 24" width="25" height="25">
              <path d="M12 16l6-6H6z" fill="currentColor" />
            </svg>
          </button>
        </div>

        {/* Page navigation */}
        <div className="control-row page-row">
          <button className="keypad-btn arrow-btn" onClick={() => handlePageNav('previous')}>
            <svg viewBox="0 0 24 24" width="25" height="25">
              <path d="M12 8l-6 6h12z" fill="currentColor" />
            </svg>
          </button>
          <div className="row-icon">
            <svg viewBox="0 0 24 24" width="28" height="28">
              <path
                d="M6 2h9l5 5v15H6z"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <path d="M15 2v5h5" fill="none" stroke="currentColor" strokeWidth="2" />
            </svg>
          </div>
          <button className="keypad-btn arrow-btn" onClick={() => handlePageNav('next')}>
            <svg viewBox="0 0 24 24" width="25" height="25">
              <path d="M12 16l6-6H6z" fill="currentColor" />
            </svg>
          </button>
        </div>

        {/* Display settings: brightness and color mode */}
        <div className="settings">
          <div className="control-row brightness-row">
            <button className="keypad-btn arrow-btn" onClick={() => handleBrightness(-10)} aria-label="Brightness down">
              <svg viewBox="0 0 24 24" width="22" height="22">
                <line x1="6" y1="12" x2="18" y2="12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </button>
            <div className="row-icon brightness-value" aria-live="polite">
              {state.brightness === null ? '—' : `${state.brightness}%`}
            </div>
            <button className="keypad-btn arrow-btn" onClick={() => handleBrightness(10)} aria-label="Brightness up">
              <svg viewBox="0 0 24 24" width="22" height="22">
                <line x1="6" y1="12" x2="18" y2="12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                <line x1="12" y1="6" x2="12" y2="18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <div className="color-row" role="radiogroup" aria-label="Display color">
            {COLORS.map((c, i) => (
              <button
                key={c.name}
                className={`color-swatch ${state.color === i ? 'active' : ''}`}
                style={{ background: c.css }}
                onClick={() => handleColor(i)}
                role="radio"
                aria-checked={state.color === i}
                aria-label={c.name}
                title={c.name}
              />
            ))}
          </div>
        </div>

      </div>
    </div>
  )
}
