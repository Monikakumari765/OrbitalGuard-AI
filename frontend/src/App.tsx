import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react'
import type { Conjunction, SatelliteState, Telemetry } from './components/EarthGlobe'
import './App.css'

const EarthGlobe = lazy(() => import('./components/EarthGlobe'))

const API_BASE = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '')
const WS_URL = API_BASE.replace(/^http/, 'ws') + '/ws/telemetry'
type User = { id: number; email: string }
type WatchEntry = { id: number; norad_id: number; name: string | null; alert_threshold_km: number }
type ViewPath = '/' | '/catalog' | '/analytics' | '/watchlist'
type ScreenedEvent = {
  sat1_norad_id: number
  sat1_name: string
  sat2_norad_id: number
  sat2_name: string
  tca: string
  miss_distance_km: number
  relative_velocity_kms: number
  assessment: 'GEOMETRIC_SCREENING_ONLY'
}
type ScreeningSnapshot = {
  status: 'computing' | 'ready' | 'unavailable'
  epoch?: string
  generated_at?: string
  horizon_hours: number
  step_seconds: number
  threshold_km: number
  objects_screened: number
  candidate_pairs: number
  events: ScreenedEvent[]
  data_source?: string
  catalog_updated_at?: string | null
  refreshing?: boolean
}

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  if (name === 'orbit') return <svg {...common}><circle cx="12" cy="12" r="2"/><ellipse cx="12" cy="12" rx="9" ry="4" transform="rotate(-35 12 12)"/><path d="m18 5 2-1"/></svg>
  if (name === 'shield') return <svg {...common}><path d="M12 3 20 6v5c0 5-3.4 8.4-8 10-4.6-1.6-8-5-8-10V6l8-3Z"/><path d="m9 12 2 2 4-4"/></svg>
  if (name === 'satellite') return <svg {...common}><path d="m12 12 7-7M9 9l6 6M7 11l4-4-3-3-4 4 3 3Zm6 6 4-4 3 3-4 4-3-3Z"/><path d="m5 19 3-3M4 20l2-2"/></svg>
  if (name === 'weather') return <svg {...common}><path d="M12 3v2m0 14v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M3 12h2m14 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/><circle cx="12" cy="12" r="4"/></svg>
  if (name === 'user') return <svg {...common}><circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/></svg>
  if (name === 'arrow') return <svg {...common}><path d="M5 12h14m-6-6 6 6-6 6"/></svg>
  if (name === 'pulse') return <svg {...common}><path d="M3 12h4l3-8 4 16 3-8h4"/></svg>
  if (name === 'target') return <svg {...common}><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg>
  if (name === 'chart') return <svg {...common}><path d="M4 19V5m0 14h17"/><path d="m7 15 4-4 3 2 6-7"/></svg>
  return <svg {...common}><circle cx="12" cy="12" r="9"/><path d="M12 8v4l3 2"/></svg>
}

