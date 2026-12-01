// Touch checks for Phase 2 (지시서 19장 기능 검수). Uses CDP touch events, so the
// page sees real (trusted) pointer events, including two-finger pinch.
// usage: node tests/touch.mjs   (dev server on :5190)
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const { chromium } = createRequire(import.meta.url)('playwright')

const BASE = process.env.BASE ?? 'http://127.0.0.1:5190'
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, deviceScaleFactor: 1 })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
await page.goto(BASE + '/?screen=battle', { waitUntil: 'networkidle' })
await page.waitForSelector('body[data-ready="1"]')
const cdp = await ctx.newCDPSession(page)
const wait = (ms) => page.waitForTimeout(ms)
const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) })

async function drag(from, to, steps = 12) {
  await touch('touchStart', [from])
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    await touch('touchMove', [[from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]])
    await wait(8)
  }
  await touch('touchEnd', [])
  await wait(50)
}
async function tap(p) {
  await touch('touchStart', [p])
  await wait(30)
  await touch('touchEnd', [])
  await wait(80)
}
const state = () => page.evaluate(() => {
  const b = window.__nf
  return { units: b.sim.units.length, credits: b.sim.credits, s: b.view.cam.s, cx: b.view.cam.x, cy: b.view.cam.y, wave: b.sim.wave, st: b.sim.state, sel: b.view.selected }
})
// screen point (page coords) of a cell centre, with the drag lift applied when needed
const cellPt = (cx, cy, lift = 0) => page.evaluate(([cx, cy, lift]) => {
  const b = window.__nf
  const r = document.getElementById('map').getBoundingClientRect()
  const [x, y] = b.view.toScreen(cx + 0.5, cy + 0.5)
  return [r.left + x, r.top + y + lift]
}, [cx, cy, lift])
const railPt = (id) => page.evaluate((id) => {
  const r = document.querySelector(`.ubtn[data-id="${id}"]`).getBoundingClientRect()
  return [r.left + r.width / 2, r.top + r.height / 2]
}, id)
const btnPt = (sel) => page.evaluate((sel) => {
  const r = document.querySelector(sel).getBoundingClientRect()
  return [r.left + r.width / 2, r.top + r.height / 2]
}, sel)

