// Operation log viewer (story.md 8-10): read unlocked logs, see how to unlock the rest.
// Used from the hangar, the pause menu and the result screen.

import type { GameData, StoryEntry } from '../sim/data.ts'
import { saveProgress, type Progress } from './save.ts'

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, html = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  el.innerHTML = html
  return el
}

/** Operation logs (story.md 8-10): read the unlocked ones, see how to unlock the rest. */
export function showLogs(overlay: HTMLElement, data: GameData, progress: Progress, back: () => void) {
  const logs = data.story.filter((e) => e.channel === 'log')
  const owned = new Set(progress.logs)
  overlay.innerHTML = `<div class="sheet panel logs">
    <div class="lbl">OPERATION LOGS · CHAPTER 1</div>
    <h2>작전 기록</h2>
    <div class="loglist"></div>
    <div class="logbody"></div>
    <div class="menu"><button class="btn" data-a="back">돌아가기</button></div></div>`
  const list = overlay.querySelector('.loglist')!
  const body = overlay.querySelector<HTMLElement>('.logbody')!
  const open = (e: StoryEntry) => {
    body.className = `logbody ${e.font === 'sans' ? 'sans' : 'mono'}`
    body.textContent = e.text
    if (!progress.read.includes(e.id)) {
      progress.read.push(e.id)
      saveProgress(progress)
    }
    list.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.id === e.id)))
  }
  for (const e of logs) {
    const has = owned.has(e.id)
    const b = h('button', { class: 'logitem', 'data-id': e.id, 'aria-pressed': 'false' })
    b.innerHTML = has ? `<b></b>${progress.read.includes(e.id) ? '' : '<span class="new lbl">새 기록</span>'}` : `<b></b><small></small>`
    b.querySelector('b')!.textContent = e.title ?? e.id
    if (!has) b.querySelector('small')!.textContent = `잠김 · ${e.unlockText ?? ''}`
    b.disabled = !has
    if (has) b.addEventListener('click', () => open(e))
    list.append(b)
  }
  const first = logs.find((e) => owned.has(e.id) && !progress.read.includes(e.id)) ?? logs.find((e) => owned.has(e.id))
  if (first) open(first)
  else body.textContent = '아직 해금한 기록이 없다.'
  overlay.querySelector('[data-a="back"]')!.addEventListener('click', back)
  overlay.classList.add('show')
}

