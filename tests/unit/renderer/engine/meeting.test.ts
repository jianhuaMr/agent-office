import { describe, expect, it } from 'vitest';
import type { AgentSnapshot } from '@shared/types';
import { collaboratingTeams, MEETING_AFTER_MS, meetingBoard, MeetingWatch, rowState, type MeetingRow } from '../../../../src/renderer/src/engine/sim/meeting';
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

  it('row states: finished or gone = handed in, an error that left stays an error', () => {
    expect(rowState(intern('i', 'l', 'x', { status: 'done' }), 'working')).toBe('returned');
    expect(rowState(undefined, 'working')).toBe('returned');
    expect(rowState(undefined, 'error')).toBe('error');
    expect(rowState(intern('i', 'l', 'x', { status: 'waiting', waiting: { reason: 'question', certain: false } }), 'working')).toBe('maybe');
    expect(rowState(intern('i', 'l', 'x', { unconfirmedSince: NOW }), 'working')).toBe('unknown');
  });
});

describe('the whiteboard text', () => {
  const rows = (states: MeetingRow['state'][]): MeetingRow[] => states.map((state, i) => ({ id: `i${i}`, name: `实习生${i}`, desc: `任务${i}`, state }));

  it('title, participants, one row per intern, the phase', () => {
    const v = meetingBoard('整理季度对账', rows(['returned', 'returned', 'working']), 'zh-CN');
    expect(v.title).toBe('整理季度对账');
    expect(v.count).toBe('3 位员工参与');
    expect(v.rows.map((r) => r.mark)).toEqual(['✓ 已交回', '✓ 已交回', '…']);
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

  it('long titles are clipped; more than four rows fold into "还有 N 位"', () => {
    const v = meetingBoard('这是一个非常非常长的会议标题需要被截断才能放进白板里', rows(['working', 'working', 'working', 'working', 'working', 'working']), 'zh-CN');
    expect(v.title.endsWith('…')).toBe(true);
    expect(v.rows).toHaveLength(3);
    expect(v.more).toBe('还有 3 位');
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
    expect(sim.meeting!.reports.length).toBe(2);
    expect(sim.actors.get('i1')?.spot?.kind ?? 'gone').not.toBe('meeting');
    // they do not come back while gone
    expect(sim.actors.get('i1')?.dismissed ?? true).toBe(true);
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
