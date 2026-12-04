// Determinism, replay and data-error tests: npm test
import assert from 'node:assert/strict'
import { DataError, loadGameData } from '../src/sim/data.ts'
import { Sim, enemyStatus } from '../src/sim/sim.ts'
import { makeBot, runBuild } from './bots.ts'
import { loadData, readDataFiles } from './nodeData.ts'

let failed = 0
const test = (name: string, fn: () => void) => {
  try {
    fn()
    console.log(`ok   ${name}`)
  } catch (e) {
    failed++
    console.log(`FAIL ${name}\n     ${(e as Error).message.split('\n').join('\n     ')}`)
  }
}

const data = loadData()

test('같은 입력이면 같은 결과 (2회 실행 해시 일치)', () => {
  const a = runBuild(new Sim(data, 'neon_district', 'normal'), makeBot('balanced'))
  const b = runBuild(new Sim(data, 'neon_district', 'normal'), makeBot('balanced'))
  assert.equal(a.hash(), b.hash())
  assert.equal(a.tick, b.tick)
})

test('입력 기록 재생으로 중간 상태 복원 (이어하기)', () => {
  const live = new Sim(data, 'neon_district', 'normal')
  const bot = makeBot('random', 3)
  const stopAt = 60 * 150
  while (live.tick < stopAt && live.state !== 'lost' && live.state !== 'won') {
    if (live.canStartWave && !live.busy) {
      bot(live)
      live.command({ t: 'wave' })
    }
    live.step()
    live.events.length = 0
  }
  const copy = Sim.replay(data, 'neon_district', 'normal', JSON.parse(JSON.stringify(live.log)), live.tick)
  assert.equal(copy.tick, live.tick)
  assert.equal(copy.hash(), live.hash())
})

test('설치 판정: 경로·건물·중복·크레딧', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  assert.equal(s.canPlace('sentinel', 2, 2).reason, '설치 불가: 경로 위')
  assert.equal(s.canPlace('sentinel', 4, 0).reason, '설치 불가: 건물')
  assert.ok(s.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 }))
  assert.equal(s.canPlace('sentinel', 3, 6).reason, '설치 불가: 다른 유닛')
  s.credits = 10
  assert.match(s.canPlace('sentinel', 4, 6).reason!, /크레딧 부족/)
})

test('판매: 같은 웨이브 100%, 이후 70%', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
  const u = s.units[0]
  assert.equal(s.sellValue(u), 200)
  s.command({ t: 'wave' })
  assert.equal(s.sellValue(u), 140)
})

test('고가 구간: 높이 없는 유닛은 못 맞힘', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  const d = (s.map.elevated[0][0] + s.map.elevated[0][1]) / 2
  assert.ok(s.map.isElevated(d))
  assert.ok(!s.map.isElevated(2))
})

test('피해 계수: 중장갑 운동 0.4, 보호막 전기 2.0·에너지 0.25', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.command({ t: 'wave' })
  const mk = (id: string) => {
    const def = data.enemies.get(id)!
    return { id: 0, def, wave: 1, dist: 1, x: 0, y: 0, angle: 0, hp: 100, maxHp: 100, shield: def.shield ? 40 : 0, maxShield: 40, ...enemyStatus(), alive: true }
  }
  const h = mk('h02')
  s.damage(h, 10, 'kinetic', 0)
  assert.equal(h.hp, 96)
  const sh = mk('s04')
  s.damage(sh, 10, 'electric', 0)
  assert.equal(sh.shield, 20)
  s.damage(sh, 40, 'energy', 0)
  assert.equal(sh.shield, 10)
  s.damage(sh, 15, 'kinetic', 0)
  assert.equal(sh.shield, 0)
  assert.equal(sh.hp, 95)
})

test('데이터 오류는 파일과 줄 번호로 알린다', () => {
  const files = readDataFiles()
  const k = 'data/units/sentinel.json'
  files[k] = files[k].replace('"range": 3.2', '"range": "far"')
  try {
    loadGameData(files)
    assert.fail('오류가 나야 함')
  } catch (e) {
    assert.ok(e instanceof DataError)
    const line = files[k].split('\n').findIndex((l) => l.includes('"far"')) + 1
    assert.ok(e.issues.some((m) => m.startsWith(`${k}:${line} base.range`)), e.issues.join('\n'))
  }
})

test('JSON 문법 오류도 줄 번호', () => {
  const files = readDataFiles()
  files['data/difficulty.json'] = '{\n  "normal": {\n    "hp": 1,,\n  }\n}'
  try {
    loadGameData(files)
    assert.fail('오류가 나야 함')
  } catch (e) {
    assert.ok(e instanceof DataError)
    assert.ok(e.issues.some((m) => m.startsWith('data/difficulty.json:3')), e.issues.join('\n'))
  }
})

// ---------------------------------------------------------------- upgrades (05장)
const rich = (opts = {}) => {
  const s = new Sim(data, 'neon_district', 'normal', opts)
  s.credits = 1e6
  s.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
  return { s, u: s.units[0] }
}
const up = (s: Sim, id: number, path: 'A' | 'B' | 'C', n = 1) => {
  for (let i = 0; i < n; i++) if (!s.command({ t: 'upgrade', id, path })) return false
  return true
}