function App() {
  const [route, setRoute] = useState<ViewPath>(() => (['/', '/catalog', '/analytics', '/watchlist'].includes(window.location.pathname) ? window.location.pathname : '/') as ViewPath)
  const [kpIndex, setKpIndex] = useState<number | null>(null)
  const [telemetry, setTelemetry] = useState<Telemetry | null>(null)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('orbitalguard_token'))
  const [user, setUser] = useState<User | null>(() => {
    if (!localStorage.getItem('orbitalguard_token')) return null
    try { return JSON.parse(localStorage.getItem('orbitalguard_user') ?? 'null') as User | null } catch { return null }
  })
  const [authMessage, setAuthMessage] = useState('')
  const [watchlist, setWatchlist] = useState<WatchEntry[]>([])
  const [query, setQuery] = useState('')
  const [selectedSatellite, setSelectedSatellite] = useState<SatelliteState | null>(null)
  const [isDropdownOpen, setIsDropdownOpen] = useState(false)
  const [watchMessage, setWatchMessage] = useState('')
  const [removingNoradIds, setRemovingNoradIds] = useState<number[]>([])
  const [busy, setBusy] = useState(false)

  const expireSession = useCallback(() => {
    let savedEmail = ''
    try { savedEmail = (JSON.parse(localStorage.getItem('orbitalguard_user') ?? 'null') as User | null)?.email ?? '' } catch { /* Ignore malformed cached profile data. */ }
    setEmail((current) => current || savedEmail)
    localStorage.removeItem('orbitalguard_token')
    localStorage.removeItem('orbitalguard_user')
    setToken(null)
    setUser(null)
    setWatchlist([])
    setTelemetry(null)
    setWatchMessage('')
    setAuthMode('login')
    setAuthMessage('Your session expired. Sign in again to sync your watchlist.')
  }, [])

  useEffect(() => {
    const syncRoute = () => setRoute((['/', '/catalog', '/analytics', '/watchlist'].includes(window.location.pathname) ? window.location.pathname : '/') as ViewPath)
    window.addEventListener('popstate', syncRoute)
    return () => window.removeEventListener('popstate', syncRoute)
  }, [])

  const navigate = (next: ViewPath) => {
    if (!user && (next === '/catalog' || next === '/analytics')) next = '/watchlist'
    if (window.location.pathname !== next) window.history.pushState({}, '', next)
    setRoute(next)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const updateTelemetry = useCallback((data: Telemetry) => setTelemetry(data), [])
  const satellites = telemetry?.satellites ?? []
  const conjunctions = telemetry?.close_approaches ?? []
  const highProximityCount = conjunctions.filter((item) => item.proximity_level === 'HIGH').length
  const moderateProximityCount = conjunctions.filter((item) => item.proximity_level === 'MODERATE').length
  const lowProximityCount = conjunctions.filter((item) => item.proximity_level === 'LOW').length
  const activeKpIndex = kpIndex ?? telemetry?.kp_index ?? telemetry?.kp_storm_index ?? 2
  const connection = !telemetry ? 'CONNECTING' : telemetry.data_source === 'live' ? 'LIVE' : telemetry.data_source === 'stale' ? 'CACHED' : telemetry.data_source === 'demo' ? 'SIM' : telemetry.data_source === 'unavailable' ? 'OFFLINE' : 'MIXED'
  const lastUpdate = telemetry?.timestamp ? new Date(telemetry.timestamp).toLocaleTimeString('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '--:--:--'

  const loadWatchlist = useCallback(async (userId: number) => {
    const token = localStorage.getItem('orbitalguard_token')
    try {
      const response = await fetch(`${API_BASE}/api/watchlist/${userId}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      if (response.status === 401) { expireSession(); return }
      if (!response.ok) throw new Error('Could not load watchlist')
      setWatchlist(await response.json() as WatchEntry[])
      setWatchMessage('')
    } catch { setWatchMessage('Backend unavailable. Watchlist will retry when you track a satellite.') }
  }, [expireSession])
  useEffect(() => {
    if (!user) return
    let active = true
    const token = localStorage.getItem('orbitalguard_token')
    fetch(`${API_BASE}/api/watchlist/${user.id}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then(async (response) => {
        if (response.status === 401) { if (active) expireSession(); return null }
        if (!response.ok) throw new Error('Could not load watchlist')
        return await response.json() as WatchEntry[]
      })
      .then((entries) => { if (active && entries) { setWatchlist(entries); setWatchMessage('') } })
      .catch(() => { if (active) setWatchMessage('Backend unavailable. Watchlist will retry when you track a satellite.') })
    return () => { active = false }
  }, [user, expireSession])

  const handleAuth = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setBusy(true); setAuthMessage('')
    try {
      const response = await fetch(`${API_BASE}/api/auth/${authMode === 'register' ? 'register' : 'login'}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
      })
      const data = await response.json() as { detail?: string; user?: User; access_token?: string }
      if (!response.ok || !data.user || !data.access_token) throw new Error(data.detail ?? 'Unable to sign in')
      localStorage.setItem('orbitalguard_token', data.access_token)
      localStorage.setItem('orbitalguard_user', JSON.stringify(data.user))
      setToken(data.access_token)
      setUser(data.user); setPassword(''); setAuthMessage(`Signed in as ${data.user.email}`)
    } catch (error) { setAuthMessage(error instanceof Error ? error.message : 'Authentication failed') }
    finally { setBusy(false) }
  }

  const trackNorad = async (noradId: number): Promise<boolean> => {
    if (!user) { navigate('/watchlist'); return false }
    if (busy) return false
    if (watchlist.some((entry) => entry.norad_id === noradId)) {
      setWatchMessage('This satellite is already in your watchlist')
      return false
    }
    setBusy(true); setWatchMessage('')
    try {
      const token = localStorage.getItem('orbitalguard_token')
      const response = await fetch(`${API_BASE}/api/watchlist/${user.id}/${noradId}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ alert_threshold_km: 10 }),
      })
      const data = await response.json() as { detail?: string; id?: number; name?: string; norad_id?: number; alert_threshold_km?: number }
      if (response.status === 401) { expireSession(); return false }
      if (!response.ok) throw new Error(data.detail ?? 'Unable to add satellite')
      setWatchMessage(`${satellites.find((sat) => sat.norad_id === noradId)?.name ?? `NORAD ${noradId}`} added to your watchlist`)
      if (data.id != null) {
        const addedEntry: WatchEntry = { id: data.id, norad_id: data.norad_id ?? noradId, name: data.name ?? null, alert_threshold_km: data.alert_threshold_km ?? 10 }
        setWatchlist((current) => current.some((entry) => entry.norad_id === noradId) ? current : [...current, addedEntry])
      }
      void loadWatchlist(user.id)
      return true
    } catch (error) { setWatchMessage(error instanceof Error ? error.message : 'Unable to add satellite') }
    finally { setBusy(false) }
    return false
  }

  const matchingSatellite = (selectedSatellite && !watchlist.some((entry) => entry.norad_id === selectedSatellite.norad_id)
    ? selectedSatellite
    : satellites.find((satellite) => {
      const normalized = query.trim().toLowerCase()
      const isSaved = watchlist.some((entry) => entry.norad_id === satellite.norad_id)
      return !isSaved && (!normalized || satellite.name.toLowerCase().includes(normalized) || String(satellite.norad_id).includes(normalized) || String(satellite.orbit_type ?? '').toLowerCase().includes(normalized))
    })) ?? null
  const resetSatellitePicker = () => { setQuery(''); setSelectedSatellite(null); setIsDropdownOpen(false) }
  const addSelectedSatellite = () => matchingSatellite ? trackNorad(Number(matchingSatellite.norad_id)) : Promise.resolve(false)

  const handleMissionAddSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (await addSelectedSatellite()) {
      resetSatellitePicker()
    }
  }

  const handleMissionAddClick = async () => {
    if (await addSelectedSatellite()) {
      resetSatellitePicker()
    }
  }

  const removeWatchlistEntry = async (noradId: number) => {
    if (!user || removingNoradIds.includes(noradId)) return
    const name = watchlist.find((entry) => entry.norad_id === noradId)?.name ?? `NORAD ${noradId}`
    setRemovingNoradIds((current) => [...current, noradId])
    setWatchlist((current) => current.filter((entry) => entry.norad_id !== noradId))
    setWatchMessage(`Removing ${name}…`)
    try {
      const token = localStorage.getItem('orbitalguard_token')
      const response = await fetch(`${API_BASE}/api/watchlist/${user.id}/${noradId}`, {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (response.status === 401) { expireSession(); return }
      if (!response.ok) {
        const data = await response.json() as { detail?: string }
        throw new Error(data.detail ?? 'Unable to remove satellite')
      }
      setWatchMessage(`${name} removed from your watchlist`)
    } catch (error) {
      await loadWatchlist(user.id)
      setWatchMessage(error instanceof Error ? error.message : 'Unable to remove satellite')
    } finally {
      setRemovingNoradIds((current) => current.filter((id) => id !== noradId))
    }
  }

  const signOut = () => {
    localStorage.removeItem('orbitalguard_token'); localStorage.removeItem('orbitalguard_user')
    setToken(null)
    setUser(null); setWatchlist([]); setTelemetry(null); setAuthMessage('Session ended')
  }

  return (
    <main className="mission-shell">
      <header className="topbar">
        <a className="brand" href="/" onClick={(event) => { event.preventDefault(); navigate('/') }} aria-label="OrbitalGuard home">
          <span className="brand-mark"><Icon name="orbit" size={23} /></span>
          <span><strong>ORBITAL<span>GUARD</span></strong></span>
        </a>
        <nav className="top-nav app-nav" aria-label="Main navigation">
          <a href="/" aria-current={route === '/' ? 'page' : undefined} onClick={(event) => { event.preventDefault(); navigate('/') }} className={route === '/' ? 'nav-active' : ''}><Icon name="target" size={15} /><span>MISSION CONTROL</span></a>
          <a href="/catalog" aria-current={route === '/catalog' ? 'page' : undefined} onClick={(event) => { event.preventDefault(); navigate('/catalog') }} className={route === '/catalog' ? 'nav-active' : ''}><Icon name="satellite" size={15} /><span>OBJECT CATALOG</span></a>
          <a href="/analytics" aria-current={route === '/analytics' ? 'page' : undefined} onClick={(event) => { event.preventDefault(); navigate('/analytics') }} className={route === '/analytics' ? 'nav-active' : ''}><Icon name="chart" size={15} /><span>SCREENING LAB</span></a>
          <a href="/watchlist" aria-current={route === '/watchlist' ? 'page' : undefined} onClick={(event) => { event.preventDefault(); navigate('/watchlist') }} className={route === '/watchlist' ? 'nav-active' : ''}><Icon name="user" size={15} /><span>WATCHLIST</span></a>
        </nav>
        <div className="top-actions"><div className="utc-clock" title={`Catalog source: ${connection}`}><span className={`live-dot ${connection === 'SIM' ? 'dot-sim' : connection === 'CACHED' || connection === 'MIXED' ? 'dot-cached' : connection === 'OFFLINE' ? 'dot-offline' : ''}`} /> {connection}<small>UTC {lastUpdate}</small></div><button className="avatar" onClick={() => navigate('/watchlist')} aria-label="Operator profile"><Icon name="user" size={17} /></button></div>
      </header>

      {route !== '/' && user && token && <TelemetryFeed token={token} kpIndex={kpIndex} onTelemetry={updateTelemetry} onAuthExpired={expireSession} />}
      {route === '/' && <>
      <section className="page-heading" id="top">
        <div><div className="eyebrow"><span className="eyebrow-line" /> ORBITAL INTELLIGENCE</div><h1>Mission <em>Control</em></h1><p>Satellite positions and close-approach screening.</p></div>
        <div className="heading-meta"><span className="meta-label">{user ? 'OBJECTS' : 'PUBLIC PREVIEW'}</span><strong>{satellites.length.toLocaleString()} <small>/ {user ? telemetry?.catalog_limit ?? 1000 : '12'}</small></strong><span className="meta-muted">{lastUpdate} UTC</span></div>
      </section>

      <section className="overview-strip">
        <div className="overview-cell"><span className="overview-icon cyan"><Icon name="satellite" /></span><div><small>{user ? 'OBJECTS IN SNAPSHOT' : 'SAMPLE OBJECTS'}</small><strong>{satellites.length.toLocaleString()} <i>OF {user ? telemetry?.catalog_limit ?? 1000 : 12}</i></strong></div><span className="overview-status snapshot-label">{user ? 'FULL CATALOG' : 'PREVIEW'}</span></div>
        <div className="overview-cell"><span className="overview-icon amber"><Icon name="pulse" /></span><div><small>{user ? 'CURRENT PROXIMITY PAIRS' : 'PROXIMITY SCREENING'}</small><strong className={user && conjunctions.length ? 'text-amber' : ''}>{user ? `${conjunctions.length.toLocaleString()} ` : 'LOCKED'}<i>{user ? 'WITHIN 50 KM' : 'SIGN IN TO VIEW'}</i></strong></div><span className="overview-status snapshot-label">{user ? telemetry ? 'CURRENT' : 'WAITING' : 'ACCOUNT ACCESS'}</span></div>
        <div className="overview-cell"><span className="overview-icon red"><Icon name="shield" /></span><div><small>{user ? 'HIGH PROXIMITY PAIRS' : 'RISK ASSESSMENT'}</small><strong className={user && highProximityCount ? 'text-red' : ''}>{user ? `${highProximityCount.toLocaleString()} ` : 'LOCKED'}<i>{user ? `OF ${conjunctions.length}` : 'SIGN IN TO VIEW'}</i></strong></div><span className="overview-status">{user ? `${moderateProximityCount} MOD · ${lowProximityCount} LOW` : 'PRIVATE DATA'}</span></div>
      </section>

      <section className="main-grid">
        <div className="globe-card glass-card">
          <div className="panel-topline"><div><span className="section-kicker">ORBITAL VIEW</span><h2>Earth &amp; Constellation</h2></div><div className="view-badges"><span className={`badge-live ${connection === 'SIM' ? 'badge-sim' : connection === 'CACHED' || connection === 'MIXED' ? 'badge-cached' : connection === 'OFFLINE' ? 'badge-offline' : ''}`}><span className={`live-dot ${connection === 'SIM' ? 'dot-sim' : connection === 'CACHED' || connection === 'MIXED' ? 'dot-cached' : connection === 'OFFLINE' ? 'dot-offline' : ''}`} /> {connection}</span><button className="icon-button" title="Interactive globe"><Icon name="orbit" /></button></div></div>
          <div className="globe-wrap"><Suspense fallback={<div className="globe-loading">Loading globe…</div>}><EarthGlobe key={user && token ? token : 'public-preview'} token={user ? token : null} kpIndex={kpIndex} onTelemetry={updateTelemetry} onAuthExpired={expireSession} /></Suspense><div className="globe-label globe-label-bottom"><span><i className="legend-dot cyan-dot" /> OBJECTS</span><span><i className="legend-dot red-dot" /> PROXIMITY PAIRS</span></div><div className="globe-orbit-ring" /></div>
        </div>

        <aside className="side-stack">
          <section className="weather-card glass-card">
            <div className="panel-topline compact"><div><span className="section-kicker">SPACE WEATHER</span><h2>Geomagnetic Storm</h2></div><span className={`kp-badge ${activeKpIndex >= 6 ? 'kp-severe' : activeKpIndex >= 4 ? 'kp-active' : ''}`}>Kp {activeKpIndex.toFixed(1)}</span>{kpIndex !== null && <button className="kp-live-reset" onClick={() => setKpIndex(null)}>RESET Kp INPUT</button>}</div>
            <div className="weather-reading"><div className="weather-icon"><Icon name="weather" size={22} /></div><div><strong>{activeKpIndex >= 6 ? 'SEVERE' : activeKpIndex >= 4 ? 'ACTIVE' : 'QUIET'}</strong><small title={telemetry?.kp_data_source === 'noaa' ? 'Live NOAA planetary K-index' : telemetry?.kp_data_source === 'noaa-stale' ? 'Cached NOAA Kp value' : 'Fallback Kp value'}>{kpIndex !== null ? 'SCENARIO' : telemetry?.kp_data_source === 'noaa' ? 'NOAA LIVE' : telemetry?.kp_data_source === 'noaa-stale' ? 'NOAA CACHED' : 'FALLBACK'}</small></div><span className="weather-spark">⌁</span></div>
            <div className="slider-labels"><span>QUIET</span><span>MINOR</span><span>SEVERE</span></div><input aria-label="NOAA geomagnetic storm Kp index" className="storm-slider" type="range" min="0" max="9" step="0.1" value={activeKpIndex} disabled={!user} onChange={(event) => setKpIndex(Number(event.target.value))} style={{ '--slider-progress': `${(activeKpIndex / 9) * 100}%` } as React.CSSProperties} /><div className="scale-numbers"><span>0</span><span>3</span><span>5</span><span>7</span><span>9</span></div>
          </section>

          <section className="risk-card glass-card">
            <div className="panel-topline compact"><div><span className="section-kicker">ORBITAL SCREENING</span><h2>Current Proximity Pairs</h2></div><span className="count-pill">{user ? conjunctions.length : '—'}</span></div>
            {!user ? <AccessRequired onSignIn={() => navigate('/watchlist')} compact /> : <div className="alert-list">
              {conjunctions.length === 0 ? <div className="empty-alert"><span className="empty-check"><Icon name="shield" size={18} /></span><strong>No pairs within 50 km</strong></div> : conjunctions.map((alert: Conjunction, index) => <article className="alert-item" key={`${alert.sat1_name}-${alert.sat2_name}-${index}`}>
                <div className="alert-head"><span className={`risk-indicator ${alert.proximity_level.toLowerCase()}`} /><div className="alert-names"><strong>{alert.sat1_name}</strong><span>↔</span><strong>{alert.sat2_name}</strong></div><span className={`risk-badge ${alert.proximity_level.toLowerCase()}`}>{alert.proximity_level} PROXIMITY</span></div>
                <div className="alert-metrics"><div><small>CURRENT SEPARATION</small><strong>{alert.separation_km.toFixed(4)} <i>km</i></strong></div><div><small>RELATIVE SPEED</small><strong>{alert.relative_velocity_kms.toFixed(4)} <i>km/s</i></strong></div></div>
              </article>)}
            </div>}
          </section>
        </aside>
      </section>

      <section className="lower-grid">
        <section className="catalog-card glass-card">
          <div className="panel-topline compact"><div><span className="section-kicker">TRACKING NETWORK</span><h2>Object Catalog</h2></div><span className="count-pill subtle">{satellites.length} OBJECTS</span></div>
          <div className="table-scroll"><table><thead><tr><th>OBJECT</th><th>NORAD ID</th><th>ALTITUDE</th><th>ORBIT</th><th>SOURCE</th></tr></thead><tbody>{satellites.length ? satellites.slice(0, 8).map((sat: SatelliteState) => <tr key={String(sat.norad_id ?? sat.name)}><td><span className="object-icon"><Icon name="satellite" size={15} /></span><strong>{sat.name}</strong></td><td className="mono">{sat.norad_id ?? '—'}</td><td className="mono">{sat.alt_km.toFixed(1)} km</td><td><span className="orbit-tag">{String(sat.orbit_type ?? 'LEO')}</span></td><td><span className="status-cell"><i className={`live-dot ${connection === 'SIM' ? 'dot-sim' : connection === 'CACHED' ? 'dot-cached' : ''}`} />{connection === 'CACHED' ? 'CACHED' : sat.tle_source === 'celestrak' ? 'LIVE' : 'SIM'}</span></td></tr>) : <tr><td colSpan={5} className="empty-table">Waiting for telemetry…</td></tr>}</tbody></table></div>
        </section>

        <section className="watch-card glass-card">
          <div className="panel-topline compact"><div><span className="section-kicker">WATCHLIST</span><h2>Tracked Objects</h2></div><span className="count-pill subtle">{watchlist.length}</span></div>
          {!user ? <div className="auth-content"><div className="auth-intro"><span className="auth-icon"><Icon name="user" size={18} /></span><span>Sign in to sync your watchlist.</span></div><div className="auth-tabs"><button className={authMode === 'login' ? 'selected' : ''} onClick={() => { setAuthMode('login'); setAuthMessage('') }}>SIGN IN</button><button className={authMode === 'register' ? 'selected' : ''} onClick={() => { setAuthMode('register'); setAuthMessage('') }}>CREATE ACCOUNT</button></div><form onSubmit={handleAuth} className="auth-form"><label>EMAIL<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" required /></label><label>PASSWORD<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" minLength={8} required /></label><button className="primary-button" disabled={busy}>{busy ? 'CONNECTING…' : authMode === 'login' ? 'SIGN IN' : 'CREATE ACCOUNT'} <Icon name="arrow" size={16} /></button></form>{authMessage && <p className="form-message">{authMessage}</p>}</div> : <div className="watch-content"><div className="signed-in"><span className="live-dot" /> <span><strong>{user.email}</strong></span><button onClick={signOut}>SIGN OUT</button></div><form className="track-form" onSubmit={handleMissionAddSubmit} autoComplete="off"><label htmlFor="mission-spacecraft-search">ADD OBJECT</label><div className="track-row spacecraft-track-row"><SpacecraftPicker query={query} setQuery={setQuery} selectedSatellite={selectedSatellite} setSelectedSatellite={setSelectedSatellite} isDropdownOpen={isDropdownOpen} setIsDropdownOpen={setIsDropdownOpen} satellites={satellites} watchlist={watchlist} inputId="mission-spacecraft-search" /><button type="button" className="add-button" disabled={busy || !matchingSatellite} onClick={() => void handleMissionAddClick()} aria-label="Add satellite to watchlist">+</button></div></form><div className="watch-items">{watchlist.length ? watchlist.map((entry) => <div className="watch-row" key={entry.id}><span className="object-icon"><Icon name="satellite" size={14} /></span><strong>{entry.name ?? `NORAD ${entry.norad_id}`}</strong><span className="watch-row-threshold">ALERT &lt; {entry.alert_threshold_km} KM</span><button className="remove-watch-button" onClick={() => void removeWatchlistEntry(entry.norad_id)} disabled={removingNoradIds.includes(entry.norad_id)} aria-label={`Remove ${entry.name ?? entry.norad_id} from watchlist`} title="Remove from watchlist">×</button></div>) : <div className="watch-empty">No tracked objects.</div>}</div>{watchMessage && <p className="form-message">{watchMessage}</p>}</div>}
        </section>
      </section>
      </>}

      {route === '/catalog' && (user ? <CatalogView satellites={satellites} catalogSource={telemetry?.data_source} watchlist={watchlist} onTrack={trackNorad} busy={busy} /> : <AccessRequired onSignIn={() => navigate('/watchlist')} />)}
      {route === '/analytics' && (user ? <AnalyticsView token={token} /> : <AccessRequired onSignIn={() => navigate('/watchlist')} />)}
      {route === '/watchlist' && <ProfileView user={user} watchlist={watchlist} satellites={satellites} authMode={authMode} setAuthMode={setAuthMode} email={email} setEmail={setEmail} password={password} setPassword={setPassword} authMessage={authMessage} watchMessage={watchMessage} busy={busy} removingNoradIds={removingNoradIds} query={query} setQuery={setQuery} selectedSatellite={selectedSatellite} setSelectedSatellite={setSelectedSatellite} isDropdownOpen={isDropdownOpen} setIsDropdownOpen={setIsDropdownOpen} onAuth={handleAuth} onSignOut={signOut} onTrack={trackNorad} onRemove={removeWatchlistEntry} onResetPicker={resetSatellitePicker} />}

      <footer className="footer"><span><span className="brand-mini"><Icon name="orbit" size={14} /></span> ORBITALGUARD</span><span>RESEARCH USE ONLY</span></footer>
    </main>
  )
}

export default App

function TelemetryFeed({ token, kpIndex, onTelemetry, onAuthExpired }: { token: string; kpIndex: number | null; onTelemetry: (data: Telemetry) => void; onAuthExpired: () => void }) {
  useEffect(() => {
    let active = true
    let socket: WebSocket | null = null
    let retry = 0
    let poll = 0
    let reconnectDelay = 1500
    let inFlight = false
    const riskOverride = { current: null as Telemetry | null }
    const fetchCurrent = async (): Promise<boolean> => {
      if (inFlight) return false
      inFlight = true
      try {
        const query = kpIndex == null ? '' : `?kp_index=${kpIndex}&kp_storm_index=${kpIndex}`
        const response = await fetch(`${API_BASE}/api/telemetry${query}`, { cache: 'no-store', headers: { Authorization: `Bearer ${token}` } })
        if (response.status === 401) { onAuthExpired(); return false }
        if (!response.ok) return false
        const data = await response.json() as Telemetry
        if (kpIndex != null) riskOverride.current = data
        if (active) onTelemetry(data)
        return true
      } catch { return false /* Keep the last snapshot and retry with backoff. */ }
      finally { inFlight = false }
    }
    const wakeBackend = () => {
      void fetch(`${API_BASE}/`, { cache: 'no-store' }).catch(() => undefined)
    }
    const connect = () => {
      if (!active) return
      try {
        socket = new WebSocket(WS_URL)
        const currentSocket = socket
        socket.onopen = () => { reconnectDelay = 1500; socket?.send(JSON.stringify({ token })); window.clearTimeout(poll) }
        socket.onmessage = (event) => {
          try {
            const data = JSON.parse(String(event.data)) as Telemetry
            if (active && Array.isArray(data.satellites) && Array.isArray(data.close_approaches)) {
              if (kpIndex != null && riskOverride.current?.kp_storm_index === kpIndex) {
                data.close_approaches = riskOverride.current.close_approaches
                data.kp_storm_index = kpIndex
                data.kp_index = kpIndex
              }
              onTelemetry(data)
            }
          } catch { /* Discard invalid stream frames. */ }
        }
        socket.onclose = (event) => {
          if (!active || socket !== currentSocket) return
          if (event.code === 4401) { onAuthExpired(); return }
          void pollTelemetry()
          retry = window.setTimeout(connect, reconnectDelay)
          reconnectDelay = Math.min(reconnectDelay * 2, 30000)
        }
        socket.onerror = () => socket?.close()
      } catch {
        retry = window.setTimeout(connect, reconnectDelay)
        reconnectDelay = Math.min(reconnectDelay * 2, 30000)
      }
    }
    const pollTelemetry = async () => {
      if (socket?.readyState === WebSocket.OPEN) return
      const success = await fetchCurrent()
      if (!success) wakeBackend()
      const delay = success ? 5000 : 1500
      if (active) poll = window.setTimeout(pollTelemetry, delay)
    }
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        void fetchCurrent()
        window.clearTimeout(retry)
        window.clearTimeout(poll)
        poll = window.setTimeout(pollTelemetry, 3000)
        connect()
      }
    }
    wakeBackend()
    connect()
    poll = window.setTimeout(pollTelemetry, 3000)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => { active = false; document.removeEventListener('visibilitychange', onVisibilityChange); window.clearTimeout(poll); window.clearTimeout(retry); socket?.close() }
  }, [token, kpIndex, onTelemetry, onAuthExpired])
  return null
}

