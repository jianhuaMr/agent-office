/**
 * Director: maps an agent's status/activity to where it should be and how it looks
 * (DESIGN §4.3). Pure and table-driven so it can be unit tested exhaustively.
 *
 * Principle: fast tool switches never move agents — they only change the at-desk pose,
 * the monitor content and the head icon. Only slow transitions change the zone.
 */
import type { AttentionLevel } from '../../../../shared/attention';
import type { AgentActivity, AgentKind, AgentStatus } from '../../../../shared/types';

export type Zone = 'desk' | 'lounge' | 'sofa' | 'exit';

export type Pose =
  | 'type' // normal typing
  | 'typeFast' // writing code
  | 'read' // slow scroll, occasional nod
  | 'think' // hand on chin
  | 'raiseHand' // waiting for the user
  | 'raiseHalf' // (WP8) maybe waiting for the user: a smaller raise
  | 'holdFile' // (WP8) delivered: holds the finished work until the user has looked at it
  | 'celebrate' // done: stand up & stretch
  | 'stretch' // (WP10) end of a turn / a break habit: both hands up, leaning back a little
  | 'putDown' // (WP10) puts the finished work down on the desk
  | 'idle' // relaxed
  | 'still' // (WP9) unconfirmed: sits still (the first idle frame, no motion at all)
  | 'phoneCall' // delegating
  | 'sleep' // resting
  | 'error' // hands on head, sweat
  | 'drink' // coffee / water (lounge)
  | 'phone' // looking at the phone (lounge / standing overflow)
  | 'look' // looking out of the window / at the shelf
  | 'book' // (WP12) reading a book on a break
  | 'chat' // chatting with a colleague
  | 'handOver' // intern handing a report to its parent
  | 'walk' // (WP12) the steady walk; the other walking styles below
  | 'walkBrisk'
  | 'walkBouncy'
  | 'walkSlow';

/** (WP12) poses of a walk, one per walking style */
export function isWalkPose(p: Pose): boolean {
  return p === 'walk' || p === 'walkBrisk' || p === 'walkBouncy' || p === 'walkSlow';
}

/** (WP9) 'unknown': the grey "?" of an unconfirmed agent (no raised hand; see docs/TRUST.md §2.3) */
export type HeadIcon = 'dots' | 'exclaim' | 'question' | 'unknown' | 'check' | 'zz' | 'cross' | 'file' | null;
export type ToolIcon = 'pencil' | 'book' | 'magnifier' | 'terminal' | 'globe' | 'phone' | 'note' | 'gear' | 'bulb' | null;
export type ScreenMode =
  | 'off'
  | 'idle'
  | 'dim'
  | 'code'
  | 'doc'
  | 'search'
  | 'terminal'
  | 'web'
  | 'call'
  | 'checklist'
  | 'gear'
  | 'question'
  | 'error';

export interface Behaviour {
  zone: Zone;
  pose: Pose;
  headIcon: HeadIcon;
  toolIcon: ToolIcon;
  screen: ScreenMode;
  /** desk lamp: blink = waiting for the user */
  lamp: 'off' | 'on' | 'blink';
  /** walk back faster (new prompt / needs the user) */
  hurry: boolean;
  sweat: boolean;
}

export interface DirectorInput {
  status: AgentStatus;
  activity: AgentActivity;
  kind?: AgentKind;
  /** seconds since `status` started */
  statusAge?: number;
  /** waiting.certain (false → "?" instead of "!") */
  certain?: boolean;
  /**
   * (WP8) attention level (src/shared/attention.ts). When given it decides the needs-me and
   * delivered looks (the widget rolls a subagent's level up to its parent, so the parent's own
   * status can be calmer than its level).
   */
  level?: AttentionLevel;
  /** (WP8) the one-off "just finished" celebration is playing */
  celebrating?: boolean;
}

/** idle agents wander to the lounge after this many seconds */
export const IDLE_TO_LOUNGE_S = 30;

interface ActivityLook {
  pose: Pose;
  tool: ToolIcon;
  screen: ScreenMode;
  head: HeadIcon;
}

