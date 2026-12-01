// Deterministic battle simulation (지시서 16장). Fixed 60 ticks per second, no DOM,
// no Math.random, no wall clock. Same data + same commands at the same ticks =
// same result, so it can run headless for balance checks and be replayed to
// resume a saved battle.

import { PATHS, type BuffType, type DamageType, type Difficulty, type EnemyDef, type GameData, type PathId, type UnitBase, type UnitDef, type Upgrade, type WaveSet } from './data.ts'
import { CELL_GROUND, MapGeom } from './map.ts'

export const TICK_RATE = 60
export const DT = 1 / TICK_RATE

export type Priority = 'first' | 'last' | 'strong' | 'close'
export const PRIORITIES: Priority[] = ['first', 'last', 'strong', 'close']

export type Command =
  | { t: 'place'; unit: string; cx: number; cy: number }
  | { t: 'sell'; id: number }
  | { t: 'wave' }
  | { t: 'priority'; id: number; p: Priority }
  | { t: 'upgrade'; id: number; path: PathId }
  | { t: 'overdrive'; id: number }
  | { t: 'ability'; id: number; ability: string; at?: [number, number] }
  | { t: 'move'; id: number; cx: number; cy: number }

export interface LoggedCommand {
  tick: number
  cmd: Command
}

export interface Unit {
  id: number
  def: UnitDef
  cx: number
  cy: number
  x: number
  y: number
  cooldown: number
  angle: number
  priority: Priority
  invested: number
  placedWave: number
  damage: number
  kills: number
  /** ticks since last shot, for recoil animation */
  fired: number
  /** upgrade levels for paths A, B, C */
  levels: [number, number, number]
  /** base stats with this unit's own upgrades applied */
  stats: UnitBase
  /** stacked buffs received from nearby units (06장 rules) */
  buffs: Buffs
  targetId: number
  /** command-node bonus that applies to the current target */
  cmdBonus: number
  focusId: number
  focusStacks: number
  /** overheat (OVERCLOCK) */
  heat: number
  heatSources: number[]
  stallUntil: number
  /** overdrive (REACTOR) */
  odUntil: number
  odReady: number
  odSpeed: number
  odDamage: number
  odEnergy: boolean
  odSupplier: number
  frenzyUntil: number
  dischargeT: number
  abilityUses: Record<string, number>
  abilityReady: Record<string, number>
  /** disrupted by the boss pulse: every received buff and overdrive is off until then */
  blockedUntil: number
  /** command unit (08장): level 1..max (0 for other units), XP toward the next level */
  level: number
  xp: number
  movedWave: number
  /** patrol: phase (cells travelled) and the axis it flies along */
  patrolT: number
  axis: [number, number]
}

export interface AbilityDef {
  id: string
  cooldown: number
  energy: number
  params: Record<string, number>
}

export interface BuffEntry {
  type: BuffType
  value: number
  /** share actually applied: 1, 0.6, 0.3 or 0 */
  weight: number
  src: number
}

export interface Buffs {
  range: number
  attackSpeed: number
  damage: number
  cooldown: number
  bonusElectric: number
  chill: number
  detect: boolean
  elevated: boolean
  list: BuffEntry[]
}

const NO_BUFFS: Buffs = { range: 0, attackSpeed: 0, damage: 0, cooldown: 0, bonusElectric: 0, chill: 0, detect: false, elevated: false, list: [] }
const STACK_WEIGHTS = [1, 0.6, 0.3]
export const ATTACK_SPEED_CAP = 0.8

export interface UpgradeStatus {
  path: PathId
  level: number
  step?: Upgrade
  /** 'buy' | 'poor' | 'locked' | 'nodata' | 'max' */
  state: 'buy' | 'poor' | 'locked' | 'nodata' | 'max'
  reason?: string
}

export interface Enemy {
  id: number
  def: EnemyDef
  wave: number
  dist: number
  x: number
  y: number
  angle: number
  hp: number
  maxHp: number
  shield: number
  maxShield: number
  lastHit: number
  slow: number
  slowUntil: number
  markUntil: number
  markBonus: number
  markSpread: number
  rootUntil: number
  rootReadyAt: number
  shredUntil: number
  shred: number
  dotUntil: number
  dotDps: number
  dotSrc: number
  dotBurst: number
  dotBurstRadius: number
  revealUntil: number
  vulnUntil: number
  vuln: number
  brittleUntil: number
  brittle: number
  chillCount: number
  freezeReadyAt: number
  accum: number
  inField: number
  speedMul: number
  phase: number
  plate: number
  plateT: number
  plateWarned: number
  droneT: number
  droneWarned: number
  pulseT: number
  pulseWarned: number
  parentId: number
  portId: number
  alive: boolean
}

export interface Projectile {
  x: number
  y: number
  tx: number
  ty: number
  target: number
  owner: number
  speed: number
  damage: number
  dtype: DamageType
  armorPen: number
  alive: boolean
}

export type SimEvent =
  | { e: 'shot'; unit: number; x: number; y: number; angle: number }
  | { e: 'rail'; x1: number; y1: number; x2: number; y2: number }
  | { e: 'chain'; pts: number[] }
  | { e: 'burst'; x: number; y: number; r: number }
  | { e: 'pulse'; x: number; y: number; r: number }
  | { e: 'hit'; x: number; y: number; dtype: DamageType; shield: boolean }
  | { e: 'death'; x: number; y: number; enemy: string; reward: number }
  | { e: 'leak'; enemy: string; damage: number }
  | { e: 'waveStart'; wave: number }
  | { e: 'waveClear'; wave: number; bonus: number }
  | { e: 'placed'; unit: number }
  | { e: 'sold'; unit: number; refund: number }
  | { e: 'upgraded'; unit: number; path: PathId; level: number; tier: number }
  | { e: 'overheat'; unit: number }
  | { e: 'overdrive'; unit: number }
  | { e: 'discharge'; x: number; y: number; r: number }
  | { e: 'economy'; credits: number; source: number }
  | { e: 'bossWarn'; kind: 'plate' | 'drones' | 'pulse'; secs: number; x: number; y: number; r: number; boss: number }
  | { e: 'bossPhase'; phase: number; boss: number }
  | { e: 'bossPlate'; plate: 'kinetic' | 'energy'; boss: number }
  | { e: 'disrupt'; x: number; y: number; r: number; blocked: number; absorbed: number }
  | { e: 'levelUp'; unit: number; level: number; milestone?: string }
  | { e: 'strike'; from: number; to: number; hits: number }
  | { e: 'beacon'; until: number }
  | { e: 'moved'; unit: number }
  | { e: 'end'; won: boolean }

interface ActiveWave {
  index: number
  spawns: { time: number; enemy: string }[]
  next: number
  t: number
  alive: number
  done: boolean
}

export type SimState = 'build' | 'running' | 'won' | 'lost'

export interface WaveStat {
  wave: number
  coreDamage: number
  income: number
  kills: number
}

/** Per-enemy status fields, all starting at zero. One place, so tests and spawns cannot drift. */
export function enemyStatus() {
  return {
    lastHit: -99, slow: 0, slowUntil: 0, markUntil: 0, markBonus: 0, markSpread: 0, rootUntil: 0, rootReadyAt: 0,
    shredUntil: 0, shred: 0, dotUntil: 0, dotDps: 0, dotSrc: 0, dotBurst: 0, dotBurstRadius: 0, revealUntil: 0,
    vulnUntil: 0, vuln: 0, brittleUntil: 0, brittle: 0, chillCount: 0, freezeReadyAt: 0, accum: 0, inField: 0,
    // boss pattern state (FORGE WARDEN): plate 1 = kinetic armour, 2 = energy armour
    speedMul: 1, phase: 1, plate: 0, plateT: 0, plateWarned: 0, droneT: 0, droneWarned: 0, pulseT: 0, pulseWarned: 0,
    parentId: 0, portId: 0,
  }
}

const SHIELD_COEF: Record<DamageType, number> = { kinetic: 1, energy: 0.25, electric: 2, explosive: 1 }

export class Sim {
  readonly data: GameData
  readonly map: MapGeom
  readonly waveSet: WaveSet
  readonly diff: Difficulty
  readonly totalWaves: number

  tick = 0
  state: SimState = 'build'
  credits: number
  core: number
  readonly coreMax: number
  /** number of waves started */
  wave = 0
  /** energy (07장): nodes and REACTOR produce, overdrive and abilities spend */
  energy = 20
  energyMax = 50
  private creditFrac = 0
  units: Unit[] = []
  enemies: Enemy[] = []
  projectiles: Projectile[] = []
  events: SimEvent[] = []
  readonly log: LoggedCommand[] = []
  readonly stats: WaveStat[] = []
  /** ids of enemies that reached the core (cleared only by tools that read it) */
  readonly leakedIds = new Set<number>()
  /** damage taken by the core, per enemy id */
  readonly coreHitsBy = new Map<string, number>()

  /** KESTREL 구조 신호: core damage reduction until then; fractional saving carried over */
  beaconUntil = 0
  private beaconCut = 0
  private beaconFrac = 0

  private active: ActiveWave[] = []
  private nextId = 1
  private occupied: Int32Array

  /** Tier 6 needs chapter 3 (05장); the slice keeps it locked unless a test or ?unlock=t6 says otherwise */
  readonly unlockT6: boolean
  private buffsDirty = true

