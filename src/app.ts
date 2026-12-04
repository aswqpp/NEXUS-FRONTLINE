// App shell: boot → hangar → Haewon map → briefing → battle → back. Every screen shows only
// what works (design.md §1, D-04): no "coming soon", no locked buttons for unbuilt features.

import { Battle } from './game/battle.ts'
import { showLogs } from './game/logs.ts'
import { clearBattle, loadBattle, loadProgress, loadSettings, resetProgress, saveSettings, type BattleSave, type Progress } from './game/save.ts'
import { SPEAKER_NAME } from './game/story.ts'
import { Pen } from './render/pen.ts'
import { drawSentinel } from './render/units/sentinel.ts'
import type { GameData, MapDef } from './sim/data.ts'

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, html = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  el.innerHTML = html
  return el
}
const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;')

export interface BootStep {
  label: string
  detail: string
  ms: number
}

/** Neon District as a line drawing (path, buildings, core, entrance), for boot and briefing. */
export function mapDrawing(m: MapDef, scale: number, cls = ''): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', `-0.5 -1 ${m.cols + 1} ${m.rows + 1.5}`)
  svg.setAttribute('width', String((m.cols + 1) * scale))
  svg.setAttribute('height', String((m.rows + 1.5) * scale))
  svg.setAttribute('class', `drawing ${cls}`)
  const add = (tag: string, attrs: Record<string, string | number>, order: number) => {
    const el = document.createElementNS(NS, tag)
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
    el.setAttribute('pathLength', '1')
    el.style.setProperty('--o', String(order))
    svg.append(el)
    return el
  }
  // buildings first, then the route (the thing that matters), then the core
  m.buildings.forEach(([x, y, w, hh], i) => add('rect', { x: x + 0.1, y: y + 0.1, width: w - 0.2, height: hh - 0.2, class: 'b' }, i * 0.04))
  add('polyline', { points: m.path.map(([x, y]) => `${x},${y}`).join(' '), class: 'route' }, 0.4)
  const c = m.core
  add('rect', { x: c.x + 0.15, y: c.y + 0.15, width: c.w - 0.3, height: c.h - 0.3, class: 'core' }, 0.9)
  for (const [x0, y0, x1] of m.elevated) add('line', { x1: x0, y1: y0 - 0.45, x2: x1, y2: y0 - 0.45, class: 'elev' }, 0.7)
  return svg
}

export class App {
  private progress: Progress = loadProgress()
  private settings = loadSettings()

  constructor(
    private root: HTMLElement,
    private data: GameData,
    private dataHash: string,
  ) {
    this.applySettings()
  }

  private applySettings() {
    document.documentElement.classList.toggle('reduce-motion', this.settings.reduceMotion)
  }

  private screen(cls: string): HTMLElement {
    this.root.innerHTML = ''
    this.root.id = 'app'
    const el = h('main', { class: `screen ${cls}` })
    this.root.append(el)
    return el
  }

  // ------------------------------------------------------------------ boot (real load steps)

  boot(steps: BootStep[], next: () => void) {
    const el = this.screen('boot')
    const m = this.data.maps.get('neon_district')!
    el.innerHTML = `<div class="boot-l"><span class="lbl">NEXUS ENGINEERING CORPS · FIELD SYSTEM</span><h1>NEXUS: FRONTLINE</h1><ol class="steps"></ol></div>`
    const draw = mapDrawing(m, 22, 'boot-map')
    el.append(draw)
    const ol = el.querySelector('ol')!
    steps.forEach((s, i) => {
      const li = h('li', {}, `<span class="lbl"></span><span class="d"></span><span class="ms mono"></span>`)
      li.querySelector('.lbl')!.textContent = s.label
      li.querySelector('.d')!.textContent = s.detail
      li.querySelector('.ms')!.textContent = s.ms >= 0 ? `${s.ms}ms` : ''
      li.style.setProperty('--i', String(i))
      ol.append(li)
    })
    // annotations 200 ms apart (08장), then the hangar; a tap skips
    let done = false
    const go = () => {
      if (done) return
      done = true
      next()
    }
    const t = setTimeout(go, this.settings.reduceMotion ? 400 : 200 * steps.length + 900)
    el.addEventListener('pointerup', () => {
      clearTimeout(t)
      go()
    })
  }

