'use client'
 
/**
 * HeroFlow — inbound channels on the right converging into a single gate on the left.
 *
 * Install:  npm i three @react-three/fiber @react-three/drei
 * next.config.js:  transpilePackages: ['three']
 *
 * Usage (keeps three off the server render and out of your LCP path):
 *
 *   import dynamic from 'next/dynamic'
 *   const HeroFlow = dynamic(() => import('@/components/HeroFlow'), {
 *     ssr: false,
 *     loading: () => <div className="h-[520px] bg-[#0A0C14]" />,
 *   })
 */
 
import * as THREE from 'three'
import { useMemo, useRef, useState, useEffect, type RefObject } from 'react'
import { Canvas, useFrame } from '@react-three/fiber'
import { Line } from '@react-three/drei'
 
/* ------------------------------------------------------------------ *
 * Palette — everything is cool except the gate. The one warm thing on
 * screen is the point where the work actually happens.
 * ------------------------------------------------------------------ */
const COLORS = {
  ground: '#0A0C14',
  rail: '#242C47',
  packet: '#7C9CFF',
  core: '#EAF0FF',
  gate: '#FFB86B',
}
 
const CHANNELS: number = 10
const PER_CHANNEL = 3
const START_X = 7
const GATE = new THREE.Vector3(-4.2, 0, 0)
 
/* Seeded RNG so the layout is identical on every mount — random jitter
 * that reshuffles on re-render reads as a glitch, not as life. */
