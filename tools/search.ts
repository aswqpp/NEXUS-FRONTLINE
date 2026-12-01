import { existsSync, readFileSync, writeFileSync } from 'node:fs'
// Search-based adversary (balance.md §12): the best build a player could find inside each build's
// rules, found by hill climbing over a genome (unit order, per-type upgrade paths, roles, how wide
// to build before deepening). The judgment then uses those best builds, not hand-written bots.
// npm run search -- [class ...]
import type { GameData, PathId } from '../src/sim/data.ts'
import { Sim } from '../src/sim/sim.ts'
import { play, rankedCells, rng, WIDEN, type RunResult, type UpgradePlan } from './depth.ts'
import { loadData } from './nodeData.ts'

export interface Genome {
  order: string[]
  /** per type: [role A order, how many units take role A, role B order] */
  plans: Record<string, { a: PathId[]; aUnits: number; b: PathId[] }>
  cap: number
  perWave: number
  upRatio: number
}

const PATHS: PathId[] = ['A', 'B', 'C']
const ALL = ['sentinel', 'railx', 'arc', 'cryo', 'overclock', 'reactor']
/** Every class may buy the command unit: one per battle, open to any build (08장). */
const CMD = 'kestrel'
export const CLASSES: Record<string, { units: string[]; maxShare: number }> = {
  balanced: { units: [...ALL, CMD], maxShare: 0.5 },
  monoSentinel: { units: ['sentinel', CMD], maxShare: 1 },
  monoRail: { units: ['railx', CMD], maxShare: 1 },
  monoArc: { units: ['arc', CMD], maxShare: 1 },
}

function pathOrder(R: () => number): PathId[] {
  const main = PATHS[Math.floor(R() * 3)]
  const side = PATHS.filter((p) => p !== main)[Math.floor(R() * 2)]
  const mainN = 3 + Math.floor(R() * 3)
  const sideN = Math.floor(R() * 3)
  // interleave a little: side steps can come early
  const out: PathId[] = []
  let m = mainN
  let s = sideN
  while (m || s) {
    if (s && (R() < 0.3 || !m)) {
      out.push(side)
      s--
    } else {
      out.push(main)
      m--
    }
  }
  return out
}

export function randomGenome(R: () => number, units: string[]): Genome {
  const plans: Genome['plans'] = {}
  for (const u of units) plans[u] = { a: pathOrder(R), aUnits: Math.floor(R() * 3), b: pathOrder(R) }
  return {
    order: Array.from({ length: 12 }, () => units[Math.floor(R() * units.length)]),
    plans,
    cap: 6 + Math.floor(R() * 12),
    perWave: 0.3 + R() * 1,
    upRatio: 0.8 + R() * 3,
  }
}

function mutate(g: Genome, R: () => number, units: string[]): Genome {
  const n: Genome = structuredClone(g)
  const k = Math.floor(R() * 5)
  if (k === 0) n.order[Math.floor(R() * n.order.length)] = units[Math.floor(R() * units.length)]
  else if (k === 1) {
    const u = units[Math.floor(R() * units.length)]
    if (R() < 0.5) n.plans[u].a = pathOrder(R)
    else n.plans[u].b = pathOrder(R)
  } else if (k === 2) {
    const u = units[Math.floor(R() * units.length)]
    n.plans[u].aUnits = Math.max(0, Math.min(4, n.plans[u].aUnits + (R() < 0.5 ? -1 : 1)))
  } else if (k === 3) {
    n.cap = Math.max(4, Math.min(20, n.cap + (R() < 0.5 ? -2 : 2)))
    n.perWave = Math.max(0.2, Math.min(1.5, n.perWave + (R() - 0.5) * 0.4))
  } else n.upRatio = Math.max(0.5, Math.min(5, n.upRatio + (R() - 0.5)))
  return n
}

export function runGenome(data: GameData, ranked: Map<string, [number, number][]>, g: Genome, seed: number): RunResult {
  const R = rng(seed)
  const picks = Array.from({ length: 24 }, () => Math.floor(R() * 1000))
  const plan: UpgradePlan = {}
  for (const [u, p] of Object.entries(g.plans)) plan[u] = [{ order: p.a, units: p.aUnits }, { order: p.b, units: 99 }]
  const saved = { ...WIDEN }
  WIDEN.cap = g.cap
  WIDEN.perWave = g.perWave
  const r = play(data, g.order, picks, 6, ranked, plan, g.upRatio)
  Object.assign(WIDEN, saved)
  return r
}

const score = (r: RunResult, maxShare: number) => (r.won ? 1000 + r.core - (r.top > maxShare ? 600 : 0) : r.wave * 10 + r.core / 10)