test('경로 규칙: 경로 2개까지, 주력 하나만 3단계 이상, 다른 경로 최대 2', () => {
  const { s, u } = rich()
  assert.ok(up(s, u.id, 'A', 3))
  assert.ok(up(s, u.id, 'B', 2))
  assert.equal(s.upgradeStatus(u, 'B').state, 'locked')
  assert.match(s.upgradeStatus(u, 'B').reason!, /A 경로가 주력/)
  assert.equal(s.upgradeStatus(u, 'C').reason, '경로는 2개까지')
  assert.equal(s.tier(u), 3)
})

test('2-2에서 어느 쪽이든 3단계로 갈 수 있다', () => {
  const { s, u } = rich()
  up(s, u.id, 'A', 2)
  up(s, u.id, 'C', 2)
  assert.equal(s.upgradeStatus(u, 'C').state, 'buy')
  assert.ok(up(s, u.id, 'C'))
  assert.equal(s.upgradeStatus(u, 'A').state, 'locked')
})

test('Tier 6: 3장 전에는 설계 데이터 없음, 해금 시 맵에 하나', () => {
  const a = rich()
  up(a.s, a.u.id, 'A', 5)
  assert.equal(a.s.upgradeStatus(a.u, 'A').state, 'nodata')
  const b = rich({ unlockT6: true })
  assert.ok(up(b.s, b.u.id, 'A', 6))
  b.s.command({ t: 'place', unit: 'sentinel', cx: 4, cy: 6 })
  const v = b.s.units[1]
  up(b.s, v.id, 'A', 5)
  assert.equal(b.s.upgradeStatus(v, 'A').reason, '같은 Tier 6은 맵에 하나')
})

test('효과: 연사·장갑 관통·쌍열·회전포·높이', () => {
  const { s, u } = rich()
  up(s, u.id, 'A', 1)
  assert.ok(Math.abs(s.interval(u) - 0.375) < 1e-3, String(s.interval(u)))
  up(s, u.id, 'A', 2)
  assert.equal(u.stats.armorPen, 0.5)
  assert.equal(u.stats.multishot, 2)
  up(s, u.id, 'A', 2)
  assert.equal(u.stats.multishot, 1)
  assert.ok(Math.abs(u.stats.damage / s.interval(u) - 120) < 1, `DPS ${u.stats.damage / s.interval(u)}`)
  const b = rich()
  up(b.s, b.u.id, 'B', 1)
  assert.ok(b.u.stats.elevated)
})

test('투자액: 판매 환급에 업그레이드 포함', () => {
  const { s, u } = rich()
  up(s, u.id, 'A', 2)
  assert.equal(u.invested, 200 + 120 + 200)
  assert.equal(s.sellValue(u), 520)
})

test('강화 중첩: 같은 종류 100% · 60% · 30%, 자기 자신 제외', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  const cells: [number, number][] = [[3, 6], [4, 6], [3, 5], [5, 6], [4, 5]]
  for (const [x, y] of cells) s.command({ t: 'place', unit: 'sentinel', cx: x, cy: y })
  const [target, ...relays] = s.units
  for (const r of relays) up(s, r.id, 'C', 3)
  s.step()
  assert.ok(Math.abs(target.buffs.range - (0.15 + 0.09 + 0.045)) < 1e-9, String(target.buffs.range))
  assert.deepEqual(target.buffs.list.filter((e) => e.type === 'range').map((e) => e.weight), [1, 0.6, 0.3, 0])
  assert.ok(target.buffs.detect)
  assert.ok(Math.abs(s.range(target) - 3.2 * 1.285) < 1e-9)
})

test('표식: 받는 피해 +25%', () => {
  const { s, u } = rich()
  up(s, u.id, 'B', 3)
  s.command({ t: 'wave' })
  for (let i = 0; i < 60 * 30 && !s.enemies.some((e) => e.markUntil > s.time); i++) s.step()
  const e = s.enemies.find((x) => x.markUntil > s.time)
  assert.ok(e, '표식된 적이 있어야 함')
  const hp = e!.hp
  s.damage(e!, 10, 'energy', 0)
  assert.ok(Math.abs(hp - e!.hp - 12.5) < 1e-9)
})

test('업그레이드가 섞여도 같은 입력이면 같은 결과', () => {
  const run = () => {
    const s = new Sim(data, 'neon_district', 'normal')
    s.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
    s.command({ t: 'wave' })
    for (let i = 0; i < 60 * 200; i++) {
      if (s.canStartWave && !s.busy) {
        s.command({ t: 'upgrade', id: s.units[0].id, path: s.units[0].levels[0] < 3 ? 'A' : 'C' })
        s.command({ t: 'wave' })
      }
      s.step()
    }
    return s
  }
  const a = run()
  const b = run()
  assert.equal(a.hash(), b.hash())
  const c = Sim.replay(data, 'neon_district', 'normal', a.log, a.tick)
  assert.equal(c.hash(), a.hash())
})