  constructor(data: GameData, mapId: string, difficulty: string, opts: { unlockT6?: boolean } = {}) {
    this.unlockT6 = !!opts.unlockT6
    this.data = data
    const md = data.maps.get(mapId)
    const ws = data.waves.get(`${mapId}_${difficulty}`)
    const df = data.difficulty.get(difficulty)
    if (!md || !ws || !df) throw new Error(`no data for ${mapId}/${difficulty}`)
    this.map = new MapGeom(md)
    this.waveSet = ws
    this.diff = df
    this.totalWaves = ws.waves.length
    this.credits = df.startCredits
    this.core = this.coreMax = df.core
    this.occupied = new Int32Array(md.cols * md.rows)
  }

  get time() {
    return this.tick * DT
  }

  /** Waves still spawning or with enemies alive. */
  get busy(): boolean {
    return this.active.length > 0
  }

  /** True when the player may call the next wave now (previous one finished spawning). */
  get canStartWave(): boolean {
    if (this.state === 'won' || this.state === 'lost') return false
    if (this.wave >= this.totalWaves) return false
    return this.active.every((w) => w.next >= w.spawns.length)
  }

  rewardMul(wave: number): number {
    const n = this.waveSet.inflationBase
    const infl = wave <= 0.6 * n ? 1 : wave <= 0.7 * n ? 0.85 : wave <= 0.85 * n ? 0.7 : 0.55
    return (1 + 0.07 * (wave - 1)) * infl * this.diff.reward
  }

  waveBonus(wave: number): number {
    return 80 + 17 * wave
  }

  hpMul(wave: number): number {
    return (1 + this.waveSet.hpLinear * (wave - 1) + this.waveSet.hpQuad * (wave - 1) ** 2) * this.diff.hp
  }

  /** Kill rewards + clear bonus for the next wave, if every enemy dies. */
  expectedIncome(wave = this.wave + 1): number {
    const w = this.waveSet.waves[wave - 1]
    if (!w) return 0
    let sum = 0
    const add = (id: string, n: number) => {
      const e = this.data.enemies.get(id)!
      sum += n * Math.round(e.reward * this.rewardMul(wave))
      if (e.split) add(e.split.into, n * e.split.count)
    }
    for (const g of w.groups) add(g.enemy, g.count)
    return sum + this.waveBonus(wave)
  }

  /** Evacuation completion (D-16). */
  evacuation(): number {
    if (this.state === 'won') return 1
    const cur = this.active.find((w) => w.index === this.wave)
    let prog = 0
    if (cur && cur.spawns.length) prog = cur.next / cur.spawns.length
    return Math.max(0, Math.min(1, (Math.max(0, this.wave - 1) + prog) / this.totalWaves))
  }

  unitAt(cx: number, cy: number): Unit | undefined {
    const id = this.occupied[cy * this.map.cols + cx]
    return id ? this.units.find((u) => u.id === id) : undefined
  }

  /** Cells a unit covers: 1x1, or 2x2 with (cx, cy) as the top-left (REACTOR). */
  footprintCells(footprint: number, cx: number, cy: number): [number, number][] {
    const out: [number, number][] = []
    for (let dy = 0; dy < footprint; dy++) for (let dx = 0; dx < footprint; dx++) out.push([cx + dx, cy + dy])
    return out
  }

  canPlace(unitId: string, cx: number, cy: number): { ok: boolean; reason?: string } {
    const def = this.data.units.get(unitId)
    if (!def) return { ok: false, reason: '알 수 없는 유닛' }
    if (def.commander && this.units.some((u) => u.def.commander)) return { ok: false, reason: '지휘 기체는 전투당 1기' }
    for (const [x, y] of this.footprintCells(def.footprint, cx, cy)) {
      const c = this.map.cell(x, y)
      if (c < 0) return { ok: false, reason: '설치 불가: 맵 밖' }
      if (c !== CELL_GROUND) return { ok: false, reason: ['', '설치 불가: 경로 위', '설치 불가: 건물', '설치 불가: 변전소'][c] }
      if (this.occupied[y * this.map.cols + x]) return { ok: false, reason: '설치 불가: 다른 유닛' }
    }
    if (this.credits < def.cost) return { ok: false, reason: `크레딧 부족 (−${def.cost - this.credits})` }
    if (this.state === 'won' || this.state === 'lost') return { ok: false, reason: '전투 종료' }
    return { ok: true }
  }

  sellValue(u: Unit): number {
    return Math.floor(u.invested * (u.placedWave === this.wave ? 1 : 0.7))
  }

  /** Apply a command now and record it for replay. Returns false if it was rejected. */
  command(cmd: Command): boolean {
    const ok = this.apply(cmd)
    if (ok) this.log.push({ tick: this.tick, cmd })
    return ok
  }

  private apply(cmd: Command): boolean {
    switch (cmd.t) {
      case 'place': {
        if (!this.canPlace(cmd.unit, cmd.cx, cmd.cy).ok) return false
        const def = this.data.units.get(cmd.unit)!
        const u: Unit = {
          id: this.nextId++,
          def,
          cx: cmd.cx,
          cy: cmd.cy,
          x: cmd.cx + def.footprint / 2,
          y: cmd.cy + def.footprint / 2,
          cooldown: 0,
          angle: -Math.PI / 2,
          priority: 'first',
          invested: def.cost,
          placedWave: this.wave,
          damage: 0,
          kills: 0,
          fired: 999,
          levels: [0, 0, 0],
          stats: { ...def.base },
          buffs: NO_BUFFS,
          targetId: 0,
          cmdBonus: 0,
          focusId: 0,
          focusStacks: 0,
          heat: 0,
          heatSources: [],
          stallUntil: 0,
          odUntil: 0,
          odReady: 0,
          odSpeed: 0,
          odDamage: 0,
          odEnergy: false,
          odSupplier: 0,
          frenzyUntil: 0,
          dischargeT: 0,
          abilityUses: {},
          abilityReady: {},
          blockedUntil: 0,
          level: def.commander ? 1 : 0,
          xp: 0,
          movedWave: -1,
          patrolT: 0,
          axis: this.patrolAxis(cmd.cx + 0.5, cmd.cy + 0.5),
        }
        if (def.commander) this.applyStats(u)
        this.credits -= def.cost
        this.units.push(u)
        for (const [x, y] of this.footprintCells(def.footprint, cmd.cx, cmd.cy)) this.occupied[y * this.map.cols + x] = u.id
        this.events.push({ e: 'placed', unit: u.id })
        this.buffsDirty = true
        return true
      }
      case 'sell': {
        const i = this.units.findIndex((u) => u.id === cmd.id)
        if (i < 0 || this.state === 'won' || this.state === 'lost') return false
        const u = this.units[i]
        if (u.def.commander) return false // command units cannot be sold (08장)
        const refund = this.sellValue(u)
        this.credits += refund
        this.units.splice(i, 1)
        for (const [x, y] of this.footprintCells(u.def.footprint, u.cx, u.cy)) this.occupied[y * this.map.cols + x] = 0
        this.events.push({ e: 'sold', unit: u.id, refund })
        this.buffsDirty = true
        return true
      }
      case 'priority': {
        const u = this.units.find((x) => x.id === cmd.id)
        if (!u || !PRIORITIES.includes(cmd.p)) return false
        u.priority = cmd.p
        return true
      }
      case 'upgrade': {
        const u = this.units.find((x) => x.id === cmd.id)
        if (!u || this.state === 'won' || this.state === 'lost') return false
        const st = this.upgradeStatus(u, cmd.path)
        if (st.state !== 'buy' || !st.step) return false
        const i = PATHS.indexOf(cmd.path)
        this.credits -= st.step.cost
        u.invested += st.step.cost
        u.levels[i]++
        this.applyStats(u)
        this.buffsDirty = true
        this.events.push({ e: 'upgraded', unit: u.id, path: cmd.path, level: u.levels[i], tier: this.tier(u) })
        return true
      }
      case 'overdrive': {
        const u = this.units.find((x) => x.id === cmd.id)
        if (!u || this.state === 'won' || this.state === 'lost') return false
        const o = this.overdriveStatus(u)
        if (!o.ok || !o.supplier) return false
        const sup = o.supplier.stats
        const now = this.time
        const hub = this.hubFor(u)
        this.energy -= o.cost
        u.odUntil = now + sup.odTime
        u.odSpeed = sup.odSpeed
        u.odDamage = sup.odDamage + (hub ? hub.stats.hubOdDamage : 0)
        u.odEnergy = sup.odToEnergy
        if (sup.odToEnergy) u.odDamage += sup.odEnergyBonus
        u.odSupplier = o.supplier.id
        u.odReady = u.odUntil + sup.odCooldown * (hub ? hub.stats.hubOdCooldownMul : 1)
        this.events.push({ e: 'overdrive', unit: u.id })
        return true
      }
      case 'ability': {
        const u = this.units.find((x) => x.id === cmd.id)
        if (!u || this.state === 'won' || this.state === 'lost') return false
        const st = this.abilityStatus(u, cmd.ability)
        if (!st.ok || !st.def) return false
        const a = st.def
        if (a.id === 'strike') {
          if (!cmd.at || this.map.distToPath(cmd.at[0], cmd.at[1]) > 1) return false
          const d0 = this.map.project(cmd.at[0], cmd.at[1])
          const half = a.params.length / 2
          const dmg = a.params.damage * (1 + a.params.perLevel * u.level) * a.params.mul
          let hits = 0
          for (const e of this.enemies)
            if (e.alive && Math.abs(e.dist - d0) <= half) {
              hits++
              this.damage(e, dmg, 'explosive', 0, u)
            }
          this.energy -= a.energy
          this.events.push({ e: 'strike', from: Math.max(0, d0 - half), to: Math.min(this.map.length, d0 + half), hits })
        } else if (a.id === 'beacon') {
          this.energy -= a.energy
          this.beaconUntil = this.time + a.params.time
          this.beaconCut = a.params.reduction
          this.events.push({ e: 'beacon', until: this.beaconUntil })
        } else if (a.id === 'trade') {
          this.energy -= a.energy
          this.credits += a.params.credits ?? 0
          u.abilityUses[a.id] = (u.abilityUses[a.id] ?? 0) + 1
          this.events.push({ e: 'economy', credits: a.params.credits ?? 0, source: u.id })
        } else return false
        u.abilityReady[a.id] = this.time + a.cooldown * (1 - Math.min(0.9, u.buffs.cooldown))
        return true
      }
      case 'move': {
        const u = this.units.find((x) => x.id === cmd.id)
        if (!u || !this.moveStatus(u, cmd.cx, cmd.cy).ok) return false
        this.occupied[u.cy * this.map.cols + u.cx] = 0
        this.credits -= u.def.commander!.moveCost
        u.cx = cmd.cx
        u.cy = cmd.cy
        u.x = cmd.cx + 0.5
        u.y = cmd.cy + 0.5
        u.patrolT = 0
        u.axis = this.patrolAxis(u.x, u.y)
        u.movedWave = this.wave
        this.occupied[cmd.cy * this.map.cols + cmd.cx] = u.id
        this.buffsDirty = true
        this.events.push({ e: 'moved', unit: u.id })
        return true
      }
      case 'wave': {
        if (!this.canStartWave) return false
        this.startWave()
        return true
      }
    }
  }

