import { useEffect, useRef, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import './MainTabsLayout.css'

// Shared wrapper for the four main screens. It sits inside AuthGuard once, so
// moving between these screens never re-runs the full-screen session check.
// It also turns a horizontal swipe into a move to the neighbouring screen and
// tells the CSS which way the new screen should slide in.
const ORDER = ['/discover', '/matches', '/messages', '/profile']
const MIN_DX = 60 // a swipe must travel at least this many pixels sideways
const RATIO = 1.5 // and be at least this many times wider than it is tall
const EDGE = 24 // swipes starting within this many pixels of a side edge are ignored
const MAX_MS = 800 // slower drags are not swipes
const BLOCKED = 'input, textarea, select, [contenteditable="true"], [data-no-swipe]'

function directionBetween(fromPath, toPath) {
  const from = ORDER.indexOf(fromPath)
  const to = ORDER.indexOf(toPath)
  if (from === -1 || to === -1 || from === to) return 'none'
  return to > from ? 'forward' : 'back'
}

export default function MainTabsLayout() {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const start = useRef(null)

  // Which way the current screen arrived from. Recomputed only when the path
  // changes, so a later re-render never restarts or cancels the slide.
  const [slide, setSlide] = useState({ path: pathname, dir: 'none' })
  if (slide.path !== pathname) {
    setSlide({ path: pathname, dir: directionBetween(slide.path, pathname) })
  }

  // Download the other three screens in the background so switching to them
  // never shows a loading screen. These are the same modules App.jsx lazy-loads.
  useEffect(() => {
    import('../pages/Discover').catch(() => {})
    import('../pages/Matches').catch(() => {})
    import('../pages/Messages').catch(() => {})
    import('../pages/Profile').catch(() => {})
  }, [])

  function onTouchStart(e) {
    if (e.touches.length !== 1) {
      start.current = null
      return
    }
    const touch = e.touches[0]
    if (touch.clientX < EDGE || touch.clientX > window.innerWidth - EDGE) {
      start.current = null
      return
    }
    if (e.target instanceof Element && e.target.closest(BLOCKED)) {
      start.current = null
      return
    }
    start.current = { x: touch.clientX, y: touch.clientY, at: Date.now() }
  }

  function onTouchEnd(e) {
    const begin = start.current
    start.current = null
    if (!begin) return
    const touch = e.changedTouches[0]
    if (!touch) return
    const dx = touch.clientX - begin.x
    const dy = touch.clientY - begin.y
    if (Math.abs(dx) < MIN_DX) return
    if (Math.abs(dx) < Math.abs(dy) * RATIO) return
    if (Date.now() - begin.at > MAX_MS) return
    const index = ORDER.indexOf(pathname)
    if (index === -1) return
    const next = dx < 0 ? index + 1 : index - 1
    if (next < 0 || next >= ORDER.length) return
    navigate(ORDER[next])
  }

  function onTouchCancel() {
    start.current = null
  }

  return (
    <div
      className="tabs-shell"
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchCancel}
    >
      <div key={pathname} className={`tabs-page tabs-page--${slide.dir}`}>
        <Outlet />
      </div>
    </div>
  )
}