function AccessRequired({ onSignIn, compact = false }: { onSignIn: () => void; compact?: boolean }) {
  return <div className={`access-required${compact ? ' compact' : ''}`}>
    <span className="auth-icon"><Icon name="shield" size={19} /></span>
    <strong>Sign in to view the full orbital picture</strong>
    <span>The public preview shows a small sample. Your account unlocks the complete catalog and screening data.</span>
    <button className="primary-button" onClick={onSignIn}>SIGN IN OR CREATE ACCOUNT <Icon name="arrow" size={16} /></button>
  </div>
}

function CatalogView({ satellites, catalogSource, watchlist, onTrack, busy }: {
  satellites: SatelliteState[]
  catalogSource?: Telemetry['data_source']
  watchlist: WatchEntry[]
  onTrack: (noradId: number) => Promise<boolean>
  busy: boolean
}) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const pageSize = 25
  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return satellites.filter((sat) => !normalized || sat.name.toLowerCase().includes(normalized) || String(sat.norad_id).includes(normalized) || String(sat.orbit_type ?? '').toLowerCase().includes(normalized))
  }, [satellites, query])
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const activePage = Math.min(page, pageCount)
  const visibleSatellites = filtered.slice((activePage - 1) * pageSize, activePage * pageSize)
  const tracked = new Set(watchlist.map((item) => item.norad_id))

  return <section className="route-page">
    <div className="page-heading route-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> TRACKING NETWORK</div><h1>Object <em>Catalog</em></h1><p>Search, inspect, and track catalog objects.</p></div><div className="heading-meta"><span className="meta-label">OBJECTS</span><strong>{satellites.length.toLocaleString()} <small>AVAILABLE</small></strong></div></div>
    <div className="catalog-toolbar glass-card"><div className="catalog-search"><Icon name="target" size={17} /><input value={query} onChange={(event) => { setQuery(event.target.value); setPage(1) }} placeholder="Search name, NORAD ID, or orbit family" aria-label="Search satellites" /></div><span className="count-pill subtle">{filtered.length.toLocaleString()} RESULTS</span></div>
    <section className="catalog-card glass-card full-catalog"><div className="table-scroll"><table><thead><tr><th>OBJECT</th><th>NORAD ID</th><th>ORBIT</th><th>ALTITUDE</th><th>SPEED</th><th>TLE AGE</th><th>SOURCE</th><th>TRACK</th></tr></thead><tbody>{filtered.length ? visibleSatellites.map((sat) => {
      const speed = Math.hypot(Number(sat.vx ?? 0), Number(sat.vy ?? 0), Number(sat.vz ?? 0))
      const isTracked = sat.norad_id != null && tracked.has(sat.norad_id)
      const tleAgeDays = Number(sat.tle_age_days)
      const sourceLabel = catalogSource === 'stale' ? 'CACHED' : sat.tle_source === 'celestrak' ? 'LIVE' : 'SIM'
      return <tr key={String(sat.norad_id ?? sat.name)}><td><span className="object-icon"><Icon name="satellite" size={15} /></span><strong>{sat.name}</strong></td><td className="mono">{sat.norad_id ?? '—'}</td><td><span className="orbit-tag">{String(sat.orbit_type ?? 'LEO')}</span></td><td className="mono">{sat.alt_km.toFixed(1)} km</td><td className="mono">{speed.toFixed(3)} km/s</td><td className="mono">{Number.isFinite(tleAgeDays) ? `${tleAgeDays.toFixed(1)} d` : '—'}</td><td><span className={`source-tag ${sourceLabel === 'LIVE' ? 'source-live' : ''}`}>{sourceLabel}</span></td><td><button className={`watch-action ${isTracked ? 'is-tracked' : ''}`} disabled={busy || isTracked || sat.norad_id == null} onClick={() => sat.norad_id != null && onTrack(sat.norad_id)}>{isTracked ? '✓ TRACKED' : '+ TRACK'}</button></td></tr>
    }) : <tr><td colSpan={8} className="empty-table">{satellites.length ? 'No matching objects.' : 'Waiting for telemetry…'}</td></tr>}</tbody></table></div><div className="catalog-pagination"><span>{filtered.length ? `${(activePage - 1) * pageSize + 1}–${Math.min(activePage * pageSize, filtered.length)} OF ${filtered.length.toLocaleString()}` : '0 RESULTS'}</span><div><button type="button" onClick={() => setPage(1)} disabled={activePage === 1} aria-label="First page">FIRST</button><button type="button" onClick={() => setPage((current) => Math.max(1, Math.min(pageCount, current) - 1))} disabled={activePage === 1} aria-label="Previous page">←</button><strong>{activePage} / {pageCount}</strong><button type="button" onClick={() => setPage((current) => Math.min(pageCount, Math.min(current, pageCount) + 1))} disabled={activePage === pageCount} aria-label="Next page">→</button><button type="button" onClick={() => setPage(pageCount)} disabled={activePage === pageCount} aria-label="Last page">LAST</button></div></div></section>
  </section>
}