  // ------------------------------------------------------------------ upgrades

  /** Tier = the main path's level (05장). */
  tier(u: Unit): number {
    return Math.max(...u.levels)
  }

  /** Path rules (05장): two paths at most, only one of them past 2, Tier 6 once per unit+path per map. */
  upgradeStatus(u: Unit, path: PathId): UpgradeStatus {
    const i = PATHS.indexOf(path)
    const lv = u.levels[i]
    const list = u.def.paths[path]
    if (lv >= list.length) return { path, level: lv, state: 'max', reason: lv ? '최대 단계' : '경로 없음' }
    const step = list[lv]
    const next = lv + 1
    const others = u.levels.map((l, j) => ({ l, p: PATHS[j] })).filter((_, j) => j !== i)
    if (lv === 0 && others.filter((o) => o.l > 0).length >= 2) return { path, level: lv, step, state: 'locked', reason: '경로는 2개까지' }
    const main = others.find((o) => o.l >= 3)
    if (next >= 3 && main) return { path, level: lv, step, state: 'locked', reason: `${main.p} 경로가 주력 (최대 2단계)` }
    if (next === 6) {
      if (!this.unlockT6) return { path, level: lv, step, state: 'nodata', reason: '설계 데이터 없음 — 3장 생산 라인 이후' }
      if (this.units.some((x) => x !== u && x.def.id === u.def.id && x.levels[i] >= 6))
        return { path, level: lv, step, state: 'locked', reason: '같은 Tier 6은 맵에 하나' }
    }
    if (this.credits < step.cost) return { path, level: lv, step, state: 'poor', reason: `크레딧 부족 (−${step.cost - this.credits})` }
    return { path, level: lv, step, state: 'buy' }
  }

  /** Base stats + this unit's own upgrades, in path order A, B, C and step order. */
  private applyStats(u: Unit) {
    const st: UnitBase = { ...u.def.base }
    PATHS.forEach((p, i) => {
      for (let k = 0; k < u.levels[i]; k++)
        for (const ef of u.def.paths[p][k].effects) {
          if (ef.op === 'mul') st[ef.stat] *= ef.value
          else if (ef.op === 'add') st[ef.stat] += ef.value
          else if (ef.op === 'set') (st as unknown as Record<string, number | boolean>)[ef.stat] = ef.value
        }
    })
    const cd = u.def.commander
    if (cd) {
      for (const m of cd.milestones)
        if (m.level <= u.level)
          for (const ef of m.effects) {
            if (ef.op === 'mul') st[ef.stat] *= ef.value
            else if (ef.op === 'add') st[ef.stat] += ef.value
            else if (ef.op === 'set') (st as unknown as Record<string, number | boolean>)[ef.stat] = ef.value
          }
      st.damage *= 1 + cd.damagePerLevel * (u.level - 1)
    }
    u.stats = st
  }

  /** Abilities from bought steps. Only implemented ids are offered (00장: everything shown works). */
  static readonly IMPLEMENTED_ABILITIES = new Set(['trade', 'strike', 'beacon'])

  abilitiesOf(u: Unit): AbilityDef[] {
    const cd = u.def.commander
    if (cd)
      return cd.abilities.map((a) => {
        const params = { ...a.params }
        for (const m of cd.milestones)
          if (m.level <= u.level) for (const ef of m.effects) if (ef.op === 'param' && ef.ability === a.id) params[ef.param] = ef.value
        return { id: a.id, cooldown: a.cooldown, energy: a.energy, params }
      })
    const out: AbilityDef[] = []
    PATHS.forEach((p, i) => {
      for (let k = 0; k < u.levels[i]; k++)
        for (const ef of u.def.paths[p][k].effects) if (ef.op === 'ability' && Sim.IMPLEMENTED_ABILITIES.has(ef.id)) out.push(ef)
    })
    return out
  }

  abilityStatus(u: Unit, id: string): { ok: boolean; def?: AbilityDef; reason?: string; readyIn?: number } {
    const def = this.abilitiesOf(u).find((a) => a.id === id)
    if (!def) return { ok: false, reason: '능력 없음' }
    const left = (u.abilityReady[id] ?? 0) - this.time
    if (left > 0) return { ok: false, def, reason: `재사용 ${Math.ceil(left)}s`, readyIn: left }
    if (def.params.perWave && (u.abilityUses[id] ?? 0) >= def.params.perWave) return { ok: false, def, reason: '이번 웨이브 사용 완료' }
    if (this.energy < def.energy) return { ok: false, def, reason: `에너지 부족 (−${Math.ceil(def.energy - this.energy)})` }
    return { ok: true, def }
  }

  // ------------------------------------------------------------------ command unit (08장)

  /** XP needed for level n -> n+1. */
  xpNeed(u: Unit): number {
    const cd = u.def.commander
    return cd ? cd.xpBase + cd.xpStep * (u.level - 1) : 0
  }

  moveStatus(u: Unit, cx?: number, cy?: number): { ok: boolean; reason?: string } {
    const cd = u.def.commander
    if (!cd) return { ok: false, reason: '지휘 기체만 이동' }
    if (this.state === 'won' || this.state === 'lost') return { ok: false, reason: '전투 종료' }
    if (u.movedWave === this.wave) return { ok: false, reason: '이번 웨이브 이동 완료' }
    if (this.credits < cd.moveCost) return { ok: false, reason: `크레딧 부족 (−${cd.moveCost - this.credits})` }
    if (cx === undefined || cy === undefined) return { ok: true }
    if (cx === u.cx && cy === u.cy) return { ok: false, reason: '같은 칸' }
    const c = this.map.cell(cx, cy)
    if (c !== CELL_GROUND) return { ok: false, reason: c < 0 ? '설치 불가: 맵 밖' : ['', '설치 불가: 경로 위', '설치 불가: 건물', '설치 불가: 변전소'][c] }
    if (this.occupied[cy * this.map.cols + cx]) return { ok: false, reason: '설치 불가: 다른 유닛' }
    return { ok: true }
  }

  /** Direction of the path segment nearest to (x, y): the patrol flies parallel to it. */
  private patrolAxis(x: number, y: number): [number, number] {
    let best = Infinity
    let axis: [number, number] = [1, 0]
    for (const sg of this.map.segs) {
      const t = Math.max(0, Math.min(sg.len, (x - sg.ax) * sg.dx + (y - sg.ay) * sg.dy))
      const d = Math.hypot(sg.ax + sg.dx * t - x, sg.ay + sg.dy * t - y)
      if (d < best) {
        best = d
        axis = [sg.dx, sg.dy]
      }
    }
    return axis
  }

  private patrolStep(u: Unit) {
    const cd = u.def.commander!
    const P = cd.patrol
    if (P <= 0) return
    u.patrolT = (u.patrolT + cd.patrolSpeed * DT) % (4 * P)
    const s2 = u.patrolT
    const off = s2 < P ? s2 : s2 < 3 * P ? 2 * P - s2 : s2 - 4 * P
    u.x = Math.max(0.5, Math.min(this.map.cols - 0.5, u.cx + 0.5 + u.axis[0] * off))
    u.y = Math.max(0.5, Math.min(this.map.rows - 0.5, u.cy + 0.5 + u.axis[1] * off))
  }

  private gainXp(u: Unit, n: number) {
    const cd = u.def.commander
    if (!cd || n <= 0 || u.level >= cd.maxLevel) return
    u.xp += n
    while (u.level < cd.maxLevel && u.xp >= this.xpNeed(u)) {
      u.xp -= this.xpNeed(u)
      u.level++
      this.applyStats(u)
      this.buffsDirty = true
      this.events.push({ e: 'levelUp', unit: u.id, level: u.level, milestone: cd.milestones.find((m) => m.level === u.level)?.text })
    }
    if (u.level >= cd.maxLevel) u.xp = 0
  }