let fails = 0
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ' — ' + info : ''}`)
  if (!ok) fails++
}

// 1. drag from rail to a valid cell
let s0 = await state()
await drag(await railPt('sentinel'), await cellPt(3, 6, 64))
let s1 = await state()
check('레일에서 맵으로 드래그 배치', s1.units === s0.units + 1 && s1.credits === s0.credits - 200)

// 2. drag onto the path -> cancelled
await drag(await railPt('sentinel'), await cellPt(2, 2, 64))
let s2 = await state()
check('설치 불가 지점에서 놓으면 취소', s2.units === s1.units && s2.credits === s1.credits)

// 3. drag back onto the rail -> cancelled
const rp = await railPt('sentinel')
await touch('touchStart', [rp]); await touch('touchMove', [[rp[0] - 40, rp[1]]]); await touch('touchMove', [[rp[0] - 200, rp[1]]]); await touch('touchMove', [[rp[0], rp[1]]]); await touch('touchEnd', [])
await wait(50)
let s3 = await state()
check('드래그를 레일로 되돌리면 취소', s3.units === s1.units)

// 4. tap rail -> tap map -> confirm
await tap(await railPt('railx'))
await tap(await cellPt(11, 6))
const hasConfirm = await page.$('.confirm')
check('탭 배치: 확인 버튼 표시', !!hasConfirm)
if (hasConfirm) await tap(await btnPt('.confirm'))
let s4 = await state()
check('탭 배치: 확인으로 설치', s4.units === s1.units + 1)

// 5. select + sell confirm
await tap(await cellPt(11, 6))
let s5 = await state()
check('유닛 탭으로 선택', s5.sel !== null)
await wait(200)
await tap(await btnPt('[data-sell]'))
const armedText = await page.textContent('[data-sell]')
check('판매 1회 탭: 확정 문구로 바뀜', /판매 확정/.test(armedText ?? ''), armedText)
await tap(await btnPt('[data-sell]'))
let s6 = await state()
check('판매 2회 탭: 판매, 같은 웨이브 전액 환급', s6.units === s4.units - 1 && s6.credits === s4.credits + 400)

// 6. pinch zoom
const c = await cellPt(12, 8)
await touch('touchStart', [[c[0] - 40, c[1]], [c[0] + 40, c[1]]])
for (let i = 1; i <= 10; i++) { await touch('touchMove', [[c[0] - 40 - i * 12, c[1]], [c[0] + 40 + i * 12, c[1]]]); await wait(8) }
await touch('touchEnd', [])
await wait(50)
let s7 = await state()
check('두 손가락 확대', s7.s > s6.s * 1.5 && s7.s <= 2, `${s6.s.toFixed(2)} -> ${s7.s.toFixed(2)}`)

// 7. one-finger pan on empty map
await drag([500, 400], [380, 300], 10)
let s8 = await state()
check('한 손가락 화면 이동', Math.abs(s8.cx - s7.cx) > 50 || Math.abs(s8.cy - s7.cy) > 50)
// zoom back out
await touch('touchStart', [[c[0] - 160, c[1]], [c[0] + 160, c[1]]])
for (let i = 1; i <= 10; i++) { await touch('touchMove', [[c[0] - 160 + i * 12, c[1]], [c[0] + 160 - i * 12, c[1]]]); await wait(8) }
await touch('touchEnd', [])
await page.evaluate(() => window.__nf.view.fit())

await page.screenshot({ path: 'shots/tmp-p2-touch.png' })

// 7b. upgrade by tap from the selection panel (05장): path A step 1 on the first SENTINEL
await tap(await cellPt(3, 6))
await wait(250)
const u0 = await page.evaluate(() => ({ lv: window.__nf.sim.units[0].levels[0], cr: window.__nf.sim.credits }))
await tap(await btnPt('.up[data-path="A"]'))
await wait(100)
const u1 = await page.evaluate(() => ({ lv: window.__nf.sim.units[0].levels[0], cr: window.__nf.sim.credits, tier: document.querySelector('.sel-name .lbl').textContent }))
check('업그레이드 탭 구매', u1.lv === u0.lv + 1 && u1.cr === u0.cr - 120, `${u1.tier}`)
await tap(await cellPt(20, 1))
await wait(200)

// 8a. pause -> resume
await tap(await btnPt('#b-pause'))
const paused = await page.evaluate(() => window.__nf.paused && document.getElementById('overlay').classList.contains('show'))
await page.screenshot({ path: 'shots/tmp-p2-pause.png' })
await tap(await btnPt('[data-a="resume"]'))
const resumed = await page.evaluate(() => !window.__nf.paused && !document.getElementById('overlay').classList.contains('show'))
check('일시정지 → 재개', paused && resumed)

// 8. play the whole chapter (20 waves) by touch, following the build the search adversary
//    found for the balanced class (tools/genomes.json) with the same decision rules as the
//    headless player (tools/depth.ts play + commanderAct). Decisions are read from the sim;
//    every action goes through trusted touch events: drag from the rail, tap a unit, tap an
//    upgrade row, tap an ability, tap the map, tap confirm.
const G = JSON.parse(readFileSync(new URL('../tools/genomes.json', import.meta.url), 'utf8')).balanced
// a placement seed the headless run clears at every ability cadence tried (10/45/90/180 ticks):
// the final boss is a 20-30% loss per run, so a seed that only wins with perfect timing is flaky
const SEED = 1010
const plan = G.order
let upgrades = 0
let strikes = 0
let beacons = 0
// a fresh battle from the pause menu, so the run matches the headless one
await tap(await btnPt('#b-pause'))
await tap(await btnPt('[data-a="restart"]'))
await wait(200)
const fresh = await state()
check('일시정지 → 재시작으로 새 전투', fresh.units === 0 && fresh.wave === 0 && fresh.st === 'build', JSON.stringify({ units: fresh.units, wave: fresh.wave }))
// page-side planner state: order index, picks, ranked cells
await page.evaluate(([G, seed]) => {
  const s = window.__nf.sim
  let x = seed
  const R = () => {
    x = (x + 0x6d2b79f5) | 0
    let t = Math.imul(x ^ (x >>> 15), 1 | x)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const picks = Array.from({ length: 24 }, () => Math.floor(R() * 1000))
  const ranked = {}
  for (const [id, d] of s.data.units) {
    const cells = []
    for (let y = 0; y < s.map.rows; y++) for (let x2 = 0; x2 < s.map.cols; x2++) {
      let ground = true
      for (const [cx, cy] of s.footprintCells(d.footprint, x2, y)) if (s.map.cell(cx, cy) !== 0) ground = false
      if (!ground) continue
      const c = d.footprint / 2
      const v = s.map.coverage(x2 + c, y + c, Math.max(d.base.range, 1), !d.base.elevated)
      if (v > 0) cells.push({ c: [x2, y], v })
    }
    const near = ([cx, cy]) => (d.commander && s.map.def.energyNodes.some(([nx, ny]) => Math.abs(cx + 0.5 - nx) <= 1.01 && Math.abs(cy + 0.5 - ny) <= 1.01) ? 1 : 0)
    cells.sort((a, b) => near(b.c) - near(a.c) || b.v - a.v || a.c[1] - b.c[1] || a.c[0] - b.c[0])
    ranked[id] = cells.map((c) => c.c)
  }
  window.__bot = { G, picks, ranked, i: 0 }
}, [G, SEED])
// the next build action, exactly as depth.ts play() spend() would choose it
const nextAction = () => page.evaluate(() => {
  const s = window.__nf.sim
  const { G, picks, ranked } = window.__bot
  const plans = G.plans
  const tryUpgrade = (budget) => {
    let best = null
    const seen = {}
    for (const u of s.units) {
      const p = plans[u.def.id]
      if (!p) continue
      const idx = seen[u.def.id] ?? 0
      seen[u.def.id] = idx + 1
      const pl = idx < p.aUnits ? p.a : p.b
      const done = u.levels[0] + u.levels[1] + u.levels[2]
      const path = pl[done]
      if (!path) continue
      const st = s.upgradeStatus(u, path)
      if (st.state !== 'buy' || !st.step || st.step.cost > budget) continue
      const typeInv = s.units.filter((x) => x.def.id === u.def.id).reduce((a, x) => a + x.invested, 0)
      if (!best || typeInv < best.typeInv || (typeInv === best.typeInv && st.step.cost < best.cost)) best = { t: 'upgrade', id: u.id, cx: u.cx, cy: u.cy, path, cost: st.step.cost, typeInv }
    }
    return best
  }
  for (let guard = 0; guard < 50; guard++) {
    const b = window.__bot
    const id = G.order[b.i % G.order.length]
    const def = s.data.units.get(id)
    const want = Math.min(G.cap, Math.round(3 + s.wave * G.perWave))
    if (s.units.length >= want) {
      const up = tryUpgrade(Math.min(s.credits, def.cost * G.upRatio))
      if (up) return up
    }
    if (def.commander && s.units.some((u) => u.def.commander)) {
      b.i++
      continue
    }
    if (s.credits < def.cost) return tryUpgrade(s.credits)
    const free = ranked[id].filter(([x, y]) => s.canPlace(id, x, y).ok).slice(0, 6)
    if (!free.length) return tryUpgrade(s.credits)
    const c = free[picks[b.i % picks.length] % free.length]
    return { t: 'place', unit: id, cx: c[0], cy: c[1] }
  }
  return null
})
// the command unit's moves, exactly as depth.ts commanderAct would choose them
const commanderMove = () => page.evaluate(() => {
  const s = window.__nf.sim
  const k = s.units.find((u) => u.def.commander)
  if (!k || s.state !== 'running') return null
  const st = s.abilityStatus(k, 'strike')
  if (st.ok) {
    const half = st.def.params.length / 2
    let best = 0, bestD = 0
    for (let d = half; d < s.map.length; d += 0.5) {
      let n = 0
      for (const e of s.enemies) if (e.alive && Math.abs(e.dist - d) <= half) n += e.def.boss ? 5 : 1
      if (n > best) { best = n; bestD = d }
    }
    if (best >= 5) {
      // a path cell whose projection is closest to the chosen point
      let cell = null, bd = 1e9
      for (let y = 0; y < s.map.rows; y++) for (let x = 0; x < s.map.cols; x++) {
        if (s.map.cell(x, y) !== 1) continue
        const dd = Math.abs(s.map.project(x + 0.5, y + 0.5) - bestD)
        if (dd < bd) { bd = dd; cell = [x, y] }
      }
      return { t: 'strike', k: [k.cx, k.cy], at: cell }
    }
  }
  if (s.abilityStatus(k, 'beacon').ok && s.enemies.some((e) => e.alive && !e.def.boss && e.dist > s.map.length - 4)) return { t: 'beacon', k: [k.cx, k.cy] }
  return null
})
const selectUnitAt = async (cx, cy) => {
  const id = await page.evaluate(([cx, cy]) => window.__nf.sim.unitAt(cx, cy)?.id ?? null, [cx, cy])
  if ((await page.evaluate(() => window.__nf.view.selected)) !== id) await tap(await cellPt(cx, cy))
  await wait(120)
}
const countCmd = (pred) => page.evaluate((src) => window.__nf.sim.log.filter((l) => new Function('c', 'return ' + src)(l.cmd)).length, pred)
for (let guard = 0; guard < 3000; guard++) {
  const st = await state()
  if (st.st === 'won' || st.st === 'lost') break
  const canStart = await page.evaluate(() => window.__nf.sim.canStartWave && !window.__nf.sim.busy)
  if (canStart) {
    for (let n = 0; n < 60; n++) {
      const a = await nextAction()
      if (!a) break
      if (a.t === 'place') {
        const before = (await state()).units
        await drag(await railPt(a.unit), await cellPt(a.cx, a.cy, 64))
        if ((await state()).units === before) { console.log('  배치 실패', a); break }
        await page.evaluate(() => window.__bot.i++)
      } else {
        await selectUnitAt(a.cx, a.cy)
        const before = await page.evaluate((id) => window.__nf.sim.units.find((u) => u.id === id).levels.join(''), a.id)
        await tap(await btnPt(`.up[data-path="${a.path}"]`))
        await wait(320) // the panel's double-tap guard is 300 ms
        const after = await page.evaluate((id) => window.__nf.sim.units.find((u) => u.id === id).levels.join(''), a.id)
        if (after === before) { console.log('  업그레이드 실패', a); break }
        upgrades++
      }
    }
    await tap(await cellPt(20, 1))
    await tap(await btnPt('#b-wave'))
    // boss waves at 1x, like a player watching the telegraphs; the rest at 3x
    const want = [10, 20].includes((await state()).wave) ? '1×' : '3×'
    for (let n = 0; n < 3 && (await page.textContent('#b-speed')) !== want; n++) await tap(await btnPt('#b-speed'))
    if ((await state()).wave === 5) await page.screenshot({ path: 'shots/tmp-p2-w5.png' })
  }
  const m = await commanderMove()
  if (m) {
    await selectUnitAt(m.k[0], m.k[1])
    if (m.t === 'beacon') {
      const b0 = await countCmd("c.ability === 'beacon'")
      await tap(await btnPt('[data-act="ab:beacon"]'))
      if ((await countCmd("c.ability === 'beacon'")) > b0) beacons++
    } else {
      const s0 = await countCmd("c.ability === 'strike'")
      await tap(await btnPt('[data-act="ab:strike"]'))
      await tap(await cellPt(m.at[0], m.at[1]))
      await wait(60)
      if (await page.$('.confirm')) await tap(await btnPt('.confirm'))
      if ((await countCmd("c.ability === 'strike'")) > s0) strikes++
      else await page.evaluate(() => window.__nf.cancelAim())
    }
    await tap(await cellPt(20, 1))
  }
  await wait(150)
}
const fin = await state()
const hasK = plan.includes('kestrel')
if (hasK) check('지휘 기체 능력을 터치로 (연안 포격: 선택 → 능력 → 경로 → 확정, 구조 신호)', strikes > 0, `포격 ${strikes}회 · 신호 ${beacons}회`)
// The last boss loses 20-30% of runs even with the same build (balance.md 13), and a real-time
// touch run cannot match headless timing exactly, so the check is "all 20 waves played by touch
// to an end", not a win. A full touch win is recorded in docs/progress.md.
const reachedEnd = fin.st === 'won' || (fin.st === 'lost' && fin.wave === 20)
check('20웨이브를 터치로 끝까지 (배치·업그레이드·능력 모두 탭)', reachedEnd, `${fin.st === 'won' ? '승리' : '마지막 보스에서 패배'} · units=${fin.units} 업그레이드 ${upgrades}회`)
const resultText = await page.textContent('#overlay')
if (fin.st === 'won') check('승리 화면 문구 + GENESIS', /구역 유지\. 대피 완료율 100%/.test(resultText ?? '') && /회수 보류/.test(resultText ?? ''))
else check('패배 화면 문구 + GENESIS + 재도전 요약', /구역 회수됨\. 대피 완료율 \d+%/.test(resultText ?? '') && /회수 완료/.test(resultText ?? '') && /계열이 부족했다/.test(resultText ?? ''))
const storyOk = await page.evaluate(() => window.__nf.story.fired.has('c1_w01') && window.__nf.story.fired.has('c1_bc_w10') && window.__nf.story.fired.has('c1_card_v09'))
check('이야기: 웨이브 무전·보스 방송·새 적 카드가 실제 판에서 나옴', storyOk)
await page.screenshot({ path: 'shots/tmp-p2-result.png' })
// playtest record: save from the result screen, then re-verify it headlessly
const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-a="export"]')])
await dl.saveAs('shots/tmp-playtest.json')
const { execFileSync } = await import('node:child_process')
let replayOk = true
let replayOut = ''
try { replayOut = execFileSync('npx', ['tsx', 'tools/replay.ts', 'shots/tmp-playtest.json'], { encoding: 'utf8' }) } catch (e) { replayOk = false; replayOut = String(e.stdout ?? e) }
check('플레이 기록 저장 → 헤드리스 재생 일치', replayOk && /재생: 일치/.test(replayOut), replayOut.split('\n').find((l) => l.startsWith('재생')))
check('페이지 오류 없음', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(fails ? `\n${fails}개 실패` : '\n전부 통과')
process.exit(fails ? 1 : 0)
