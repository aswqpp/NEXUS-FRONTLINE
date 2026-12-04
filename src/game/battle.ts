// Battle screen controller: owns the sim, the fixed-step loop, the DOM HUD/rail/
// selection panel and all touch input (03장 gesture table).

import { BattleView } from '../render/battleView.ts'
import { C, MAT } from '../render/palette.ts'
import type { GameData, PathId, UnitDef } from '../sim/data.ts'
import { DT, PRIORITIES, Sim, type Command, type LoggedCommand, type Priority, type Unit } from '../sim/sim.ts'
import { clearBattle, loadProgress, saveBattle, saveProgress, type BattleSave, type Progress } from './save.ts'
import { showLogs } from './logs.ts'
import { SPEAKER_NAME, StoryDirector, defeatSummary, type StoryOut } from './story.ts'
import type { StoryEntry } from '../sim/data.ts'

const PRIO_LABEL: Record<Priority, string> = { first: '선두', last: '마지막', strong: '강한 적', close: '가까운 적' }
const ROLE_LABEL = { attack: '공격', control: '제어', support: '지원', commander: '지휘' } as const
const DTYPE_LABEL = { kinetic: '운동', energy: '에너지', electric: '전기', explosive: '폭발' } as const
const TIER_NAME = ['PROTOTYPE', 'ENHANCED', 'ADVANCED', 'MK-II EVOLUTION', 'SPECIALIZED', 'APEX EVOLUTION', 'SINGULARITY']
const PATH_LABEL: Record<PathId, string> = { A: '화력', B: '제어', C: '유틸리티' }
const STACK_NTH: Record<number, string> = { 0.6: '2번째', 0.3: '3번째' }
// 24pt grid, 1.5pt stroke, straight lines and 45° only (2-5)
const LOCK_SVG = '<svg class="ico" viewBox="0 0 24 24"><path d="M7 11V7l2-2h6l2 2v4M5 11h14v9H5zM12 14v3"/></svg>'

const ICON = {
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 5l7 7-7 7"/></svg>',
}

const DRAG_START = 16 // pt of horizontal travel before a rail press becomes a placement drag
const LIFT = 64 // drag preview floats this far above the finger
const LONG_TAP = 8 // pt of travel that still counts as a tap
const LONG_PRESS = 500 // ms a finger rests before the codex card opens (03장)
const RADIO_SECS = 4 // story.md 8-4
const BROADCAST_SECS = 6

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  if (html) e.innerHTML = html
  return e
}

/** Commander targeting: a path point for 연안 포격, a free cell for 이동. Tap sets, confirm acts. */
type Aim = { kind: 'strike' | 'move'; unit: number; cx: number; cy: number; has: boolean }
type Placement = { unit: string; mode: 'drag' | 'tap'; cx: number; cy: number; has: boolean; pointer?: number }

export class Battle {
  readonly data: GameData
  sim: Sim
  readonly view = new BattleView()
  speed = 1
  paused = false
  private placement: Placement | null = null
  private aim: Aim | null = null
  /** aborts every window/document listener when the screen is left */
  private life = new AbortController()
  private alive = true
  /** called when the player leaves the battle for the hangar */
  onExit: (() => void) | null = null
  // story (story.md 8): director + what is on screen now
  private story!: StoryDirector
  private progress: Progress = loadProgress()
  private radioQ: { who: string; text: string }[] = []
  private radioEl: HTMLElement | null = null
  private radioUntil = 0
  private bcEl: HTMLElement | null = null
  private bcUntil = 0
  private cardEl: HTMLElement | null = null
  private cardEnemy = ''
  private codexEl: HTMLElement | null = null
  private newLogs: StoryEntry[] = []
  private selected: number | null = null
  private sellArmed: { id: number; until: number } | null = null
  private filters = new Set(['attack', 'control', 'support'])
  private last = 0
  private acc = 0
  private ended = false

  // DOM
  private root!: HTMLElement
  private mapEl!: HTMLElement
  private mapui!: HTMLElement
  private hud: Record<string, HTMLElement> = {}
  private railBtns = new Map<string, HTMLButtonElement>()
  private sel!: HTMLElement
  private overlay!: HTMLElement
  private banner: HTMLElement | null = null
  private reasonEl: HTMLElement | null = null
  private confirmEl: HTMLButtonElement | null = null
  private hudCache: Record<string, string> = {}
  /** wall-clock ms (since the battle started) for each accepted command: think time for playtests */
  private cmdMs: number[] = []
  private startMs = performance.now()
  private pausedMs = 0
  private pauseStart = 0
  dataHash = ''

  private resumed: boolean
  private resumeTick = 0
  private seen = new Set<string>()

  constructor(data: GameData, opts: { resume?: BattleSave | null; dataHash?: string } = {}) {
    this.data = data
    this.dataHash = opts.dataHash ?? ''
    const r = opts.resume
    this.resumed = !!r
    this.resumeTick = r?.tick ?? 0
    this.sim = r ? Sim.replay(data, r.map, r.difficulty, r.log as LoggedCommand[], r.tick) : new Sim(data, 'neon_district', 'normal')
    this.sim.events.length = 0
    this.story = new StoryDirector(data, this.sim, { ownedLogs: this.progress.logs })
  }