function AnalyticsView({ token }: { token: string | null }) {
  const [screening, setScreening] = useState<ScreeningSnapshot | null>(null)
  const [message, setMessage] = useState('')

  const refreshScreening = useEffectEvent(async () => {
    try {
      const response = await fetch(`${API_BASE}/api/screening`, { cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : {} })
      if (!response.ok) throw new Error('Screening is unavailable')
      const snapshot = await response.json() as ScreeningSnapshot
      setScreening(snapshot)
      setMessage('')
      return snapshot.status
    } catch {
      setMessage('Screening service unavailable')
      return 'unavailable'
    }
  })

  useEffect(() => {
    let active = true
    let timer = 0
    const poll = async () => {
      const status = await refreshScreening()
      if (active) timer = window.setTimeout(poll, status === 'computing' ? 5000 : 60000)
    }
    void poll()
    return () => { active = false; window.clearTimeout(timer) }
  }, [])

  const source = screening?.data_source === 'celestrak' ? 'LIVE' : screening?.data_source === 'celestrak-stale' ? 'CACHED' : screening?.data_source === 'bundled-demo' ? 'SIM' : '—'
  const elapsedLabel = (tca: string) => {
    if (!screening?.epoch) return '—'
    const elapsedSeconds = Math.max(0, Math.floor((Date.parse(tca) - Date.parse(screening.epoch)) / 1000))
    const hours = Math.floor(elapsedSeconds / 3600)
    const minutes = Math.floor((elapsedSeconds % 3600) / 60)
    return `+${hours}h ${String(minutes).padStart(2, '0')}m`
  }

  return <section className="route-page">
    <div className="page-heading route-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> SGP4 SCREENING</div><h1>Future <em>Screening</em></h1><p>Closest-approach candidates in the next {screening?.horizon_hours ?? 24} hours.</p></div><div className="heading-meta"><span className="meta-label">DATA SOURCE</span><strong>{source}</strong>{screening?.generated_at && <span className="meta-muted">Updated {new Date(screening.generated_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}</div></div>
    <section className="glass-card future-screen-card"><div className="panel-topline"><div><span className="section-kicker">FORWARD PROPAGATION</span><h2>Close-Approach Candidates</h2></div><span className={`badge-live ${screening?.status === 'computing' ? 'screening-computing' : ''}`}><span className="live-dot" />{screening?.status === 'ready' ? screening.refreshing ? 'UPDATING' : 'READY' : screening?.status === 'unavailable' ? 'UNAVAILABLE' : 'COMPUTING'}</span></div>
      <div className="screening-metrics"><div><small>OBJECTS</small><strong>{screening?.objects_screened.toLocaleString() ?? '—'}</strong></div><div><small>BROAD CANDIDATES</small><strong>{screening?.candidate_pairs.toLocaleString() ?? '—'}</strong></div><div><small>WITHIN {screening?.threshold_km ?? 50} KM</small><strong>{screening?.events.length.toLocaleString() ?? '—'}</strong></div></div>
      {message && <p className="screening-message">{message}</p>}
      {screening?.status !== 'ready' ? <div className="future-screen-empty"><span className="screening-spinner" /><strong>{screening?.status === 'unavailable' ? 'Waiting for screening service' : 'Building orbital screen'}</strong></div> : screening.events.length ? <div className="table-scroll future-screen-table"><table><thead><tr><th>OBJECT PAIR</th><th>TCA (UTC)</th><th>IN</th><th>MISS DISTANCE</th><th>REL. SPEED</th></tr></thead><tbody>{screening.events.map((event) => <tr key={`${event.sat1_norad_id}-${event.sat2_norad_id}-${event.tca}`}><td><strong>{event.sat1_name}</strong><span className="pair-separator">↔</span><strong>{event.sat2_name}</strong></td><td className="mono">{new Date(event.tca).toLocaleString('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' })}</td><td className="mono">{elapsedLabel(event.tca)}</td><td className="mono">{event.miss_distance_km.toFixed(2)} km</td><td className="mono">{event.relative_velocity_kms.toFixed(3)} km/s</td></tr>)}</tbody></table></div> : <div className="future-screen-empty"><span className="empty-check"><Icon name="shield" /></span><strong>No pairs within {screening.threshold_km} km</strong><span>Next {screening.horizon_hours} hours</span></div>}
      <div className="screening-footnote">GEOMETRIC SCREEN · {screening?.step_seconds ?? 60} S SAMPLES · NO PROBABILITY MODEL</div>
    </section>
  </section>
}