// ---------------------------------------------------------------- RAIL-X / ARC mechanics
const fake = (s: Sim, id: string, dist: number, over: Partial<Record<string, number>> = {}) => {
  const def = data.enemies.get(id)!
  const e = { id: 9000 + s.enemies.length, def, wave: 1, dist, x: 0, y: 0, angle: 0, hp: 100, maxHp: 100, shield: def.shield ? 40 : 0, maxShield: 40, ...enemyStatus(), alive: true, ...over }
  s.map.posAt(dist, e)
  s.enemies.push(e)
  return e
}
const unitWith = (id: string, path: 'A' | 'B' | 'C', n: number, cx = 3, cy = 6) => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  s.command({ t: 'place', unit: id, cx, cy })
  const u = s.units[s.units.length - 1]
  for (let i = 0; i < n; i++) assert.ok(s.command({ t: 'upgrade', id: u.id, path }), `${id} ${path}${i + 1}`)
  return { s, u }
}

test('RAIL-X B4 장갑 박리: 중장갑 운동 계수 0.4 → 0.7 (모든 아군)', () => {
  const { s, u } = unitWith('railx', 'B', 4)
  const e = fake(s, 'h02', 5)
  ;(s as unknown as { hitWith: (u: unknown, e: unknown, n: number) => void }).hitWith(u, e, 0.0001)
  const hp = e.hp
  s.damage(e, 10, 'kinetic', 0)
  assert.ok(Math.abs(hp - e.hp - 7) < 1e-6, String(hp - e.hp))
})

test('RAIL-X B3 분쇄 레일: 맞은 적 보호막 50% 제거', () => {
  const { s, u } = unitWith('railx', 'B', 3)
  const e = fake(s, 's04', 5)
  ;(s as unknown as { hitWith: (u: unknown, e: unknown, n: number) => void }).hitWith(u, e, 0.0001)
  assert.ok(e.shield <= 20.0001 && e.shield > 19, String(e.shield))
})

test('RAIL-X B1 충격 탄두: 첫 적만 0.4칸 뒤로, 중장갑 제외', () => {
  const { s, u } = unitWith('railx', 'B', 1)
  const a = fake(s, 'r07', 10)
  const h = fake(s, 'h02', 10)
  const hw = (s as unknown as { hitWith: (u: unknown, e: unknown, n: number, d?: unknown, p?: unknown, f?: boolean) => void }).hitWith.bind(s)
  hw(u, a, 0.0001, undefined, undefined, true)
  hw(u, h, 0.0001, undefined, undefined, true)
  assert.ok(Math.abs(a.dist - 9.6) < 1e-9)
  assert.equal(h.dist, 10)
})

test('ARC B2 누설 전류: 2초간 초당 2 전기 피해', () => {
  const { s, u } = unitWith('arc', 'B', 2)
  const e = fake(s, 'r07', 2)
  ;(s as unknown as { hitWith: (u: unknown, e: unknown, n: number) => void }).hitWith(u, e, 0.0001)
  s.units.length = 0
  const hp = e.hp
  for (let i = 0; i < 60 * 3; i++) s.step()
  assert.ok(Math.abs(hp - e.hp - 4) < 0.05, String(hp - e.hp))
})

test('ARC C3 송전 연결: 주변 아군 명중에 전기 +2', () => {
  const { s } = unitWith('arc', 'C', 3)
  s.command({ t: 'place', unit: 'sentinel', cx: 4, cy: 6 })
  s.step()
  assert.equal(s.units[1].buffs.bonusElectric, 2)
})

test('RAIL-X C3 관측 마스트: 주변 아군이 고가 구간 공격', () => {
  const { s } = unitWith('railx', 'C', 3)
  s.command({ t: 'place', unit: 'sentinel', cx: 4, cy: 6 })
  s.step()
  assert.ok(s.elevatedFor(s.units[1]))
})

test('ARC A3 쌍극: 첫 표적 2기에서 연쇄 2줄', () => {
  const { s, u } = unitWith('arc', 'A', 3, 3, 3)
  s.command({ t: 'wave' })
  let chains = 0
  for (let i = 0; i < 60 * 25 && chains === 0; i++) {
    s.step()
    const c = s.events.filter((e) => e.e === 'chain').length
    if (c) chains = c
    s.events.length = 0
  }
  assert.ok(chains >= 1)
  void u
})

test('에너지: 노드 옆 유닛이 초당 0.3 생산, 상한 50', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  const e0 = s.energy
  s.command({ t: 'place', unit: 'sentinel', cx: 12, cy: 5 })
  for (let i = 0; i < 600; i++) s.step()
  assert.ok(Math.abs(s.energy - e0 - 3) < 0.05, String(s.energy - e0))
  for (let i = 0; i < 60 * 200; i++) s.step()
  assert.equal(s.energy, 50)
})

