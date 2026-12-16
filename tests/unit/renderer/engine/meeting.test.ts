import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { collaboratingTeams, foldBoard, MEETING_AFTER_MS, meetingBoard, MeetingWatch, rowState, type MeetingRow } from '../../../../src/renderer/src/engine/sim/meeting';
import { meetingBoardLayout } from '../../../../src/renderer/src/engine/render/overlay';
import { OfficeSim } from '../../../../src/renderer/src/engine/sim/sim';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';

/* (WP11b) the meeting room: only for real collaboration, one meeting at a time */

const NOW = 1_765_000_000_000;
const STEP = 1000 / 30;

function snap(id: string, patch: Partial<AgentSnapshot> = {}): AgentSnapshot {
  return {
    id,
    sessionId: id,
    kind: 'main',
    origin: 'cli',
    displayName: id,
    avatarSeed: id.length * 7919 + id.charCodeAt(0),
    project: { key: '/work/demo-a', cwd: '/work/demo-a', name: 'demo-a' },
    status: 'working',
    activity: 'thinking',
    statusSince: NOW - 60_000,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    counters: { toolCalls: 0, edits: 0, commands: 0, errors: 0, turns: 0 },
    createdAt: NOW - 100_000,
    lastActivityAt: NOW,
    capabilities: { canMessage: false, canInterrupt: false, canApprove: false },
    ...patch
  };
}

const intern = (id: string, parentId: string, title: string, patch: Partial<AgentSnapshot> = {}): AgentSnapshot =>
  snap(id, { kind: 'subagent', parentId, title, displayName: `实习生${id}`, statusSince: NOW - 1000, ...patch });

function run(sim: OfficeSim, ms: number, each?: () => void): void {
  for (let t = 0; t < ms; t += STEP) {
    sim.update(STEP);
    each?.();
  }
}

const team = (): AgentSnapshot[] => [
  snap('lead', { title: '整理季度对账' }),
  intern('i1', 'lead', '核对银行流水'),
  intern('i2', 'lead', '汇总发票'),
  intern('i3', 'lead', '检查报销单')
];