function ProfileView({ user, watchlist, satellites, authMode, setAuthMode, email, setEmail, password, setPassword, authMessage, watchMessage, busy, removingNoradIds, query, setQuery, selectedSatellite, setSelectedSatellite, isDropdownOpen, setIsDropdownOpen, onAuth, onSignOut, onTrack, onRemove, onResetPicker }: {
  user: User | null
  watchlist: WatchEntry[]
  satellites: SatelliteState[]
  authMode: 'login' | 'register'
  setAuthMode: (mode: 'login' | 'register') => void
  email: string
  setEmail: (value: string) => void
  password: string
  setPassword: (value: string) => void
  authMessage: string
  watchMessage: string
  busy: boolean
  removingNoradIds: number[]
  query: string
  setQuery: (value: string) => void
  selectedSatellite: SatelliteState | null
  setSelectedSatellite: (value: SatelliteState | null) => void
  isDropdownOpen: boolean
  setIsDropdownOpen: (value: boolean) => void
  onAuth: (event: React.FormEvent<HTMLFormElement>) => void
  onSignOut: () => void
  onTrack: (noradId: number) => Promise<boolean>
  onRemove: (noradId: number) => void
  onResetPicker: () => void
}) {
  const normalizedQuery = query.trim().toLowerCase()
  const filteredSatellites = satellites.filter((satellite) => !watchlist.some((entry) => entry.norad_id === satellite.norad_id)
    && (!normalizedQuery || satellite.name.toLowerCase().includes(normalizedQuery) || String(satellite.norad_id).includes(normalizedQuery) || String(satellite.orbit_type ?? '').toLowerCase().includes(normalizedQuery)))
  const matchingSatellite = selectedSatellite && !watchlist.some((entry) => entry.norad_id === selectedSatellite.norad_id) ? selectedSatellite : filteredSatellites[0]
  const addSelectedSatellite = async () => {
    if (!matchingSatellite || await onTrack(Number(matchingSatellite.norad_id)) !== true) return
    onResetPicker()
  }
  const handleAddSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    await addSelectedSatellite()
  }

  return <section className="route-page">
    <div className="page-heading route-heading"><div><div className="eyebrow"><span className="eyebrow-line" /> OPERATOR</div><h1>My <em>Watchlist</em></h1></div><div className="heading-meta"><span className="meta-label">TRACKED</span><strong>{watchlist.length.toLocaleString()}</strong></div></div>
    <div className="profile-grid"><section className="glass-card profile-panel"><div className="panel-topline"><div><span className="section-kicker">SECURE ACCESS</span><h2>{user ? 'Operator Account' : 'Sign in or create account'}</h2></div><span className="auth-icon"><Icon name="shield" size={19} /></span></div>
      {user ? <div className="profile-identity"><div className="profile-avatar"><Icon name="user" size={27} /></div><div><small>ACCOUNT</small><strong>{user.email}</strong></div><button className="secondary-button" onClick={onSignOut}>SIGN OUT</button></div> : <div className="profile-auth"><div className="auth-tabs"><button className={authMode === 'login' ? 'selected' : ''} onClick={() => setAuthMode('login')}>SIGN IN</button><button className={authMode === 'register' ? 'selected' : ''} onClick={() => setAuthMode('register')}>CREATE ACCOUNT</button></div><form className="auth-form" onSubmit={onAuth}><label>EMAIL<input type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" required /></label><label>PASSWORD<input type="password" autoComplete={authMode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 8 characters" minLength={8} required /></label><button className="primary-button" disabled={busy}>{busy ? 'CONNECTING…' : authMode === 'login' ? 'SIGN IN' : 'CREATE ACCOUNT'} <Icon name="arrow" size={16} /></button></form>{authMessage && <p className="form-message">{authMessage}</p>}</div>}
    </section>
    <section className="glass-card profile-watch"><div className="panel-topline"><div><span className="section-kicker">PERSONAL TRACKING</span><h2>Saved Satellites</h2></div><span className="count-pill subtle">{watchlist.length} SAVED</span></div>{user ? <><form className="profile-track" onSubmit={handleAddSubmit} autoComplete="off"><label htmlFor="operator-spacecraft-search">ADD AN OBJECT TO YOUR WATCHLIST</label><div className="track-row spacecraft-track-row"><SpacecraftPicker query={query} setQuery={setQuery} selectedSatellite={selectedSatellite} setSelectedSatellite={setSelectedSatellite} isDropdownOpen={isDropdownOpen} setIsDropdownOpen={setIsDropdownOpen} satellites={satellites} watchlist={watchlist} inputId="operator-spacecraft-search" /><button type="button" className="add-button" disabled={busy || !matchingSatellite} onClick={() => void addSelectedSatellite()} aria-label="Add selected satellite">+</button></div></form><div className="profile-watchlist">{watchlist.length ? watchlist.map((entry) => <div className="profile-watch-row" key={entry.id}><span className="object-icon"><Icon name="satellite" size={15} /></span><div><strong>{entry.name ?? `NORAD ${entry.norad_id}`}</strong><small>NORAD {entry.norad_id}</small></div><span className="orbit-tag">ALERT &lt; {entry.alert_threshold_km} KM</span><button className="remove-watch-button" onClick={() => onRemove(entry.norad_id)} disabled={removingNoradIds.includes(entry.norad_id)} aria-label={`Remove ${entry.name ?? entry.norad_id} from watchlist`} title="Remove from watchlist">×</button></div>) : <div className="history-empty"><strong>Your watchlist is empty</strong><span>Choose a satellite above to begin tracking it.</span></div>}</div>{watchMessage && <p className="form-message profile-message">{watchMessage}</p>}</> : <div className="history-empty profile-locked"><Icon name="user" size={23} /><strong>Sign in to open your watchlist</strong><span>Your saved satellites are attached to your operator account.</span></div>}</section></div>
  </section>
}