// ---------------------------------------------------------------- CRYO / OVERCLOCK / REACTOR
test('REACTOR 2×2 배치: 네 칸 모두 판정, 어느 칸을 눌러도 같은 유닛', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  assert.equal(s.canPlace('reactor', 1, 4).ok, false) // overlaps the path
  assert.ok(s.command({ t: 'place', unit: 'reactor', cx: 3, cy: 5 }))
  const r = s.units[0]
  assert.equal(r.x, 4)
  assert.equal(s.unitAt(4, 6)?.id, r.id)
  assert.equal(s.canPlace('sentinel', 4, 6).reason, '설치 불가: 다른 유닛')
  s.command({ t: 'sell', id: r.id })
  assert.ok(s.canPlace('sentinel', 4, 6).ok)
})

test('OVERCLOCK: 공격 속도 +30%, 20초마다 3초 과열, 2칸 안 CRYO가 있으면 과열 없음', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  s.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
  s.command({ t: 'place', unit: 'overclock', cx: 4, cy: 6 })
  const u = s.units[0]
  s.step()
  assert.ok(Math.abs(s.attackSpeedBonus(u) - 0.3) < 1e-9)
  let stalls = 0
  for (let i = 0; i < 60 * 21; i++) {
    s.step()
    if (s.events.some((e) => e.e === 'overheat')) stalls++
    s.events.length = 0
  }
  assert.equal(stalls, 1)
  assert.ok(u.stallUntil > s.time)
  const t = new Sim(data, 'neon_district', 'normal')
  t.credits = 1e6
  t.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
  t.command({ t: 'place', unit: 'overclock', cx: 4, cy: 6 })
  t.command({ t: 'place', unit: 'cryo', cx: 3, cy: 5 })
  for (let i = 0; i < 60 * 41; i++) t.step()
  assert.equal(t.units[0].stallUntil, 0)
})

test('공격 속도 상한 +80%: 오라 + 고출력', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  s.energy = 50
  s.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
  s.command({ t: 'place', unit: 'overclock', cx: 4, cy: 6 })
  s.command({ t: 'upgrade', id: s.units[1].id, path: 'A' })
  assert.ok(s.command({ t: 'place', unit: 'reactor', cx: 5, cy: 5 }))
  s.step()
  assert.ok(s.command({ t: 'overdrive', id: s.units[0].id }))
  assert.ok(Math.abs(s.attackSpeedBonus(s.units[0]) - 0.8) < 1e-9, String(s.attackSpeedBonus(s.units[0])))
})

test('고출력: 에너지 20, 10초, 대상별 재사용, REACTOR 공급 반경 밖이면 버튼 없음', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  s.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
  const u = s.units[0]
  assert.equal(s.overdriveStatus(u).supplier, undefined)
  assert.ok(s.command({ t: 'place', unit: 'reactor', cx: 4, cy: 5 }))
  s.energy = 30
  assert.ok(s.command({ t: 'overdrive', id: u.id }))
  assert.equal(Math.round(s.energy), 10)
  assert.equal(s.command({ t: 'overdrive', id: u.id }), false)
  for (let i = 0; i < 60 * 11; i++) s.step()
  assert.equal(s.damageBonus(u), 0)
})

test('REACTOR 에너지 2.0/s, 2번째 REACTOR는 80%, 상한 +25씩', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  s.command({ t: 'place', unit: 'reactor', cx: 3, cy: 5 })
  s.command({ t: 'place', unit: 'reactor', cx: 20, cy: 10 })
  s.step()
  assert.ok(Math.abs(s.energyRateNow() - (2 + 1.6)) < 1e-9, String(s.energyRateNow()))
  assert.equal(s.energyMax, 100)
})

test('REACTOR C1: 웨이브 종료 +50 CR', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  s.command({ t: 'place', unit: 'reactor', cx: 3, cy: 5 })
  s.command({ t: 'upgrade', id: s.units[0].id, path: 'C' })
  s.command({ t: 'place', unit: 'arc', cx: 3, cy: 3 })
  s.command({ t: 'place', unit: 'arc', cx: 4, cy: 3 })
  s.command({ t: 'wave' })
  let eco = 0
  for (let i = 0; i < 60 * 80 && s.wave === 1 && s.busy; i++) {
    s.step()
    for (const e of s.events) if (e.e === 'economy') eco += e.credits
    s.events.length = 0
  }
  assert.equal(eco, 50)
})

test('REACTOR C5 전력 거래: 에너지 50 → 300 CR, 웨이브당 2회', () => {
  const s = new Sim(data, 'neon_district', 'normal', { unlockT6: true })
  s.credits = 1e6
  s.command({ t: 'place', unit: 'reactor', cx: 3, cy: 5 })
  const r = s.units[0]
  for (let i = 0; i < 5; i++) s.command({ t: 'upgrade', id: r.id, path: 'C' })
  s.energy = 100
  let traded = 0
  const take = () => {
    for (const e of s.events) if (e.e === 'economy' && e.source === r.id) traded += e.credits
    s.events.length = 0
  }
  assert.ok(s.command({ t: 'ability', id: r.id, ability: 'trade' }))
  take()
  for (let i = 0; i < 70; i++) s.step()
  s.energy = 100
  assert.ok(s.command({ t: 'ability', id: r.id, ability: 'trade' }))
  take()
  for (let i = 0; i < 70; i++) s.step()
  s.energy = 100
  assert.match(s.abilityStatus(r, 'trade').reason!, /이번 웨이브 사용 완료/)
  assert.equal(s.command({ t: 'ability', id: r.id, ability: 'trade' }), false)
  take()
  assert.equal(traded, 600)
})

