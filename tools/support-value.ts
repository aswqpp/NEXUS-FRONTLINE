// Control and support value in real waves (balance.md §11).
// A fixed reference team plays waves 1-10 (boss removed so a leak does not end the run) under
// extra HP pressure. The subject is added at its best spot. Value = credit-equivalent: how many
// credits of extra SENTINELs reduce the leaked HP by the same amount, divided by what the
// subject cost. 1.00 = worth exactly its price. Economy steps report credits earned instead.
// npm run support-value -- [unit ...]   (HP=2.0 pressure by default)
import type { GameData, PathId } from '../src/sim/data.ts'
import { CELL_GROUND } from '../src/sim/map.ts'
import { Sim } from '../src/sim/sim.ts'
import { rankedCells } from './depth.ts'
import { loadData } from './nodeData.ts'

const TEAM: string[] = ['sentinel', 'sentinel', 'sentinel', 'sentinel', 'arc', 'arc', 'railx']

function probeData(base: GameData, hp: number): GameData {
  const d = structuredClone(base)
  d.difficulty.get('normal')!.hp = hp
  const ws = d.waves.get('neon_district_normal')!
  // the instrument is fixed (§11, §12): waves 1-10 on the HP curve it was calibrated on, so
  // retuning later waves does not move the yardstick. Later waves would compound economy.
  ws.waves = ws.waves.slice(0, 10)
  ws.hpLinear = 0.09
  ws.hpQuad = 0.004
  for (const w of ws.waves) w.groups = w.groups.filter((g) => !d.enemies.get(g.enemy)!.boss)
  return d
}

interface Run {
  leaked: number
  total: number
  credits: number
  /** credits from kill rewards (kept apart so combat is not counted twice) */
  kills: number
  energyUsed: number
}

/** Plays the probe. extra = SENTINELs added after the team; subject = unit + levels placed at `at`. */
function run(d: GameData, ranked: Map<string, [number, number][]>, extra: number, subject?: { unit: string; levels: [number, number, number]; at: [number, number] }): Run {
  const sim = new Sim(d, 'neon_district', 'normal', { unlockT6: true })
  sim.credits = 1e9
  sim.core = 1e9
  const startCr = sim.credits
  const used = new Set<string>()
  const placeBest = (id: string) => {
    for (const [x, y] of ranked.get(id)!)
      if (!used.has(`${x},${y}`) && sim.canPlace(id, x, y).ok) {
        sim.command({ t: 'place', unit: id, cx: x, cy: y })
        used.add(`${x},${y}`)
        return
      }
  }
  if (subject) {
    sim.command({ t: 'place', unit: subject.unit, cx: subject.at[0], cy: subject.at[1] })
    const u = sim.units[0]
    for (const c of sim.footprintCells(u.def.footprint, u.cx, u.cy)) used.add(`${c[0]},${c[1]}`)
    const main = 'ABC'[subject.levels.indexOf(Math.max(...subject.levels))] as PathId
    const order: PathId[] = []
    ;(['A', 'B', 'C'] as PathId[]).forEach((p, i) => {
      for (let k = 0; k < subject.levels[i]; k++) order.push(p)
    })
    order.sort((a, b) => (a === main ? 0 : 1) - (b === main ? 0 : 1))
    for (const p of order) if (!sim.command({ t: 'upgrade', id: u.id, path: p })) throw new Error(`${subject.unit} ${p} rejected`)
  }
  for (const id of TEAM) placeBest(id)
  for (let k = 0; k < extra; k++) placeBest('sentinel')
  const invested = sim.units.reduce((a, u) => a + u.invested, 0)
  let leaked = 0
  let total = 0
  let energyUsed = 0
  let killCr = 0
  const seen = new Set<number>()
  while (sim.state !== 'won' && sim.state !== 'lost' && sim.tick < 60 * 60 * 30) {
    if (sim.canStartWave && !sim.busy) sim.command({ t: 'wave' })
    // a player using a REACTOR keeps its best attackers overdriven, and sells energy when it can
    for (const u of sim.units) {
      if (u.def.role === 'attack') {
        const o = sim.overdriveStatus(u)
        if (o.ok) {
          energyUsed += o.cost
          sim.command({ t: 'overdrive', id: u.id })
        }
      }
      for (const a of sim.abilitiesOf(u)) if (sim.abilityStatus(u, a.id).ok) sim.command({ t: 'ability', id: u.id, ability: a.id })
    }
    for (const e of sim.enemies)
      if (!seen.has(e.id)) {
        seen.add(e.id)
        total += e.maxHp + e.maxShield
      }
    const before = new Map(sim.enemies.map((e) => [e.id, e.hp + e.shield]))
    sim.step()
    for (const ev of sim.events) if (ev.e === 'death') killCr += ev.reward
    for (const [id, hp] of before) if (sim.leakedIds.has(id) && hp > 0) leaked += hp
    sim.leakedIds.clear()
    sim.events.length = 0
  }
  return { leaked, total, credits: sim.credits - startCr + invested, kills: killCr, energyUsed }
}