  async mount(root: HTMLElement) {
    this.root = root
    root.id = 'app'
    root.innerHTML = ''
    this.buildHud()
    this.mapEl = h('div', { id: 'map' })
    this.mapui = h('div', { id: 'mapui' })
    this.buildRail()
    this.sel = h('section', { id: 'sel', class: 'panel' })
    this.overlay = h('div', { id: 'overlay' })
    root.append(this.mapEl, this.sel, this.overlay)
    await this.view.init(this.mapEl, this.sim)
    this.mapEl.append(this.mapui)
    this.bindMapInput()
    this.bindRailInput()
    window.addEventListener('resize', () => this.view.clampCam(), { signal: this.life.signal })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && !this.ended) {
        this.setPaused(true)
        this.persist()
      }
    }, { signal: this.life.signal })
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.cancelAim() || this.cancelPlacement() || this.setPaused(!this.paused)
    }, { signal: this.life.signal })
    this.last = performance.now()
    requestAnimationFrame(this.frame)
    if (this.resumed) this.setPaused(true)
  }

  // ------------------------------------------------------------------ DOM build

  private buildHud() {
    const hud = h('header', { id: 'hud' })
    hud.innerHTML = `
      <div class="hud-group">
        <div class="stat"><span class="lbl">WAVE</span><b id="h-wave" class="big"></b></div>
        <div class="stat"><span class="lbl">CORE</span><b id="h-core"></b><i class="corebar" id="h-corebar"><i></i></i></div>
      </div>
      <div class="hud-group hud-c">
        <div class="stat"><span class="lbl">CREDITS</span><b id="h-cr" class="big"></b></div>
        <div class="stat"><span class="lbl">ENERGY</span><b id="h-en"></b></div>
        <div class="stat"><span class="lbl">NEXT</span><b id="h-next" class="dim"></b></div>
      </div>
      <div class="hud-r">
        <button class="btn primary" id="b-wave"></button>
        <button class="btn sq mono" id="b-speed" aria-label="속도"></button>
        <button class="btn sq" id="b-pause" aria-label="일시정지">${ICON.pause}</button>
      </div>`
    this.root.append(hud)
    for (const id of ['h-wave', 'h-core', 'h-corebar', 'h-cr', 'h-en', 'h-next', 'b-wave', 'b-speed', 'b-pause'])
      this.hud[id] = hud.querySelector(`#${id}`)!
    this.hud['b-wave'].addEventListener('click', () => {
      if (this.cmd({ t: 'wave' })) this.update(true)
    })
    this.hud['b-speed'].addEventListener('click', () => {
      this.speed = (this.speed % 3) + 1
      this.view.fxDensity = [1, 0.5, 0.25][this.speed - 1]
      this.update(true)
    })
    this.hud['b-pause'].addEventListener('click', () => this.setPaused(true))
  }

  private buildRail() {
    const rail = h('aside', { id: 'rail' })
    const filters = h('div', { class: 'filters' })
    for (const role of ['attack', 'control', 'support'] as const) {
      const used = [...this.data.units.values()].some((u) => u.role === role)
      if (!used) continue // no button for a category with nothing in it
      const b = h('button', { 'aria-pressed': 'true' }, ROLE_LABEL[role])
      b.addEventListener('click', () => {
        if (this.filters.has(role) && this.filters.size > 1) this.filters.delete(role)
        else this.filters.add(role)
        b.setAttribute('aria-pressed', String(this.filters.has(role)))
        this.update(true)
      })
      filters.append(b)
    }
    rail.append(filters)
    const order = ['commander', 'attack', 'control', 'support']
    const defs = [...this.data.units.values()].sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.cost - b.cost)
    for (const def of defs) {
      const b = h('button', { class: 'ubtn', 'data-id': def.id, 'aria-label': def.name })
      const cv = document.createElement('canvas')
      drawUnitIcon(cv, def)
      b.append(cv, h('span', { class: 'code' }, def.name), h('span', { class: 'price' }, String(def.cost)))
      this.railBtns.set(def.id, b)
      rail.append(b)
    }
    this.root.append(rail)
  }

  private cmd(c: Command): boolean {
    const ok = this.sim.command(c)
    if (ok) {
      this.cmdMs.push(Math.round(performance.now() - this.startMs))
      this.persist()
    }
    return ok
  }

  /** Save for "이어하기": the command log replays to this exact tick (decisions D-67). */
  persist() {
    const s = this.sim
    if (this.ended || s.state === 'won' || s.state === 'lost' || !s.log.length) return
    saveBattle({ v: 1, dataHash: this.dataHash, map: s.map.def.id, difficulty: 'normal', log: s.log, tick: s.tick, wave: s.wave, core: s.core, savedAt: new Date().toISOString() })
    this.saveSeen()
  }

  private saveSeen() {
    let changed = false
    for (const id of this.seen)
      if (!this.progress.seen.includes(id)) {
        this.progress.seen.push(id)
        changed = true
      }
    if (changed) saveProgress(this.progress)
  }

  /** Playtest record (docs/balance.md §5): replayable command log + think times. */
  record() {
    const s = this.sim
    return {
      format: 'nexus-frontline-playtest',
      version: 1,
      dataHash: this.dataHash,
      map: s.map.def.id,
      difficulty: 'normal',
      endTick: s.tick,
      hash: s.hash(),
      result: { state: s.state, core: s.core, wave: s.wave, evacuation: s.evacuation() },
      log: s.log,
      cmdMs: this.cmdMs,
      pausedMs: Math.round(this.pausedMs),
      speedAtEnd: this.speed,
      viewport: [window.innerWidth, window.innerHeight],
      recordedAt: new Date().toISOString(),
    }
  }

  private download() {
    const blob = new Blob([JSON.stringify(this.record(), null, 1)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `playtest-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  private warn: { text: string; until: number } | null = null
  private bossEl: HTMLElement | null = null

  /** Boss telegraphs into the HUD warning line (09장: text + ground marker + sound). */
  private onEvents() {
    const t = this.sim.time
    for (const ev of this.sim.events) {
      if (ev.e === 'bossWarn') {
        const label = ev.kind === 'plate' ? '장갑 전환' : ev.kind === 'drones' ? '드론 생산' : '교란 펄스'
        this.warn = { text: label, until: t + ev.secs }
      } else if (ev.e === 'disrupt') this.warn = { text: `교란 — 강화 정지 ${ev.blocked}기${ev.absorbed ? `, 차폐 ${ev.absorbed}기` : ''}`, until: t + 2 }
      else if (ev.e === 'bossPhase') this.warn = { text: ['', '', '2단계 — 생산구 가동', '3단계 — 교란, 이동 속도 +30%'][ev.phase] ?? '', until: t + 2.5 }
    }
  }

  private updateBossBar() {
    const b = this.sim.boss
    if (!b) {
      this.bossEl?.remove()
      this.bossEl = null
      return
    }
    if (!this.bossEl) {
      this.bossEl = h('div', { id: 'bossbar', class: 'panel' })
      this.bossEl.innerHTML = `<div class="bb-top"><span class="lbl">${b.def.code} ${b.def.name}</span><span class="bb-ph lbl"></span><span class="bb-pl"></span></div>
        <div class="bb-bar"><i></i><b style="left:60%"></b><b style="left:30%"></b></div>`
      this.mapui.append(this.bossEl)
    }
    const frac = Math.max(0, b.hp / b.maxHp)
    ;(this.bossEl.querySelector('.bb-bar > i') as HTMLElement).style.width = `${frac * 100}%`
    const ph = `${b.phase}단계 / ${b.def.boss_!.phases}`
    const phEl = this.bossEl.querySelector('.bb-ph')!
    if (phEl.textContent !== ph) phEl.textContent = ph
    const port = this.sim.enemies.find((e) => e.id === b.portId && e.alive)
    // one line: the warning (with countdown) replaces the plate/port status while it runs
    const w = this.warn && this.warn.until > this.sim.time ? `${this.warn.text} ${Math.max(0, this.warn.until - this.sim.time).toFixed(1)}s` : ''
    const pl = w || `${b.plate === 1 ? '운동' : '에너지'} 장갑 −50%${port ? ' · 생산구' : ' · 생산구 파괴'}`
    const plEl = this.bossEl.querySelector('.bb-pl') as HTMLElement
    if (plEl.textContent !== pl) plEl.textContent = pl
    plEl.classList.toggle('warn', !!w)
  }

  // ------------------------------------------------------------------ loop

  private frame = (now: number) => {
    if (!this.alive) return // a frame queued before destroy()
    const dtReal = Math.min(0.1, (now - this.last) / 1000)
    this.last = now
    if (!this.paused && !this.ended) {
      this.acc += dtReal * this.speed
      let steps = 0
      while (this.acc >= DT && steps < 12) {
        this.sim.step()
        this.view.pushEvents(this.sim.events)
        this.onEvents()
        this.onStory(this.story.observe(this.sim.events))
        if (this.sim.events.some((e) => e.e === 'waveClear')) this.persist()
        for (const e of this.sim.enemies) this.seen.add(e.def.id)
        this.sim.events.length = 0
        this.acc -= DT
        steps++
        if (this.sim.state === 'won' || this.sim.state === 'lost') break
      }
      if (steps === 12) this.acc = 0
      if (this.sim.state === 'won' || this.sim.state === 'lost') this.finish()
    }
    if (this.selected !== null && !this.sim.units.some((u) => u.id === this.selected)) this.select(null)
    this.view.render(this.paused ? 0 : dtReal * this.speed)
    this.update(false)
    this.storyUi(now)
    if (this.alive) requestAnimationFrame(this.frame)
  }

  /** Refresh DOM text only where it changed. */
  private update(force: boolean) {
    const s = this.sim
    const set = (id: string, text: string) => {
      if (!force && this.hudCache[id] === text) return
      this.hudCache[id] = text
      this.hud[id].textContent = text
    }
    set('h-wave', `${s.wave} / ${s.totalWaves}`)
    set('h-core', String(Math.ceil(s.core)))
    const hurt = s.core < s.coreMax
    this.hud['h-core'].classList.toggle('hurt', hurt)
    this.hud['h-corebar'].classList.toggle('hurt', hurt)
    ;(this.hud['h-corebar'].firstElementChild as HTMLElement).style.width = `${(100 * s.core) / s.coreMax}%`
    set('h-cr', String(s.credits))
    set('h-next', s.wave < s.totalWaves ? `+${s.expectedIncome()}` : '—')
    set('h-en', `${Math.floor(s.energy)} / ${s.energyMax}`)
    const wb = this.hud['b-wave'] as HTMLButtonElement
    wb.disabled = !s.canStartWave
    set('b-wave', s.wave >= s.totalWaves ? '마지막 웨이브' : s.canStartWave ? (s.busy ? '다음 웨이브' : '웨이브 시작') : '진행 중')
    set('b-speed', `${this.speed}×`)
    for (const [id, b] of this.railBtns) {
      const def = this.data.units.get(id)!
      b.hidden = def.role !== 'commander' && !this.filters.has(def.role)
      const taken = !!def.commander && s.units.some((u) => u.def.commander)
      b.classList.toggle('taken', taken)
      b.disabled = taken
      const poor = !taken && s.credits < def.cost
      b.classList.toggle('poor', poor)
      b.classList.toggle('armed', this.placement?.unit === id)
      const price = taken ? '배치됨' : poor ? `${def.cost} −${def.cost - s.credits}` : String(def.cost)
      const pe = b.querySelector('.price')!
      if (pe.textContent !== price) pe.textContent = price
    }
    this.updateSelection()
    this.updateBossBar()
    if (this.sellArmed && performance.now() > this.sellArmed.until) {
      this.sellArmed = null
      this.renderSelection()
    }
    this.placeUi()
  }

  // ------------------------------------------------------------------ selection panel

  private select(id: number | null) {
    this.selected = id
    this.view.selected = id
    this.sellArmed = null
    this.renderSelection()
    this.sel.classList.toggle('open', id !== null)
  }

  private selectedUnit(): Unit | undefined {
    return this.selected === null ? undefined : this.sim.units.find((u) => u.id === this.selected)
  }

  private upGuard: Record<string, number> = {}
  private rowSig: Record<string, string> = {}

  private renderSelection() {
    const u = this.selectedUnit()
    if (!u) return
    const b = u.stats
    const sim = this.sim
    const stats: [string, string][] = []
    if (b.kind === 'pulse') {
      stats.push(['둔화', `${Math.round(b.slow * 100)}% · ${b.slowDuration}s`], ['펄스', `${sim.interval(u).toFixed(2)}s`], ['반경', `${sim.range(u).toFixed(1)}칸`])
    } else {
      const shots = b.multishot > 1 ? ` ×${b.multishot}` : ''
      stats.push(['피해', `${+b.damage.toFixed(1)}${shots} ${DTYPE_LABEL[b.damageType]}`], ['연사', `${sim.interval(u).toFixed(2)}s`], ['사거리', `${sim.range(u).toFixed(1)}칸`])
      if (b.kind === 'rail') stats.push(['관통', `${b.pierce}`])
      if (b.kind === 'chain') stats.push(['연쇄', `${b.chain}회`])
    }
    const tags: string[] = [b.elevated ? '높이 있음' : u.buffs.elevated ? '높이(공유)' : '높이 없음']
    if (b.armorPen > 0) tags.push(`장갑 관통 ${Math.round(b.armorPen * 100)}%`)
    if (sim.detects(u)) tags.push(b.detect ? '은폐 탐지' : '은폐 탐지(공유)')
    if (u.def.commander) tags.push('판매 불가')
    const cd = u.def.commander
    const tier = sim.tier(u)
    const armed = this.sellArmed?.id === u.id
    const value = sim.sellValue(u)
    const hasPaths = u.def.paths.A.length + u.def.paths.B.length + u.def.paths.C.length > 0
    const BUFF_LABEL: Record<string, string> = { range: '사거리', attackSpeed: '공격 속도', damage: '피해', cooldown: '재사용', bonusElectric: '전기 추가', chill: '냉각 탄', elevated: '고가 공격' }
    const buffs = u.buffs.list
      .filter((e) => e.type !== 'detect' && e.type !== 'elevated')
      .map((e) => {
        const src = sim.units.find((x) => x.id === e.src)
        const who = src ? `${src.def.code}-${String(src.id).padStart(2, '0')}` : ''
        const part = e.weight === 1 ? '' : e.weight === 0 ? ', 4번째 이후 무시' : `, ${STACK_NTH[e.weight] ?? ''} ${Math.round(e.weight * 100)}% 적용`
        return `${BUFF_LABEL[e.type] ?? e.type} +${Math.round(e.value * e.weight * 100)}% (${who}${part})`
      })
    if (u.odUntil > sim.time) buffs.push(`고출력 공격 속도 +${Math.round(u.odSpeed * 100)}% · 피해 +${Math.round(u.odDamage * 100)}%`)
    if (sim.attackSpeedBonus(u) >= 0.8 - 1e-9) buffs.push('공격 속도 상한 +80% 도달')
    this.sel.innerHTML = `<div class="body">
      <div class="sel-l">
        <div class="sel-name"><h2>${u.def.name}</h2><span class="lbl">${cd ? `LV ${u.level} / ${cd.maxLevel} · 지휘 기체` : `TIER ${tier} · ${TIER_NAME[tier]}`}</span></div>
        <div class="kv">${stats.map(([k, v]) => `<div><span class="lbl">${k}</span><b>${v}</b></div>`).join('')}</div>
        <div class="buffs">${tags.join(' · ')}${buffs.length ? `<br><span class="lbl">받는 강화</span> ${buffs.join(' · ')}` : ''}</div>
        ${b.kind === 'pulse' ? '' : `<div class="prio">${PRIORITIES.map((p) => `<button data-p="${p}" aria-pressed="${u.priority === p}">${PRIO_LABEL[p]}</button>`).join('')}</div>`}
      </div>
      <div class="sel-m">${cd ? this.levelTrack(u) : hasPaths ? (['A', 'B', 'C'] as PathId[]).map((p) => `<button class="up" data-path="${p}"></button>`).join('') : `<span class="lbl">${u.def.code} · ${ROLE_LABEL[u.def.role]}</span><p>${u.def.summary}</p>`}</div>
      <div class="sel-r">
        <div class="acts${u.def.commander ? ' grid2' : ''}"></div>
        <div class="kv"><div><span class="lbl">누적 피해</span><b data-live="dmg"></b></div><div><span class="lbl">처치</span><b data-live="kills"></b></div></div>
        ${cd ? '' : `<button class="btn sell${armed ? ' armed' : ''}" data-sell>${armed ? `판매 확정 +${value}` : `판매 +${value}`}</button>`}
      </div>
    </div>`
    this.rowSig = {}
    this.sel.querySelectorAll<HTMLButtonElement>('.up').forEach((btn) =>
      btn.addEventListener('click', () => {
        const path = btn.dataset.path as PathId
        // 03장: ignore the same button for 300 ms after a purchase
        if (performance.now() < (this.upGuard[path] ?? 0)) return
        if (this.cmd({ t: 'upgrade', id: u.id, path })) {
          this.upGuard[path] = performance.now() + 300
          this.renderSelection()
        }
      }),
    )
    this.sel.querySelectorAll<HTMLButtonElement>('.prio button').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.cmd({ t: 'priority', id: u.id, p: btn.dataset.p as Priority })
        this.renderSelection()
      }),
    )
    this.sel.querySelector('[data-sell]')?.addEventListener('click', () => {
      if (this.sellArmed?.id === u.id && performance.now() <= this.sellArmed.until) {
        this.cmd({ t: 'sell', id: u.id })
        this.select(null)
      } else {
        this.sellArmed = { id: u.id, until: performance.now() + 3000 }
        this.renderSelection()
      }
    })
    this.updateSelection()
  }

  /** Upgrade rows: state = icon/shape + text, never colour alone (2-3). */
  private renderUpgradeRow(btn: HTMLButtonElement, u: Unit) {
    const path = btn.dataset.path as PathId
    const st = this.sim.upgradeStatus(u, path)
    const sig = `${st.state}|${st.level}|${st.reason ?? ''}`
    if (this.rowSig[path] === sig) return
    this.rowSig[path] = sig
    const i = ['A', 'B', 'C'].indexOf(path)
    const total = u.def.paths[path].length
    const pips = Array.from({ length: total }, (_, k) => `<i class="${k < u.levels[i] ? 'on' : ''}${k === 5 ? ' t6' : ''}"></i>`).join('')
    const step = st.step
    const price =
      st.state === 'buy'
        ? `<b class="price ok">${step!.cost.toLocaleString('en-US')}</b>`
        : st.state === 'poor'
          ? `<b class="price poor">${step!.cost.toLocaleString('en-US')} <small>${st.reason!.replace(/^크레딧 부족 /, '')}</small></b>`
          : st.state === 'max'
            ? '<b class="price">최대</b>'
            : `<b class="price">${LOCK_SVG}</b>`
    const line = st.state === 'locked' || st.state === 'nodata' ? st.reason! : step ? step.text : ''
    btn.className = `up s-${st.state}`
    btn.disabled = st.state !== 'buy'
    btn.innerHTML = `<span class="pn"><span class="lbl">${path} ${PATH_LABEL[path]}</span><span class="pips">${pips}</span></span>
      <span class="nm">${step ? `${st.level + 1}. ${step.name}` : '—'}</span>${price}
      <span class="tx">${line}</span>`
  }

  private updateSelection() {
    const u = this.selectedUnit()
    if (!u) return
    const d = this.sel.querySelector('[data-live="dmg"]')
    const k = this.sel.querySelector('[data-live="kills"]')
    if (d) d.textContent = Math.round(u.damage).toLocaleString('en-US')
    if (k) k.textContent = String(u.kills)
    if (u.def.commander) {
      const sig = `${u.level}|${Math.floor(u.xp)}`
      const lt = this.sel.querySelector<HTMLElement>('.lvl')
      if (lt && lt.dataset.sig !== sig) {
        if (Number(lt.dataset.level) !== u.level) return this.renderSelection() // stats and milestones changed
        lt.dataset.sig = sig
        lt.querySelector<HTMLElement>('.xpbar i')!.style.width = `${(100 * u.xp) / Math.max(1, this.sim.xpNeed(u))}%`
        lt.querySelector('.xpn')!.textContent = u.level >= u.def.commander.maxLevel ? '최대 레벨' : `${Math.floor(u.xp)} / ${this.sim.xpNeed(u)} XP`
      }
    }
    this.sel.querySelectorAll<HTMLButtonElement>('.up').forEach((b) => this.renderUpgradeRow(b, u))
    this.renderActions(u)
  }

  private actSig = ''
  /** Right column: overdrive (REACTOR synergy) and bought abilities, with live state. */
  private renderActions(u: Unit) {
    const box = this.sel.querySelector<HTMLElement>('.acts')
    if (!box) return
    const sim = this.sim
    const acts: { key: string; label: string; ok: boolean; why: string }[] = []
    const od = sim.overdriveStatus(u)
    if (od.supplier) acts.push({ key: 'od', label: `고출력 · ${od.cost} EN`, ok: od.ok, why: od.reason ?? '10초 공격 속도·피해 상승' })
    for (const a of sim.abilitiesOf(u)) {
      const st = sim.abilityStatus(u, a.id)
      const cd = u.def.commander?.abilities.find((x) => x.id === a.id)
      const label = a.id === 'trade' ? `전력 거래 · ${a.energy} EN → ${a.params.credits} CR` : cd ? `${cd.name} · ${a.energy} EN` : a.id
      const why =
        st.reason ??
        (a.id === 'strike'
          ? `경로 ${a.params.length}칸, 폭발 ${Math.round(a.params.damage * (1 + a.params.perLevel * u.level) * a.params.mul)}`
          : a.id === 'beacon'
            ? `${a.params.time}초 코어 피해 −${Math.round(a.params.reduction * 100)}%`
            : `웨이브당 ${a.params.perWave ?? '∞'}회`)
      acts.push({ key: `ab:${a.id}`, label, ok: st.ok, why })
    }
    if (u.def.commander) {
      const mv = sim.moveStatus(u)
      acts.push({ key: 'move', label: `이동 · ${u.def.commander.moveCost} CR`, ok: mv.ok, why: mv.reason ?? '웨이브당 1회' })
    }
    const sig = acts.map((a) => `${a.key}|${a.ok}|${a.why}|${a.label}`).join(';')
    if (sig === this.actSig && box.childElementCount === acts.length) return
    this.actSig = sig
    box.innerHTML = acts
      .map((a) => `<button class="btn act" data-act="${a.key}" ${a.ok ? '' : 'disabled'}><span>${a.label}</span><small>${a.why}</small></button>`)
      .join('')
    box.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((b) =>
      b.addEventListener('click', () => {
        const k = b.dataset.act!
        if (k === 'od') this.cmd({ t: 'overdrive', id: u.id })
        else if (k === 'move' || k === 'ab:strike') return this.startAim(k === 'move' ? 'move' : 'strike', u.id)
        else this.cmd({ t: 'ability', id: u.id, ability: k.slice(3) })
        this.actSig = ''
        this.renderSelection()
      }),
    )
  }

  /** Middle column for a command unit: XP toward the next level and the four milestones. */
  private levelTrack(u: Unit): string {
    const cd = u.def.commander!
    const need = this.sim.xpNeed(u)
    const max = u.level >= cd.maxLevel
    const next = cd.milestones.find((m) => m.level > u.level)
    const rows = cd.milestones
      .map((m) => `<li class="${m.level <= u.level ? 'on' : m === next ? 'next' : ''}"><b>LV ${m.level}</b><span>${m.text}</span></li>`)
      .join('')
    return `<div class="lvl" data-level="${u.level}" data-sig="">
      <div class="xprow"><span class="lbl">경험치</span><span class="xpn mono">${max ? '최대 레벨' : `${Math.floor(u.xp)} / ${need} XP`}</span></div>
      <i class="xpbar"><i style="width:${max ? 100 : (100 * u.xp) / need}%"></i></i>
      <p class="xphint">웨이브 종료 +${cd.xpWave} · 사거리 안 처치 +${cd.xpKill} · 보스 +${cd.xpBoss} · 레벨마다 피해 +${Math.round(cd.damagePerLevel * 100)}%</p>
      <ol class="miles">${rows}</ol>
    </div>`
  }

  // ------------------------------------------------------------------ commander targeting

  private startAim(kind: Aim['kind'], unit: number) {
    this.cancelPlacement()
    this.aim = { kind, unit, cx: 0, cy: 0, has: false }
    this.view.showGrid = kind === 'move'
    this.sel.classList.remove('open') // the map needs the room; the banner sits where the panel was
    this.aimUi()
  }

  private cancelAim(): boolean {
    if (!this.aim) return false
    this.aim = null
    this.view.aim = null
    this.view.showGrid = false
    this.aimUi()
    this.sel.classList.toggle('open', this.selected !== null)
    this.actSig = ''
    this.renderSelection()
    return true
  }

  /** Whether the current aim point is valid, and why not. */
  private aimCheck(): { ok: boolean; reason?: string; from?: number; to?: number } {
    const a = this.aim!
    const s = this.sim
    const u = s.units.find((x) => x.id === a.unit)
    if (!u) return { ok: false, reason: '유닛 없음' }
    if (!a.has) return { ok: false }
    if (a.kind === 'move') return s.moveStatus(u, a.cx, a.cy)
    const st = s.abilityStatus(u, 'strike')
    if (!st.ok) return { ok: false, reason: st.reason }
    const x = a.cx + 0.5
    const y = a.cy + 0.5
    if (s.map.distToPath(x, y) > 1) return { ok: false, reason: '경로 위나 바로 옆을 지정' }
    const d0 = s.map.project(x, y)
    const half = st.def!.params.length / 2
    return { ok: true, from: Math.max(0, d0 - half), to: Math.min(s.map.length, d0 + half) }
  }

  private fireAim() {
    const a = this.aim
    if (!a || !this.aimCheck().ok) return
    const ok =
      a.kind === 'move'
        ? this.cmd({ t: 'move', id: a.unit, cx: a.cx, cy: a.cy })
        : this.cmd({ t: 'ability', id: a.unit, ability: 'strike', at: [a.cx + 0.5, a.cy + 0.5] })
    if (ok) this.cancelAim()
  }

  private aimUi() {
    const a = this.aim
    if (!a) {
      if (!this.placement) this.placeUi()
      return
    }
    const v = this.aimCheck()
    this.view.aim = a.has ? (a.kind === 'strike' ? { kind: 'strike', ok: v.ok, from: v.from ?? 0, to: v.to ?? 0 } : { kind: 'move', ok: v.ok, cx: a.cx, cy: a.cy }) : null
    if (!this.banner) {
      this.banner = h('div', { class: 'banner panel', 'data-em': 'cyan' })
      const cancel = h('button', { class: 'btn' }, '취소')
      cancel.addEventListener('click', () => (this.aim ? this.cancelAim() : this.cancelPlacement()))
      this.banner.append(h('span', { class: 'txt' }), cancel)
      this.mapui.append(this.banner)
    }
    this.banner.querySelector('.txt')!.textContent = a.kind === 'strike' ? '연안 포격 · 경로를 눌러 지점 지정' : 'KESTREL 이동 · 빈 칸을 눌러 지정'
    if (a.has && !v.ok && v.reason) {
      if (!this.reasonEl) {
        this.reasonEl = h('div', { class: 'reason panel', 'data-em': 'red' }, '<span></span>')
        this.mapui.append(this.reasonEl)
      }
      this.reasonEl.firstElementChild!.textContent = v.reason
      const [sx, sy] = this.view.toScreen(a.cx + 0.5, a.cy)
      this.reasonEl.style.left = `${sx}px`
      this.reasonEl.style.top = `${sy - 8}px`
    } else {
      this.reasonEl?.remove()
      this.reasonEl = null
    }
    if (v.ok) {
      if (!this.confirmEl) {
        this.confirmEl = h('button', { class: 'btn primary confirm' })
        this.confirmEl.addEventListener('click', () => (this.aim ? this.fireAim() : this.tryPlace()))
        this.mapui.append(this.confirmEl)
      }
      const u = this.sim.units.find((x) => x.id === a.unit)!
      this.confirmEl.textContent = a.kind === 'strike' ? `포격 · ${this.sim.abilityStatus(u, 'strike').def!.energy} EN` : `이동 · ${u.def.commander!.moveCost} CR`
      const [sx, sy] = this.view.toScreen(a.cx + 0.5, a.cy + 1)
      const below = sy + 8 + 56 < this.view.viewH - 20
      const [, top] = this.view.toScreen(0, a.cy)
      this.confirmEl.style.left = `${Math.max(80, Math.min(this.view.viewW - 80, sx))}px`
      this.confirmEl.style.top = `${below ? sy + 8 : top - 64}px`
    } else {
      this.confirmEl?.remove()
      this.confirmEl = null
    }
  }

  // ------------------------------------------------------------------ placement

  private startPlacement(unit: string, mode: Placement['mode'], pointer?: number) {
    this.select(null)
    this.placement = { unit, mode, cx: 0, cy: 0, has: false, pointer }
    this.view.showGrid = true
    this.update(true)
  }

  private cancelPlacement(): boolean {
    if (!this.placement) return false
    this.placement = null
    this.view.preview = null
    this.view.showGrid = false
    this.update(true)
    return true
  }

  private setPreviewCell(cx: number, cy: number) {
    const p = this.placement!
    p.cx = cx
    p.cy = cy
    p.has = true
    const def = this.data.units.get(p.unit)!
    const v = this.sim.canPlace(p.unit, cx, cy)
    this.view.preview = { unit: p.unit, cx, cy, ok: v.ok, range: def.base.range, supportRange: def.role !== 'attack', footprint: def.footprint }
  }

  private tryPlace(): boolean {
    const p = this.placement
    if (!p || !p.has) return false
    const ok = this.cmd({ t: 'place', unit: p.unit, cx: p.cx, cy: p.cy })
    if (ok) this.cancelPlacement()
    return ok
  }

  /** Banner, reason label and confirm button that live over the map. */
  private placeUi() {
    const p = this.placement
    if (this.aim) return this.aimUi()
    if (!p) {
      this.banner?.remove()
      this.reasonEl?.remove()
      this.confirmEl?.remove()
      this.banner = this.reasonEl = this.confirmEl = null
      return
    }
    const def = this.data.units.get(p.unit)!
    if (!this.banner) {
      this.banner = h('div', { class: 'banner panel', 'data-em': 'cyan' })
      const cancel = h('button', { class: 'btn' }, '취소')
      cancel.addEventListener('click', () => this.cancelPlacement())
      this.banner.append(h('span', { class: 'txt' }), cancel)
      this.mapui.append(this.banner)
    }
    const txt = p.mode === 'drag' ? `${def.name} 배치 · 놓을 곳에서 손을 떼세요` : `${def.name} 배치 · 맵을 눌러 위치 지정`
    const t = this.banner.querySelector('.txt')!
    if (t.textContent !== txt) t.textContent = txt
    const v = p.has ? this.sim.canPlace(p.unit, p.cx, p.cy) : null
    // reason (only when invalid)
    if (v && !v.ok) {
      if (!this.reasonEl) {
        this.reasonEl = h('div', { class: 'reason panel', 'data-em': 'red' }, '<span></span>')
        this.mapui.append(this.reasonEl)
      }
      const span = this.reasonEl.firstElementChild!
      if (span.textContent !== v.reason) span.textContent = v.reason!
      const [sx, sy] = this.view.toScreen(p.cx + 0.5, p.cy)
      this.reasonEl.style.left = `${sx}px`
      this.reasonEl.style.top = `${sy - 8}px`
    } else {
      this.reasonEl?.remove()
      this.reasonEl = null
    }
    // confirm button (tap mode, valid cell)
    if (p.mode === 'tap' && v?.ok) {
      if (!this.confirmEl) {
        this.confirmEl = h('button', { class: 'btn primary confirm' })
        this.confirmEl.addEventListener('click', () => this.tryPlace())
        this.mapui.append(this.confirmEl)
      }
      const label = `설치 · ${def.cost}`
      if (this.confirmEl.textContent !== label) this.confirmEl.textContent = label
      const [sx, sy] = this.view.toScreen(p.cx + 0.5, p.cy + 1)
      const below = sy + 8 + 56 < this.view.viewH - 20
      const [, top] = this.view.toScreen(0, p.cy)
      this.confirmEl.style.left = `${Math.max(80, Math.min(this.view.viewW - 80, sx))}px`
      this.confirmEl.style.top = `${below ? sy + 8 : top - 64}px`
    } else {
      this.confirmEl?.remove()
      this.confirmEl = null
    }
  }

  // ------------------------------------------------------------------ input

  private local(e: PointerEvent): [number, number] {
    const r = this.mapEl.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }

  private cellUnder(sx: number, sy: number): [number, number] {
    const [x, y] = this.view.toCell(sx, sy)
    return [Math.floor(x), Math.floor(y)]
  }

  private bindRailInput() {
    let press: { id: string; pointer: number; sx: number; sy: number; dragging: boolean } | null = null
    for (const [id, b] of this.railBtns) {
      b.addEventListener('pointerdown', (e) => {
        if (this.ended) return
        press = { id, pointer: e.pointerId, sx: e.clientX, sy: e.clientY, dragging: false }
      })
    }
    window.addEventListener('pointermove', (e) => {
      if (!press || e.pointerId !== press.pointer) return
      if (!press.dragging) {
        if (Math.abs(e.clientX - press.sx) >= DRAG_START) {
          press.dragging = true
          this.startPlacement(press.id, 'drag', e.pointerId)
        } else return
      }
      const [sx, sy] = this.local(e)
      const [cx, cy] = this.cellUnder(sx, sy - LIFT)
      this.setPreviewCell(cx, cy)
    }, { signal: this.life.signal })
    const end = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.pointer) return
      const p = press
      press = null
      if (p.dragging) {
        // released over the rail, or on an invalid cell -> cancel
        const overRail = e.clientX >= this.mapEl.getBoundingClientRect().right
        if (overRail || e.type === 'pointercancel' || !this.tryPlace()) this.cancelPlacement()
        return
      }
      // a tap toggles tap-placement mode
      if (this.placement?.unit === p.id) this.cancelPlacement()
      else this.startPlacement(p.id, 'tap')
    }
    window.addEventListener('pointerup', end, { signal: this.life.signal })
    window.addEventListener('pointercancel', end, { signal: this.life.signal })
  }

  private bindMapInput() {
    const pts = new Map<number, { x: number; y: number; sx: number; sy: number }>()
    let mode: 'none' | 'tap' | 'pan' | 'pinch' | 'preview' = 'none'
    let pinch = { d: 1, mx: 0, my: 0, cs: 1, wx: 0, wy: 0 }
    const el = this.mapEl
    const dragActive = () => this.placement?.mode === 'drag'
    const startPinch = () => {
      const [a, b] = [...pts.values()]
      const mx = (a.x + b.x) / 2
      const my = (a.y + b.y) / 2
      const [wx, wy] = this.view.toCell(mx, my)
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx, my, cs: this.view.cam.s, wx, wy }
      mode = 'pinch'
    }
    let pressTimer = 0
    const cancelPress = () => {
      clearTimeout(pressTimer)
      pressTimer = 0
    }
    el.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button')) return
      if (dragActive()) return // two-finger gestures are ignored during a placement drag
      const [x, y] = this.local(e)
      pts.set(e.pointerId, { x, y, sx: x, sy: y })
      if (pts.size === 2) {
        cancelPress()
        startPinch()
      } else if (pts.size === 1) {
        mode = 'tap'
        // long press: codex card, unless placing or aiming
        if (!this.placement && !this.aim)
          pressTimer = window.setTimeout(() => {
            pressTimer = 0
            if (mode === 'tap' && this.openCodex(x, y)) mode = 'none' // the lift does not also tap
          }, LONG_PRESS)
      }
    })
    window.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId)
      if (!p) return
      const [x, y] = this.local(e)
      const dx = x - p.x
      const dy = y - p.y
      p.x = x
      p.y = y
      if (mode === 'pinch' && pts.size >= 2) {
        const [a, b] = [...pts.values()]
        const d = Math.hypot(a.x - b.x, a.y - b.y)
        const mx = (a.x + b.x) / 2
        const my = (a.y + b.y) / 2
        const cam = this.view.cam
        cam.s = Math.max(0.75, Math.min(2, (pinch.cs * d) / pinch.d))
        cam.x = mx - pinch.wx * cam.s * 48
        cam.y = my - pinch.wy * cam.s * 48
        this.view.clampCam()
        return
      }
      if (mode === 'tap' && Math.hypot(x - p.sx, y - p.sy) > LONG_TAP) {
        mode = this.placement ? 'preview' : 'pan'
        cancelPress()
      }
      if (mode === 'pan') {
        this.view.cam.x += dx
        this.view.cam.y += dy
        this.view.clampCam()
      } else if (mode === 'preview' && this.placement) {
        const [cx, cy] = this.cellUnder(x, y - LIFT)
        this.setPreviewCell(cx, cy)
      }
    }, { signal: this.life.signal })
    const up = (e: PointerEvent) => {
      const p = pts.get(e.pointerId)
      if (!p) return
      pts.delete(e.pointerId)
      cancelPress()
      if (mode === 'tap' && e.type === 'pointerup') this.tap(p.x, p.y)
      if (mode === 'pinch') mode = pts.size ? 'none' : 'none'
      if (!pts.size) mode = 'none'
    }
    window.addEventListener('pointerup', up, { signal: this.life.signal })
    window.addEventListener('pointercancel', up, { signal: this.life.signal })
    el.addEventListener('wheel', (e) => {
      e.preventDefault()
      const [x, y] = [e.offsetX, e.offsetY]
      this.view.zoomAt(x, y, e.deltaY < 0 ? 1.1 : 1 / 1.1)
    }, { passive: false })
  }

  private tap(sx: number, sy: number) {
    if (this.closeCodex()) return
    const [cx, cy] = this.cellUnder(sx, sy)
    if (this.aim) {
      Object.assign(this.aim, { cx, cy, has: true })
      this.aimUi()
      return
    }
    if (this.placement) {
      if (this.placement.mode === 'tap') this.setPreviewCell(cx, cy)
      return
    }
    const u = this.sim.map.cell(cx, cy) >= 0 ? this.sim.unitAt(cx, cy) : undefined
    if (u) this.select(u.id === this.selected ? null : u.id)
    else if (this.selected !== null) this.select(null)
  }

  /** Leave the battle: stop the loop, drop global listeners, free the renderer. */
  destroy() {
    this.alive = false
    this.life.abort()
    this.view.app.destroy(true, { children: true })
    this.root.innerHTML = ''
  }

  // ------------------------------------------------------------------ story on screen (story.md 8)

  private onStory(outs: StoryOut[]) {
    for (const o of outs) {
      if (o.kind === 'radio') {
        this.radioQ.push({ who: SPEAKER_NAME[o.entry.speaker ?? ''] ?? '', text: o.text })
        if (this.radioQ.length > 3) this.radioQ.shift() // never let lines pile up behind the fight
      } else if (o.kind === 'broadcast') this.showBroadcast(o.text)
      else if (o.kind === 'card') this.showCard(o.entry, o.enemy)
      else if (o.kind === 'unlock') {
        this.newLogs.push(o.entry)
        if (!this.progress.logs.includes(o.entry.id)) this.progress.logs.push(o.entry.id)
        saveProgress(this.progress)
      }
    }
  }

  /** Radio band bottom-left (above the placement banner or the open panel), one line at a time. */
  private storyUi(now: number) {
    if (!this.paused && this.radioEl && now > this.radioUntil) {
      this.radioEl.remove()
      this.radioEl = null
      this.radioUntil = now + 400 // a short gap between lines
    }
    if (!this.paused && !this.radioEl && this.radioQ.length && now > this.radioUntil) {
      const r = this.radioQ.shift()!
      this.radioEl = h('div', { class: 'radio panel', 'data-em': 'cyan', role: 'status' }, `<span class="who lbl"></span><span class="txt"></span>`)
      this.radioEl.querySelector('.who')!.textContent = r.who
      this.radioEl.querySelector('.txt')!.textContent = r.text
      this.mapui.append(this.radioEl)
      this.radioUntil = now + RADIO_SECS * 1000
    }
    if (this.radioEl) {
      const bottom = this.sel.classList.contains('open') ? 216 : this.banner ? 96 : 28
      this.radioEl.style.bottom = `calc(${bottom}px + var(--sab))`
    }
    if (this.bcEl && !this.paused && now > this.bcUntil) {
      this.bcEl.remove()
      this.bcEl = null
    }
    // the card leaves a few seconds after its enemy's wave has started
    if (this.cardEl && this.sim.wave > 0 && this.sim.waveSet.waves[this.sim.wave - 1].groups.some((g) => g.enemy === this.cardEnemy) && this.cardEl.dataset.until === undefined)
      this.cardEl.dataset.until = String(now + 3000)
    if (this.cardEl?.dataset.until && now > Number(this.cardEl.dataset.until)) this.closeCard()
  }

  private showBroadcast(text: string) {
    this.bcEl?.remove()
    this.bcEl = h('div', { class: 'broadcast', role: 'status' }, '<span class="lbl">GENESIS</span><span class="txt"></span>')
    this.bcEl.querySelector('.txt')!.textContent = text
    this.mapui.append(this.bcEl)
    this.bcUntil = performance.now() + BROADCAST_SECS * 1000
  }

  /** New-enemy warning card (story.md 8-6): feature, counter, one MARU line. */
  private showCard(entry: StoryEntry, enemy: string) {
    this.closeCard()
    const def = this.data.enemies.get(enemy)!
    this.cardEnemy = enemy
    this.cardEl = h('div', { class: 'card panel', 'data-em': 'red' })
    this.cardEl.innerHTML = `<div class="hd"><span class="lbl">새 적 · 다음 웨이브</span><button class="btn sq x" aria-label="닫기">${ICON.close}</button></div>
      <h3><span class="mono"></span> <span class="nm"></span></h3>
      <dl><dt>특징</dt><dd class="f"></dd><dt>대응</dt><dd class="c"></dd></dl>
      <p class="maru"><span class="lbl">MARU</span> <span class="t"></span></p>`
    this.cardEl.querySelector('.mono')!.textContent = def.code
    this.cardEl.querySelector('.nm')!.textContent = def.boss ? def.name : `${def.name} · ${def.type}`
    this.cardEl.querySelector('.f')!.textContent = entry.feature ?? ''
    this.cardEl.querySelector('.c')!.textContent = entry.counter ?? ''
    this.cardEl.querySelector('.t')!.textContent = entry.text
    this.cardEl.querySelector('.x')!.addEventListener('click', () => this.closeCard())
    this.mapui.append(this.cardEl)
  }

  private closeCard() {
    this.cardEl?.remove()
    this.cardEl = null
  }

  /** Long-press codex (story.md 8-11, 8-14): unit, enemy, prop or the substation under the finger. */
  private openCodex(sx: number, sy: number): boolean {
    const [wx, wy] = this.view.toCell(sx, sy)
    const cx = Math.floor(wx)
    const cy = Math.floor(wy)
    const s = this.sim
    const story = this.data.story
    let title = ''
    let spec = ''
    let text = ''
    const u = s.map.cell(cx, cy) >= 0 ? s.unitAt(cx, cy) : undefined
    let best: (typeof s.enemies)[number] | undefined
    let bd = 0.6 * 0.6
    for (const e of s.enemies) {
      const d = (e.x - wx) ** 2 + (e.y - wy) ** 2
      if (e.alive && d < bd) {
        bd = d
        best = e
      }
    }
    if (best) {
      const def = best.def.attached && best.parentId ? (s.enemies.find((x) => x.id === best!.parentId)?.def ?? best.def) : best.def
      title = `${def.code} ${def.name}`
      spec = `${def.type} · 체력 ${Math.round(best.maxHp)}${def.armor ? ' · 중장갑' : ''}${def.stealth ? ' · 은폐' : ''} · 보상 ${def.reward}`
      text = story.find((e) => e.channel === 'codex' && e.subject === def.id)?.text ?? ''
    } else if (u) {
      title = u.def.name
      spec = `${u.def.code} · ${ROLE_LABEL[u.def.role]} · ${u.def.cost} CR · ${u.def.summary}`
      text = story.find((e) => e.channel === 'codex' && e.subject === u.def.id)?.text ?? ''
    } else {
      const core = s.map.def.core
      const prop = s.map.def.props.find((p) => p.cell[0] === cx && p.cell[1] === cy)?.id ?? (cx >= core.x && cx < core.x + core.w && cy >= core.y && cy < core.y + core.h ? 'core' : '')
      const e = prop ? story.find((x) => x.channel === 'prop' && x.subject === prop) : undefined
      if (!e) return false
      title = e.title ?? ''
      text = e.text
    }
    if (!text && !spec) return false
    this.closeCodex()
    this.codexEl = h('div', { class: 'codex panel', 'data-em': 'cyan', role: 'dialog' })
    this.codexEl.innerHTML = `<span class="lbl">기록</span><h3></h3>${spec ? '<p class="spec"></p>' : ''}<p class="body"></p><span class="lbl hint">아무 곳이나 누르면 닫힘</span>`
    this.codexEl.querySelector('h3')!.textContent = title
    if (spec) this.codexEl.querySelector('.spec')!.textContent = spec
    this.codexEl.querySelector('.body')!.textContent = text
    this.mapui.append(this.codexEl)
    // at the finger: above it when there is room, else below; kept inside the map
    const w = this.codexEl.offsetWidth
    const above = sy > this.codexEl.offsetHeight + 48
    this.codexEl.style.left = `${Math.max(w / 2 + 8, Math.min(this.view.viewW - w / 2 - 8, sx))}px`
    this.codexEl.style.top = `${above ? sy - 28 : sy + 36}px`
    this.codexEl.classList.toggle('below', !above)
    return true
  }

  private closeCodex(): boolean {
    if (!this.codexEl) return false
    this.codexEl.remove()
    this.codexEl = null
    return true
  }

  /** Operation logs (story.md 8-10), shared with the hangar. */
  private showLogs(back: () => void) {
    showLogs(this.overlay, this.data, this.progress, back)
  }

  // ------------------------------------------------------------------ pause / end

  setPaused(p: boolean) {
    if (this.ended) return
    if (p && !this.paused) this.pauseStart = performance.now()
    if (!p && this.paused) this.pausedMs += performance.now() - this.pauseStart
    this.paused = p
    if (!p) {
      this.overlay.classList.remove('show')
      this.last = performance.now()
      return
    }
    this.overlay.innerHTML = `<div class="sheet panel">
      <div class="lbl">PAUSED · WAVE ${this.sim.wave} / ${this.sim.totalWaves}</div>
      <h2>${this.resumed && this.sim.tick === this.resumeTick ? '이어하기' : '일시정지'}</h2>
      <div class="menu">
        <button class="btn primary" data-a="resume">재개</button>
        <button class="btn" data-a="restart">재시작</button>
        <button class="btn" data-a="logs">작전 기록</button>
        <button class="btn" data-a="exit">격납고로 · 저장됨</button>
      </div></div>`
    this.overlay.querySelector('[data-a="exit"]')!.addEventListener('click', () => {
      this.persist()
      this.onExit?.()
    })
    this.overlay.querySelector('[data-a="logs"]')!.addEventListener('click', () => this.showLogs(() => { this.pausedMs += performance.now() - this.pauseStart; this.paused = false; this.setPaused(true) }))
    this.overlay.querySelector('[data-a="resume"]')!.addEventListener('click', () => this.setPaused(false))
    this.overlay.querySelector('[data-a="restart"]')!.addEventListener('click', () => this.restart())
    this.overlay.classList.add('show')
  }

  private finish() {
    if (this.ended) return
    this.ended = true
    this.cancelPlacement()
    this.cancelAim()
    this.closeCard()
    this.closeCodex()
    this.bcEl?.remove()
    this.radioEl?.remove()
    this.bcEl = this.radioEl = null
    this.radioQ = []
    this.select(null)
    const s = this.sim
    const won = s.state === 'won'
    const evac = Math.round(s.evacuation() * 100)
    clearBattle()
    this.saveSeen()
    const b = this.progress.best
    const better = !b || (won && !b.cleared) || (won === b.cleared && (won ? s.core > b.core : s.wave > b.wave))
    if (better) this.progress.best = { cleared: won, core: Math.ceil(s.core), wave: s.wave, evac }
    saveProgress(this.progress)
    const mins = Math.floor(s.time / 60)
    const secs = Math.floor(s.time % 60)
    let worst = ''
    let worstN = 0
    for (const [id, n] of s.coreHitsBy)
      if (n > worstN) {
        worstN = n
        worst = id
      }
    const worstDef = worst ? this.data.enemies.get(worst) : undefined
    this.overlay.innerHTML = `<div class="sheet panel" data-em="${won ? 'cyan' : 'red'}">
      <div class="lbl">${won ? 'ZONE HELD' : 'ZONE RECLAIMED'} · NEON DISTRICT</div>
      <h2>${won ? '구역 유지. 대피 완료율 100%' : `구역 회수됨. 대피 완료율 ${evac}%`}</h2>
      <p class="genesis"><span class="lbl">GENESIS</span> <span data-t="bc"></span></p>
      ${won ? '' : '<p class="summary" data-t="sum"></p>'}
      <table>
        <tr><th>코어 내구도</th><td>${Math.ceil(s.core)} / ${s.coreMax}</td></tr>
        <tr><th>웨이브</th><td>${s.wave} / ${s.totalWaves}</td></tr>
        <tr><th>걸린 시간</th><td>${mins}:${String(secs).padStart(2, '0')}</td></tr>
        ${worstDef ? `<tr><th>코어를 가장 많이 친 적</th><td>${worstDef.code} ×${worstN}</td></tr>` : ''}
      </table>
      <div class="menu">
        <button class="btn primary" data-a="restart">다시 작전</button>
        <button class="btn" data-a="view">전장 보기</button>
        <button class="btn" data-a="export">플레이 기록 저장</button>
        <button class="btn" data-a="logs">작전 기록${this.newLogs.length ? ` · 새 기록 ${this.newLogs.length}` : ''}</button>
        <button class="btn" data-a="exit">격납고로</button>
      </div></div>${this.statsSheet()}`
    this.overlay.querySelector('[data-a="exit"]')!.addEventListener('click', () => this.onExit?.())
    const bc = this.data.story.find((e) => e.channel === 'broadcast' && e.trigger?.type === (won ? 'mapCleared' : 'mapFailed'))
    this.overlay.querySelector('[data-t="bc"]')!.textContent = bc ? this.story.fill(bc.text) : ''
    const sum = this.overlay.querySelector('[data-t="sum"]')
    if (sum) sum.textContent = defeatSummary(s) ?? ''
    this.overlay.querySelector('[data-a="logs"]')!.addEventListener('click', () => this.showLogs(() => { this.ended = false; this.finish() }))
    this.overlay.querySelector('[data-a="export"]')!.addEventListener('click', () => this.download())
    this.overlay.querySelector('[data-a="restart"]')!.addEventListener('click', () => this.restart())
    this.overlay.querySelector('[data-a="view"]')!.addEventListener('click', () => {
      this.overlay.classList.remove('show')
      this.showReturnButton()
    })
    this.overlay.classList.add('show')
  }

  /** Result statistics: who did the damage (units on the field at the end) and where the core was hit. */
  private statsSheet(): string {
    const s = this.sim
    const by = new Map<string, number>()
    let tot = 0
    for (const u of s.units) {
      by.set(u.def.id, (by.get(u.def.id) ?? 0) + u.damage)
      tot += u.damage
    }
    const rows = [...by]
      .sort((a, b) => b[1] - a[1])
      .map(([id, d]) => {
        const pct = tot ? (100 * d) / tot : 0
        const def = this.data.units.get(id)!
        const n = s.units.filter((u) => u.def.id === id).length
        return `<li><span class="nm">${def.name} <small>×${n}</small></span><i class="bar"><i style="width:${pct.toFixed(1)}%"></i></i><span class="mono">${pct.toFixed(0)}%</span></li>`
      })
      .join('')
    const maxDmg = Math.max(1, ...s.stats.map((w) => w.coreDamage))
    const W = 12
    const bars = Array.from({ length: s.totalWaves }, (_, i) => {
      const st = s.stats.find((w) => w.wave === i + 1)
      const d = st?.coreDamage ?? 0
      const hh = d ? Math.max(2, (40 * d) / maxDmg) : 0
      return `<rect x="${i * W + 1}" y="${44 - hh}" width="${W - 3}" height="${hh}" class="${d ? 'hit' : ''}"/><rect x="${i * W + 1}" y="45" width="${W - 3}" height="1" class="${st ? 'played' : ''}"/>`
    }).join('')
    const ticks = [1, 5, 10, 15, 20].filter((w) => w <= s.totalWaves).map((w) => `<text x="${(w - 1) * W + (W - 3) / 2 + 1}" y="56">${w}</text>`).join('')
    const kills = s.stats.reduce((a, w) => a + w.kills, 0)
    const income = s.stats.reduce((a, w) => a + w.income, 0)
    return `<div class="sheet panel stats">
      <div class="lbl">BATTLE STATS</div>
      <span class="lbl">피해 분담 · 끝까지 남은 유닛</span>
      <ul class="share">${rows || '<li>—</li>'}</ul>
      <span class="lbl">웨이브별 코어 손상</span>
      <svg class="wavebars" viewBox="0 0 ${s.totalWaves * W} 58">${bars}${ticks}</svg>
      <dl><dt>처치</dt><dd class="mono">${kills.toLocaleString('en-US')}</dd><dt>전투 수입</dt><dd class="mono">${income.toLocaleString('en-US')} CR</dd></dl>
    </div>`
  }

  /** After "전장 보기", a single button brings the result back. */
  private showReturnButton() {
    const b = h('button', { class: 'btn primary', style: 'position:absolute;left:24px;bottom:24px' }, '결과 보기')
    b.addEventListener('click', () => {
      b.remove()
      this.overlay.classList.add('show')
    })
    this.mapui.append(b)
  }

  restart() {
    clearBattle()
    this.resumed = false
    this.sim = new Sim(this.data, 'neon_district', 'normal')
    this.story = new StoryDirector(this.data, this.sim, { ownedLogs: this.progress.logs })
    this.radioQ = []
    this.radioEl = this.bcEl = this.cardEl = this.codexEl = this.bossEl = null
    this.newLogs = []
    this.view.setSim(this.sim)
    this.view.fit()
    this.ended = false
    this.paused = false
    this.speed = 1
    this.acc = 0
    this.placement = null
    this.mapui.innerHTML = ''
    this.banner = this.reasonEl = this.confirmEl = null
    this.select(null)
    this.overlay.classList.remove('show')
    this.last = performance.now()
    this.cmdMs = []
    this.startMs = performance.now()
    this.pausedMs = 0
    this.update(true)
  }
}

/** 36pt rail icon using the same stand-in shapes as the map (no images, no icon library). */
function drawUnitIcon(cv: HTMLCanvasElement, def: UnitDef) {
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  cv.width = 36 * dpr
  cv.height = 36 * dpr
  const ctx = cv.getContext('2d')!
  ctx.scale(dpr * 36, dpr * 36)
  ctx.translate(0.5, 0.5)
  ctx.lineWidth = 1 / 36
  const poly = (pts: number[], fill: string) => {
    ctx.beginPath()
    ctx.moveTo(pts[0], pts[1])
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1])
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
    ctx.strokeStyle = MAT.frame.seam
    ctx.stroke()
  }
  const ch = (x0: number, y0: number, x1: number, y1: number, c: number) => [x0 + c, y0, x1 - c, y0, x1, y0 + c, x1, y1 - c, x1 - c, y1, x0 + c, y1, x0, y1 - c, x0, y0 + c]
  if (def.id === 'kestrel') {
    ctx.rotate(-Math.PI / 2)
    poly([0.06, 0.05, -0.12, 0.4, -0.22, 0.4, -0.14, 0.05, -0.14, -0.05, -0.22, -0.4, -0.12, -0.4, 0.06, -0.05], MAT.frame.base)
    poly([0.44, 0, 0.3, 0.08, -0.34, 0.07, -0.38, 0, -0.34, -0.07, 0.3, -0.08], MAT.hull.base)
    poly([-0.26, 0.04, -0.38, 0.16, -0.42, 0.16, -0.36, 0, -0.42, -0.16, -0.38, -0.16, -0.26, -0.04], MAT.hull.shadow)
    ctx.fillStyle = C.gold
    ctx.fillRect(-0.3, -0.012, 0.5, 0.024)
    return
  }
  poly(ch(-0.38, -0.3, 0.38, 0.3, 0.08), MAT.frame.base)
  ctx.rotate(-Math.PI / 4)
  if (def.id === 'sentinel') {
    poly(ch(0.18, -0.035, 0.5, 0.035, 0), MAT.gun.base)
    poly(ch(-0.22, -0.16, 0.18, 0.16, 0.06), MAT.hull.base)
  } else if (def.id === 'railx') {
    poly(ch(0.1, -0.04, 0.5, 0.04, 0), MAT.gun.base)
    poly(ch(-0.26, -0.13, 0.14, 0.13, 0.04), MAT.hull.base)
  } else if (def.id === 'arc') {
    ctx.rotate(Math.PI / 4)
    poly(ch(-0.24, -0.24, 0.24, 0.24, 0.08), MAT.frame.light)
    poly(ch(-0.16, -0.16, 0.16, 0.16, 0.05), MAT.hull.base)
  } else if (def.id === 'overclock') {
    ctx.rotate(Math.PI / 4)
    poly(ch(-0.28, -0.24, 0.28, 0.24, 0.03), MAT.hull.shadow)
    poly(ch(-0.2, -0.2, 0.2, 0.2, 0.03), MAT.hull.base)
    poly(ch(-0.12, -0.16, 0.12, 0.16, 0.03), MAT.hull.light)
  } else if (def.id === 'reactor') {
    ctx.rotate(Math.PI / 4)
    poly(ch(-0.46, -0.36, 0.42, 0.36, 0.06), MAT.frame.base)
    poly(ch(-0.3, -0.26, 0.16, 0.26, 0.04), MAT.hull.base)
    poly(ch(0.22, -0.26, 0.38, -0.1, 0.02), MAT.gun.base)
  } else {
    ctx.rotate(Math.PI / 4)
    poly(ch(-0.3, -0.2, 0.3, 0.2, 0.04), MAT.hull.base)
    ctx.beginPath()
    ctx.arc(0, 0, 0.15, 0, Math.PI * 2)
    ctx.fillStyle = MAT.gun.base
    ctx.fill()
  }
  ctx.fillStyle = C.cyan
  ctx.fillRect(-0.12, -0.04, 0.08, 0.08)
}