  // ------------------------------------------------------------------ hangar (main menu)

  hangar() {
    // two layouts were compared (decisions D-68, shots/phase3-hangar-a/b.png); A was kept
    const el = this.screen('hangar hangar-a')
    const save = loadBattle(this.dataHash)
    const logs = this.data.story.filter((e) => e.channel === 'log')
    const owned = logs.filter((e) => this.progress.logs.includes(e.id)).length
    const unread = logs.filter((e) => this.progress.logs.includes(e.id) && !this.progress.read.includes(e.id)).length
    const b = this.progress.best
    const sentinel = this.data.units.get('sentinel')!
    const items: { key: string; label: string; sub: string; primary?: boolean }[] = []
    if (save) items.push({ key: 'resume', label: '이어하기', sub: `1장 정전 구역 · 웨이브 ${save.wave} · 코어 ${Math.ceil(save.core)}`, primary: true })
    items.push({ key: 'sortie', label: save ? '새 작전' : '출격', sub: '1장 정전 구역 · 해원 7구역', primary: !save })
    items.push({ key: 'logs', label: '작전 기록', sub: `${owned} / ${logs.length}${unread ? ` · 새 기록 ${unread}` : ''}` })
    items.push({ key: 'settings', label: '설정', sub: this.settings.reduceMotion ? '동작 줄이기 켬' : '' })
    el.innerHTML = `
      <div class="bay"><canvas class="bay-art"></canvas>
        <div class="tag mono">SNT-01 · 정비창 3번 베이</div>
      </div>
      <header class="h-top"><span class="lbl">NEXUS ENGINEERING CORPS · HANGAR 3</span><h1>NEXUS: FRONTLINE</h1></header>
      <nav class="h-menu">${items
        .map((it) => `<button class="btn mitem${it.primary ? ' primary' : ''}" data-k="${it.key}"><b>${it.label}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</button>`)
        .join('')}</nav>
      <aside class="h-status panel">
        <span class="lbl">작전 현황</span>
        <dl>
          <dt>1장 최고 기록</dt><dd>${b ? (b.cleared ? `클리어 · 코어 ${b.core}` : `웨이브 ${b.wave} · 대피 ${b.evac}%`) : '—'}</dd>
          <dt>작전 기록</dt><dd class="mono">${owned} / ${logs.length}</dd>
        </dl>
      </aside>
      <div class="spec mono"><span>${sentinel.name}</span><span>피해 ${sentinel.base.damage} 운동</span><span>사거리 ${sentinel.base.range}칸</span><span>${sentinel.cost} CR</span></div>`
    this.drawBay(el.querySelector<HTMLCanvasElement>('.bay-art')!)
    el.querySelectorAll<HTMLButtonElement>('[data-k]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const k = btn.dataset.k
        if (k === 'resume') this.startBattle(save)
        else if (k === 'sortie') this.haewon()
        else if (k === 'logs') this.logs(() => this.hangar())
        else if (k === 'settings') this.settingsSheet()
      }),
    )
  }

  /** SENTINEL on its maintenance cradle, drawn by the game's own vector code (Phase 1 art). */
  private drawBay(cv: HTMLCanvasElement) {
    const box = cv.parentElement!.getBoundingClientRect()
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const W = Math.max(200, box.width)
    const H = Math.max(200, box.height)
    cv.width = W * dpr
    cv.height = H * dpr
    cv.style.width = `${W}px`
    cv.style.height = `${H}px`
    const ctx = cv.getContext('2d')!
    ctx.scale(dpr, dpr)
    const S = Math.min(W, H) * 0.62
    const cx = W * 0.5
    const cy = H * 0.52
    // cradle: two rails and floor markings, flat colours, no glow
    ctx.fillStyle = '#151A20'
    ctx.fillRect(cx - S * 0.7, cy - S * 0.62, S * 1.4, S * 1.24)
    ctx.strokeStyle = '#232A33'
    ctx.lineWidth = 1
    for (let k = -3; k <= 3; k++) {
      ctx.beginPath()
      ctx.moveTo(cx - S * 0.7, cy + k * S * 0.18 + 0.5)
      ctx.lineTo(cx + S * 0.7, cy + k * S * 0.18 + 0.5)
      ctx.stroke()
    }
    ctx.fillStyle = '#2A3139'
    ctx.fillRect(cx - S * 0.55, cy - S * 0.5, S * 0.06, S * 1.0)
    ctx.fillRect(cx + S * 0.49, cy - S * 0.5, S * 0.06, S * 1.0)
    ctx.fillStyle = '#E5BA68'
    for (let k = 0; k < 6; k++) ctx.fillRect(cx - S * 0.7 + k * S * 0.26, cy + S * 0.6, S * 0.12, 3)
    ctx.save()
    ctx.translate(cx, cy)
    ctx.scale(S, S)
    drawSentinel(new Pen(ctx, S), 'a3', { turret: -0.5, glow: 0.8 })
    ctx.restore()
  }

  private settingsSheet() {
    const ov = h('div', { id: 'overlay', class: 'show' })
    const draw = () => {
      ov.innerHTML = `<div class="sheet panel">
        <div class="lbl">SETTINGS</div><h2>설정</h2>
        <label class="toggle"><input type="checkbox" ${this.settings.reduceMotion ? 'checked' : ''} data-k="rm"><span><b>동작 줄이기</b><small>모든 이동을 짧은 페이드로 바꾼다</small></span></label>
        <div class="menu">
          <button class="btn" data-k="reset">기록 초기화</button>
          <button class="btn primary" data-k="close">닫기</button>
        </div></div>`
      ov.querySelector<HTMLInputElement>('[data-k="rm"]')!.addEventListener('change', (e) => {
        this.settings.reduceMotion = (e.target as HTMLInputElement).checked
        saveSettings(this.settings)
        this.applySettings()
      })
      let armed = 0
      const reset = ov.querySelector<HTMLButtonElement>('[data-k="reset"]')!
      reset.addEventListener('click', () => {
        // two taps within 3 s, like selling (03장)
        if (performance.now() < armed) {
          resetProgress()
          this.progress = loadProgress()
          ov.remove()
          this.hangar()
          return
        }
        armed = performance.now() + 3000
        reset.textContent = '기록 초기화 확정 · 작전 기록과 저장된 전투가 지워짐'
        reset.classList.add('armed')
      })
      ov.querySelector('[data-k="close"]')!.addEventListener('click', () => {
        ov.remove()
        this.hangar()
      })
    }
    draw()
    this.root.append(ov)
  }

  private logs(back: () => void) {
    const ov = h('div', { id: 'overlay' })
    this.root.append(ov)
    showLogs(ov, this.data, this.progress, () => {
      ov.remove()
      back()
    })
  }

  // ------------------------------------------------------------------ Haewon map

  haewon() {
    const el = this.screen('haewon')
    const knowsL1 = this.progress.logs.includes('c1_log_L1')
    el.innerHTML = `
      <header class="s-head"><button class="btn sq back" aria-label="뒤로"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button><div><span class="lbl">HAEWON · 2190-03-21 17:20</span><h2>해원</h2></div></header>
      <svg class="city" viewBox="0 0 100 64" preserveAspectRatio="xMidYMid meet">
        <path class="sea" d="M0 64 L0 44 L14 46 L22 41 L31 44 L40 39 L52 42 L60 38 L71 41 L80 36 L90 39 L100 35 L100 64 Z"/>
        <path class="coast" d="M0 44 L14 46 L22 41 L31 44 L40 39 L52 42 L60 38 L71 41 L80 36 L90 39 L100 35"/>
        <path class="river" d="M46 0 L47 9 L44 17 L49 26 L47 33 L52 42"/>
        <g class="blk"><g><rect x="62" y="27" width="11" height="8"/><text x="63" y="29.6">1</text></g><g><rect x="52" y="8" width="11" height="9"/><text x="53" y="10.6">2</text></g><g><rect x="17" y="25" width="11" height="9"/><text x="18" y="27.6">3</text></g><g><rect x="30" y="12" width="11" height="9"/><text x="31" y="14.6">4</text></g><g><rect x="8" y="10" width="11" height="9"/><text x="9" y="12.6">5</text></g><g><rect x="80" y="24" width="11" height="9"/><text x="81" y="26.6">6</text></g><g><rect x="32" y="26" width="11" height="9"/><text x="33" y="28.6">8</text></g><g><rect x="84" y="8" width="11" height="9"/><text x="85" y="10.6">9</text></g></g>
        <g class="d7 blk"><rect x="64" y="14" width="12" height="10"/><text x="65" y="16.6">7</text><path d="M70 14 L70 9 L82 9"/></g>
        ${knowsL1 ? '<g class="d3"><rect x="16" y="24" width="12" height="10"/><path d="M22 34 L22 38"/></g>' : ''}
      </svg>
      <div class="callout c7 panel" data-em="cyan">
        <span class="lbl">CHAPTER 1 · HW-07 / 3150-4420</span>
        <h3>정전 구역 · 해원 7구역</h3>
        <p>회수 개시 18:00. 대피 대상 41,200명.</p>
        <button class="btn primary go">작전 브리핑</button>
      </div>
      ${knowsL1 ? '<div class="callout c3"><span class="lbl">3구역</span><p>공공주택 B동 · 이전 거주지</p></div>' : ''}`
    el.querySelector('.back')!.addEventListener('click', () => this.hangar())
    el.querySelector('.go')!.addEventListener('click', () => this.briefing())
  }

  // ------------------------------------------------------------------ briefing (loading)

  briefing() {
    const el = this.screen('briefing')
    const m = this.data.maps.get('neon_district')!
    const brief = this.data.story.find((e) => e.channel === 'briefing' && e.chapter === 1)!
    const read = new Set(this.progress.read)
    const tips = this.data.story.filter((e) => e.channel === 'tip' && (!e.trigger || (e.trigger.type === 'readLog' && read.has(e.trigger.log))))
    const special = ['r11', 'h02', 's04', 'v09', 'm03', 'w00']
    const seen = new Set(this.progress.seen)
    el.innerHTML = `
      <header class="s-head"><button class="btn sq back" aria-label="뒤로"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg></button><div><span class="lbl">OPERATION BRIEFING · CHAPTER 1</span><h2>${esc(brief.title ?? '')}</h2></div></header>
      <div class="b-map"></div>
      <section class="b-text panel">
        <dl class="b-meta"><dt>구역 좌표</dt><dd class="mono">해원 7구역 · HW-07 / 3150-4420</dd><dt>대피 대상</dt><dd class="mono">41,200명</dd><dt>작전 규모</dt><dd class="mono">20 웨이브 · NORMAL</dd></dl>
        <p class="b-quote"><span class="lbl">${SPEAKER_NAME[brief.speaker ?? 'leon']}</span> ${esc(brief.text)}</p>
        <span class="lbl">이번 작전 특수 적</span>
        <ul class="b-enemies">${special
          .map((id) => {
            const d = this.data.enemies.get(id)!
            return seen.has(id) || seen.has(id + 'w') ? `<li><span class="mono">${d.code}</span> ${esc(d.boss ? d.name : d.type)}</li>` : `<li class="unk"><span class="mono">??-??</span> 미확인</li>`
          })
          .join('')}</ul>
        <button class="btn primary start">작전 개시</button>
      </section>
      <footer class="tips"><span class="lbl">실전 팁</span><span class="tip"></span></footer>`
    el.querySelector('.b-map')!.append(mapDrawing(m, 24, 'brief-map'))
    let ti = Math.floor(Math.random() * tips.length)
    const tipEl = el.querySelector('.tip')!
    const showTip = () => {
      tipEl.textContent = tips[ti % tips.length]?.text ?? ''
      ti++
    }
    showTip()
    const iv = setInterval(() => (el.isConnected ? showTip() : clearInterval(iv)), 6000)
    el.querySelector('.back')!.addEventListener('click', () => this.haewon())
    el.querySelector('.start')!.addEventListener('click', () => {
      clearBattle() // a new operation replaces an unfinished one
      this.startBattle(null)
    })
  }

  // ------------------------------------------------------------------ battle

  async startBattle(resume: BattleSave | null) {
    this.root.innerHTML = ''
    const battle = new Battle(this.data, { resume, dataHash: this.dataHash })
    battle.onExit = () => {
      battle.destroy()
      this.progress = loadProgress()
      this.hangar()
    }
    await battle.mount(this.root)
    ;(window as unknown as { __nf: Battle }).__nf = battle
  }
}
