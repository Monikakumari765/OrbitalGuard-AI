import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'

export type SatelliteState = {
  norad_id: number | null
  name: string
  x: number
  y: number
  z: number
  alt_km: number
  [key: string]: unknown
}

export type Conjunction = {
  sat1_name: string
  sat2_name: string
  separation_km: number
  relative_velocity_kms: number
  collision_probability_pct: number | null
  proximity_level: 'LOW' | 'MODERATE' | 'HIGH'
  recommended_dv_ms: number | null
  [key: string]: unknown
}

export type Telemetry = {
  timestamp?: string
  satellites: SatelliteState[]
  close_approaches: Conjunction[]
  data_source?: 'live' | 'stale' | 'demo' | 'mixed/unknown' | 'unavailable'
  catalog_count?: number
  catalog_limit?: number
  catalog_updated_at?: string | null
  measurement?: string
  kp_data_source?: 'noaa' | 'noaa-stale' | 'fallback' | 'operator-override'
  kp_storm_index?: number
  kp_index?: number
  preview_only?: boolean
}

type EarthGlobeProps = {
  kpIndex: number | null
  token: string | null
  onTelemetry: (data: Telemetry) => void
  onAuthExpired: () => void
}

const API_BASE = (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '')
const WS_URL = API_BASE.replace(/^http/, 'ws') + '/ws/telemetry'
const EARTH_RADIUS_KM = 6371

function noiseField(u: number, v: number, columns: number, rows: number, seed: number) {
  const px = u * columns
  const py = v * rows
  const x0 = Math.floor(px)
  const y0 = Math.floor(py)
  const tx = px - x0
  const ty = py - y0
  const fade = (t: number) => t * t * (3 - 2 * t)
  const hash = (x: number, y: number) => {
    let n = Math.imul((x % columns) + seed, 374761393) + Math.imul(y + seed * 3, 668265263)
    n = Math.imul(n ^ (n >>> 13), 1274126177)
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295
  }
  const a = hash(x0, y0)
  const b = hash(x0 + 1, y0)
  const c = hash(x0, y0 + 1)
  const d = hash(x0 + 1, y0 + 1)
  const sx = fade(tx)
  const sy = fade(ty)
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy
}

function terrainNoise(u: number, v: number) {
  return noiseField(u, v, 5, 3, 11) * .48
    + noiseField(u, v, 11, 6, 23) * .27
    + noiseField(u, v, 23, 12, 41) * .16
    + noiseField(u, v, 47, 24, 67) * .09
}

function makeEarthTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 512
  const ctx = canvas.getContext('2d')!
  const image = ctx.createImageData(canvas.width, canvas.height)
  for (let y = 0; y < canvas.height; y++) {
    const v = y / (canvas.height - 1)
    const latitude = Math.abs((.5 - v) * 2)
    for (let x = 0; x < canvas.width; x++) {
      const u = x / canvas.width
      const i = (y * canvas.width + x) * 4
      const elevation = terrainNoise(u, v)
      const coastDetail = noiseField(u, v, 95, 48, 89)
      const land = elevation + (coastDetail - .5) * .055 > .535
      let r: number, g: number, b: number
      if (land) {
        const height = elevation - .535
        if (latitude > .84 || height > .19) { r = 191; g = 211; b = 218 }
        else if (height > .12) { r = 139; g = 137; b = 112 }
        else if (height > .075) { r = 132; g = 142; b = 94 }
        else if (latitude > .62) { r = 126; g = 133; b = 98 }
        else if (coastDetail > .7 && latitude < .48) { r = 158; g = 143; b = 98 }
        else { r = 69; g = 125; b = 84 }
      } else {
        const depth = noiseField(u, v, 36, 18, 101)
        r = 7 + depth * 10
        g = 28 + depth * 24
        b = 57 + depth * 34
        if (latitude > .87) { r += 48; g += 64; b += 63 }
      }
      image.data[i] = r
      image.data[i + 1] = g
      image.data[i + 2] = b
      image.data[i + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  // Fine relief tint and high latitude ice lend the procedural surface depth.
  const shade = ctx.createLinearGradient(0, 0, 0, canvas.height)
  shade.addColorStop(0, 'rgba(208,237,250,.32)')
  shade.addColorStop(.12, 'rgba(255,255,255,0)')
  shade.addColorStop(.5, 'rgba(8,18,34,.05)')
  shade.addColorStop(.88, 'rgba(255,255,255,0)')
  shade.addColorStop(1, 'rgba(224,242,248,.34)')
  ctx.fillStyle = shade
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function makeCloudTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 1024
  canvas.height = 512
  const ctx = canvas.getContext('2d')!
  const image = ctx.createImageData(canvas.width, canvas.height)
  for (let y = 0; y < canvas.height; y++) {
    const v = y / (canvas.height - 1)
    for (let x = 0; x < canvas.width; x++) {
      const u = x / canvas.width
      const cloud = noiseField(u, v, 8, 5, 307) * .52
        + noiseField(u, v, 19, 11, 401) * .31
        + noiseField(u, v, 43, 23, 503) * .17
      const alpha = Math.max(0, Math.min(150, (cloud - .55) * 440))
      const i = (y * canvas.width + x) * 4
      image.data[i] = 224
      image.data[i + 1] = 239
      image.data[i + 2] = 250
      image.data[i + 3] = alpha
    }
  }
  ctx.putImageData(image, 0, 0)
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  return texture
}

function makeGlowTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 64
  canvas.height = 64
  const ctx = canvas.getContext('2d')!
  const gradient = ctx.createRadialGradient(32, 32, 1, 32, 32, 32)
  gradient.addColorStop(0, 'rgba(255,255,255,.95)')
  gradient.addColorStop(.12, 'rgba(255,255,255,.72)')
  gradient.addColorStop(.35, 'rgba(255,255,255,.22)')
  gradient.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 64, 64)
  return new THREE.CanvasTexture(canvas)
}

