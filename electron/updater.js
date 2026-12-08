// In-app updater. Checks the latest GitHub release of this repo, downloads the
// installer for this platform, and swaps it in.
//
// electron-updater is not used on purpose: on macOS it relies on Squirrel.Mac,
// which refuses updates unless the app is signed with a paid Developer ID.
// Manifest is only ad-hoc signed, so we do the swap ourselves:
//   macOS:   download the DMG, then a detached shell script waits for this app
//            to quit, copies the new Manifest.app over the old one and reopens it.
//   Windows: download the NSIS installer and run it silently; --force-run
//            relaunches Manifest when it finishes.
const { app, ipcMain, shell, session } = require('electron')
const path = require('path')
const os = require('os')
const fs = require('fs')
const crypto = require('crypto')
const { spawn } = require('child_process')

const REPO = 'amiablet21/PACKAGE-MANIFEST'
const LATEST_URL = `https://api.github.com/repos/${REPO}/releases/latest`

// "v1.3.6" -> [1, 3, 6]; anything non-numeric counts as 0.
const parseVersion = (v) => String(v || '').replace(/^v/i, '').split('-')[0]
  .split('.').map((n) => parseInt(n, 10) || 0)

const isNewer = (latest, current) => {
  const a = parseVersion(latest)
  const b = parseVersion(current)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0)
    if (d) return d > 0
  }
  return false
}

const pickAsset = (assets) => {
  const list = assets || []
  if (process.platform === 'darwin') {
    return list.find((a) => /-mac\.dmg$/i.test(a.name)) || list.find((a) => /\.dmg$/i.test(a.name))
  }
  if (process.platform === 'win32') {
    return list.find((a) => /setup.*\.exe$/i.test(a.name)) || list.find((a) => /\.exe$/i.test(a.name))
  }
  return null
}

// The running .app bundle on macOS (…/Manifest.app/Contents/MacOS/Manifest).
const currentAppBundle = () => {
  const bundle = path.resolve(path.dirname(process.execPath), '..', '..')
  return bundle.endsWith('.app') ? bundle : null
}

let latest = null // last release seen by check()
let busy = false

async function check() {
  const res = await fetch(LATEST_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Manifest-Updater' },
  })
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`)
  const rel = await res.json()
  const asset = pickAsset(rel.assets)
  latest = {
    version: String(rel.tag_name || '').replace(/^v/i, ''),
    name: rel.name || rel.tag_name,
    notes: rel.body || '',
    url: rel.html_url,
    publishedAt: rel.published_at,
    asset: asset ? {
      name: asset.name,
      url: asset.browser_download_url,
      size: asset.size,
      sha256: /^sha256:/i.test(asset.digest || '') ? asset.digest.slice(7).toLowerCase() : null,
    } : null,
  }
  const current = app.getVersion()
  return {
    current,
    latest: latest.version,
    name: latest.name,
    notes: latest.notes,
    url: latest.url,
    publishedAt: latest.publishedAt,
    available: isNewer(latest.version, current),
    // Can this build replace itself? (Not from `npm start`, and only when the
    // release actually has an installer for this platform.)
    canInstall: app.isPackaged && !!latest.asset
      && (process.platform === 'win32' || (process.platform === 'darwin' && !!currentAppBundle())),
  }
}

const sha256File = (file) => new Promise((resolve, reject) => {
  const h = crypto.createHash('sha256')
  fs.createReadStream(file).on('error', reject).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex')))
})

// Downloads through Chromium's download manager. (Node's fetch, piped to a
// file from Electron's main process, produced corrupted DMGs in testing.)
function download(asset, onProgress) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-update-'))
  const file = path.join(dir, asset.name)
  const ses = session.defaultSession
  return new Promise((resolve, reject) => {
    const onWillDownload = (_e, item) => {
      if (item.getURLChain()[0] !== asset.url) return
      ses.removeListener('will-download', onWillDownload)
      item.setSavePath(file)
      let lastPct = -1
      item.on('updated', () => {
        const total = item.getTotalBytes() || asset.size || 0
        const pct = total ? Math.floor((item.getReceivedBytes() / total) * 100) : 0
        if (pct !== lastPct) { lastPct = pct; onProgress(pct) }
      })
      item.once('done', async (_ev, state) => {
        try {
          if (state !== 'completed') throw new Error(`Download ${state}`)
          if (asset.size && fs.statSync(file).size !== asset.size) throw new Error('Download was incomplete')
          if (asset.sha256 && (await sha256File(file)) !== asset.sha256) throw new Error('Download was corrupted (checksum mismatch)')
          resolve(file)
        } catch (err) {
          fs.rmSync(dir, { recursive: true, force: true })
          reject(err)
        }
      })
    }
    ses.on('will-download', onWillDownload)
    ses.downloadURL(asset.url)
  })
}

// Runs after this process exits. Restores the old app if the copy fails.
const MAC_SWAP_SCRIPT = `
PID="$1"; DMG="$2"; TARGET="$3"
while kill -0 "$PID" 2>/dev/null; do sleep 0.3; done
MNT="$(mktemp -d)"
if ! hdiutil attach "$DMG" -nobrowse -noautoopen -readonly -mountpoint "$MNT" -quiet; then
  open "$TARGET"; exit 1
fi
SRC="$(ls -d "$MNT"/*.app 2>/dev/null | head -n 1)"
if [ -n "$SRC" ]; then
  rm -rf "$TARGET.old"
  mv "$TARGET" "$TARGET.old"
  if ditto "$SRC" "$TARGET"; then
    rm -rf "$TARGET.old"
  else
    rm -rf "$TARGET"; mv "$TARGET.old" "$TARGET"
  fi
fi
hdiutil detach "$MNT" -quiet || hdiutil detach "$MNT" -force -quiet
rmdir "$MNT" 2>/dev/null
xattr -dr com.apple.quarantine "$TARGET" 2>/dev/null
rm -rf "$(dirname "$DMG")"
open "$TARGET"
`

function installAndRestart(file) {
  if (process.platform === 'darwin') {
    const target = currentAppBundle()
    fs.accessSync(path.dirname(target), fs.constants.W_OK) // fail early if we can't write there
    spawn('/bin/bash', ['-c', MAC_SWAP_SCRIPT, 'manifest-updater', String(process.pid), file, target], {
      detached: true,
      stdio: 'ignore',
    }).unref()
  } else {
    spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref()
  }
  setTimeout(() => app.quit(), 300)
}

function register() {
  ipcMain.handle('update-check', async () => {
    try {
      return { ok: true, ...(await check()) }
    } catch (e) {
      return { ok: false, current: app.getVersion(), error: String(e && e.message ? e.message : e) }
    }
  })

  ipcMain.handle('update-install', async (event) => {
    if (busy) return { ok: false, error: 'An update is already in progress' }
    busy = true
    try {
      const info = await check()
      if (!info.available) { busy = false; return { ok: false, error: 'Already up to date' } }
      if (!info.canInstall) {
        busy = false
        await shell.openExternal(info.url)
        return { ok: false, error: 'Opened the release page to download it manually' }
      }
      const send = (msg) => { if (!event.sender.isDestroyed()) event.sender.send('update-progress', msg) }
      send({ stage: 'downloading', percent: 0 })
      const file = await download(latest.asset, (percent) => send({ stage: 'downloading', percent }))
      send({ stage: 'installing' })
      installAndRestart(file)
      return { ok: true }
    } catch (e) {
      busy = false
      return { ok: false, error: String(e && e.message ? e.message : e) }
    }
  })
}

module.exports = { register, isNewer }
