// Small persistent progress (logs owned and read). Browser storage can be missing or
// blocked (private mode, previews), so every access is guarded and the game works without it.
// Full save/resume (command-log replay) comes with the save bundle.

const KEY = 'nf.progress.v1'

export interface Progress {
  logs: string[]
  read: string[]
}

export function loadProgress(): Progress {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const p = JSON.parse(raw) as Partial<Progress>
      return { logs: Array.isArray(p.logs) ? p.logs : [], read: Array.isArray(p.read) ? p.read : [] }
    }
  } catch {
    /* storage unavailable: start empty */
  }
  return { logs: [], read: [] }
}

export function saveProgress(p: Progress) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p))
  } catch {
    /* storage unavailable: progress lives for this session only */
  }
}