  /** REACTOR + attack unit synergy (06장): who can supply overdrive to this unit, and at what cost. */
  overdriveStatus(u: Unit): { ok: boolean; supplier?: Unit; cost: number; reason?: string } {
    if (u.def.role !== 'attack') return { ok: false, cost: 0 }
    let sup: Unit | undefined
    for (const r of this.units)
      if (r.def.base.kind === 'reactor' && Math.hypot(r.x - u.x, r.y - u.y) <= r.stats.supplyRadius + 1e-6)
        if (!sup || r.stats.odSpeed + r.stats.odDamage > sup.stats.odSpeed + sup.stats.odDamage) sup = r
    if (!sup) return { ok: false, cost: 0 }
    const discount = Math.max(0, ...this.units.filter((o) => o.stats.overdriveDiscount > 0 && Math.hypot(o.x - u.x, o.y - u.y) <= o.stats.auraRadius).map((o) => o.stats.overdriveDiscount))
    const cost = Math.round(sup.stats.odCost * (1 - discount))
    if (u.odUntil > this.time) return { ok: false, supplier: sup, cost, reason: `고출력 중 ${Math.ceil(u.odUntil - this.time)}s` }
    if (u.odReady > this.time) return { ok: false, supplier: sup, cost, reason: `냉각 ${Math.ceil(u.odReady - this.time)}s` }
    if (this.energy < cost) return { ok: false, supplier: sup, cost, reason: `에너지 부족 (−${Math.ceil(cost - this.energy)})` }
    return { ok: true, supplier: sup, cost }
  }

  /** CRYO C5 hub covering this unit, if any. */
  private hubFor(u: Unit): Unit | undefined {
    return this.units.find((c) => c.stats.hubRadius > 0 && Math.hypot(c.x - u.x, c.y - u.y) <= c.stats.hubRadius)
  }

  /** Auras this unit gives: base auras (OVERCLOCK) plus bought steps. */
  private aurasOf(u: Unit) {
    const out: { buff: BuffType; value: number; radius: number; filter?: DamageType; perAlly?: boolean }[] = []
    const s = u.stats
    if (s.auraSpeed > 0) out.push({ buff: 'attackSpeed', value: s.auraSpeed, radius: s.auraRadius })
    if (s.auraDamage > 0) out.push({ buff: 'damage', value: s.auraDamage, radius: s.auraRadius })
    if (s.auraRange > 0) out.push({ buff: 'range', value: s.auraRange, radius: s.auraRadius })
    if (s.perAllyDamage > 0) out.push({ buff: 'damage', value: 0, radius: s.auraRadius, perAlly: true })
    PATHS.forEach((p, i) => {
      for (let k = 0; k < u.levels[i]; k++) for (const ef of u.def.paths[p][k].effects) if (ef.op === 'aura') out.push(ef)
    })
    return out
  }

  /** Stacking (06장): per type, strongest first at 100% / 60% / 30%; attack speed capped at +80%. */
  private recomputeBuffs() {
    this.buffsDirty = false
    const auras = this.units.map((u) => ({ u, a: this.aurasOf(u) })).filter((x) => x.a.length)
    // OVERCLOCK C5: allies in its radius, for the per-ally damage aura
    // a patrolling command unit gives and takes buffs at its anchor cell, so they do not flicker
    const hx = (o: Unit) => (o.def.commander ? o.cx + 0.5 : o.x)
    const hy = (o: Unit) => (o.def.commander ? o.cy + 0.5 : o.y)
    const alliesNear = (src: Unit, r: number) => this.units.filter((o) => o !== src && Math.hypot(hx(o) - hx(src), hy(o) - hy(src)) <= r + 1e-6).length
    for (const u of this.units) {
      // one entry per (source, type): a source's own auras of one kind add up before stacking
      const bySrc = new Map<string, BuffEntry>()
      const first = new Set<number>()
      const heat: number[] = []
      for (const { u: src, a } of auras) {
        if (src === u) continue
        const d = Math.hypot(hx(src) - hx(u), hy(src) - hy(u))
        for (const au of a) {
          if (d > au.radius + 1e-6) continue
          if (au.filter && au.filter !== u.stats.damageType) continue
          const value = au.perAlly ? Math.min(src.stats.perAllyMax, src.stats.perAllyDamage * alliesNear(src, au.radius)) : au.value
          const key = `${src.id}:${au.buff}`
          const cur = bySrc.get(key)
          if (cur) cur.value += value
          else bySrc.set(key, { type: au.buff, value, weight: 0, src: src.id })
          if (src.stats.stackFirst) first.add(src.id)
          if (au.buff === 'attackSpeed' && src.stats.overheatPeriod > 0 && !heat.includes(src.id)) heat.push(src.id)
        }
      }
      const entries = [...bySrc.values()]
      u.heatSources = u.def.role === 'attack' ? heat : []
      const b: Buffs = { range: 0, attackSpeed: 0, damage: 0, cooldown: 0, bonusElectric: 0, chill: 0, detect: false, elevated: false, list: entries }
      for (const type of ['range', 'attackSpeed', 'damage', 'cooldown', 'bonusElectric', 'chill'] as const) {
        // OVERCLOCK C2 (stackFirst) sources are always counted first, then by size
        const list = entries.filter((e) => e.type === type).sort((x, y) => (first.has(y.src) ? 1 : 0) - (first.has(x.src) ? 1 : 0) || y.value - x.value || x.src - y.src)
        list.forEach((e, k) => {
          e.weight = STACK_WEIGHTS[k] ?? 0
          b[type] += e.value * e.weight
        })
      }
      b.attackSpeed = Math.min(ATTACK_SPEED_CAP, b.attackSpeed)
      b.detect = entries.some((e) => e.type === 'detect')
      b.elevated = entries.some((e) => e.type === 'elevated')
      for (const e of entries) if (e.type === 'detect' || e.type === 'elevated') e.weight = 1
      u.buffs = b
    }
  }

  blocked(u: Unit): boolean {
    return u.blockedUntil > this.time
  }

  range(u: Unit): number {
    return u.stats.range * (1 + (this.blocked(u) ? 0 : u.buffs.range))
  }

  /** Attack speed from auras, overdrive and frenzy together, capped at +80% (06장). */
  attackSpeedBonus(u: Unit): number {
    const now = this.time
    if (this.blocked(u)) return 0
    let a = u.buffs.attackSpeed
    if (u.odUntil > now) a += u.odSpeed
    if (u.frenzyUntil > now) a += this.frenzyOf(u)
    return Math.min(ATTACK_SPEED_CAP, a)
  }

  interval(u: Unit): number {
    return u.stats.fireInterval / (1 + this.attackSpeedBonus(u))
  }

  damageBonus(u: Unit): number {
    if (this.blocked(u)) return 0
    return u.buffs.damage + (u.odUntil > this.time ? u.odDamage : 0)
  }

  private frenzyOf(u: Unit): number {
    let f = 0
    for (const id of u.heatSources) {
      const src = this.units.find((x) => x.id === id)
      if (src) f = Math.max(f, src.stats.frenzy)
    }
    return f
  }

  detects(u: Unit): boolean {
    return u.stats.detect || (u.buffs.detect && !this.blocked(u))
  }

  elevatedFor(u: Unit): boolean {
    return u.stats.elevated || (u.buffs.elevated && !this.blocked(u))
  }

  /** CRYO B3 frost zones and OVERCLOCK fields (B3 shield, B5 accumulating slow). */
  private zones: { x: number; y: number; r: number; until: number; slow: number }[] = []
  private fields: { x: number; y: number; r: number; shield: number; accumRate: number; accumMax: number }[] = []
  private overflowThisWave = 0

  private recomputeFields() {
    this.fields = this.units
      .filter((u) => u.def.base.kind === 'aura' && (u.stats.shieldField > 0 || u.stats.accumSlow > 0))
      .map((u) => ({ x: u.x, y: u.y, r: u.stats.auraRadius, shield: u.stats.shieldField, accumRate: u.stats.accumSlow, accumMax: u.stats.accumMax }))
  }

  /** Economy units by placement order (07장): 1st 100%, 2nd 80%, 3rd 60%, 4th+ 40%. */
  econShare(u: Unit): number {
    const order = this.units.filter((x) => x.def.base.kind === 'reactor').sort((a, b) => a.id - b.id).indexOf(u)
    return [1, 0.8, 0.6][order] ?? 0.4
  }

  /** Energy produced per second right now (HUD and tests). */
  energyRateNow(): number {
    let rate = 0
    for (const [nx, ny] of this.map.def.energyNodes)
      if (this.units.some((u) => Math.abs(u.cx + u.def.footprint / 2 - nx) <= 1.01 + (u.def.footprint - 1) / 2 && Math.abs(u.cy + u.def.footprint / 2 - ny) <= 1.01 + (u.def.footprint - 1) / 2)) rate += 0.3
    for (const u of this.units) {
      if (u.def.base.kind !== 'reactor' || u.stallUntil > this.time) continue
      const onNode = this.map.def.energyNodes.some(([nx, ny]) => nx >= u.cx && nx <= u.cx + 2 && ny >= u.cy && ny <= u.cy + 2)
      rate += u.stats.energyRate * this.econShare(u) * (onNode ? 1.5 : 1)
    }
    return rate
  }

