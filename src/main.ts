import '@fontsource/ibm-plex-sans-kr/400.css'
import '@fontsource/ibm-plex-sans-kr/600.css'
import '@fontsource/ibm-plex-mono/400.css'
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/ibm-plex-sans-condensed/500.css'
import '@fontsource/ibm-plex-sans-condensed/600.css'
import './ui/tokens.css'
import './ui/battle.css'

import './ui/screens.css'
import { App, type BootStep } from './app.ts'
import { loadBattle, loadProgress } from './game/save.ts'
import { DataError, loadGameData } from './sim/data.ts'

// All game data, as raw text so schema errors can point at file:line.
const raw = import.meta.glob('../data/**/*.json', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

/** FNV-1a over all data files, so a playtest record can tell which numbers it was played on. */
export function dataHash(files: Record<string, string>): string {
  let h = 0x811c9dc5
  for (const k of Object.keys(files).sort()) for (const ch of k + files[k]) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

async function main() {
  const root = document.getElementById('app')!
  const steps: BootStep[] = []
  // fonts first: no screen is drawn in a system font (art.md 7-3)
  let t = performance.now()
  await Promise.all(
    ['400 13px "IBM Plex Sans KR"', '600 13px "IBM Plex Sans KR"', '500 15px "IBM Plex Mono"', '600 11px "IBM Plex Sans Condensed"'].map((f) =>
      document.fonts.load(f),
    ),
  )
  steps.push({ label: '서체', detail: 'IBM Plex Sans KR · Mono · Condensed', ms: Math.round(performance.now() - t) })
  t = performance.now()
  const files: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw)) files[k.replace(/^\.\.\//, '')] = v
  let data
  try {
    data = loadGameData(files)
  } catch (e) {
    const msg = e instanceof DataError ? e.issues.join('\n') : String(e)
    root.innerHTML = `<pre class="err panel">데이터 오류\n\n${msg.replace(/</g, '&lt;')}</pre>`
    throw e
  }
  const waves = [...data.waves.values()].reduce((a, w) => a + w.waves.length, 0)
  steps.push({
    label: '데이터',
    detail: `파일 ${Object.keys(files).length}개 검사 · 유닛 ${data.units.size} · 적 ${data.enemies.size} · 웨이브 ${waves} · 이야기 ${data.story.length}`,
    ms: Math.round(performance.now() - t),
  })
  const hash = dataHash(files)
  const save = loadBattle(hash)
  const progress = loadProgress()
  steps.push({ label: '저장', detail: save ? `이어할 전투 · 1장 웨이브 ${save.wave}` : '이어할 전투 없음', ms: -1 })
  steps.push({ label: '기록', detail: `작전 기록 ${progress.logs.length} / ${data.story.filter((e) => e.channel === 'log').length}`, ms: -1 })
  const app = new App(root, data, hash)
  ;(window as unknown as { __app: App }).__app = app
  const q = new URLSearchParams(location.search)
  // ?screen=battle skips the menus (automated checks, 19장); not linked from the UI
  if (q.get('screen') === 'battle') {
    await app.startBattle(null)
    document.body.dataset.ready = '1'
    return
  }
  app.boot(steps, () => app.hangar())
  document.body.dataset.ready = '1'
}

void main()
