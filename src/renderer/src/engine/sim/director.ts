/**
 * Director: maps an agent's status/activity to where it should be and how it looks
 * (DESIGN §4.3). Pure and table-driven so it can be unit tested exhaustively.
 *
 * Principle: fast tool switches never move agents — they only change the at-desk pose,
 * the monitor content and the head icon. Only slow transitions change the zone.
 */
import type { AgentActivity, AgentKind, AgentStatus } from '../../../../shared/types';

export type Zone = 'desk' | 'lounge' | 'sofa' | 'exit';

export type Pose =
  | 'type' // normal typing
  | 'typeFast' // writing code
  | 'read' // slow scroll, occasional nod
  | 'think' // hand on chin
  | 'raiseHand' // waiting for the user
  | 'celebrate' // done: stand up & stretch
  | 'idle' // relaxed
  | 'phoneCall' // delegating
  | 'sleep' // resting
  | 'error' // hands on head, sweat
  | 'drink' // coffee / water (lounge)
  | 'phone' // looking at the phone (lounge / standing overflow)
  | 'look' // looking out of the window / at the shelf
  | 'chat' // chatting with a colleague
  | 'handOver' // intern handing a report to its parent
  | 'walk';

export type HeadIcon = 'dots' | 'exclaim' | 'question' | 'check' | 'zz' | 'cross' | null;
export type ToolIcon = 'pencil' | 'book' | 'magnifier' | 'terminal' | 'globe' | 'phone' | 'note' | 'gear' | null;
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
  thinking: { pose: 'think', tool: null, screen: 'dim', head: 'dots' },
  none: { pose: 'think', tool: null, screen: 'dim', head: 'dots' },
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
  const { status, activity } = input;
  const sub = input.kind === 'subagent';
  const age = input.statusAge ?? 0;
  switch (status) {
    case 'working': {
      const look = WORKING_LOOK[activity];
      return { zone: 'desk', pose: look.pose, headIcon: look.head, toolIcon: look.tool, screen: look.screen, lamp: 'on', hurry: true, sweat: false };
    }
    case 'waiting': {
      const tool = activity === 'thinking' || activity === 'none' || activity === 'asking' ? null : WORKING_LOOK[activity].tool;
      return {
        zone: 'desk',
        pose: 'raiseHand',
        headIcon: input.certain === false ? 'question' : 'exclaim',
        toolIcon: tool,
        screen: 'question',
        lamp: 'blink',
        hurry: true,
        sweat: false
      };
    }
    case 'done':
      return { zone: 'desk', pose: 'celebrate', headIcon: 'check', toolIcon: null, screen: 'idle', lamp: 'on', hurry: false, sweat: false };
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

/** Priority for the widget (who gets one of the 6 mini desks first). Lower = more important. */
export const STATUS_PRIORITY: Record<AgentStatus, number> = {
  waiting: 0,
  working: 1,
  error: 2,
  done: 3,
  idle: 4,
  resting: 5,
  offline: 9
};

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
