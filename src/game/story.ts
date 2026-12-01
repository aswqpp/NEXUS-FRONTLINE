// Story director (story.md §8-9): turns simulation events into radio lines, GENESIS
// broadcasts, new-enemy cards and log unlocks. Pure: no DOM, no clock, so the same
// rules run headless in tests. The battle screen decides how and when to show them.

import type { GameData, StoryEntry, StoryTrigger } from '../sim/data.ts'
import type { Sim, SimEvent } from '../sim/sim.ts'

export const SPEAKER_NAME: Record<string, string> = { leon: '레온', han: '한서진', maru: 'MARU', genesis: 'GENESIS' }

export type StoryOut =
  | { kind: 'radio'; entry: StoryEntry; text: string }
  | { kind: 'broadcast'; entry: StoryEntry; text: string }
  | { kind: 'card'; entry: StoryEntry; enemy: string }
  | { kind: 'unlock'; entry: StoryEntry }

/** The weak boss is the wave-10 boss, the full one the wave-20 boss: find a boss's wave from the wave table. */
function bossWave(sim: Sim, enemy: string): number {
  const i = sim.waveSet.waves.findIndex((w) => w.groups.some((g) => g.enemy === enemy))
  return i + 1
}

export class StoryDirector {
  readonly entries: StoryEntry[]
  /** every entry fires at most once per battle */
  private fired = new Set<string>()
  /** reactive radio: one per wave (decisions D-62) */
  private reactiveWave = -1
  private seenEnemies = new Set<string>()
  private evolvedTiers = new Set<number>()
  private coreDamage = 0
  private ended = false
  /** log ids this player already has (unlocks fire only for new ones) */
  private owned: Set<string>

  constructor(
    data: GameData,
    private sim: Sim,
    opts: { chapter?: number; ownedLogs?: Iterable<string>; difficulty?: string } = {},
  ) {
    this.entries = data.story.filter((e) => e.chapter === (opts.chapter ?? 1))
    this.owned = new Set(opts.ownedLogs ?? [])
    this.difficulty = opts.difficulty ?? 'normal'
  }

  private difficulty: string