test('CRYO A2 취성: 둔화된 적이 받는 운동 피해 +40%', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  s.command({ t: 'place', unit: 'cryo', cx: 3, cy: 3 })
  s.command({ t: 'upgrade', id: s.units[0].id, path: 'A' })
  s.command({ t: 'upgrade', id: s.units[0].id, path: 'A' })
  s.command({ t: 'wave' })
  let e
  for (let i = 0; i < 60 * 20; i++) {
    s.step()
    e = s.enemies.find((x) => x.brittleUntil > s.time && x.slow > 0)
    if (e) break
  }
  assert.ok(e)
  const hp = e!.hp
  s.damage(e!, 10, 'kinetic', 0)
  assert.ok(Math.abs(hp - e!.hp - 14) < 1e-9, String(hp - e!.hp))
})

// ---------------------------------------------------------------- FORGE WARDEN
const bossSim = (id: string) => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  s.core = 1e9
  const def = data.enemies.get(id)!
  ;(s as unknown as { spawn: (d: unknown, w: number, dist: number) => unknown }).spawn(def, 20, 20)
  const boss = s.enemies.find((e) => e.def.id === id)!
  return { s, boss }
}
const collect = (s: Sim, secs: number) => {
  const evs: { e: string; kind?: string; at: number }[] = []
  for (let i = 0; i < 60 * secs; i++) {
    s.step()
    for (const ev of s.events) evs.push({ ...(ev as object), at: s.time } as { e: string; kind?: string; at: number })
    s.events.length = 0
  }
  return evs
}

test('보스: 생산구는 본체 뒤 0.6칸의 별도 표적, 본체와 함께 사라짐', () => {
  const { s, boss } = bossSim('w00')
  const port = s.enemies.find((e) => e.parentId === boss.id)!
  s.step()
  assert.ok(Math.abs(boss.dist - port.dist - 0.6) < 1e-9)
  s.damage(boss, 1e6, 'electric', 0)
  s.step()
  assert.equal(s.enemies.filter((e) => e.alive).length, 0)
})

test('보스 1단계: 20초마다 장갑판 전환, 3초 전 예고, 저항 50%', () => {
  const { s, boss } = bossSim('w00')
  const evs = collect(s, 21)
  const warn = evs.find((e) => e.e === 'bossWarn' && e.kind === 'plate')!
  const swap = evs.find((e) => e.e === 'bossPlate')!
  assert.ok(swap.at - warn.at >= 2.99, `${swap.at - warn.at}`)
  assert.equal(boss.plate, 2)
  const hp = boss.hp
  s.damage(boss, 100, 'energy', 0)
  assert.ok(Math.abs(hp - boss.hp - 50) < 1e-9)
})

test('보스 2단계: 생산구가 8초마다 드론 4기, 2초 전 예고, 생산구 파괴 시 중단', () => {
  const { s, boss } = bossSim('w00')
  boss.hp = boss.maxHp * 0.5
  const evs = collect(s, 9)
  const warn = evs.find((e) => e.e === 'bossWarn' && e.kind === 'drones')!
  assert.ok(warn)
  assert.equal(s.enemies.filter((e) => e.def.id === 'd01').length, 4)
  const port = s.enemies.find((e) => e.parentId === boss.id)!
  s.damage(port, 1e6, 'kinetic', 0)
  collect(s, 10)
  assert.equal(s.enemies.filter((e) => e.def.id === 'd01' && e.alive).length <= 4, true)
  const before = s.enemies.filter((e) => e.def.id === 'd01').length
  collect(s, 9)
  assert.ok(s.enemies.filter((e) => e.def.id === 'd01').length <= before)
})