describe('collaboratingTeams / MeetingWatch', () => {
  it('a team needs a busy lead and two interns working or waiting', () => {
    expect([...collaboratingTeams(team()).keys()]).toEqual(['lead']);
    expect(collaboratingTeams([snap('lead'), intern('i1', 'lead', 'x')]).size).toBe(0);
    expect(collaboratingTeams([snap('lead', { status: 'idle' }), intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y')]).size).toBe(0);
    // unrelated sessions in the same project are no team
    expect(collaboratingTeams([snap('a'), snap('b'), snap('c')]).size).toBe(0);
    // waiting interns still collaborate; finished ones do not
    expect(collaboratingTeams([snap('lead'), intern('i1', 'lead', 'x', { status: 'waiting', waiting: { reason: 'permission', certain: true } }), intern('i2', 'lead', 'y')]).size).toBe(1);
    expect(collaboratingTeams([snap('lead'), intern('i1', 'lead', 'x', { status: 'done' }), intern('i2', 'lead', 'y')]).size).toBe(0);
  });

  it('due only after 5 s; a team that stops starts over', () => {
    const w = new MeetingWatch();
    const t = new Map([['lead', ['i1', 'i2']]]);
    w.observe(t, 0);
    expect(w.due(MEETING_AFTER_MS - 1)).toBe(null);
    w.observe(new Map(), 3000);
    w.observe(t, 4000);
    expect(w.due(MEETING_AFTER_MS + 1000)).toBe(null);
    expect(w.due(4000 + MEETING_AFTER_MS)).toBe('lead');
  });

  it('row states: a turn end = handed in, an error that left stays an error, anything else that left = left', () => {
    expect(rowState(intern('i', 'l', 'x', { status: 'done' }), 'working')).toBe('returned');
    expect(rowState(intern('i', 'l', 'x', { status: 'idle' }), 'working')).toBe('returned');
    // only a real turn end counts as handed in: gone from working / unconfirmed is "left"
    expect(rowState(undefined, 'returned')).toBe('returned');
    expect(rowState(intern('i', 'l', 'x', { status: 'offline' }), 'returned')).toBe('returned');
    expect(rowState(undefined, 'working')).toBe('left');
    expect(rowState(intern('i', 'l', 'x', { status: 'offline' }), 'unknown')).toBe('left');
    expect(rowState(intern('i', 'l', 'x', { status: 'offline' }), 'waiting')).toBe('left');
    expect(rowState(undefined, 'error')).toBe('error');
    expect(rowState(intern('i', 'l', 'x', { status: 'waiting', waiting: { reason: 'question', certain: false } }), 'working')).toBe('maybe');
    expect(rowState(intern('i', 'l', 'x', { unconfirmedSince: NOW }), 'working')).toBe('unknown');
  });
});

describe('the whiteboard text', () => {
  const rows = (states: MeetingRow['state'][], chair = true): MeetingRow[] => states.map((state, i) => ({ id: `i${i}`, name: `实习生${i}`, desc: `任务${i}`, state, chair }));

  it('title, participants, one row per intern, the phase', () => {
    const v = meetingBoard('整理季度对账', rows(['returned', 'returned', 'working']), 'zh-CN');
    expect(v.title).toBe('整理季度对账');
    expect(v.count).toBe('3 位员工参与');
    expect(v.rows.map((r) => r.mark)).toEqual(['…', '✓ 已交回', '✓ 已交回']);
    expect(v.phase).toBe('分头处理中 · 2/3 份已交回');
    expect(v.summing).toBe(false);
    const all = meetingBoard('整理季度对账', rows(['returned', 'returned', 'returned']), 'zh-CN');
    expect(all.phase).toBe('汇总中');
    expect(all.summing).toBe(true);
  });

  it('no title: the first delegation; waiting raises a hand; English', () => {
    const v = meetingBoard(undefined, rows(['waiting', 'working']), 'zh-CN');
    expect(v.title).toBe('任务0');
    expect(v.rows[0]!.mark).toBe('举手');
    expect(v.rows[0]!.tone).toBe('wait');
    const en = meetingBoard('Quarterly close', rows(['returned', 'working']), 'en');
    expect(en.count).toBe('2 people');
    expect(en.phase).toBe('In parallel · 1/2 handed in');
  });

  it('long titles are clipped; more rows than fit fold into "还有 N 位"', () => {
    const v = meetingBoard('这是一个非常非常长的会议标题需要被截断才能放进白板里', rows(['working', 'working', 'working', 'working', 'working', 'working']), 'zh-CN');
    expect(v.title.endsWith('…')).toBe(true);
    expect(v.rows).toHaveLength(6);
    const f = foldBoard(v, 4);
    expect(f.rows).toHaveLength(3);
    expect(f.more).toBe('还有 3 位');
    expect(foldBoard(v, 6).more).toBe(null);
  });

  it('the most urgent rows come first, then fold: a raised hand is never folded away', () => {
    const v = meetingBoard('t', rows(['returned', 'returned', 'working', 'left', 'unknown', 'maybe', 'error', 'waiting']), 'zh-CN');
    expect(v.rows.map((r) => r.tone)).toEqual(['wait', 'error', 'maybe', 'muted', 'muted', 'muted', 'ok', 'ok']);
    expect(v.rows.map((r) => r.mark)).toEqual(['举手', '× 遇到困难', '举手？', '? 无法确认', '…', '? 已离开', '✓ 已交回', '✓ 已交回']);
    expect(foldBoard(v, 2).rows[0]!.mark).toBe('举手');
  });

  it('the phase: split while anyone still works or waits; then 汇总中, with who is stuck or left', () => {
    expect(meetingBoard('t', rows(['returned', 'unknown']), 'zh-CN').phase).toBe('分头处理中 · 1/2 份已交回 · 1 位无法确认');
    expect(meetingBoard('t', rows(['returned', 'maybe']), 'zh-CN').summing).toBe(false);
    const e = meetingBoard('t', rows(['returned', 'error']), 'zh-CN');
    expect(e.phase).toBe('汇总中 · 1 位遇到困难');
    expect(e.summing).toBe(true);
    const l = meetingBoard('t', rows(['returned', 'left', 'left', 'error']), 'zh-CN');
    expect(l.phase).toBe('汇总中 · 1 位遇到困难 · 2 位已离开');
    expect(meetingBoard('t', rows(['left']), 'en').phase).toBe('Summing up · 1 left');
  });

  it('interns without a chair are one line, "+N 在工位"', () => {
    const v = meetingBoard('t', [...rows(['working', 'working']), ...rows(['working', 'working', 'working'], false).map((r, i) => ({ ...r, id: `d${i}` }))], 'zh-CN');
    expect(v.count).toBe('5 位员工参与');
    expect(v.rows).toHaveLength(2);
    expect(v.away).toBe('+3 在工位');
    expect(v.phase).toBe('分头处理中 · 0/5 份已交回');
    // a raised hand at a desk is still listed
    const w = meetingBoard('t', [...rows(['working']), { id: 'd', name: 'D', desc: 'x', state: 'waiting', chair: false }], 'zh-CN');
    expect(w.rows.map((r) => r.mark)).toEqual(['举手', '…']);
    expect(w.away).toBe(null);
  });
});

describe('the meeting in the office', () => {
  it('starts only after 5 s of real collaboration; lead at the whiteboard, interns seated', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents(team(), NOW);
    run(sim, 4000);
    expect(sim.meeting).toBe(null);
    run(sim, 1500);
    expect(sim.meeting?.lead).toBe('lead');
    expect(sim.meeting!.rows.map((r) => r.id)).toEqual(['i1', 'i2', 'i3']);
    run(sim, 30_000);
    const lead = sim.actors.get('lead')!;
    expect(lead.spot?.id).toBe('meeting:lead');
    expect(lead.atSpot).toBe(true);
    for (const id of ['i1', 'i2', 'i3']) {
      const a = sim.actors.get(id)!;
      expect(a.spot?.kind).toBe('meeting');
      expect(a.atSpot).toBe(true);
    }
    const v = sim.meetingBoardView('zh-CN')!;
    expect(v.title).toBe('整理季度对账');
    expect(v.count).toBe('3 位员工参与');
    expect(v.phase).toBe('分头处理中 · 0/3 份已交回');
  });

  it('a single subagent, or a blip shorter than 5 s, never makes a meeting', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([snap('lead'), intern('i1', 'lead', 'x')], NOW);
    run(sim, 20_000);
    expect(sim.meeting).toBe(null);
    sim.setAgents(team(), NOW + 20_000);
    run(sim, 3000);
    sim.setAgents([snap('lead'), intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y', { status: 'done' }), intern('i3', 'lead', 'z', { status: 'done' })], NOW + 23_000);
    run(sim, 20_000);
    expect(sim.meeting).toBe(null);
  });

  it('one meeting at a time: the second team stays out of the room', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    const other = [snap('lead2', { project: { key: '/work/demo-b', cwd: '/work/demo-b', name: 'demo-b' } }), intern('j1', 'lead2', 'a'), intern('j2', 'lead2', 'b')];
    sim.setAgents([...team(), ...other], NOW);
    run(sim, 40_000);
    expect(sim.meeting?.lead).toBe('lead');
    for (const id of ['lead2', 'j1', 'j2']) expect(sim.actors.get(id)!.spot?.kind).not.toBe('meeting');
    expect(sim.actors.get('lead2')!.spot?.kind).toBe('desk');
  });

  it('interns hand in and leave; all in → 汇总中; the lead finishes → back to the desk, the room empties', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents(team(), NOW);
    run(sim, 40_000);
    const lead = sim.actors.get('lead')!;
    // two report back
    let t = NOW + 40_000;
    const done = (id: string, title: string) => intern(id, 'lead', title, { status: 'done', statusSince: t });
    sim.setAgents([snap('lead', { title: '整理季度对账' }), done('i1', '核对银行流水'), done('i2', '汇总发票'), intern('i3', 'lead', '检查报销单')], t);
    let handIn = false;
    run(sim, 1000, () => {
      if (sim.actors.get('i1')?.pose === 'putDown') handIn = true;
    });
    expect(handIn).toBe(true);
    expect(sim.meetingBoardView('zh-CN')!.phase).toBe('分头处理中 · 2/3 份已交回');
    run(sim, 30_000);
    expect(sim.meeting!.reports.map((r) => r.intern).sort()).toEqual(['i1', 'i2']);
    expect(sim.actors.has('i1')).toBe(false);
    // still listed as finished: they do not walk back in
    sim.setAgents([snap('lead', { title: '整理季度对账' }), done('i1', '核对银行流水'), done('i2', '汇总发票'), intern('i3', 'lead', '检查报销单')], t + 30_000);
    run(sim, 5000);
    expect(sim.actors.has('i1')).toBe(false);
    expect(sim.actors.has('i2')).toBe(false);
    t += 31_000;
    sim.setAgents([snap('lead', { title: '整理季度对账' }), done('i3', '检查报销单')], t);
    run(sim, 500);
    const v = sim.meetingBoardView('zh-CN')!;
    expect(v.phase).toBe('汇总中');
    expect(v.rows.every((r) => r.mark === '✓ 已交回')).toBe(true);
    expect(lead.spot?.id).toBe('meeting:lead');
    // the lead's turn ends: the meeting is over, the lead goes back and puts the deliverable down
    t += 5000;
    sim.setAgents([snap('lead', { title: '整理季度对账', status: 'done', activity: 'none', statusSince: t, delivery: { at: t, durationSec: 300, summary: '对账表', edits: 3, commands: 1 } })], t);
    expect(sim.meeting).toBe(null);
    expect(sim.meetingBoardView('zh-CN')).toBe(null);
    const poses = new Set<string>();
    let atDesk = false;
    run(sim, 25_000, () => {
      poses.add(lead.pose);
      if (lead.atSpot && lead.spot?.kind === 'desk') atDesk = true;
    });
    expect(atDesk).toBe(true);
    expect(poses.has('stretch')).toBe(true);
    expect(lead.placed).toBe(true);
  });

  it('a waiting intern raises a hand in the meeting room; the lead waiting does too', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents(team(), NOW);
    run(sim, 40_000);
    const w = { status: 'waiting' as const, waiting: { reason: 'permission' as const, certain: true } };
    sim.setAgents([snap('lead', { title: '整理季度对账', ...w }), intern('i1', 'lead', '核对银行流水', w), intern('i2', 'lead', '汇总发票'), intern('i3', 'lead', '检查报销单')], NOW + 40_000);
    run(sim, 2000);
    expect(sim.meeting).not.toBe(null);
    expect(sim.actors.get('i1')!.pose).toBe('raiseHand');
    expect(sim.actors.get('lead')!.pose).toBe('raiseHand');
    expect(sim.meetingBoardView('zh-CN')!.rows[0]!.mark).toBe('举手');
  });
});