export default function EarthGlobe({ kpIndex, token, onTelemetry, onAuthExpired }: EarthGlobeProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const riskOverrideRef = useRef<Telemetry | null>(null)
  const kpRef = useRef(kpIndex)
  const fetchTelemetryRef = useRef<() => Promise<boolean>>(async () => false)
  const hasMountedKpEffect = useRef(false)
  const callbackRef = useRef(onTelemetry)
  const authExpiredRef = useRef(onAuthExpired)
  const tokenRef = useRef(token)
  useEffect(() => { kpRef.current = kpIndex }, [kpIndex])
  useEffect(() => { callbackRef.current = onTelemetry }, [onTelemetry])
  useEffect(() => { authExpiredRef.current = onAuthExpired }, [onAuthExpired])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let disposed = false
    let socket: WebSocket | null = null
    let pollTimer = 0
    let reconnectTimer = 0
    let reconnectDelay = 1500
    let requestInFlight = false

    const scene = new THREE.Scene()
    scene.background = new THREE.Color('#03060f')
    const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100)
    camera.position.set(0.1, 2.1, 5.5)
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.2
    host.appendChild(renderer.domElement)

    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.055
    controls.minDistance = 2.3
    controls.maxDistance = 9
    controls.enablePan = false

    scene.add(new THREE.AmbientLight(0x7898c4, 1.05))
    const sun = new THREE.DirectionalLight(0xffe8c2, 3.2)
    sun.position.set(-4, 2.7, 4)
    scene.add(sun)
    const fill = new THREE.PointLight(0x1d70bd, 1.5)
    fill.position.set(3, -1, -3)
    scene.add(fill)

    const earthTexture = makeEarthTexture()
    const earth = new THREE.Mesh(
      new THREE.SphereGeometry(1, 72, 72),
      new THREE.MeshStandardMaterial({ map: earthTexture, roughness: 0.9, metalness: 0.02 }),
    )
    earth.rotation.z = -0.12
    scene.add(earth)

    const cloudTexture = makeCloudTexture()
    const clouds = new THREE.Mesh(
      new THREE.SphereGeometry(1.012, 72, 72),
      new THREE.MeshStandardMaterial({ map: cloudTexture, transparent: true, opacity: 0.42, depthWrite: false, roughness: 1 }),
    )
    clouds.rotation.z = -0.12
    scene.add(clouds)

    const atmosphere = new THREE.Mesh(
      new THREE.SphereGeometry(1.065, 96, 96),
      new THREE.ShaderMaterial({
        vertexShader: 'varying vec3 vNormal; varying vec3 vView; varying vec3 vPosition; void main(){ vec4 mv=modelViewMatrix*vec4(position,1.0); vNormal=normalize(normalMatrix*normal); vView=normalize(-mv.xyz); vPosition=position; gl_Position=projectionMatrix*mv; }',
        fragmentShader: 'varying vec3 vNormal; varying vec3 vView; varying vec3 vPosition; void main(){ float mu=max(dot(normalize(vNormal),normalize(vView)),0.0); float rayleigh=pow(1.0-mu,2.35); float blueHorizon=pow(1.0-mu,5.2); vec3 rayleighBlue=vec3(0.16,0.52,1.0); vec3 horizonBlue=vec3(0.36,0.76,1.0); vec3 color=mix(rayleighBlue,horizonBlue,blueHorizon); gl_FragColor=vec4(color,rayleigh*0.78+blueHorizon*0.16); }',
        transparent: true, blending: THREE.AdditiveBlending, side: THREE.BackSide, depthWrite: false,
      }),
    )
    scene.add(atmosphere)

    const starPositions = new Float32Array(1800 * 3)
    for (let i = 0; i < 1800; i++) {
      const radius = 12 + Math.random() * 35
      const theta = Math.random() * Math.PI * 2
      const phi = Math.acos(2 * Math.random() - 1)
      starPositions[i * 3] = radius * Math.sin(phi) * Math.cos(theta)
      starPositions[i * 3 + 1] = radius * Math.sin(phi) * Math.sin(theta)
      starPositions[i * 3 + 2] = radius * Math.cos(phi)
    }
    const starsGeometry = new THREE.BufferGeometry()
    starsGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3))
    const stars = new THREE.Points(starsGeometry, new THREE.PointsMaterial({ color: 0xb3d8ff, size: 0.035, transparent: true, opacity: 0.8 }))
    scene.add(stars)

    const satelliteGroup = new THREE.Group()
    scene.add(satelliteGroup)
    const markerById = new Map<string, THREE.Group>()
    const trailById = new Map<string, THREE.Line>()
    const positionHistory = new Map<string, THREE.Vector3[]>()
    const warningLines = new THREE.Group()
    scene.add(warningLines)
    const glowTexture = makeGlowTexture()
    const warningMaterials: THREE.LineBasicMaterial[] = []

    const setTelemetry = (data: Telemetry) => {
      callbackRef.current(data)
      const conjunctionNames = new Set<string>()
      data.close_approaches.forEach((pair) => {
        conjunctionNames.add(pair.sat1_name)
        conjunctionNames.add(pair.sat2_name)
      })
      const seen = new Set<string>()
      for (const state of data.satellites) {
        const id = String(state.norad_id ?? state.name)
        seen.add(id)
        let marker = markerById.get(id)
        if (!marker) {
          marker = new THREE.Group()
          const core = new THREE.Mesh(new THREE.SphereGeometry(0.018, 16, 16), new THREE.MeshBasicMaterial())
          const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }))
          glow.scale.setScalar(0.13)
          marker.add(core, glow)
          marker.userData.core = core
          marker.userData.glow = glow
          markerById.set(id, marker)
          satelliteGroup.add(marker)
        }
        const threatened = conjunctionNames.has(state.name)
        const material = (marker.userData.core as THREE.Mesh).material as THREE.MeshBasicMaterial
        const glowMaterial = (marker.userData.glow as THREE.Sprite).material as THREE.SpriteMaterial
        material.color.set(threatened ? '#ef4444' : '#38bdf8')
        material.toneMapped = false
        glowMaterial.color.set(threatened ? '#ef4444' : '#38bdf8')
        marker.userData.threatened = threatened
        // ECI coordinates are kilometres; map the source Z axis to Three.js Y-up.
        const position = new THREE.Vector3(state.x, state.z, state.y).multiplyScalar(1 / EARTH_RADIUS_KM)
        if (!marker.userData.hasPosition) {
          marker.position.copy(position)
          marker.userData.hasPosition = true
        } else {
          marker.userData.fromPosition = marker.position.clone()
          marker.userData.targetPosition = position
          marker.userData.interpolationStartedAt = performance.now()
        }
        const history = positionHistory.get(id) ?? []
        history.push(position.clone())
        if (history.length > 85) history.shift()
        positionHistory.set(id, history)
        let trail = trailById.get(id)
        if (!trail) {
          trail = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: threatened ? '#ef4444' : '#38bdf8', transparent: true, opacity: 0.3 }))
          trailById.set(id, trail)
          satelliteGroup.add(trail)
        }
        ;(trail.material as THREE.LineBasicMaterial).color.set(threatened ? '#ef4444' : '#38bdf8')
        trail.geometry.dispose()
        trail.geometry = new THREE.BufferGeometry().setFromPoints(history)
      }
      for (const [id, marker] of markerById) {
        if (!seen.has(id)) {
          satelliteGroup.remove(marker)
          marker.traverse((child) => {
            if (child instanceof THREE.Mesh) { child.geometry.dispose(); (child.material as THREE.Material).dispose() }
            if (child instanceof THREE.Sprite) (child.material as THREE.Material).dispose()
          })
          markerById.delete(id)
          const trail = trailById.get(id)
          if (trail) { satelliteGroup.remove(trail); trail.geometry.dispose(); (trail.material as THREE.Material).dispose(); trailById.delete(id) }
          positionHistory.delete(id)
        }
      }
      warningLines.children.forEach((line) => {
        if (line instanceof THREE.Line) { line.geometry.dispose(); (line.material as THREE.Material).dispose() }
      })
      warningLines.clear()
      warningMaterials.length = 0
      for (const pair of data.close_approaches) {
        const a = data.satellites.find((item) => item.name === pair.sat1_name)
        const b = data.satellites.find((item) => item.name === pair.sat2_name)
        if (!a || !b) continue
        const geometry = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(a.x, a.z, a.y).multiplyScalar(1 / EARTH_RADIUS_KM),
          new THREE.Vector3(b.x, b.z, b.y).multiplyScalar(1 / EARTH_RADIUS_KM),
        ])
        const warningMaterial = new THREE.LineBasicMaterial({ color: '#ef4444', transparent: true, opacity: 0.78 })
        warningMaterials.push(warningMaterial)
        const warningLine = new THREE.Line(geometry, warningMaterial)
        warningLine.userData.sat1Id = String(pair.sat1_norad_id ?? a.norad_id ?? a.name)
        warningLine.userData.sat2Id = String(pair.sat2_norad_id ?? b.norad_id ?? b.name)
        warningLines.add(warningLine)
      }
    }

    const fetchTelemetry = async (): Promise<boolean> => {
      if (requestInFlight) return false
      requestInFlight = true
      try {
        const query = kpRef.current == null ? '' : `?kp_index=${kpRef.current}&kp_storm_index=${kpRef.current}`
        const endpoint = tokenRef.current ? '/api/telemetry' : '/api/preview/telemetry'
        const response = await fetch(`${API_BASE}${endpoint}${tokenRef.current ? query : ''}`, {
          cache: 'no-store',
          headers: tokenRef.current ? { Authorization: `Bearer ${tokenRef.current}` } : {},
        })
        if (response.status === 401 && tokenRef.current) { authExpiredRef.current(); return false }
        if (!response.ok) throw new Error(`Telemetry request failed (${response.status})`)
        const data = await response.json() as Telemetry
        riskOverrideRef.current = kpRef.current == null ? null : data
        setTelemetry(data)
        return true
      } catch { return false /* Backend offline: retry with exponential backoff. */ }
      finally { requestInFlight = false }
    }
    const wakeBackend = () => {
      void fetch(`${API_BASE}/`, { cache: 'no-store' }).catch(() => undefined)
    }
    fetchTelemetryRef.current = fetchTelemetry
    const schedulePolling = (delay: number) => {
      window.clearTimeout(pollTimer)
      pollTimer = window.setTimeout(async () => {
        if (socket?.readyState === WebSocket.OPEN) return
        const success = await fetchTelemetry()
        if (!success) wakeBackend()
        const nextDelay = success ? 5000 : 1500
        if (!disposed) schedulePolling(nextDelay)
      }, delay)
    }
    const connect = () => {
      if (disposed || !tokenRef.current) return
      try {
        socket = new WebSocket(WS_URL)
        const currentSocket = socket
        socket.onopen = () => {
          reconnectDelay = 1500
          window.clearTimeout(pollTimer)
          socket?.send(JSON.stringify({ token: tokenRef.current }))
        }
        socket.onmessage = (event) => {
          try {
            const data = JSON.parse(String(event.data)) as Telemetry
            if (Array.isArray(data.satellites) && Array.isArray(data.close_approaches)) {
              // The WebSocket carries the default Kp model. Preserve the latest
              // HTTP prediction when the operator selects a different storm index.
              if (kpRef.current != null && riskOverrideRef.current?.kp_storm_index === kpRef.current) {
                data.close_approaches = riskOverrideRef.current.close_approaches
                data.kp_storm_index = kpRef.current
                data.kp_index = kpRef.current
              }
              setTelemetry(data)
            }
          } catch { /* Ignore malformed telemetry frames. */ }
        }
        socket.onerror = () => currentSocket.close()
        socket.onclose = (event) => {
          if (socket !== currentSocket || disposed) return
          if (event.code === 4401) { authExpiredRef.current(); return }
          schedulePolling(0)
          if (tokenRef.current) {
            reconnectTimer = window.setTimeout(connect, reconnectDelay)
            reconnectDelay = Math.min(reconnectDelay * 2, 30000)
          }
        }
      } catch {
        reconnectTimer = window.setTimeout(connect, reconnectDelay)
        reconnectDelay = Math.min(reconnectDelay * 2, 30000)
      }
    }
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        void fetchTelemetry()
        window.clearTimeout(reconnectTimer)
        schedulePolling(0)
        if (tokenRef.current) connect()
      }
    }
    wakeBackend()
    connect()
    schedulePolling(3000)
    document.addEventListener('visibilitychange', onVisibilityChange)

    const resize = () => {
      if (!host) return
      const width = host.clientWidth || 1
      const height = host.clientHeight || 1
      camera.aspect = width / height
      camera.updateProjectionMatrix()
      renderer.setSize(width, height)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    resize()
    let frame = 0
    let previousFrameTime = performance.now()
    const animate = (time: number) => {
      frame = requestAnimationFrame(animate)
      const deltaSeconds = Math.min((time - previousFrameTime) / 1000, 0.1)
      previousFrameTime = time
      earth.rotation.y += deltaSeconds * 7.2921159e-5
      clouds.rotation.y += deltaSeconds * 8.0e-5
      const pulse = 0.62 + (Math.sin(time * 0.006) + 1) * 0.19
      markerById.forEach((marker) => {
        if (marker.userData.targetPosition && marker.userData.fromPosition) {
          const t = Math.min((time - marker.userData.interpolationStartedAt) / 2000, 1)
          const eased = t * t * (3 - 2 * t)
          marker.position.lerpVectors(marker.userData.fromPosition as THREE.Vector3, marker.userData.targetPosition as THREE.Vector3, eased)
          if (t >= 1) { delete marker.userData.targetPosition; delete marker.userData.fromPosition }
        }
        if (marker.userData.threatened) {
          const glow = marker.userData.glow as THREE.Sprite
          ;(glow.material as THREE.SpriteMaterial).opacity = pulse
          glow.scale.setScalar(0.13 + pulse * 0.045)
        }
      })
      warningLines.children.forEach((line) => {
        if (!(line instanceof THREE.Line)) return
        const first = markerById.get(String(line.userData.sat1Id))
        const second = markerById.get(String(line.userData.sat2Id))
        const positions = line.geometry.getAttribute('position') as THREE.BufferAttribute
        if (first && second && positions) {
          positions.setXYZ(0, first.position.x, first.position.y, first.position.z)
          positions.setXYZ(1, second.position.x, second.position.y, second.position.z)
          positions.needsUpdate = true
          line.geometry.computeBoundingSphere()
        }
      })
      warningMaterials.forEach((material) => { material.opacity = 0.42 + (Math.sin(time * 0.006) + 1) * 0.24 })
      controls.update()
      renderer.render(scene, camera)
    }
    animate(performance.now())

    return () => {
      disposed = true
      cancelAnimationFrame(frame)
      observer.disconnect()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.clearTimeout(reconnectTimer)
      window.clearTimeout(pollTimer)
      socket?.close()
      controls.dispose()
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points) {
          object.geometry.dispose()
          const mats = Array.isArray(object.material) ? object.material : [object.material]
          mats.forEach((material) => material.dispose())
        }
      })
      earthTexture.dispose()
      cloudTexture.dispose()
      glowTexture.dispose()
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [])

  useEffect(() => {
    if (!hasMountedKpEffect.current) {
      hasMountedKpEffect.current = true
      return
    }
    void fetchTelemetryRef.current()
  }, [kpIndex])

  return <div className="earth-stage" ref={hostRef} aria-label="Interactive 3D Earth and live satellite constellation" />
}