/** working: activity → at-desk look */
export const WORKING_LOOK: Record<AgentActivity, ActivityLook> = {
  // (WP8) no "…" bubble for thinking: a light-bulb badge; the bubble shows the live text instead
  thinking: { pose: 'think', tool: 'bulb', screen: 'dim', head: null },
  none: { pose: 'think', tool: 'bulb', screen: 'dim', head: null },
  writing: { pose: 'typeFast', tool: 'pencil', screen: 'code', head: null },
  reading: { pose: 'read', tool: 'book', screen: 'doc', head: null },
  searching: { pose: 'type', tool: 'magnifier', screen: 'search', head: null },
  running: { pose: 'type', tool: 'terminal', screen: 'terminal', head: null },
  browsing: { pose: 'read', tool: 'globe', screen: 'web', head: null },
  delegating: { pose: 'phoneCall', tool: 'phone', screen: 'call', head: null },
  planning: { pose: 'type', tool: 'note', screen: 'checklist', head: null },
  tooling: { pose: 'type', tool: 'gear', screen: 'gear', head: null },
  asking: { pose: 'raiseHand', tool: null, screen: 'question', head: 'question' }
};

export function behaviourFor(input: DirectorInput): Behaviour {
  const { activity } = input;
  let status = input.status;
  let certain = input.certain;
  const sub = input.kind === 'subagent';
  const age = input.statusAge ?? 0;
  switch (input.level) {
    case 'waiting':
    case 'maybeWaiting':
      status = 'waiting';
      certain = input.level === 'waiting';
      break;
    case 'error':
      status = 'error';
      break;
    case 'unconfirmed':
      // (WP9) working, but no evidence for minutes: stop every motion that would claim work is
      // happening (no typing, no scrolling screen, no tool badge) and show a grey "?"
      return { zone: 'desk', pose: 'still', headIcon: 'unknown', toolIcon: null, screen: 'dim', lamp: 'on', hurry: false, sweat: false };
    case 'delivered':
      // finished work the user has not seen: stays at the desk holding it (WIDGET.md §1.1)
      return input.celebrating
        ? { zone: 'desk', pose: 'celebrate', headIcon: 'check', toolIcon: null, screen: 'idle', lamp: 'on', hurry: false, sweat: false }
        : { zone: 'desk', pose: 'holdFile', headIcon: 'file', toolIcon: null, screen: 'idle', lamp: 'on', hurry: false, sweat: false };
    default:
      break;
  }
  switch (status) {
    case 'working': {
      const look = WORKING_LOOK[activity];
      return { zone: 'desk', pose: look.pose, headIcon: look.head, toolIcon: look.tool, screen: look.screen, lamp: 'on', hurry: true, sweat: false };
    }
    case 'waiting': {
      const tool = activity === 'thinking' || activity === 'none' || activity === 'asking' ? null : WORKING_LOOK[activity].tool;
      return {
        zone: 'desk',
        pose: certain === false ? 'raiseHalf' : 'raiseHand',
        headIcon: certain === false ? 'question' : 'exclaim',
        toolIcon: tool,
        screen: 'question',
        lamp: 'blink',
        hurry: true,
        sweat: false
      };
    }
    case 'done':
      // without a delivery (interrupted turn, or no `delivery` data): one short celebration, then idle
      return input.celebrating === false
        ? { zone: 'desk', pose: 'idle', headIcon: null, toolIcon: null, screen: 'idle', lamp: 'off', hurry: false, sweat: false }
        : { zone: 'desk', pose: 'celebrate', headIcon: 'check', toolIcon: null, screen: 'idle', lamp: 'on', hurry: false, sweat: false };
    case 'idle':
      if (sub || age < IDLE_TO_LOUNGE_S) {
        return { zone: 'desk', pose: 'idle', headIcon: null, toolIcon: null, screen: 'idle', lamp: 'off', hurry: false, sweat: false };
      }
      return { zone: 'lounge', pose: 'drink', headIcon: null, toolIcon: null, screen: 'off', lamp: 'off', hurry: false, sweat: false };
    case 'resting':
      return { zone: sub ? 'desk' : 'sofa', pose: 'sleep', headIcon: 'zz', toolIcon: null, screen: 'off', lamp: 'off', hurry: false, sweat: false };
    case 'error':
      return { zone: 'desk', pose: 'error', headIcon: 'cross', toolIcon: null, screen: 'error', lamp: 'on', hurry: true, sweat: true };
    case 'offline':
    default:
      return { zone: 'exit', pose: 'walk', headIcon: null, toolIcon: null, screen: 'off', lamp: 'off', hurry: false, sweat: false };
  }
}

/** Monitor glow colour per screen mode (night lighting). */
export const SCREEN_GLOW: Record<ScreenMode, string | null> = {
  off: null,
  idle: '#7fb7e6',
  dim: '#5f6fa8',
  code: '#6fd6c4',
  doc: '#e8e4d8',
  search: '#8fc7f0',
  terminal: '#6fe08a',
  web: '#7fb0f0',
  call: '#c49be8',
  checklist: '#f7d77c',
  gear: '#a8b4c8',
  question: '#f7c95c',
  error: '#f0605a'
};