test('보스 3단계: 교란 펄스 2.5초 예고, 반경 4칸 아군 강화 6초 정지, REACTOR B3 근처는 면역 + 에너지', () => {
  const { s, boss } = bossSim('w00')
  const p = boss
  // put an OVERCLOCK-buffed SENTINEL right beside the boss's path position
  s.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
  s.command({ t: 'place', unit: 'overclock', cx: 4, cy: 6 })
  const sent = s.units[0]
  p.dist = s.map.project(3.5, 7.5)
  p.hp = p.maxHp * 0.25
  p.rootUntil = 1e9 // hold it beside the units for the test
  const evs = collect(s, 15)
  const warn = evs.find((e) => e.e === 'bossWarn' && e.kind === 'pulse')!
  const hit = evs.find((e) => e.e === 'disrupt')!
  assert.ok(hit.at - warn.at >= 2.49)
  assert.ok(s.blocked(sent))
  assert.equal(s.attackSpeedBonus(sent), 0)
  assert.equal(boss.speedMul, 1.3)
  // a REACTOR with B3 shields units within 2 cells and earns energy per pulse
  const g = bossSim('w00')
  g.s.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
  g.s.command({ t: 'place', unit: 'reactor', cx: 4, cy: 5 })
  const r = g.s.units[1]
  for (let i = 0; i < 3; i++) g.s.command({ t: 'upgrade', id: r.id, path: 'B' })
  g.boss.dist = g.s.map.project(3.5, 7.5)
  g.boss.hp = g.boss.maxHp * 0.25
  g.boss.rootUntil = 1e9
  g.s.energy = 0
  collect(g.s, 15)
  assert.equal(g.s.blocked(g.s.units[0]), false)
  assert.ok(g.s.energy >= 10)
})

test('W-00 약화판은 2단계까지만 (교란 없음)', () => {
  const { s, boss } = bossSim('w00w')
  boss.hp = boss.maxHp * 0.1
  const evs = collect(s, 20)
  assert.equal(evs.some((e) => e.e === 'disrupt'), false)
  assert.equal(boss.phase, 2)
})

// ------------------------------------------------------------------ KESTREL (08장)
const kSim = () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.credits = 1e6
  s.core = 1e9
  assert.ok(s.command({ t: 'place', unit: 'kestrel', cx: 3, cy: 6 }))
  return { s, k: s.units[0] }
}
const gain = (s: Sim, u: unknown, n: number) => (s as unknown as { gainXp: (u: unknown, n: number) => void }).gainXp(u, n)
const spawnAt = (s: Sim, id: string, dist: number) => {
  ;(s as unknown as { spawn: (d: unknown, w: number, dist: number) => unknown }).spawn(data.enemies.get(id)!, 1, dist)
  return s.enemies[s.enemies.length - 1]
}

test('KESTREL: 전투당 1기, 판매 불가, 업그레이드 경로 없음', () => {
  const { s, k } = kSim()
  assert.equal(s.canPlace('kestrel', 4, 6).reason, '지휘 기체는 전투당 1기')
  assert.equal(s.command({ t: 'sell', id: k.id }), false)
  for (const p of ['A', 'B', 'C'] as const) assert.equal(s.upgradeStatus(k, p).state, 'max')
  assert.equal(k.level, 1)
  assert.equal(k.stats.elevated, true)
})

test('KESTREL: 경험치 40 + 12(n−1), 레벨마다 피해 +4%, Lv5 탐지 · Lv10 포격 6칸 · Lv20 연사 0.28', () => {
  const { s, k } = kSim()
  gain(s, k, 39)
  assert.equal(k.level, 1)
  gain(s, k, 1)
  assert.equal(k.level, 2)
  assert.equal(s.xpNeed(k), 52)
  assert.ok(Math.abs(k.stats.damage - 5 * 1.04) < 1e-9)
  assert.equal(k.stats.detect, false)
  gain(s, k, 52 + 64 + 76)
  assert.equal(k.level, 5)
  assert.equal(k.stats.detect, true)
  assert.equal(s.abilitiesOf(k).find((a) => a.id === 'strike')!.params.length, 4)
  gain(s, k, 1e5)
  assert.equal(k.level, 20)
  assert.equal(k.xp, 0)
  assert.equal(k.stats.fireInterval, 0.28)
  const st = s.abilitiesOf(k).find((a) => a.id === 'strike')!.params
  assert.equal(st.length, 6)
  assert.equal(st.mul, 2)
  assert.equal(s.abilitiesOf(k).find((a) => a.id === 'beacon')!.params.time, 14)
})

test('KESTREL: 경로와 평행하게 양옆 2칸을 1칸/s로 왕복', () => {
  const { s, k } = kSim()
  const x0 = k.x
  const y0 = k.y
  let far = 0
  for (let i = 0; i < 60 * 8; i++) {
    s.step()
    far = Math.max(far, Math.hypot(k.x - x0, k.y - y0))
    if (i === 59) assert.ok(Math.abs(Math.hypot(k.x - x0, k.y - y0) - 1) < 0.02)
  }
  assert.ok(Math.abs(far - 2) < 0.02)
  // parallel to the nearest path segment: the axis is a unit vector along x or y on this map
  assert.equal(Math.abs(k.axis[0]) + Math.abs(k.axis[1]), 1)
})

test('KESTREL: 이동은 웨이브당 1회, 100 CR, 원래 칸을 비운다', () => {
  const { s, k } = kSim()
  const cr = s.credits
  assert.ok(s.command({ t: 'move', id: k.id, cx: 4, cy: 6 }))
  assert.equal(s.credits, cr - 100)
  assert.equal(s.unitAt(3, 6), undefined)
  assert.equal(s.unitAt(4, 6)?.id, k.id)
  assert.equal(s.moveStatus(k, 3, 6).reason, '이번 웨이브 이동 완료')
  assert.equal(s.command({ t: 'move', id: k.id, cx: 3, cy: 6 }), false)
  s.command({ t: 'wave' })
  assert.ok(s.command({ t: 'move', id: k.id, cx: 3, cy: 6 }))
  assert.equal(s.moveStatus(k, 2, 2).ok, false)
})