  private overheatStep(now: number) {
    for (const u of this.units) {
      if (!u.heatSources.length) {
        u.heat = 0
        continue
      }
      const srcs = u.heatSources.map((id) => this.units.find((x) => x.id === id)).filter((x): x is Unit => !!x)
      const safe =
        this.units.some((c) => c.def.base.kind === 'pulse' && Math.hypot(c.x - u.x, c.y - u.y) <= c.stats.coolRadius + 1e-6) ||
        this.units.some((c) => c.stats.noOverheat) ||
        (u.odUntil > now && srcs.some((s) => s.stats.overdriveSafe))
      if (safe) {
        u.heat = 0
        continue
      }
      u.heat += DT
      const period = Math.min(...srcs.map((s) => s.stats.overheatPeriod))
      if (u.heat < period) continue
      u.heat = 0
      const time = Math.min(...srcs.map((s) => s.stats.overheatTime))
      u.stallUntil = now + time
      this.events.push({ e: 'overheat', unit: u.id })
      for (const s of srcs) {
        if (s.stats.energyPerOverheat > 0) this.addEnergy(s.stats.energyPerOverheat)
        if (s.stats.overheatBlast > 0) {
          for (const e of this.enemies)
            if (e.alive && (e.x - u.x) ** 2 + (e.y - u.y) ** 2 <= s.stats.overheatBlastRadius ** 2) this.damage(e, s.stats.overheatBlast, 'explosive', 0, s)
          this.events.push({ e: 'burst', x: u.x, y: u.y, r: s.stats.overheatBlastRadius })
        }
      }
    }
  }

  /** Bridge partners (ARC C5): up to N nearest allies within radius, by distance then id. */
  private bridges: [Unit, Unit][] = []
  private recomputeBridges() {
    this.bridges = []
    for (const u of this.units) {
      if (u.stats.bridgeCount <= 0) continue
      const near = this.units
        .filter((o) => o !== u && Math.hypot(o.x - u.x, o.y - u.y) <= u.stats.bridgeRadius)
        .sort((a, b) => Math.hypot(a.x - u.x, a.y - u.y) - Math.hypot(b.x - u.x, b.y - u.y) || a.id - b.id)
        .slice(0, u.stats.bridgeCount)
      for (const o of near) this.bridges.push([u, o])
    }
  }

  get bridgeList(): readonly [Unit, Unit][] {
    return this.bridges
  }

  /** FORGE WARDEN (design.md 6-2): every pattern is announced at least 2 s ahead. */
  private bossStep(e: Enemy, now: number) {
    const k = e.def.boss_!
    const frac = e.hp / e.maxHp
    const phase = Math.min(k.phases, frac > 0.6 ? 1 : frac > 0.3 ? 2 : 3)
    if (phase !== e.phase) {
      e.phase = phase
      e.droneT = 0
      e.pulseT = 0
      e.droneWarned = 0
      e.pulseWarned = 0
      if (phase >= 3) e.speedMul = k.rageSpeed
      this.events.push({ e: 'bossPhase', phase, boss: e.id })
    }
    // phase 1+: armour plates swap between kinetic and energy resistance
    e.plateT += DT
    if (!e.plateWarned && e.plateT >= k.plateEvery - k.plateWarn) {
      e.plateWarned = 1
      this.events.push({ e: 'bossWarn', kind: 'plate', secs: k.plateWarn, x: e.x, y: e.y, r: e.def.radius, boss: e.id })
    }
    if (e.plateT >= k.plateEvery) {
      e.plateT = 0
      e.plateWarned = 0
      e.plate = e.plate === 1 ? 2 : 1
      this.events.push({ e: 'bossPlate', plate: e.plate === 1 ? 'kinetic' : 'energy', boss: e.id })
    }
    // phase 2+: the back port builds drones while it stands
    const port = e.portId ? this.enemies.find((x) => x.id === e.portId && x.alive) : undefined
    if (phase >= 2 && port) {
      e.droneT += DT
      if (!e.droneWarned && e.droneT >= k.droneEvery - k.droneWarn) {
        e.droneWarned = 1
        this.events.push({ e: 'bossWarn', kind: 'drones', secs: k.droneWarn, x: port.x, y: port.y, r: 0.5, boss: e.id })
      }
      if (e.droneT >= k.droneEvery) {
        e.droneT = 0
        e.droneWarned = 0
        const drone = this.data.enemies.get(k.droneEnemy)!
        for (let i = 0; i < k.droneCount; i++) this.spawn(drone, e.wave, Math.max(0, port.dist - 0.2 - 0.3 * i))
      }
    }
    // phase 3: disruption pulse blocks every received buff near the boss
    if (phase >= 3) {
      e.pulseT += DT
      if (!e.pulseWarned && e.pulseT >= k.pulseEvery - k.pulseWarn) {
        e.pulseWarned = 1
        this.events.push({ e: 'bossWarn', kind: 'pulse', secs: k.pulseWarn, x: e.x, y: e.y, r: k.pulseRadius, boss: e.id })
      }
      if (e.pulseT >= k.pulseEvery) {
        e.pulseT = 0
        e.pulseWarned = 0
        let blocked = 0
        let absorbed = 0
        const guards = this.units.filter((r) => r.stats.disruptGuard > 0)
        const paid = new Set<number>()
        for (const u of this.units) {
          if (Math.hypot(u.x - e.x, u.y - e.y) > k.pulseRadius) continue
          const g = guards.find((r) => Math.hypot(r.x - u.x, r.y - u.y) <= r.stats.disruptGuard + 1e-6)
          if (g) {
            absorbed++
            if (!paid.has(g.id)) {
              paid.add(g.id)
              this.addEnergy(g.stats.guardEnergy)
            }
            continue
          }
          u.blockedUntil = now + k.pulseBlock
          blocked++
        }
        this.events.push({ e: 'disrupt', x: e.x, y: e.y, r: k.pulseRadius, blocked, absorbed })
      }
    }
  }

  /** The boss on the field, if any (HUD bar). */
  get boss(): Enemy | undefined {
    return this.enemies.find((e) => e.alive && e.def.boss_)
  }

  addEnergy(n: number) {
    this.energy = Math.min(this.energyMax, this.energy + n)
  }

  /** Energy nodes (D-11): 0.3 EN/s each while a friendly unit stands within 1 cell. ARC bridges deal damage here too. */
  private energyStep() {
    this.energyMax = 50 + this.units.reduce((a, u) => a + u.stats.energyCap, 0)
    const gain = this.energyRateNow() * DT
    const room = this.energyMax - this.energy
    if (gain > room) {
      // REACTOR C2: overflow sold for credits, up to a cap per wave
      const over = gain - Math.max(0, room)
      for (const u of this.units) {
        if (u.stats.overflowCredits <= 0) continue
        const cap = u.stats.overflowCap - this.overflowThisWave
        if (cap <= 0) break
        const cr = Math.min(cap, over * u.stats.overflowCredits)
        this.overflowThisWave += cr
        this.creditFrac += cr
        break
      }
    }
    this.addEnergy(gain)
    if (this.creditFrac >= 1) {
      const whole = Math.floor(this.creditFrac)
      this.credits += whole
      this.creditFrac -= whole
    }
    for (const [a, b] of this.bridges) {
      const dx = b.x - a.x
      const dy = b.y - a.y
      const L = Math.hypot(dx, dy) || 1
      for (const e of this.enemies) {
        if (!e.alive) continue
        const t = Math.max(0, Math.min(L, ((e.x - a.x) * dx + (e.y - a.y) * dy) / L))
        const px = a.x + (dx / L) * t - e.x
        const py = a.y + (dy / L) * t - e.y
        if (px * px + py * py <= (e.def.radius + 0.15) ** 2) this.damage(e, a.stats.bridgeDps * DT, 'electric', 0, a, true)
      }
    }
  }

  private startWave() {
    const index = ++this.wave
    const spawns: ActiveWave['spawns'] = []
    for (const g of this.waveSet.waves[index - 1].groups)
      for (let k = 0; k < g.count; k++) spawns.push({ time: g.delay + k * g.interval, enemy: g.enemy })
    // stable sort: equal times keep data order
    spawns.sort((a, b) => a.time - b.time)
    this.active.push({ index, spawns, next: 0, t: 0, alive: 0, done: false })
    this.stats.push({ wave: index, coreDamage: 0, income: 0, kills: 0 })
    this.overflowThisWave = 0
    for (const u of this.units) u.abilityUses = {}
    for (const u of this.units) if (u.stats.energyPerWave > 0) this.addEnergy(u.stats.energyPerWave)
    this.state = 'running'
    this.events.push({ e: 'waveStart', wave: index })
  }

  private spawn(def: EnemyDef, wave: number, dist: number): Enemy {
    const hp = def.fixedHp ? def.hp * this.diff.hp : def.hp * this.hpMul(wave)
    const sh = def.shield * this.hpMul(wave)
    const e: Enemy = {
      id: this.nextId++,
      def,
      wave,
      dist,
      x: 0,
      y: 0,
      angle: 0,
      hp,
      maxHp: hp,
      shield: sh,
      maxShield: sh,
      ...enemyStatus(),
      alive: true,
    }
    this.map.posAt(dist, e)
    this.enemies.push(e)
    const w = this.active.find((a) => a.index === wave)
    if (w) w.alive++
    if (def.boss_) {
      e.plate = 1
      const port = this.spawn(this.data.enemies.get(def.boss_.port)!, wave, Math.max(0, dist - def.boss_.portOffset))
      port.parentId = e.id
      e.portId = port.id
    }
    return e
  }

  private statFor(wave: number): WaveStat | undefined {
    return this.stats[wave - 1]
  }

  // ------------------------------------------------------------------ step

