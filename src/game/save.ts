// Small persistent progress (logs owned and read). Browser storage can be missing or
// blocked (private mode, previews), so every access is guarded and the game works without it.
// Full save/resume (command-log replay) comes with the save bundle.

const KEY = 'nf.progress.v1'

export interface Progress {
  logs: string[]
  read: string[]
  /** enemy types met at least once (briefing shows the rest as "미확인") */
  seen: string[]
  /** best chapter-1 result */
  best: { cleared: boolean; core: number; wave: number; evac: number } | null
}

export function loadProgress(): Progress {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const p = JSON.parse(raw) as Partial<Progress>
      return {
        logs: Array.isArray(p.logs) ? p.logs : [],
        read: Array.isArray(p.read) ? p.read : [],
        seen: Array.isArray(p.seen) ? p.seen : [],
        best: p.best && typeof p.best === 'object' ? p.best : null,
      }
    }
  } catch {
    /* storage unavailable: start empty */
  }
  return { logs: [], read: [], seen: [], best: null }
}

export function resetProgress() {
  try {
    localStorage.removeItem(KEY)
    localStorage.removeItem('nf.battle.v1')
  } catch {
    /* storage unavailable */
  }
}

export function saveProgress(p: Progress) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p))
  } catch {
    /* storage unavailable: progress lives for this session only */
  }
}

// ---------------------------------------------------------------- battle save (resume = replay)

const BATTLE_KEY = 'nf.battle.v1'

export interface BattleSave {
  v: 1
  dataHash: string
  map: string
  difficulty: string
  /** every accepted command with its tick; replaying them reproduces the battle exactly */
  log: { tick: number; cmd: unknown }[]
  tick: number
  wave: number
  core: number
  savedAt: string
}

export function loadBattle(dataHash: string): BattleSave | null {
  try {
    const raw = localStorage.getItem(BATTLE_KEY)
    if (!raw) return null
    const b = JSON.parse(raw) as BattleSave
    // numbers changed since the save: the replay would land somewhere else, so it is not offered
    if (b.v !== 1 || b.dataHash !== dataHash) return null
    return b
  } catch {
    return null
  }
}

export function saveBattle(b: BattleSave) {
  try {
    localStorage.setItem(BATTLE_KEY, JSON.stringify(b))
  } catch {
    /* storage unavailable */
  }
}

export function clearBattle() {
  try {
    localStorage.removeItem(BATTLE_KEY)
  } catch {
    /* storage unavailable */
  }
}

// ---------------------------------------------------------------- settings

const SETTINGS_KEY = 'nf.settings.v1'

export interface Settings {
  /** 08장 "동작 줄이기": every movement becomes a 100 ms fade */
  reduceMotion: boolean
}

export function loadSettings(): Settings {
  const sys = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (raw) return { reduceMotion: !!JSON.parse(raw).reduceMotion }
  } catch {
    /* storage unavailable */
  }
  return { reduceMotion: sys }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s))
  } catch {
    /* storage unavailable */
  }
}