test('KESTREL 연안 포격: 지정 지점 기준 경로 4칸, 폭발 60 × (1 + 0.04 Lv), 에너지 30, 재사용 40s', () => {
  const { s, k } = kSim()
  s.energy = 50
  const p = { x: 0, y: 0, angle: 0 }
  s.map.posAt(30, p)
  const near = spawnAt(s, 'h02', 31.5)
  const far = spawnAt(s, 'h02', 32.5)
  const hp0 = near.hp
  assert.equal(s.command({ t: 'ability', id: k.id, ability: 'strike', at: [p.x + 5, p.y + 5] }), false) // off the path
  assert.equal(s.command({ t: 'ability', id: k.id, ability: 'strike' }), false) // needs a point
  assert.ok(s.command({ t: 'ability', id: k.id, ability: 'strike', at: [p.x, p.y] }))
  assert.equal(s.energy, 20)
  assert.ok(near.hp < hp0, 'enemy inside the span is hit')
  assert.equal(far.hp, far.maxHp, 'enemy 2.5 cells away is not')
  assert.equal(s.abilityStatus(k, 'strike').ok, false)
  assert.ok((s.abilityStatus(k, 'strike').readyIn ?? 0) > 39)
})

test('KESTREL 구조 신호: 10초간 코어 피해 50%, 보스 도달은 그대로', () => {
  const { s, k } = kSim()
  s.core = 20
  s.energy = 50
  assert.ok(s.command({ t: 'ability', id: k.id, ability: 'beacon' }))
  assert.equal(s.energy, 25)
  for (let i = 0; i < 4; i++) spawnAt(s, 'r07', s.map.length - 0.01)
  s.step()
  assert.equal(s.core, 18) // 4 leaks of 1, half saved
  s.beaconUntil = s.time + 5
  spawnAt(s, 'w00w', s.map.length - 0.001)
  s.step()
  assert.equal(s.core, 0)
})

test('KESTREL: 웨이브 종료 +40 XP, 입력 기록 재생 일치 (포격·이동 포함)', () => {
  const s = new Sim(data, 'neon_district', 'normal')
  s.command({ t: 'place', unit: 'sentinel', cx: 3, cy: 6 })
  s.command({ t: 'place', unit: 'kestrel', cx: 12, cy: 5 }) // next to an energy node: abilities need energy (07장)
  const k = s.units[1]
  const p = { x: 0, y: 0, angle: 0 }
  s.map.posAt(8, p)
  let struck = false
  s.command({ t: 'wave' })
  while (s.tick < 60 * 240 && (s.state === 'running' || !struck)) {
    if (s.state === 'build') s.command({ t: 'wave' })
    if (!struck && s.enemies.length && s.energy >= 30) struck = s.command({ t: 'ability', id: k.id, ability: 'strike', at: [p.x, p.y] })
    s.step()
    s.events.length = 0
  }
  assert.ok(struck)
  assert.equal(s.state, 'build')
  assert.ok(k.level >= 2 || k.xp >= 40)
  assert.ok(s.command({ t: 'move', id: k.id, cx: 12, cy: 3 }))
  for (let i = 0; i < 120; i++) s.step()
  const copy = Sim.replay(data, 'neon_district', 'normal', JSON.parse(JSON.stringify(s.log)), s.tick)
  assert.equal(copy.hash(), s.hash())
})

test('데이터: role commander와 commander 블록은 함께', () => {
  const files = readDataFiles()
  const k = JSON.parse(files['data/units/kestrel.json'])
  k.role = 'attack'
  files['data/units/kestrel.json'] = JSON.stringify(k, null, 2)
  assert.throws(() => loadGameData(files), (e: Error) => e instanceof DataError && /kestrel\.json:\d+ role/.test(e.message))
})

// ------------------------------------------------------------------ story (story.md §8-9)
import { StoryDirector, defeatSummary, type StoryOut } from '../src/game/story.ts'
import { rankedCells } from './depth.ts'