  /** Advance one tick. Commands for replay are applied by replay(), not here. */
  step() {
    if (this.state === 'won' || this.state === 'lost') return
    this.tick++
    const now = this.time
    if (this.buffsDirty) {
      this.recomputeBuffs()
      this.recomputeBridges()
      this.recomputeFields()
    }
    if (this.zones.length && this.tick % 30 === 0) this.zones = this.zones.filter((z) => z.until > now)
    this.overheatStep(now)
    this.energyStep()
    this.spawnStep()
    this.moveEnemies(now)
    for (const u of this.units) this.unitStep(u, now)
    this.projectileStep()
    this.cleanup()
    this.waveBookkeeping()
  }

  private spawnStep() {
    for (const w of this.active) {
      w.t += DT
      while (w.next < w.spawns.length && w.spawns[w.next].time <= w.t + 1e-9) {
        this.spawn(this.data.enemies.get(w.spawns[w.next].enemy)!, w.index, 0)
        w.next++
      }
    }
  }

  private moveEnemies(now: number) {
    const len = this.map.length
    for (const e of this.enemies) {
      if (!e.alive) continue
      if (e.def.attached) {
        // boss parts ride on the parent; they disappear with it and never leak
        const parent = this.enemies.find((x) => x.id === e.parentId && x.alive)
        if (!parent) {
          e.alive = false
          this.enemyGone(e)
          continue
        }
        e.dist = Math.max(0, parent.dist - (parent.def.boss_?.portOffset ?? 0.6))
        this.map.posAt(e.dist, e)
        e.angle = parent.angle
        continue
      }
      if (e.def.boss_) this.bossStep(e, now)
      if (now > e.slowUntil) e.slow = 0
      // CRYO B3 frost zones on the path keep enemies slowed and stop regeneration
      for (const z of this.zones)
        if (z.until > now && (e.x - z.x) ** 2 + (e.y - z.y) ** 2 <= z.r * z.r && !this.map.isElevated(e.dist) && z.slow >= e.slow) {
          e.slow = z.slow
          e.slowUntil = now + 0.1
        }
      // OVERCLOCK fields: accumulating slow (B5), no shield regeneration and shield vulnerability (B3)
      e.inField = 0
      let accumRate = 0
      let accumMax = 0
      for (const f of this.fields)
        if ((e.x - f.x) ** 2 + (e.y - f.y) ** 2 <= f.r * f.r) {
          e.inField = Math.max(e.inField, f.shield)
          if (f.accumRate > accumRate) {
            accumRate = f.accumRate
            accumMax = f.accumMax
          }
        }
      e.accum = accumRate > 0 ? Math.min(accumMax, e.accum + accumRate * DT) : 0
      const slow = Math.max(e.slow, e.accum)
      if (now >= e.rootUntil) e.dist += e.def.speed * e.speedMul * this.diff.speed * (1 - slow) * DT
      if (e.dotUntil > now && e.dotDps > 0) {
        this.damage(e, e.dotDps * DT, 'electric', 0, this.units.find((x) => x.id === e.dotSrc), true)
        if (!e.alive) continue
      }
      if (e.maxShield > 0 && e.shield < e.maxShield && now - e.lastHit > 3 && !e.inField && !(e.slow > 0 && this.meltOn(e)))
        e.shield = Math.min(e.maxShield, e.shield + 0.08 * e.maxShield * DT)
      if (e.dist >= len) {
        e.alive = false
        let leak = e.def.leak
        if (!e.def.boss && this.beaconUntil > now) {
          this.beaconFrac += leak * this.beaconCut
          const saved = Math.floor(this.beaconFrac)
          this.beaconFrac -= saved
          leak -= saved
        }
        const dmg = e.def.boss ? this.core : Math.min(this.core, leak)
        this.core -= dmg
        this.coreHitsBy.set(e.def.id, (this.coreHitsBy.get(e.def.id) ?? 0) + dmg)
        const st = this.statFor(e.wave)
        if (st) st.coreDamage += dmg
        this.events.push({ e: 'leak', enemy: e.def.id, damage: dmg })
        this.leakedIds.add(e.id)
        this.enemyGone(e)
        if (this.core <= 0) {
          this.core = 0
          this.state = 'lost'
          this.events.push({ e: 'end', won: false })
          return
        }
        continue
      }
      this.map.posAt(e.dist, e)
    }
  }

  private marked(e: Enemy): boolean {
    return e.markUntil > this.time
  }

  private targetable(u: Unit, e: Enemy): boolean {
    if (!e.alive) return false
    if (e.def.stealth && !this.detects(u) && !this.marked(e) && e.revealUntil <= this.time) return false
    if (!this.elevatedFor(u) && this.map.isElevated(e.dist)) return false
    return true
  }

  private inReach(u: Unit, e: Enemy, r: number): boolean {
    const reach = r + e.def.radius * 0.5
    return (e.x - u.x) ** 2 + (e.y - u.y) ** 2 <= reach * reach
  }

  private pickTarget(u: Unit): Enemy | undefined {
    const r = this.range(u)
    u.cmdBonus = 0
    // command node (SENTINEL C5): allies in radius take the node's target if they can reach it
    let cmd: Enemy | undefined
    for (const c of this.units) {
      if (c === u || c.stats.commandRadius <= 0 || !c.targetId) continue
      if (Math.hypot(c.x - u.x, c.y - u.y) > c.stats.commandRadius) continue
      const t = this.enemies.find((e) => e.id === c.targetId)
      if (t && this.targetable(u, t) && this.inReach(u, t, r) && c.stats.commandBonus >= u.cmdBonus) {
        cmd = t
        u.cmdBonus = c.stats.commandBonus
      }
    }
    if (cmd) return cmd
    let best: Enemy | undefined
    let score = -Infinity
    for (const e of this.enemies) {
      if (!this.targetable(u, e) || !this.inReach(u, e, r)) continue
      const d2 = (e.x - u.x) ** 2 + (e.y - u.y) ** 2
      let s: number
      switch (u.priority) {
        case 'first':
          s = e.dist
          break
        case 'last':
          s = -e.dist
          break
        case 'strong':
          s = (e.hp + e.shield) * 1000 + e.dist
          break
        case 'close':
          s = -d2
          break
      }
      if (s > score) {
        score = s
        best = e
      }
    }
    return best
  }

  /** CRYO B4: a slowed enemy within a melting CRYO's radius loses shield instead of regenerating. */
  private meltOn(e: Enemy): boolean {
    return this.units.some((u) => u.stats.meltRate > 0 && (e.x - u.x) ** 2 + (e.y - u.y) ** 2 <= this.range(u) ** 2)
  }

