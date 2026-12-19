import { describe, expect, it } from 'vitest';
import type { Actor } from '../../../../src/renderer/src/engine/sim/sim';
import { ceilingFactor } from '../../../../src/renderer/src/engine/render/scene';
import { OFFICE_WORLD } from '../../../../src/renderer/src/engine/world/officeMap';

const at = (lamp: 'off' | 'on' | 'blink'): Actor => ({ beh: { lamp } }) as unknown as Actor;
const frame = (occ: [string, Actor][], meetingLights = false) => ({ occ: new Map(occ), meetingLights });

describe('ceiling lights (night)', () => {
  const lights = OFFICE_WORLD.ceiling!;
  const team0 = lights.find((c) => c.spots?.includes(OFFICE_WORLD.pods[0]!.desks[0]!))!;
  const desk = OFFICE_WORLD.pods[0]!.desks[0]!;

  it('light a group fully only while someone there really works; otherwise a dim glow', () => {
    expect(team0).toBeDefined();
    expect(team0.idle).toBeGreaterThan(0);
    // (v0.3.0 floor) an empty or resting group is nearly dark
    expect(team0.idle).toBeLessThan(0.2);
    // nobody, or someone sitting there without work (desk lamp off): the dim glow
    expect(ceilingFactor(team0, frame([]))).toBe(team0.idle);
    expect(ceilingFactor(team0, frame([[desk, at('off')]]))).toBe(team0.idle);
    // working / unconfirmed / error (lamp on) or waiting for the user (lamp blinks): full
    expect(ceilingFactor(team0, frame([[desk, at('on')]]))).toBe(1);
    expect(ceilingFactor(team0, frame([[desk, at('blink')]]))).toBe(1);
    // someone working at another group does not light this one
    expect(ceilingFactor(team0, frame([[OFFICE_WORLD.pods[1]!.desks[0]!, at('on')]]))).toBe(team0.idle);
  });

  it('lights the meeting room only during a meeting, and the shared rooms always', () => {
    const meeting = lights.find((c) => c.meeting)!;
    expect(ceilingFactor(meeting, frame([]))).toBe(0);
    expect(ceilingFactor(meeting, frame([], true))).toBe(1);
    for (const c of lights.filter((x) => !x.meeting && !x.spots)) expect(ceilingFactor(c, frame([]))).toBe(1);
    // every group (the long table included) has a light of its own
    for (const p of OFFICE_WORLD.pods) expect(lights.some((c) => c.spots?.includes(p.desks[0]!)), `pod ${p.index}`).toBe(true);
  });
});