const storyRun = (strong: boolean) => {
  const s = new Sim(data, 'neon_district', 'normal')
  const dir = new StoryDirector(data, s)
  const outs: (StoryOut & { wave: number; tick: number })[] = []
  if (strong) {
    s.credits = 1e6
    const ranked = rankedCells(data, s)
    s.command({ t: 'place', unit: 'kestrel', cx: 12, cy: 5 })
    const team = ['sentinel', 'sentinel', 'arc', 'arc', 'railx', 'railx', 'cryo', 'sentinel', 'arc', 'railx', 'cryo', 'sentinel']
    for (const id of team) {
      const c = ranked.get(id)!.find(([x, y]) => s.canPlace(id, x, y).ok)!
      s.command({ t: 'place', unit: id, cx: c[0], cy: c[1] })
    }
    // C1 detection on two SENTINELs, firepower paths on the rest
    let det = 0
    for (const u of s.units) {
      if (u.def.commander) continue
      const path = u.def.id === 'cryo' ? 'B' : u.def.id === 'sentinel' && det++ < 2 ? 'C' : 'A'
      for (let k = 0; k < 4; k++) s.command({ t: 'upgrade', id: u.id, path })
    }
    s.credits = 0
  }
  const take = () => {
    for (const o of dir.observe(s.events)) outs.push({ ...o, wave: s.wave, tick: s.tick })
    s.events.length = 0
  }
  take()
  while (s.state !== 'won' && s.state !== 'lost' && s.tick < 60 * 60 * 40) {
    if (s.canStartWave && !s.busy) s.command({ t: 'wave' })
    take()
    s.step()
    take()
  }
  return { s, dir, outs }
}

test('이야기: 웨이브 시작 무전 1회씩, 반응 무전은 웨이브당 1회까지, 카드는 그 웨이브 시작 전', () => {
  const { s, outs } = storyRun(true)
  assert.equal(s.state, 'won', `strong scripted team should win (wave ${s.wave}, core ${s.core})`)
  const radio = outs.filter((o) => o.kind === 'radio')
  for (let w = 1; w <= 20; w++) assert.equal(radio.filter((o) => o.entry.trigger?.type === 'waveStart' && o.wave === w).length, 1, `W${w} line`)
  const reactPerWave = new Map<number, number>()
  for (const o of radio) if (o.entry.reactive) reactPerWave.set(o.wave, (reactPerWave.get(o.wave) ?? 0) + 1)
  for (const [w, n] of reactPerWave) assert.ok(n <= 1, `wave ${w}: ${n} reactive lines`)
  assert.ok(radio.some((o) => o.entry.id === 'c1_k_placed'), 'KESTREL placement line')
  // each card before the first wave that has its enemy
  for (const c of outs.filter((o) => o.kind === 'card')) {
    const first = s.waveSet.waves.findIndex((w) => w.groups.some((g) => g.enemy === (c as { enemy: string }).enemy)) + 1
    assert.ok(c.wave < first, `${c.entry.id} shown at wave ${c.wave}, enemy arrives in W${first}`)
  }
  assert.equal(outs.filter((o) => o.kind === 'card').length, 6)
  const bc = outs.filter((o) => o.kind === 'broadcast').map((o) => [o.entry.id, o.wave])
  assert.deepEqual(bc, [['c1_bc_w10', 10], ['c1_bc_w20', 20], ['c1_bc_win', 20]])
  assert.ok(radio.some((o) => o.entry.id === 'c1_kill10') && radio.some((o) => o.entry.id === 'c1_kill20'))
})

test('이야기: 기록 해금 — 클리어 L1, 10웨이브 보스 L2, 코어 손상 10 이하 L3, 이미 가진 기록은 다시 안 나옴', () => {
  const { dir, outs } = storyRun(true)
  const got = outs.filter((o) => o.kind === 'unlock').map((o) => o.entry.id)
  assert.ok(got.includes('c1_log_L1') && got.includes('c1_log_L2'))
  assert.equal(got.includes('c1_log_L3'), dir.damageTaken <= 10)
  assert.equal(got.includes('c1_log_L4'), false) // HARD only
  const s2 = new Sim(data, 'neon_district', 'normal')
  const d2 = new StoryDirector(data, s2, { ownedLogs: ['c1_log_L1'] })
  s2.state = 'won'
  const again = d2.observe([{ e: 'end', won: true }]).filter((o) => o.kind === 'unlock').map((o) => o.entry.id)
  assert.equal(again.includes('c1_log_L1'), false)
})

test('이야기: 패배 방송 문구와 재도전 요약', () => {
  const { s, outs } = storyRun(false)
  assert.equal(s.state, 'lost')
  const lose = outs.find((o) => o.entry.id === 'c1_bc_lose')!
  const pct = Math.round(s.evacuation() * 100)
  assert.equal((lose as { text: string }).text, `7구역 회수 완료. 대피 완료율 ${pct}%. 해원 전력 수요 −${(s.evacuation() * 2.1).toFixed(1)}%.`)
  assert.match(defeatSummary(s)!, /^웨이브 \d+, .+에게 코어 손상의 \d+%\. .+ 계열이 부족했다\.$/)
  // with nothing built, the first-damage line comes, and only one reactive line per wave
  assert.ok(outs.some((o) => o.entry.id === 'c1_r_core_first'))
})

test('이야기 데이터: 없는 적을 가리키면 파일과 줄 번호', () => {
  const files = readDataFiles()
  files['data/story/c1.json'] = files['data/story/c1.json'].replace('"enemy": "v09"', '"enemy": "v99"')
  assert.throws(() => loadGameData(files), (e: Error) => e instanceof DataError && /c1\.json:\d+ .*없는 적 "v99"/.test(e.message))
})

if (failed) {
  console.log(`\n${failed}개 실패`)
  process.exit(1)
}
console.log('\n전부 통과')