  private unitStep(u: Unit, now: number) {
    const b = u.stats
    u.fired++
    if (u.def.commander) this.patrolStep(u)
    if (u.stallUntil > now) return // overheated: no turning, no firing
    u.cooldown -= DT
    if (b.kind === 'aura') return
    if (b.kind === 'reactor') {
      // B path: periodic discharge around the generator
      if (b.dischargePeriod > 0) {
        u.dischargeT += DT
        if (u.dischargeT >= b.dischargePeriod) {
          u.dischargeT = 0
          let hits = 0
          for (const e of this.enemies) {
            if (!e.alive || (e.x - u.x) ** 2 + (e.y - u.y) ** 2 > b.dischargeRadius ** 2) continue
            hits++
            if (b.dischargeVuln > 0) {
              e.vulnUntil = now + 2
              e.vuln = Math.max(e.vuln, b.dischargeVuln)
            }
            this.damage(e, b.dischargeDamage, 'electric', 0, u)
          }
          if (hits && b.dischargeEnergyPerHit > 0) this.addEnergy(hits * b.dischargeEnergyPerHit)
          this.events.push({ e: 'discharge', x: u.x, y: u.y, r: b.dischargeRadius })
        }
      }
      return
    }
    if (b.kind === 'pulse') {
      if (b.meltRate > 0)
        for (const e of this.enemies)
          if (e.alive && e.slow > 0 && e.shield > 0 && (e.x - u.x) ** 2 + (e.y - u.y) ** 2 <= this.range(u) ** 2) e.shield = Math.max(0, e.shield - e.maxShield * b.meltRate * DT)
      if (u.cooldown > 0) return
      const r = this.range(u)
      // where the pulse lands: around the unit, a cone toward the target (A3), or at the target (A5)
      let cx = u.x
      let cy = u.y
      let pr = r
      let aim: Enemy | undefined
      if (b.coneAngle > 0 || b.pulseAtTarget) {
        aim = this.pickTarget(u)
        if (!aim) return
        u.angle = Math.atan2(aim.y - u.y, aim.x - u.x)
        if (b.pulseAtTarget) {
          cx = aim.x
          cy = aim.y
          pr = Math.max(0.5, b.burstRadius || 1.5)
        }
      }
      let any = false
      for (const e of this.enemies) {
        if (!e.alive || this.map.isElevated(e.dist)) continue
        const dx = e.x - cx
        const dy = e.y - cy
        if (dx * dx + dy * dy > pr * pr) continue
        if (b.coneAngle > 0 && !b.pulseAtTarget) {
          let da = Math.abs(Math.atan2(dy, dx) - u.angle)
          if (da > Math.PI) da = 2 * Math.PI - da
          if (da > (b.coneAngle * Math.PI) / 360) continue
        }
        any = true
        const wasSlowed = e.slow > 0
        if (b.brittle > 0) {
          e.brittleUntil = now + b.slowDuration
          e.brittle = Math.max(e.brittle, b.brittle)
        }
        if (b.revealInRange && e.def.stealth) e.revealUntil = Math.max(e.revealUntil, now + 0.5)
        this.damage(e, b.damage * (1 + this.damageBonus(u)), b.damageType, 0, u)
        if (!e.alive) continue
        if (b.slow >= e.slow) {
          e.slow = b.slow
          e.slowUntil = now + b.slowDuration
        }
        // A4: three pulses on an already slowed enemy freeze it (not bosses)
        if (b.freezeTime > 0 && !e.def.boss) {
          e.chillCount = wasSlowed ? e.chillCount + 1 : 1
          if (e.chillCount >= b.freezeAfter && now >= e.freezeReadyAt) {
            e.rootUntil = now + b.freezeTime
            e.freezeReadyAt = now + Math.max(b.freezeCooldown, b.freezeTime)
            e.chillCount = 0
          }
        }
      }
      if (any) {
        u.cooldown = this.interval(u)
        u.fired = 0
        if (b.zoneTime > 0) this.zones.push({ x: cx, y: cy, r: pr * 0.7, until: now + b.zoneTime, slow: Math.max(b.slow, b.zoneSlow) })
        this.events.push({ e: 'pulse', x: cx, y: cy, r: pr })
      }
      return
    }
    const t = this.pickTarget(u)
    u.targetId = t ? t.id : 0
    if (!t) return
    u.angle = Math.atan2(t.y - u.y, t.x - u.x)
    if (u.cooldown > 0) return
    u.cooldown = this.interval(u)
    u.fired = 0
    const dmg = b.damage * (1 + this.damageBonus(u)) * (1 + u.cmdBonus)
    if (b.kind === 'gun') {
      const ca = Math.cos(u.angle)
      const sa = Math.sin(u.angle)
      const n = Math.max(1, Math.round(b.multishot))
      for (let k = 0; k < n; k++) {
        const off = n === 1 ? 0 : (k - (n - 1) / 2) * 0.17
        const mx = u.x + ca * 0.5 - sa * off
        const my = u.y + sa * 0.5 + ca * off
        this.projectiles.push({
          x: mx,
          y: my,
          tx: t.x,
          ty: t.y,
          target: t.id,
          owner: u.id,
          speed: b.projectileSpeed,
          damage: dmg,
          dtype: b.damageType,
          armorPen: b.armorPen,
          alive: true,
        })
        this.events.push({ e: 'shot', unit: u.id, x: mx, y: my, angle: u.angle })
      }
    } else if (b.kind === 'rail') {
      const dx = Math.cos(u.angle)
      const dy = Math.sin(u.angle)
      const r = this.range(u)
      const len = Math.max(r, b.lineLength)
      const n = Math.max(1, Math.round(b.multishot))
      for (let k = 0; k < n; k++) {
        const off = n === 1 ? 0 : (k - (n - 1) / 2) * 0.35
        const ox = u.x - dy * off
        const oy = u.y + dx * off
        const hits: { e: Enemy; along: number }[] = []
        for (const e of this.enemies) {
          if (!e.alive) continue
          if (!this.elevatedFor(u) && this.map.isElevated(e.dist)) continue
          const along = (e.x - ox) * dx + (e.y - oy) * dy
          if (along < 0 || along > len) continue
          const perp = Math.abs((e.x - ox) * dy - (e.y - oy) * dx)
          if (perp <= e.def.radius + 0.08) hits.push({ e, along })
        }
        hits.sort((a2, c) => a2.along - c.along || a2.e.id - c.e.id)
        const m = Math.min(b.pierce, hits.length)
        for (let i = 0; i < m; i++) this.hitWith(u, hits[i].e, dmg * (1 + b.pierceRamp) ** i, undefined, undefined, i === 0)
        const end = m === b.pierce && m > 0 ? hits[m - 1].along + 0.4 : len
        this.events.push({ e: 'rail', x1: ox + dx * 0.5, y1: oy + dy * 0.5, x2: ox + dx * end, y2: oy + dy * end })
      }
    } else if (b.kind === 'chain') {
      // primaries: the picked target, then (twin electrodes) the next best distinct targets in range
      const primaries: Enemy[] = [t]
      const n = Math.max(1, Math.round(b.multishot))
      if (n > 1) {
        const r = this.range(u)
        const extra = this.enemies
          .filter((e) => e !== t && this.targetable(u, e) && this.inReach(u, e, r))
          .sort((a2, c) => c.dist - a2.dist || a2.id - c.id)
        primaries.push(...extra.slice(0, n - 1))
      }
      const hit = new Set<number>()
      for (const p0 of primaries) {
        // CRYO + ARC synergy (06장): slowed primary target -> extra jumps
        const jumps = b.chain + (p0.slow > 0 ? b.chainSynergy : 0)
        const pts = [u.x, u.y - 0.25, p0.x, p0.y]
        hit.add(p0.id)
        let d = dmg
        let cur = p0
        if (b.burstRadius > 0) {
          for (const e of this.enemies)
            if (e.alive && e !== p0 && (e.x - p0.x) ** 2 + (e.y - p0.y) ** 2 <= b.burstRadius ** 2) this.hitWith(u, e, dmg * b.burstMul)
          this.events.push({ e: 'burst', x: p0.x, y: p0.y, r: b.burstRadius })
        }
        this.hitWith(u, p0, d, undefined, undefined, true)
        for (let j = 0; j < jumps; j++) {
          let next: Enemy | undefined
          let bd = b.chainRange * b.chainRange
          for (const e of this.enemies) {
            if (hit.has(e.id) || !this.targetable(u, e)) continue
            const d2 = (e.x - cur.x) ** 2 + (e.y - cur.y) ** 2
            if (d2 <= bd) {
              bd = d2
              next = e
            }
          }
          if (!next) break
          d *= b.chainFalloff
          hit.add(next.id)
          pts.push(next.x, next.y)
          this.hitWith(u, next, d)
          cur = next
        }
        this.events.push({ e: 'chain', pts })
      }
    }
  }

  /** One hit from a unit: on-hit upgrades (focus fire, mark, sticky rounds), then damage. */
  private hitWith(u: Unit | undefined, e: Enemy, amount: number, dtype?: DamageType, armorPen?: number, first = false) {
    if (!e.alive) return
    let dmg = amount
    if (u) {
      const s = u.stats
      const now = this.time
      if (s.healthyBonus > 0 && e.hp >= e.maxHp * 0.5) dmg *= 1 + s.healthyBonus
      if (s.shieldStrip > 0 && e.shield > 0) e.shield -= e.shield * s.shieldStrip
      if (s.shred > 0) {
        e.shred = Math.max(e.shredUntil > now ? e.shred : 0, s.shred)
        e.shredUntil = now + s.shredTime
      }
      if (s.knockback > 0 && (first || s.knockbackAll) && !e.def.boss && (s.knockbackAll || e.def.armor === 0)) {
        e.dist = Math.max(0, e.dist - s.knockback)
        this.map.posAt(e.dist, e)
      }
      if (s.dotDps > 0) {
        e.dotUntil = now + s.dotTime
        e.dotDps = Math.max(e.dotUntil > now ? e.dotDps : 0, s.dotDps)
        e.dotSrc = u.id
        e.dotBurst = s.dotBurst
        e.dotBurstRadius = s.dotBurstRadius
      }
      if (s.revealTime > 0) e.revealUntil = Math.max(e.revealUntil, now + s.revealTime)
      if (s.jailBelow > 0 && e.hp <= e.maxHp * s.jailBelow && now >= e.rootReadyAt) {
        e.rootUntil = now + (e.def.boss ? 0 : s.jailTime)
        e.rootReadyAt = now + s.jailTime + 1
        e.vulnUntil = now + s.jailTime
        e.vuln = s.jailVuln
      }
      if (u.buffs.bonusElectric > 0 && !this.blocked(u)) this.damage(e, u.buffs.bonusElectric, 'electric', 0, u, true)
      if (!e.alive) return
      // CRYO C3 cooling tower: allies' hits chill for 0.6 s
      if (u.buffs.chill > 0 && !this.blocked(u) && u.buffs.chill >= e.slow) {
        e.slow = u.buffs.chill
        e.slowUntil = Math.max(e.slowUntil, now + 0.6)
      }
      if (u.odUntil > now && u.odEnergy) dtype = 'energy'
      if (s.focusStep > 0) {
        if (u.focusId === e.id) u.focusStacks = Math.min(s.focusMax, u.focusStacks + 1)
        else {
          u.focusId = e.id
          u.focusStacks = 0
        }
        dmg *= 1 + s.focusStep * u.focusStacks
      }
      if (s.markDuration > 0) {
        e.markUntil = Math.max(e.markUntil, this.time + s.markDuration)
        e.markBonus = Math.max(e.markBonus, s.markBonus)
        e.markSpread = Math.max(e.markSpread, s.markSpread)
      }
      if (s.rootTime > 0 && this.time >= e.rootReadyAt) {
        e.rootUntil = this.time + (e.def.boss ? s.rootBoss : s.rootTime)
        e.rootReadyAt = this.time + s.rootCooldown
      }
    }
    this.damage(e, dmg, dtype ?? u?.stats.damageType ?? 'kinetic', armorPen ?? u?.stats.armorPen ?? 0, u)
  }

