// Screen flow (19장): boot → hangar → Haewon → briefing → battle → exit (saved) → hangar
// "이어하기" → resume lands on the same state → result screen with stats.
// usage: node tests/flow.mjs   (dev server on :5190)
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)('playwright')

const BASE = process.env.BASE ?? 'http://127.0.0.1:5190'
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1 })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
let fails = 0
const check = (name, ok, info = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ' — ' + info : ''}`)
  if (!ok) fails++
}
await page.goto(BASE + '/', { waitUntil: 'networkidle' })
await page.evaluate(() => localStorage.clear())
await page.goto(BASE + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('.boot')
const bootText = await page.textContent('.steps')
check('부팅: 실제 로드 단계와 수치', /파일 \d+개 검사/.test(bootText) && /유닛 7/.test(bootText) && /이어할 전투 없음/.test(bootText))
await page.waitForSelector('.hangar', { timeout: 6000 })
const menu = await page.$$eval('.h-menu button b', (b) => b.map((x) => x.textContent))
check('격납고: 저장 없으면 이어하기 없음, 작동하는 메뉴만', JSON.stringify(menu) === JSON.stringify(['출격', '작전 기록', '설정']), JSON.stringify(menu))
await page.click('[data-k="sortie"]')
await page.waitForSelector('.haewon')
await page.click('.go')
await page.waitForSelector('.briefing')
check('브리핑: 처음 보는 적은 미확인', (await page.$$('.b-enemies .unk')).length === 6)
await page.click('.start')
await page.waitForFunction(() => window.__nf?.sim)
await page.evaluate(() => {
  const b = window.__nf
  b.cmd({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
  b.cmd({ t: 'place', unit: 'arc', cx: 8, cy: 6 })
  b.cmd({ t: 'wave' })
  b.speed = 3
})
await page.waitForTimeout(4000)
await page.click('#b-pause')
const before = await page.evaluate(() => ({ hash: window.__nf.sim.hash(), tick: window.__nf.sim.tick }))
await page.click('[data-a="exit"]')
await page.waitForSelector('.hangar')
const menu2 = await page.$$eval('.h-menu button b', (b) => b.map((x) => x.textContent))
check('격납고로 나가면 저장, 이어하기가 맨 위', menu2[0] === '이어하기' && menu2[1] === '새 작전', JSON.stringify(menu2))
await page.click('[data-k="resume"]')
await page.waitForFunction(() => window.__nf?.sim && document.querySelector('#overlay.show'))
const after = await page.evaluate(() => ({ hash: window.__nf.sim.hash(), tick: window.__nf.sim.tick, title: document.querySelector('#overlay h2').textContent }))
check('이어하기: 같은 틱·같은 상태(해시 일치), 멈춘 채 시작', after.hash === before.hash && after.tick === before.tick && after.title === '이어하기', `${before.hash}@${before.tick} → ${after.hash}@${after.tick}`)
// reload the page entirely: the save survives
await page.goto(BASE + '/', { waitUntil: 'networkidle' })
await page.waitForSelector('.boot')
check('새로고침 후 부팅에 이어할 전투 표시', /이어할 전투 · 1장 웨이브 1/.test(await page.textContent('.steps')))
await page.waitForSelector('.hangar', { timeout: 6000 })
await page.click('[data-k="resume"]')
await page.waitForFunction(() => window.__nf?.sim && document.querySelector('#overlay.show'))
check('새로고침 후 이어하기도 해시 일치', (await page.evaluate(() => window.__nf.sim.hash())) === before.hash)
// finish: the save is cleared and the result has stats
await page.click('[data-a="resume"]')
await page.evaluate(() => {
  const s = window.__nf.sim
  s.coreHitsBy.set('r07', 5)
  s.core = 0
  s.state = 'lost'
})
await page.waitForSelector('.sheet.stats')
await page.screenshot({ path: 'shots/tmp-result-stats.png' })
const statsText = await page.textContent('.sheet.stats')
check('결과: 피해 분담·웨이브별 코어 손상·처치', /SENTINEL/.test(statsText) && /처치/.test(statsText) && (await page.$$('.wavebars rect')).length === 40)
await page.click('[data-a="exit"]')
await page.waitForSelector('.hangar')
const menu3 = await page.$$eval('.h-menu button b', (b) => b.map((x) => x.textContent))
check('전투가 끝나면 저장 삭제, 최고 기록 갱신', menu3[0] === '출격' && /웨이브 1/.test(await page.textContent('.h-status')), JSON.stringify(menu3))
// settings: reduce motion persists
await page.click('[data-k="settings"]')
await page.check('[data-k="rm"]')
await page.click('[data-k="close"]')
await page.reload({ waitUntil: 'networkidle' })
check('설정: 동작 줄이기 저장·적용', await page.evaluate(() => document.documentElement.classList.contains('reduce-motion')))
check('페이지 오류 없음', errors.length === 0, errors.join(' | '))
await browser.close()
console.log(fails ? `\n${fails}개 실패` : '\n전부 통과')
process.exit(fails ? 1 : 0)