function mulberry32(a: number) {
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
 
/* ------------------------------------------------------------------ *
 * Channels
 * Each is a quadratic bezier from a spread-out point on the right to a
 * single shared point on the left. The control point sits near the gate
 * so the lines run wide and parallel for most of their length, then bend
 * hard at the last moment — that late bend is what reads as "converging"
 * rather than "a triangle".
 * ------------------------------------------------------------------ */
type Channel = {
  curve: THREE.QuadraticBezierCurve3
  points: THREE.Vector3[]
  dim: number
}

function useChannels(): Channel[] {
  return useMemo(() => {
    const rand = mulberry32(7)
    return Array.from({ length: CHANNELS }, (_, i) => {
      const spread = CHANNELS === 1 ? 0 : (i / (CHANNELS - 1)) * 2 - 1
      const y = spread * 3.4 + (rand() - 0.5) * 0.4
      const z = (rand() - 0.5) * 4.5
      const start = new THREE.Vector3(START_X + rand() * 1.6, y, z)
      const ctrl = new THREE.Vector3(0.6, y * 0.55, z * 0.35)
      const curve = new THREE.QuadraticBezierCurve3(start, ctrl, GATE.clone())
      return { curve, points: curve.getPoints(48), dim: 0.28 + rand() * 0.3 }
    })
  }, [])
}
 
/* ------------------------------------------------------------------ *
 * Packets — two instanced meshes sharing one update loop: a hot white
 * core and an oversized additive halo. Cheap fake bloom, no
 * postprocessing dependency.
 * ------------------------------------------------------------------ */
function Packets({ channels, onArrive }: { channels: Channel[]; onArrive: () => void }) {
  const core = useRef<THREE.InstancedMesh>(null)
  const halo = useRef<THREE.InstancedMesh>(null)
  const dummy = useMemo(() => new THREE.Object3D(), [])
 
  const packets = useMemo(() => {
    const rand = mulberry32(21)
    const arr = []
    for (let ci = 0; ci < channels.length; ci++) {
      for (let k = 0; k < PER_CHANNEL; k++) {
        arr.push({
          ci,
          t: rand(),                     // start scattered, not in a wall
          speed: 0.15 + rand() * 0.24,   // per-packet, not per-channel
          size: 0.7 + rand() * 0.8,
        })
      }
    }
    return arr
  }, [channels])
 
  useFrame((_, delta) => {
    if (!core.current || !halo.current) return
    const d = Math.min(delta, 0.05) // clamp after tab-switch
 
    for (let i = 0; i < packets.length; i++) {
      const p = packets[i]
      p.t += p.speed * d
      if (p.t >= 1) {
        p.t -= 1
        onArrive()
      }
 
      // getPointAt is arc-length parameterized, so speed stays constant
      // through the bend. getPoint would visibly slow down there.
      const pos = channels[p.ci].curve.getPointAt(p.t)
 
      const fadeIn = Math.min(p.t / 0.08, 1)
      const swallow = 1 - THREE.MathUtils.smoothstep(p.t, 0.88, 1)
      const s = p.size * fadeIn * swallow
 
      dummy.position.copy(pos)
      dummy.scale.setScalar(s)
      dummy.updateMatrix()
      core.current.setMatrixAt(i, dummy.matrix)
 
      dummy.scale.setScalar(s * 3.4)
      dummy.updateMatrix()
      halo.current.setMatrixAt(i, dummy.matrix)
    }
 
    core.current.instanceMatrix.needsUpdate = true
    halo.current.instanceMatrix.needsUpdate = true
  })
 
  const count = packets.length
 
  return (
    <>
      <instancedMesh ref={halo} args={[undefined, undefined, count]} frustumCulled={false}>
        <sphereGeometry args={[0.07, 8, 8]} />
        <meshBasicMaterial
          color={COLORS.packet}
          transparent
          opacity={0.12}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </instancedMesh>
 
      <instancedMesh ref={core} args={[undefined, undefined, count]} frustumCulled={false}>
        <sphereGeometry args={[0.07, 10, 10]} />
        <meshBasicMaterial
          color={COLORS.core}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </instancedMesh>
    </>
  )
}
 
/* ------------------------------------------------------------------ *
 * Gate — reacts to arrivals. This is the whole point of doing it in JS
 * instead of CSS: the flash is caused by a packet landing, not timed to
 * roughly coincide with one.
 * ------------------------------------------------------------------ */
function Gate({ pulse }: { pulse: RefObject<number> }) {
  const bar = useRef<THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>>(null)
  const ring = useRef<THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>>(null)
 
  useFrame((_, delta) => {
    pulse.current = Math.max(0, pulse.current - delta * 2.4)
    const p = pulse.current
    if (bar.current) bar.current.material.opacity = 0.5 + p * 0.5
    if (ring.current) {
      ring.current.scale.setScalar(1 + p * 0.85)
      ring.current.material.opacity = 0.08 + p * 0.45
    }
  })
 
  return (
    <group position={GATE.toArray()}>
      <mesh ref={bar}>
        <cylinderGeometry args={[0.055, 0.055, 1.75, 20]} />
        <meshBasicMaterial color={COLORS.gate} transparent opacity={0.5} toneMapped={false} />
      </mesh>
 
      <mesh ref={ring} rotation={[0, Math.PI / 2, 0]}>
        <torusGeometry args={[0.5, 0.012, 12, 64]} />
        <meshBasicMaterial
          color={COLORS.gate}
          transparent
          opacity={0.1}
          blending={THREE.AdditiveBlending}
          depthWrite={false}
          toneMapped={false}
        />
      </mesh>
    </group>
  )
}
 
function Scene({ animate }: { animate: boolean }) {
  const channels = useChannels()
  const pulse = useRef(0)
  const onArrive = () => {
    pulse.current = Math.min(1, pulse.current + 0.22)
  }
 
  return (
    <>
      <color attach="background" args={[COLORS.ground]} />
      <fog attach="fog" args={[COLORS.ground, 12, 26]} />
 
      {channels.map((c, i) => (
        <Line
          key={i}
          points={c.points}
          color={COLORS.rail}
          lineWidth={20}
          transparent
          opacity={c.dim}
        />
      ))}
 
      {animate && <Packets channels={channels} onArrive={onArrive} />}
      <Gate pulse={pulse} />
    </>
  )
}

const Hero = ({ className = '' }: { className?: string }) => {
  const host = useRef<HTMLDivElement>(null)
  const [onScreen, setOnScreen] = useState(false)
  const [reduced, setReduced] = useState(false)
 
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = () => setReduced(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
 
  useEffect(() => {
    const el = host.current
    if (!el) return
    const io = new IntersectionObserver(([e]) => setOnScreen(e.isIntersecting), {
      threshold: 0.05,
    })
    io.observe(el)
    return () => io.disconnect()
  }, [])
 
  // 'never' parks the GPU entirely while the hero is scrolled away.
  const frameloop = reduced ? 'demand' : onScreen ? 'always' : 'never'
 
  return (
    <div
      ref={host}
      className={`h-screen w-full ${className}`}
      style={{ background: COLORS.ground }}
    >
      <Canvas
        frameloop={frameloop}
        dpr={[1, 2]}
        gl={{ antialias: true, powerPreference: 'high-performance' }}
        camera={{ position: [0, 0, 12], fov: 42 }}
      >
        <Scene animate={!reduced} />
      </Canvas>
    </div>
  )
}

export default Hero