/** Hand-written starting points (the bots in depth.ts), so the search never does worse than them. */
export function seedGenomes(units: string[]): Genome[] {
  const P = (s2: string) => s2.split('') as PathId[]
  const base = (order: string[]): Genome => ({
    order: Array.from({ length: 12 }, (_, i) => order[i % order.length]).filter((u) => units.includes(u)),
    plans: Object.fromEntries(units.map((u) => [u, { a: P('AAAAACC'), aUnits: 0, b: P('AAAAACC') }])),
    cap: 12,
    perWave: 0.8,
    upRatio: 1.5,
  })
  const out: Genome[] = []
  const core = units.filter((u) => u !== CMD)
  if (core.length > 1) {
    const g = base(['sentinel', 'sentinel', 'cryo', 'arc', 'railx', 'sentinel', 'arc', 'railx'])
    g.plans.sentinel = { a: P('CCCAA'), aUnits: 1, b: P('AAAAACC') }
    g.plans.arc = { a: P('AAAAABB'), aUnits: 0, b: P('AAAAABB') }
    g.plans.cryo = { a: P('BBBBBAA'), aUnits: 0, b: P('BBBBBAA') }
    out.push(g)
    const h = base(['cryo', 'arc', 'arc', 'railx', 'cryo', 'arc', 'railx', 'overclock', 'cryo', 'arc', 'railx', 'cryo'])
    h.plans.cryo = { a: P('CAAAAAC'), aUnits: 4, b: P('AAAAA') }
    h.plans.arc = { a: P('AAAAA'), aUnits: 2, b: P('CCCBCC') }
    h.plans.railx = { a: P('BAAAA'), aUnits: 3, b: P('BABBBB') }
    h.plans.overclock = { a: P('AAA'), aUnits: 3, b: P('BBBBB') }
    out.push(h)
  } else {
    const u = core[0]
    const g = base([u])
    if (u === 'sentinel') g.plans.sentinel = { a: P('CCCAA'), aUnits: 1, b: P('AAAAACC') }
    if (u === 'arc') g.plans.arc = { a: P('BBBAA'), aUnits: 1, b: P('AAAAABB') }
    out.push(g)
    const w = base([u])
    w.cap = 20
    w.perWave = 1.4
    w.upRatio = 0.9
    out.push(w)
  }
  // the same openings with the command unit bought first
  if (units.includes(CMD)) for (const g of [...out]) out.push({ ...structuredClone(g), order: [CMD, ...g.order.slice(0, 11)] })
  return out
}

export function search(data: GameData, cls: string, iters = 160, seeds = [11, 12, 13, 14], start = 1, restarts = 3) {
  const { units, maxShare } = CLASSES[cls]
  const ranked = rankedCells(data, new Sim(data, 'neon_district', 'normal'))
  const fit = (g: Genome) => seeds.reduce((a, s) => a + score(runGenome(data, ranked, g, s), maxShare), 0) / seeds.length
  let best: Genome | null = null
  let bestF = -Infinity
  // independent climbs: from each hand-written seed, then from the best of a few random genomes
  const starts: Genome[] = [...seedGenomes(units)]
  const R0 = rng(start * 7919)
  for (let r = starts.length; r < restarts; r++) {
    let g = randomGenome(R0, units)
    let f = fit(g)
    for (let i = 0; i < 8; i++) {
      const c = randomGenome(R0, units)
      const cf = fit(c)
      if (cf > f) {
        g = c
        f = cf
      }
    }
    starts.push(g)
  }
  starts.forEach((g0, k) => {
    const R = rng(start * 7919 + k * 104729)
    let cur = g0
    let curF = fit(cur)
    for (let i = 0; i < Math.round(iters / starts.length); i++) {
      const g = mutate(cur, R, units)
      const f = fit(g)
      if (f >= curF) {
        cur = g
        curF = f
      }
    }
    if (curF > bestF) {
      best = cur
      bestF = curF
    }
  })
  return { best: best!, bestF, ranked }
}

/** Win rate of a genome on fresh placement seeds it was not tuned on. */
export function validate(data: GameData, ranked: Map<string, [number, number][]>, g: Genome, cls: string, n = 16) {
  const runs = Array.from({ length: n }, (_, i) => runGenome(data, ranked, g, 1000 + i))
  const wins = runs.filter((r) => r.won)
  return {
    wins: wins.length,
    n,
    coreMin: wins.length ? Math.min(...wins.map((r) => r.core)) : -1,
    coreMed: wins.length ? wins.map((r) => r.core).sort((a, b) => a - b)[wins.length >> 1] : -1,
    topHeavy: wins.filter((r) => r.top >= 0.5).length,
    waveMed: runs.map((r) => r.wave).sort((a, b) => a - b)[n >> 1],
    cls,
  }
}

const isMain = import.meta.url === `file://${process.argv[1]}`
if (isMain) {
  const data = loadData()
  const iters = Number(process.env.ITERS ?? 240)
  const file = new URL('./genomes.json', import.meta.url)
  const saved: Record<string, Genome> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  for (const cls of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(CLASSES)) {
    const t0 = performance.now()
    const { best, bestF, ranked } = search(data, cls, iters)
    const v = validate(data, ranked, best, cls)
    console.log(`\n## ${cls} (탐색 ${iters}회, ${((performance.now() - t0) / 1000).toFixed(0)}s) — 탐색 점수 ${bestF.toFixed(0)}`)
    console.log(`새 시드 ${v.n}판: 클리어 ${v.wins}, 코어 최소 ${v.coreMin} 중앙 ${v.coreMed}, 도달 웨이브 중앙 ${v.waveMed}, 쏠림 승리 ${v.topHeavy}`)
    const counts = best.order.reduce<Record<string, number>>((a, u) => ((a[u] = (a[u] ?? 0) + 1), a), {})
    console.log(`순서 비율 ${JSON.stringify(counts)} · 폭 ${best.cap}/${best.perWave.toFixed(2)} · 업그레이드 비율 ${best.upRatio.toFixed(2)}`)
    for (const [u, p] of Object.entries(best.plans)) if (counts[u]) console.log(`  ${u}: ${p.aUnits}기 ${p.a.join('')} / 나머지 ${p.b.join('')}`)
    saved[cls] = best
    writeFileSync(file, JSON.stringify(saved, null, 1) + '\n')
  }
}