  /** Feed the events of one or more simulation steps; returns what the screen should show. */
  observe(events: readonly SimEvent[]): StoryOut[] {
    const out: StoryOut[] = []
    const s = this.sim
    const fire = (pred: (t: StoryTrigger) => boolean, channel?: string) => {
      for (const e of this.entries) {
        if (!e.trigger || this.fired.has(e.id) || (channel && e.channel !== channel) || !pred(e.trigger)) continue
        if (e.channel === 'radio' && e.reactive) {
          if (this.reactiveWave === s.wave) continue
          this.reactiveWave = s.wave
        }
        this.fired.add(e.id)
        if (e.channel === 'radio') out.push({ kind: 'radio', entry: e, text: e.text })
        else if (e.channel === 'broadcast') out.push({ kind: 'broadcast', entry: e, text: this.fill(e.text) })
      }
    }
    for (const ev of events) {
      switch (ev.e) {
        case 'waveStart':
          fire((t) => t.type === 'waveStart' && t.wave === ev.wave)
          break
        case 'leak':
          this.coreDamage += ev.damage
          break
        case 'upgraded':
          if (!this.evolvedTiers.has(ev.tier)) {
            this.evolvedTiers.add(ev.tier)
            fire((t) => t.type === 'unitEvolved' && t.tier === ev.tier)
          }
          break
        case 'overdrive':
          fire((t) => t.type === 'firstEvent' && t.event === 'overdrive')
          break
        case 'overheat':
          fire((t) => t.type === 'firstEvent' && t.event === 'overheat')
          break
        case 'bossPhase':
          fire((t) => t.type === 'bossPhase' && t.phase === ev.phase)
          break
        case 'placed':
          if (s.units.find((u) => u.id === ev.unit)?.def.commander) fire((t) => t.type === 'commander' && t.action === 'placed')
          break
        case 'moved':
          fire((t) => t.type === 'commander' && t.action === 'moved')
          break
        case 'levelUp':
          fire((t) => t.type === 'commanderLevel' && t.level === ev.level)
          break
        case 'strike':
          fire((t) => t.type === 'abilityUsed' && t.ability === 'strike')
          break
        case 'beacon':
          fire((t) => t.type === 'abilityUsed' && t.ability === 'beacon')
          break
        case 'death': {
          const def = s.data.enemies.get(ev.enemy)
          if (def?.boss && !def.attached) {
            const w = bossWave(s, ev.enemy)
            fire((t) => t.type === 'bossKilled' && t.wave === w)
            out.push(...this.unlocks((u) => u.type === 'bossKilled' && u.wave === w))
          }
          break
        }
        case 'end':
          if (this.ended) break
          this.ended = true
          fire((t) => t.type === (ev.won ? 'mapCleared' : 'mapFailed'))
          if (ev.won)
            out.push(
              ...this.unlocks(
                (u) =>
                  u.type === 'mapCleared' ||
                  (u.type === 'mastery' && this.coreDamage <= u.coreDamageMax) ||
                  (u.type === 'difficultyCleared' && u.difficulty === this.difficulty),
              ),
            )
          break
      }
    }
    // core thresholds: "below 1" = first damage
    const frac = s.core / s.coreMax
    fire((t) => t.type === 'coreDamaged' && frac < t.below && (t.below < 1 || frac < 1))
    // first sight of an enemy type (boss arrival broadcasts)
    for (const e of s.enemies)
      if (!this.seenEnemies.has(e.def.id)) {
        this.seenEnemies.add(e.def.id)
        fire((t) => t.type === 'enemyFirstSeen' && t.enemy === e.def.id)
      }
    // new-enemy cards: shown before the wave that brings the type, while it can be started
    if (s.canStartWave && s.wave < s.totalWaves) {
      const next = new Set(s.waveSet.waves[s.wave].groups.map((g) => g.enemy))
      for (const e of this.entries)
        if (e.channel === 'card' && e.trigger?.type === 'nextWaveHas' && !this.fired.has(e.id) && next.has(e.trigger.enemy)) {
          this.fired.add(e.id)
          out.push({ kind: 'card', entry: e, enemy: e.trigger.enemy })
        }
    }
    return out
  }

  private unlocks(pred: (u: NonNullable<StoryEntry['unlock']>) => boolean): StoryOut[] {
    const out: StoryOut[] = []
    for (const e of this.entries)
      if (e.channel === 'log' && e.unlock && !this.owned.has(e.id) && pred(e.unlock)) {
        this.owned.add(e.id)
        out.push({ kind: 'unlock', entry: e })
      }
    return out
  }

  /** {pct}: evacuation %, {demand}: grid demand drop = evacuation × 2.1% (story.md 8-7). */
  fill(text: string): string {
    const ev = this.sim.evacuation()
    return text.replace('{pct}', String(Math.round(ev * 100))).replace('{demand}', (ev * 2.1).toFixed(1))
  }

  /** Core damage this battle, for the mastery unlock and the result screen. */
  get damageTaken() {
    return this.coreDamage
  }
}

/** What the player lacked against an enemy type (story.md 8-9: the counter family). */
const LACKING: Record<string, string> = {
  r07: '화력',
  r11: '감속',
  h02: '장갑 관통',
  s04: '전기',
  v09: '탐지',
  m03: '범위',
  m03b: '범위',
  d01: '범위',
  w00w: '생산구 우선 공격',
  w00: '생산구 우선 공격',
  w00pw: '생산구 우선 공격',
  w00p: '생산구 우선 공격',
}

/** Retry summary: "웨이브 {w}, {적 유형}에게 코어 손상의 {pct}%. {부족 계열} 계열이 부족했다." */
export function defeatSummary(sim: Sim): string | null {
  let total = 0
  let top = ''
  let topDmg = 0
  for (const [id, d] of sim.coreHitsBy) {
    total += d
    if (d > topDmg) {
      topDmg = d
      top = id
    }
  }
  if (!total) return null
  const def = sim.data.enemies.get(top)!
  const name = def.boss ? '현장 감독기' : def.type
  return `웨이브 ${sim.wave}, ${name}에게 코어 손상의 ${Math.round((100 * topDmg) / total)}%. ${LACKING[top] ?? '화력'} 계열이 부족했다.`
}