  private projectileStep() {
    for (const p of this.projectiles) {
      if (!p.alive) continue
      const t = this.enemies.find((e) => e.id === p.target && e.alive)
      if (t) {
        p.tx = t.x
        p.ty = t.y
      }
      const dx = p.tx - p.x
      const dy = p.ty - p.y
      const d = Math.hypot(dx, dy)
      const stepLen = p.speed * DT
      const hitR = t ? t.def.radius : 0.05
      if (d <= stepLen + hitR) {
        p.alive = false
        if (t) this.hitWith(this.units.find((u) => u.id === p.owner), t, p.damage, p.dtype, p.armorPen)
        continue
      }
      p.x += (dx / d) * stepLen
      p.y += (dy / d) * stepLen
    }
  }

  /** Damage with type coefficients (design.md 2-1). Shield first, overflow to the body. */
  damage(e: Enemy, amount: number, dtype: DamageType, armorPen: number, src?: Unit, quiet = false) {
    if (!e.alive || amount <= 0) return
    let raw = amount * (this.marked(e) ? 1 + e.markBonus : 1)
    if (dtype === 'electric' && e.vulnUntil > this.time) raw *= 1 + e.vuln
    if (dtype === 'kinetic' && e.brittleUntil > this.time && e.slow > 0) raw *= 1 + e.brittle
    if (e.plate && e.def.boss_ && ((e.plate === 1 && dtype === 'kinetic') || (e.plate === 2 && dtype === 'energy'))) raw *= 1 - e.def.boss_.plateResist
    let dealt = 0
    let onShield = false
    if (e.shield > 0) {
      onShield = true
      const k = SHIELD_COEF[dtype] * (src && src.stats.damageType === dtype ? src.stats.shieldMul : 1) * (1 + e.inField)
      const eff = raw * k
      if (eff <= e.shield) {
        e.shield -= eff
        dealt += eff
        raw = 0
      } else {
        dealt += e.shield
        raw = (eff - e.shield) / k
        e.shield = 0
      }
    }
    if (raw > 0) {
      let k = 1
      if (e.def.armor > 0) {
        const armor = Math.max(0, e.def.armor - (e.shredUntil > this.time ? e.shred : 0))
        if (dtype === 'kinetic') k = 1 - armor * (1 - armorPen)
        else if (dtype === 'explosive') k = 1.1
      }
      const body = Math.min(e.hp, raw * k)
      e.hp -= raw * k
      dealt += body
    }
    e.lastHit = this.time
    if (src) src.damage += dealt
    if (!quiet) this.events.push({ e: 'hit', x: e.x, y: e.y, dtype, shield: onShield })
    if (e.hp <= 0) this.kill(e, src)
  }

  private kill(e: Enemy, src?: Unit) {
    e.alive = false
    const reward = Math.round(e.def.reward * this.rewardMul(e.wave))
    this.credits += reward
    const st = this.statFor(e.wave)
    if (st) {
      st.income += reward
      st.kills++
    }
    for (const c of this.units)
      if (c.def.commander) {
        if (e.def.boss && !e.def.attached) this.gainXp(c, c.def.commander.xpBoss)
        if ((e.x - c.x) ** 2 + (e.y - c.y) ** 2 <= this.range(c) ** 2) this.gainXp(c, c.def.commander.xpKill)
      }
    if (src) {
      src.kills++
      if (src.stats.energyPerKill > 0) this.addEnergy(src.stats.energyPerKill)
      // OVERCLOCK A4 frenzy: a buffed unit that kills fires faster for 1 s
      if (this.frenzyOf(src) > 0) src.frenzyUntil = this.time + 1
      // REACTOR A4: kills during overdrive refund energy
      if (src.odUntil > this.time) {
        const sup = this.units.find((x) => x.id === src.odSupplier)
        if (sup && sup.stats.odEnergyOnKill > 0) this.addEnergy(sup.stats.odEnergyOnKill)
      }
    }
    if (e.slow > 0) {
      for (const c of this.units) {
        // CRYO C2: credits for slowed kills (once per kill, best CRYO)
        if (c.stats.creditPerSlowKill > 0 && (e.x - c.x) ** 2 + (e.y - c.y) ** 2 <= (this.range(c) + 1) ** 2) {
          this.credits += c.stats.creditPerSlowKill
          break
        }
      }
      // CRYO C4 contagion: the chill spreads to neighbours
      const spread = Math.max(0, ...this.units.map((c) => c.stats.contagion))
      if (spread > 0)
        for (const o of this.enemies)
          if (o.alive && o !== e && (o.x - e.x) ** 2 + (o.y - e.y) ** 2 <= spread * spread && e.slow >= o.slow) {
            o.slow = e.slow
            o.slowUntil = this.time + 1.5
          }
    }
    this.events.push({ e: 'death', x: e.x, y: e.y, enemy: e.def.id, reward })
    // overload (ARC B4): an enemy dying while it burns discharges around it
    if (e.dotUntil > this.time && e.dotBurst > 0) {
      const burner = this.units.find((x) => x.id === e.dotSrc)
      for (const o of this.enemies)
        if (o.alive && o !== e && (o.x - e.x) ** 2 + (o.y - e.y) ** 2 <= e.dotBurstRadius ** 2) this.damage(o, e.dotBurst, 'electric', 0, burner)
      this.events.push({ e: 'burst', x: e.x, y: e.y, r: e.dotBurstRadius })
    }
    // mark spread (SENTINEL B4): the mark jumps to the nearest enemy within the radius
    if (this.marked(e) && e.markSpread > 0) {
      let best: Enemy | undefined
      let bd = e.markSpread * e.markSpread
      for (const o of this.enemies) {
        if (!o.alive || o === e) continue
        const d2 = (o.x - e.x) ** 2 + (o.y - e.y) ** 2
        if (d2 <= bd) {
          bd = d2
          best = o
        }
      }
      if (best) {
        best.markUntil = e.markUntil
        best.markBonus = Math.max(best.markBonus, e.markBonus)
        best.markSpread = Math.max(best.markSpread, e.markSpread)
      }
    }
    if (e.def.split) {
      const child = this.data.enemies.get(e.def.split.into)!
      for (let k = 0; k < e.def.split.count; k++) this.spawn(child, e.wave, Math.max(0, e.dist - 0.25 * k))
    }
    this.enemyGone(e)
  }

  private enemyGone(e: Enemy) {
    const w = this.active.find((a) => a.index === e.wave)
    if (w) w.alive--
  }

  private cleanup() {
    if (this.enemies.some((e) => !e.alive)) this.enemies = this.enemies.filter((e) => e.alive)
    if (this.projectiles.some((p) => !p.alive)) this.projectiles = this.projectiles.filter((p) => p.alive)
  }

  private waveBookkeeping() {
    if (this.state !== 'running') return
    for (const w of this.active) {
      if (w.next >= w.spawns.length && w.alive <= 0 && !w.done) {
        w.done = true
        const bonus = this.waveBonus(w.index)
        const st = this.statFor(w.index)
        let extra = 0
        // REACTOR C path (송전 사업): per wave credits, bonus share, clean-wave contract; diminishing by order
        for (const u of this.units) {
          const s2 = u.stats
          if (u.def.base.kind !== 'reactor') continue
          const perfect = (st?.coreDamage ?? 0) === 0
          const v = s2.waveCredits + bonus * s2.waveBonusMul + (perfect ? s2.perfectCredits : s2.imperfectCredits)
          if (v > 0) {
            const got = Math.round(v * this.econShare(u))
            extra += got
            this.events.push({ e: 'economy', credits: got, source: u.id })
          }
        }
        this.credits += bonus + extra
        if (st) st.income += bonus + extra
        for (const u of this.units) if (u.def.commander) this.gainXp(u, u.def.commander.xpWave)
        this.events.push({ e: 'waveClear', wave: w.index, bonus })
      }
    }
    this.active = this.active.filter((w) => !w.done)
    if (!this.active.length) {
      if (this.wave >= this.totalWaves) {
        this.state = 'won'
        this.events.push({ e: 'end', won: true })
      } else this.state = 'build'
    }
  }

  // ------------------------------------------------------------------ replay & hash

  /** Re-run a command log on a fresh sim up to `untilTick` (resume, determinism tests). */
  static replay(data: GameData, mapId: string, difficulty: string, log: LoggedCommand[], untilTick: number, opts: { unlockT6?: boolean } = {}): Sim {
    const s = new Sim(data, mapId, difficulty, opts)
    let i = 0
    while (s.tick < untilTick && s.state !== 'won' && s.state !== 'lost') {
      while (i < log.length && log[i].tick === s.tick) s.command(log[i++].cmd)
      s.step()
      s.events.length = 0
    }
    while (i < log.length && log[i].tick === s.tick) s.command(log[i++].cmd)
    return s
  }

  /** FNV-1a over the observable state. */
  hash(): string {
    let h = 0x811c9dc5
    const mix = (n: number) => {
      const v = Math.round(n * 1e4) | 0
      h ^= v & 0xff
      h = Math.imul(h, 0x01000193)
      h ^= (v >>> 8) & 0xffffff
      h = Math.imul(h, 0x01000193)
    }
    mix(this.tick)
    mix(this.credits)
    mix(this.core)
    mix(this.wave)
    for (const e of this.enemies) {
      mix(e.id)
      mix(e.dist)
      mix(e.hp)
      mix(e.shield)
    }
    for (const u of this.units) {
      mix(u.id)
      mix(u.damage)
      mix(u.cooldown)
      for (const l of u.levels) mix(l)
      if (u.def.commander) {
        mix(u.level)
        mix(u.xp)
        mix(u.x)
        mix(u.y)
      }
    }
    return (h >>> 0).toString(16).padStart(8, '0')
  }
}