function SpacecraftPicker({ query, setQuery, selectedSatellite, setSelectedSatellite, isDropdownOpen, setIsDropdownOpen, satellites, watchlist, inputId }: {
  query: string
  setQuery: (value: string) => void
  selectedSatellite: SatelliteState | null
  setSelectedSatellite: (value: SatelliteState | null) => void
  isDropdownOpen: boolean
  setIsDropdownOpen: (value: boolean) => void
  satellites: SatelliteState[]
  watchlist: WatchEntry[]
  inputId: string
}) {
  const normalizedQuery = query.trim().toLowerCase()
  const filteredSatellites = satellites.filter((satellite) => !watchlist.some((entry) => entry.norad_id === satellite.norad_id) && (!normalizedQuery
    || satellite.name.toLowerCase().includes(normalizedQuery)
    || String(satellite.norad_id).includes(normalizedQuery)
    || String(satellite.orbit_type ?? '').toLowerCase().includes(normalizedQuery)))

  return <div className="spacecraft-picker">
    <input id={inputId} type="search" autoComplete="off" value={selectedSatellite && !normalizedQuery ? `${selectedSatellite.name} · ${selectedSatellite.norad_id}` : query} placeholder="Search or select spacecraft..." aria-label="Search or select spacecraft" role="combobox" aria-expanded={isDropdownOpen} aria-controls={`${inputId}-options`} aria-autocomplete="list" onFocus={() => setIsDropdownOpen(true)} onBlur={() => window.setTimeout(() => setIsDropdownOpen(false), 100)} onChange={(event) => { setQuery(event.target.value); setSelectedSatellite(null); setIsDropdownOpen(true) }} />
    {isDropdownOpen && <div className="spacecraft-options" id={`${inputId}-options`} role="listbox">
      {filteredSatellites.length ? filteredSatellites.slice(0, 50).map((satellite) => <button type="button" role="option" aria-selected={selectedSatellite?.norad_id === satellite.norad_id} className="spacecraft-option" key={String(satellite.norad_id ?? satellite.name)} onMouseDown={(event) => event.preventDefault()} onClick={() => { setSelectedSatellite(satellite); setQuery(`${satellite.name} · ${satellite.norad_id}`); setIsDropdownOpen(false) }}><span>{satellite.name}</span><small>· {satellite.norad_id}</small></button>) : <div className="spacecraft-no-results">{satellites.length ? 'No matching unsaved spacecraft' : 'Waiting for telemetry…'}</div>}
    </div>}
  </div>
}