describe('the meeting board stays true to the data (review findings)', () => {
  const W = { status: 'waiting' as const, waiting: { reason: 'permission' as const, certain: true } };
  const lead = (patch: Partial<AgentSnapshot> = {}) => snap('lead', { title: '整理季度对账', ...patch });

  it('an intern that finished before the meeting is not part of it, until it works again', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    const early = intern('i0', 'lead', '早', { status: 'idle', activity: 'none', statusSince: NOW - 60_000 });
    sim.setAgents([lead(), early, intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y')], NOW);
    run(sim, 40_000);
    expect(sim.meetingBoardView('zh-CN')!.count).toBe('2 位员工参与');
    sim.setAgents([lead(), intern('i0', 'lead', '早', { statusSince: NOW + 40_000 }), intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y')], NOW + 40_000);
    run(sim, 1000);
    const v = sim.meetingBoardView('zh-CN')!;
    expect(v.count).toBe('3 位员工参与');
    expect(v.phase).toBe('分头处理中 · 0/3 份已交回');
  });

  it('more interns than chairs (and later batches): all counted, "+N 在工位", never 汇总中 while one works', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    const many = Array.from({ length: 8 }, (_, i) => intern(`a${i}`, 'lead', `任务${i}`));
    sim.setAgents([lead(), ...many], NOW);
    run(sim, 40_000);
    let v = sim.meetingBoardView('zh-CN')!;
    expect(v.count).toBe('8 位员工参与');
    expect(v.away).toBe('+2 在工位');
    // batch a finishes, batch b starts: the freed chairs are used again
    let t = NOW + 40_000;
    sim.setAgents([lead(), ...many.map((m) => ({ ...m, status: 'done' as const, statusSince: t }))], t);
    run(sim, 30_000);
    t += 30_000;
    const b = Array.from({ length: 3 }, (_, i) => intern(`b${i}`, 'lead', `第二批${i}`, { statusSince: t }));
    sim.setAgents([lead(), ...b], t);
    run(sim, 30_000);
    v = sim.meetingBoardView('zh-CN')!;
    expect(v.count).toBe('11 位员工参与');
    expect(v.summing).toBe(false);
    expect(v.phase).toBe('分头处理中 · 8/11 份已交回');
    for (const id of ['b0', 'b1', 'b2']) expect(sim.actors.get(id)!.spot?.kind).toBe('meeting');
    expect(sim.actors.get('lead')!.pose).toBe('chat');
  });

  it('an unconfirmed intern is counted from the start, keeps the split phase and its own "? 无法确认" row', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([lead(), intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y'), intern('i3', 'lead', 'z', { unconfirmedSince: NOW - 2000 })], NOW);
    run(sim, 40_000);
    const t = NOW + 40_000;
    sim.setAgents([lead(), intern('i1', 'lead', 'x', { status: 'done', statusSince: t }), intern('i2', 'lead', 'y', { status: 'done', statusSince: t }), intern('i3', 'lead', 'z', { unconfirmedSince: NOW - 2000 })], t);
    run(sim, 1000);
    const v = sim.meetingBoardView('zh-CN')!;
    expect(v.count).toBe('3 位员工参与');
    expect(v.phase).toBe('分头处理中 · 2/3 份已交回 · 1 位无法确认');
    // never summed up as "+N 在工位" (it is not seen at work)
    expect(v.away).toBe(null);
    expect(v.rows.map((x) => x.mark)).toContain('? 无法确认');
  });

  it('gone straight from working: "? 已离开", not handed in, no report; then 汇总中 · 1 位已离开', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([lead(), intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y')], NOW);
    run(sim, 40_000);
    let t = NOW + 40_000;
    sim.setAgents([lead(), intern('i1', 'lead', 'x', { status: 'offline', statusSince: t }), intern('i2', 'lead', 'y')], t);
    run(sim, 2000);
    let v = sim.meetingBoardView('zh-CN')!;
    expect(v.rows.map((r) => r.mark)).toEqual(['…', '? 已离开']);
    expect(v.phase).toBe('分头处理中 · 0/2 份已交回');
    t += 2000;
    sim.setAgents([lead(), intern('i2', 'lead', 'y', { status: 'done', statusSince: t })], t);
    run(sim, 30_000);
    v = sim.meetingBoardView('zh-CN')!;
    expect(v.phase).toBe('汇总中 · 1 位已离开');
    expect(sim.meeting!.reports.map((r) => r.intern)).toEqual(['i2']);
    expect(sim.actors.get('lead')!.pose).toBe('read');
  });

  it('an intern stuck in an error that leaves: still "× 遇到困难"; once nobody works the lead reads, not explains', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([lead(), intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y')], NOW);
    run(sim, 40_000);
    let t = NOW + 40_000;
    sim.setAgents([lead(), intern('i1', 'lead', 'x', { status: 'error', statusSince: t, lastError: 'boom' }), intern('i2', 'lead', 'y', { status: 'done', statusSince: t })], t);
    run(sim, 15_000);
    t += 15_000;
    sim.setAgents([lead()], t);
    run(sim, 30_000);
    const v = sim.meetingBoardView('zh-CN')!;
    expect(v.rows.map((r) => r.mark)).toEqual(['× 遇到困难', '✓ 已交回']);
    expect(v.phase).toBe('汇总中 · 1 位遇到困难');
    expect(sim.actors.get('lead')!.pose).toBe('read');
    expect(sim.meeting!.reports.map((r) => r.intern)).toEqual(['i2']);
  });

  it('a finished intern that starts again turns round and goes back to its chair; its report is taken back', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([lead(), intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y')], NOW);
    run(sim, 40_000);
    const i1 = sim.actors.get('i1')!;
    const chair = i1.spot!.id;
    let t = NOW + 40_000;
    sim.setAgents([lead(), intern('i1', 'lead', 'x', { status: 'done', statusSince: t }), intern('i2', 'lead', 'y')], t);
    run(sim, 2500);
    expect(sim.meeting!.reports.map((r) => r.intern)).toEqual(['i1']);
    t += 2500;
    sim.setAgents([lead(), intern('i1', 'lead', 'x', { ...W, statusSince: t }), intern('i2', 'lead', 'y')], t);
    run(sim, 20_000);
    expect(sim.actors.get('i1')).toBe(i1);
    expect(i1.spot?.kind).toBe('meeting');
    expect(i1.atSpot).toBe(true);
    expect(i1.pose).toBe('raiseHand');
    expect(i1.spot?.id).toBe(chair);
    expect(sim.meeting!.reports).toEqual([]);
    expect(sim.meetingBoardView('zh-CN')!.rows[0]!.mark).toBe('举手');
  });

  it('a dismissed intern that is gone comes back when it works again', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([lead(), intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y')], NOW);
    run(sim, 40_000);
    let t = NOW + 40_000;
    sim.setAgents([lead(), intern('i1', 'lead', 'x', { status: 'done', statusSince: t }), intern('i2', 'lead', 'y')], t);
    run(sim, 40_000);
    expect(sim.actors.has('i1')).toBe(false);
    t += 40_000;
    sim.setAgents([lead(), intern('i1', 'lead', 'x', { status: 'done', statusSince: t - 40_000 }), intern('i2', 'lead', 'y')], t);
    run(sim, 1000);
    expect(sim.actors.has('i1')).toBe(false);
    sim.setAgents([lead(), intern('i1', 'lead', 'x', { statusSince: t }), intern('i2', 'lead', 'y')], t + 1000);
    expect(sim.actors.has('i1')).toBe(true);
  });

  it('reports are per intern: a reused chair gets a second sheet', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    sim.setAgents([lead(), intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y')], NOW);
    run(sim, 40_000);
    const chair = sim.actors.get('i1')!.spot!.id;
    let t = NOW + 40_000;
    sim.setAgents([lead(), intern('i1', 'lead', 'x', { status: 'done', statusSince: t }), intern('i2', 'lead', 'y')], t);
    run(sim, 40_000);
    t += 40_000;
    sim.setAgents([lead(), intern('i2', 'lead', 'y'), intern('i3', 'lead', 'z', { statusSince: t })], t);
    run(sim, 30_000);
    expect(sim.actors.get('i3')!.spot?.id).toBe(chair);
    t += 30_000;
    sim.setAgents([lead(), intern('i2', 'lead', 'y'), intern('i3', 'lead', 'z', { status: 'done', statusSince: t })], t);
    run(sim, 3000);
    expect(sim.meeting!.reports).toEqual([
      { intern: 'i1', seat: chair },
      { intern: 'i3', seat: chair }
    ]);
    expect(sim.meetingBoardView('zh-CN')!.phase).toBe('分头处理中 · 2/3 份已交回');
  });
});

describe('the table shows as many sheets as the board counts handed in', () => {
  /** small seeded generator (the scenarios are random but reproducible) */
  function rng(seed: number): () => number {
    let x = seed >>> 0 || 1;
    return () => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return (x >>> 0) / 4294967296;
    };
  }
  const settle = (sim: OfficeSim) => {
    for (let k = 0; k < 200 && sim.list.some((a) => a.handInUntil > 0); k++) sim.update(STEP);
  };
  const check = (sim: OfficeSim, where: string) => {
    const m = sim.meeting;
    if (!m) return;
    const returned = m.rows.filter((r) => r.state === 'returned').map((r) => r.id).sort();
    expect(m.reports.map((r) => r.intern).sort(), where).toEqual(returned);
    const v = sim.meetingBoardView('zh-CN')!;
    if (!v.summing) expect(v.phase.startsWith(`分头处理中 · ${returned.length}/`), where).toBe(true);
  };

  it('random teams: chairs or none, finishing at the chair, on the way to it or at the desk', () => {
    for (let seed = 1; seed <= 24; seed++) {
      const r = rng(seed * 7919);
      const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed });
      const n = 2 + Math.floor(r() * 9);
      const state = new Map<string, 'working' | 'done' | 'error' | 'gone'>();
      for (let i = 0; i < n; i++) state.set(`i${i}`, 'working');
      let t = NOW;
      const list = () => {
        const out: AgentSnapshot[] = [snap('lead', { title: '整理季度对账' })];
        for (const [id, st] of state) {
          if (st === 'gone') continue;
          out.push(intern(id, 'lead', `任务 ${id}`, st === 'working' ? {} : { status: st, activity: 'none', statusSince: t }));
        }
        return out;
      };
      sim.setAgents(list(), t);
      run(sim, 40_000);
      t += 40_000;
      expect(sim.meeting, `seed ${seed}`).not.toBe(null);
      for (let round = 0; round < 6 && sim.meeting; round++) {
        // a newcomer now and then: it finishes while walking to its chair (or at its desk)
        if (r() < 0.5) {
          const id = `n${round}`;
          state.set(id, 'working');
          sim.setAgents(list(), t);
          const walk = 200 + r() * 1500;
          run(sim, walk);
          t += walk;
          state.set(id, 'done');
        }
        for (const id of state.keys()) {
          const x = r();
          if (state.get(id) !== 'working') continue;
          if (x < 0.35) state.set(id, 'done');
          else if (x < 0.45) state.set(id, 'error');
          else if (x < 0.55) state.set(id, 'gone');
        }
        sim.setAgents(list(), t);
        const dt = 300 + r() * 4000;
        run(sim, dt);
        t += dt;
        settle(sim);
        check(sim, `seed ${seed} round ${round}`);
      }
    }
  });

  it('a put-down still running when the meeting ends is not filed on the next team\'s table', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 1 });
    const pB = { project: { key: '/work/demo-b', cwd: '/work/demo-b', name: 'demo-b' } };
    const teamB = [snap('lead2', pB), intern('j1', 'lead2', 'a', pB), intern('j2', 'lead2', 'b', pB)];
    sim.setAgents([snap('lead'), intern('i1', 'lead', 'x'), intern('i2', 'lead', 'y'), ...teamB], NOW);
    run(sim, 40_000);
    expect(sim.meeting?.lead).toBe('lead');
    let t = NOW + 40_000;
    sim.setAgents([snap('lead'), intern('i1', 'lead', 'x', { status: 'done', statusSince: t }), intern('i2', 'lead', 'y'), ...teamB], t);
    run(sim, 500);
    t += 500;
    expect(sim.actors.get('i1')!.handInUntil).toBeGreaterThan(sim.time);
    sim.setAgents([snap('lead', { status: 'done', statusSince: t }), intern('i1', 'lead', 'x', { status: 'done', statusSince: t - 500 }), intern('i2', 'lead', 'y'), ...teamB], t);
    run(sim, 10_000);
    expect(sim.meeting?.lead).toBe('lead2');
    expect(sim.meeting!.reports).toEqual([]);
    expect(sim.meetingBoardView('zh-CN')!.phase).toBe('分头处理中 · 0/2 份已交回');
  });
});

describe('the whiteboard never overprints (small fitted scales)', () => {
  const many = (n: number): MeetingRow[] => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, name: `实习生${i}`, desc: `任务${i}`, state: 'working' as const, chair: true }));
  it('lines fit the board at the minimum font, else rows fold or go', () => {
    for (const n of [1, 2, 3, 4, 6, 9]) {
      const v = meetingBoard('标题', many(n), 'zh-CN');
      for (const K of [0.5, 0.8, 1, 1.05, 1.3, 2, 3]) {
        for (const d of [1, 2]) {
          const h = 42 * K * d;
          const L = meetingBoardLayout(v, h, d);
          expect(L.px).toBeLessThanOrEqual(L.lh);
          expect(L.px).toBeGreaterThanOrEqual(8 * d - 1e-9);
          expect(L.lines * L.lh).toBeLessThanOrEqual(h + 1e-6);
        }
      }
    }
  });

  it('a raised hand wins over the title and "+N 在工位" (small fitted scales: K/dpr 1.0 to 1.15)', () => {
    const team: MeetingRow[] = [
      { id: 'i1', name: '实习生1', desc: '核对银行流水', state: 'waiting', chair: true },
      { id: 'i2', name: '实习生2', desc: '汇总发票', state: 'working', chair: true },
      { id: 'i3', name: '实习生3', desc: '检查报销单', state: 'working', chair: false }
    ];
    const v = meetingBoard('整理季度对账', team, 'zh-CN');
    expect(v.away).toBe('+1 在工位');
    for (const K of [1, 1.05, 1.1, 1.15]) {
      const L = meetingBoardLayout(v, 42 * K, 1);
      expect(L.rows.map((r) => r.mark), `K ${K}`).toContain('举手');
      // "+N 在工位" is never lost: on its own line or with the phase
      expect(L.away !== null || (L.phase ?? '').includes('+1 在工位'), `K ${K}`).toBe(true);
      expect(L.lines * L.lh).toBeLessThanOrEqual(42 * K + 1e-6);
    }
    // more rows than fit: the urgent ones stay, the others fold into "还有 N 位" (never silently dropped)
    const crowd = meetingBoard('t', [...team, ...many(5).map((r) => ({ ...r, id: `w${r.id}` }))], 'zh-CN');
    for (const K of [1, 1.05, 1.1, 1.15, 1.3]) {
      const L = meetingBoardLayout(crowd, 42 * K, 1);
      expect(L.rows[0]!.mark, `K ${K}`).toBe('举手');
      expect(L.rows.length + (L.more ? 1 : 0), `K ${K}`).toBeGreaterThanOrEqual(Math.min(2, L.lines));
    }
    // one line only: the raised hand rather than the summary
    const one = meetingBoardLayout(v, 14, 1);
    expect(one.rows.map((r) => r.mark)).toEqual(['举手']);
    expect(one.phase).toBe(null);
  });
});

