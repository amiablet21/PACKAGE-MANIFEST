import React, { useState, useEffect, useCallback, useRef } from 'react'

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000 // re-check every 4 hours while open

// Bottom-left version pill. Shows the installed version; turns blue with
// "Update available" when a newer GitHub release exists. Clicking opens a small
// panel with the latest version and an "Update" button that downloads it,
// swaps it in and restarts the app. Only rendered inside the desktop app.
export default function UpdateButton() {
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  const [info, setInfo] = useState(null) // last check result
  const [open, setOpen] = useState(false)
  const [checking, setChecking] = useState(false)
  const [progress, setProgress] = useState(null) // { stage, percent }
  const [error, setError] = useState('')
  const panelRef = useRef(null)

  const check = useCallback(async () => {
    if (!api?.checkForUpdate) return
    setChecking(true)
    try {
      const res = await api.checkForUpdate()
      setInfo(res)
      setError(res.ok ? '' : res.error || 'Could not check for updates')
    } finally {
      setChecking(false)
    }
  }, [api])

  useEffect(() => {
    if (!api?.checkForUpdate) return
    check()
    const t = setInterval(check, CHECK_EVERY_MS)
    const off = api.onUpdateProgress?.((msg) => setProgress(msg))
    return () => { clearInterval(t); off && off() }
  }, [api, check])

  // Close the panel on outside click (unless an update is running).
  useEffect(() => {
    if (!open) return
    const onDown = (e) => {
      if (!progress && panelRef.current && !panelRef.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open, progress])

  if (!api?.checkForUpdate) return null

  const available = info?.ok && info.available
  const current = info?.current

  const install = async () => {
    setError('')
    setProgress({ stage: 'downloading', percent: 0 })
    const res = await api.installUpdate()
    if (!res.ok) {
      setProgress(null)
      setError(res.error || 'Update failed')
    }
  }

  const togglePanel = () => {
    const next = !open
    setOpen(next)
    if (next && !progress) check()
  }

  return (
    <div ref={panelRef} className="fixed bottom-4 left-4 z-50 no-print">
      {open && (
        <div className="mb-2 w-72 bg-white rounded-lg shadow-lg border border-gray-200 p-4 text-sm">
          <div className="flex items-center justify-between mb-3">
            <span className="font-semibold text-gray-800">App updates</span>
            {!progress && (
              <button onClick={() => setOpen(false)} className="text-gray-400 hover:text-gray-600" title="Close">✕</button>
            )}
          </div>

          <div className="space-y-1 text-gray-600 mb-3">
            <div className="flex justify-between"><span>Installed</span><span className="font-mono">v{current || '…'}</span></div>
            <div className="flex justify-between">
              <span>Latest</span>
              <span className="font-mono">{checking && !info?.latest ? 'checking…' : info?.latest ? `v${info.latest}` : '—'}</span>
            </div>
          </div>

          {progress ? (
            <div>
              <div className="text-gray-700 mb-1">
                {progress.stage === 'installing'
                  ? 'Installing — Manifest will restart…'
                  : `Downloading… ${progress.percent || 0}%`}
              </div>
              <div className="h-2 bg-gray-200 rounded overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all"
                  style={{ width: `${progress.stage === 'installing' ? 100 : progress.percent || 0}%` }}
                />
              </div>
            </div>
          ) : available ? (
            <button
              onClick={install}
              className="w-full py-2 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700 transition"
            >
              {info.canInstall ? `Update to v${info.latest}` : `Download v${info.latest}`}
            </button>
          ) : (
            <div className="flex items-center justify-between">
              <span className="text-green-700">{info?.ok ? "You're up to date" : ''}</span>
              <button
                onClick={check}
                disabled={checking}
                className="text-blue-600 hover:underline disabled:text-gray-400"
              >
                {checking ? 'Checking…' : 'Check again'}
              </button>
            </div>
          )}

          {available && info.url && !progress && (
            <button
              onClick={() => api.openExternal?.(info.url)}
              className="mt-2 w-full text-xs text-gray-500 hover:text-gray-700 hover:underline"
            >
              What's new in v{info.latest}
            </button>
          )}

          {error && <div className="mt-2 text-xs text-red-600">{error}</div>}
        </div>
      )}

      <button
        onClick={togglePanel}
        title={available ? `Version ${info.latest} is available` : 'Check for updates'}
        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium shadow transition ${
          available
            ? 'bg-blue-600 text-white hover:bg-blue-700'
            : 'bg-white text-gray-500 border border-gray-200 hover:text-gray-700'
        }`}
      >
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
        </svg>
        {available ? `Update available · v${info.latest}` : current ? `v${current}` : 'Updates'}
      </button>
    </div>
  )
}