/** Best spot for a subject: CRYO by path coverage; OVERCLOCK by team units in its radius;
 *  REACTOR by team units inside its supply radius. */
function spotsFor(d: GameData, ranked: Map<string, [number, number][]>, unit: string): [number, number][] {
  const def = d.units.get(unit)!
  const out: [number, number][] = def.base.kind === 'pulse' ? ranked.get(unit)!.slice(0, 3) : []
  // where the team would stand
  const team = new Sim(d, 'neon_district', 'normal')
  team.credits = 1e9
  const used = new Set<string>()
  for (const id of TEAM)
    for (const [x, y] of ranked.get(id)!)
      if (!used.has(`${x},${y}`) && team.canPlace(id, x, y).ok) {
        team.command({ t: 'place', unit: id, cx: x, cy: y })
        used.add(`${x},${y}`)
        break
      }
  const r = def.base.kind === 'reactor' ? def.base.supplyRadius : def.base.kind === 'pulse' ? 2 : def.base.auraRadius
  const scored: { c: [number, number]; n: number }[] = []
  for (let y = 0; y < team.map.rows; y++)
    for (let x = 0; x < team.map.cols; x++) {
      if (!team.canPlace(unit, x, y).ok || used.has(`${x},${y}`)) continue
      if (def.footprint === 2 && [[x + 1, y], [x, y + 1], [x + 1, y + 1]].some(([a, b]) => used.has(`${a},${b}`) || team.map.cell(a, b) !== CELL_GROUND)) continue
      const cx = x + def.footprint / 2
      const cy = y + def.footprint / 2
      const n = team.units.filter((u) => Math.hypot(u.x - cx, u.y - cy) <= r).length
      scored.push({ c: [x, y], n })
    }
  scored.sort((a, b) => b.n - a.n || a.c[1] - b.c[1] || a.c[0] - b.c[0])
  for (const sc of scored.slice(0, 3)) if (!out.some((o) => o[0] === sc.c[0] && o[1] === sc.c[1])) out.push(sc.c)
  return out
}

export function supportTable(base: GameData, unit: string, hp = Number(process.env.HP ?? 2)) {
  const d = probeData(base, hp)
  const ranked = rankedCells(d, new Sim(d, 'neon_district', 'normal'))
  const curve = Array.from({ length: 31 }, (_, k) => run(d, ranked, k).leaked)
  const sentinelCost = d.units.get('sentinel')!.cost
  // credits of extra SENTINELs that would give the same leaked HP (piecewise linear, monotone fix)
  for (let k = 1; k < curve.length; k++) curve[k] = Math.min(curve[k], curve[k - 1])
  const equiv = (leak: number) => {
    if (leak >= curve[0]) return 0
    for (let k = 1; k < curve.length; k++)
      if (leak >= curve[k]) return sentinelCost * (k - 1 + (curve[k - 1] - leak) / Math.max(1e-9, curve[k - 1] - curve[k]))
    return sentinelCost * (curve.length - 1)
  }
  const spots = spotsFor(d, ranked, unit)
  const at = spots[0]
  const def = d.units.get(unit)!
  const rows: { step: string; kind: string; invested: number; value: number; marginal: number; credits: number; leakPct: number }[] = []
  const r0 = run(d, ranked, 0)
  let prevEq = 0
  let prevInv = 0
  let prevCr = 0
  const push = (step: string, kind: string, levels: [number, number, number]) => {
    // best of the candidate spots: a player puts each build where it works
    let r = run(d, ranked, 0, { unit, levels, at: spots[0] })
    for (const sp of spots.slice(1)) {
      const r2 = run(d, ranked, 0, { unit, levels, at: sp })
      if (r2.leaked < r.leaked) r = r2
    }
    const inv = def.cost + levels.reduce((a, n, i) => a + def.paths[(['A', 'B', 'C'] as PathId[])[i]].slice(0, n).reduce((s2, x) => s2 + x.cost, 0), 0)
    const eq = equiv(r.leaked)
    // income that is not kill rewards: economy steps (REACTOR C, CRYO C2, abilities)
    const credits = r.credits - r0.credits - (r.kills - r0.kills)
    rows.push({ step, kind, invested: inv, value: (eq + credits) / inv, marginal: inv === prevInv ? 0 : (eq - prevEq + credits - prevCr) / (inv - prevInv), credits, leakPct: (100 * r.leaked) / r.total })
    return { eq, inv, credits }
  }
  const t0 = push('T0', '', [0, 0, 0])
  ;(['A', 'B', 'C'] as PathId[]).forEach((p, pi) => {
    prevEq = t0.eq
    prevInv = t0.inv
    prevCr = t0.credits
    for (let n = 1; n <= Math.min(5, def.paths[p].length); n++) {
      const lv: [number, number, number] = [0, 0, 0]
      lv[pi] = n
      const r = push(`${p}${n} ${def.paths[p][n - 1].name}`, def.paths[p][n - 1].kind, lv)
      prevEq = r.eq
      prevInv = r.inv
      prevCr = r.credits
    }
  })
  return { rows, refLeakPct: (100 * r0.leaked) / r0.total, curve, at }
}