describe('an intern that did not finish does not play the hand-over', () => {
  it('error at the desk, then offline: straight to the elevator', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 2 });
    sim.setAgents([snap('p'), intern('i', 'p', 'x')], NOW);
    run(sim, 2000);
    sim.setAgents([snap('p'), intern('i', 'p', 'x', { status: 'error', lastError: 'boom', statusSince: NOW + 2000 })], NOW + 2000);
    run(sim, 2000);
    sim.setAgents([snap('p'), intern('i', 'p', 'x', { status: 'offline', lastError: 'boom', statusSince: NOW + 4000 })], NOW + 4000);
    const poses = new Set<string>();
    for (let k = 0; k < 1200 && sim.actors.has('i'); k++) {
      sim.update(STEP);
      const a = sim.actors.get('i');
      if (a) poses.add(a.pose);
    }
    expect(poses.has('handOver')).toBe(false);
    expect(sim.actors.has('i')).toBe(false);
  });

  it('working, then gone: no hand-over either; a finished one still reports', () => {
    const sim = new OfficeSim(OFFICE_WORLD, { scene: 'office', seed: 2 });
    sim.setAgents([snap('p'), intern('i', 'p', 'x'), intern('j', 'p', 'y')], NOW);
    run(sim, 2000);
    sim.setAgents([snap('p'), intern('j', 'p', 'y', { status: 'done', statusSince: NOW + 2000 })], NOW + 2000);
    run(sim, 500);
    sim.setAgents([snap('p')], NOW + 2500);
    const seen = new Map<string, Set<string>>([['i', new Set()], ['j', new Set()]]);
    for (let k = 0; k < 1500 && (sim.actors.has('i') || sim.actors.has('j')); k++) {
      sim.update(STEP);
      for (const id of ['i', 'j']) {
        const a = sim.actors.get(id);
        if (a) seen.get(id)!.add(a.pose);
      }
    }
    expect(seen.get('i')!.has('handOver')).toBe(false);
    expect(seen.get('j')!.has('handOver')).toBe(true);
  });
});
