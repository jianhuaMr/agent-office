/** The engine's `WorldDef` from a layout table (schema.ts). Pure; throws on a broken reference. */
import type { AreaDef, CeilingLightDef, FurnitureDef, PodDef, PropRole, PropSlot, WorldDef } from '../types';
import type { LayoutTeam, OfficeLayout } from './schema';

function teamSpots(t: LayoutTeam): string[] {
  return [...t.desks, ...t.stools];
}

export function worldFromLayout(L: OfficeLayout): WorldDef {
  const furniture: FurnitureDef[] = L.furniture.map(({ id: _id, purpose: _purpose, ...fd }) => fd);
  const byId = new Map(L.furniture.map((f) => [f.id, f]));
  const pods: PodDef[] = [];
  const areas: AreaDef[] = [];
  for (const t of [...L.teams].sort((a, b) => a.index - b.index)) {
    const block = byId.get(t.deskBlock);
    if (!block) throw new Error(`layout: team ${t.index} has no desk block ${t.deskBlock}`);
    pods.push({
      index: t.index,
      tx: block.tx,
      ty: block.ty,
      desks: [...t.desks],
      stools: [...t.stools],
      plateX: t.plate.x,
      plateY: t.plate.y,
      ...(t.bench ? { bench: true } : {})
    });
    const props: PropSlot[] = L.furniture
      .filter((f) => f.kind === 'areaProp' && f.variant === t.index)
      .map((f) => ({ role: f.data as PropRole, tx: f.tx, ty: f.ty, w: f.w, h: f.h }));
    areas.push({
      index: t.index,
      tx: t.area.tx,
      ty: t.area.ty,
      w: t.area.w,
      h: t.area.h,
      pod: t.index,
      // my seat belongs to the team's furniture but to no department slot
      desks: t.desks.filter((d) => d !== L.mySeat),
      plateX: t.plate.x,
      plateY: t.plate.y,
      props,
      rug: { ...t.rug },
      outer: t.outer
    });
  }
  const meeting = L.meetingRoom ? L.rooms.find((r) => r.id === L.meetingRoom) : null;
  if (L.meetingRoom && !meeting) throw new Error(`layout: no room ${L.meetingRoom}`);
  const ceiling: CeilingLightDef[] = L.ceiling.map((c) => {
    const team = c.team === undefined ? undefined : L.teams.find((t) => t.index === c.team);
    if (c.team !== undefined && !team) throw new Error(`layout: light for a missing team ${c.team}`);
    return {
      x: c.x,
      y: c.y,
      r: c.r,
      a: c.a,
      spots: team ? teamSpots(team) : (c.spots ?? null),
      ...(c.idle !== undefined ? { idle: c.idle } : {}),
      ...(c.meeting ? { meeting: true } : {})
    };
  });
  return {
    name: L.name,
    cols: L.cols,
    rows: L.rows,
    tiles: L.tiles,
    furniture,
    spots: L.spots,
    pods,
    doorSpot: L.entrance.spot,
    doorX: L.entrance.doorX,
    doorY: L.entrance.doorY,
    areas,
    breakSpots: L.breakSpots,
    meetingRoom: meeting ? { tx: meeting.tx, ty: meeting.ty, w: meeting.w, h: meeting.h } : null,
    ceiling,
    ...(L.mySeat ? { mySeat: L.mySeat } : {}),
    ...(L.visitSpots ? { visitSpots: L.visitSpots } : {}),
    ...(L.standingRow ? { standingRow: L.standingRow } : {})
  };
}