/** OVERCLOCK's share when it stands next to a CRYO (the pair the brief intends: CRYO stops overheat).
 *  Returns OVERCLOCK alone, CRYO alone, and OVERCLOCK's share of the pair, each per credit. */
export function pairValue(base: GameData, hp = 2) {
  const d = probeData(base, hp)
  const ranked = rankedCells(d, new Sim(d, 'neon_district', 'normal'))
  const curve = Array.from({ length: 16 }, (_, k) => run(d, ranked, k).leaked)
  for (let k = 1; k < curve.length; k++) curve[k] = Math.min(curve[k], curve[k - 1])
  const eq = (l: number) => {
    for (let k = 1; k < curve.length; k++) if (l >= curve[k]) return 200 * (k - 1 + (curve[k - 1] - l) / Math.max(1e-9, curve[k - 1] - curve[k]))
    return 200 * (curve.length - 1)
  }
  const at = spotsFor(d, ranked, 'overclock').find((c) => c) as [number, number]
  const probe = new Sim(d, 'neon_district', 'normal')
  let cryoAt: [number, number] = at
  for (const [dx, dy] of [[-1, 0], [1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]])
    if (probe.canPlace('cryo', at[0] + dx, at[1] + dy).ok) {
      cryoAt = [at[0] + dx, at[1] + dy]
      break
    }
  const with2 = (a: { unit: string; levels: [number, number, number]; at: [number, number] }, b?: [number, number]) => {
    // second subject is placed as part of the team by temporarily extending TEAM
    if (!b) return run(d, ranked, 0, a).leaked
    TEAM.unshift('cryo')
    const saved = ranked.get('cryo')!
    ranked.set('cryo', [b, ...saved])
    const r = run(d, ranked, 0, a).leaked
    ranked.set('cryo', saved)
    TEAM.shift()
    return r
  }
  const ovc = eq(with2({ unit: 'overclock', levels: [0, 0, 0], at })) / 300
  const cryo = eq(run(d, ranked, 0, { unit: 'cryo', levels: [0, 0, 0], at: cryoAt }).leaked) / 250
  const pair = eq(with2({ unit: 'overclock', levels: [0, 0, 0], at }, cryoAt))
  return { ovc, cryo, ovcShare: (pair - cryo * 250) / 300 }
}

const isMain = import.meta.url === `file://${process.argv[1]}`
if (isMain) {
  const data = loadData()
  for (const unit of process.argv.slice(2).length ? process.argv.slice(2) : ['cryo', 'overclock', 'reactor']) {
    const t = supportTable(data, unit)
    console.log(`\n## ${unit} — 실제 웨이브 가치 (기준 팀 누출 ${t.refLeakPct.toFixed(1)}%. 가치 1.00 = 같은 크레딧의 SENTINEL 추가만큼 누출을 줄이거나 그만큼 벌어 옴)`)
    console.log('| 단계 | 종류 | 누적 투자 | 누출 | 누적 가치 | 단계 한계 가치 | 경제 수입 |\n| --- | --- | --- | --- | --- | --- | --- |')
    for (const r of t.rows)
      console.log(`| ${r.step} | ${r.kind} | ${r.invested} | ${r.leakPct.toFixed(1)}% | ${r.value.toFixed(2)} | ${r.step === 'T0' ? '—' : r.marginal.toFixed(2)} | ${r.credits} |`)
  }
}
