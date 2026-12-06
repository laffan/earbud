import { describe, expect, it } from 'vitest';
import { TILE_H } from './canvasGeometry';
import { circleCount, cyclePhase, LANE_GAP, laneY, loopCrop, makeRoom, ROOM_GAP, type Placed } from './looper';

describe('circleCount', () => {
  it('starts with four and keeps one empty, two to a row', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(circleCount)).toEqual([4, 4, 4, 4, 6, 6, 8]);
  });
});

describe('laneY', () => {
  it('stacks lanes a tile and a gap apart', () => {
    expect(laneY(100, 0)).toBe(100);
    expect(laneY(100, 2)).toBe(100 + 2 * (TILE_H + LANE_GAP));
  });
});

describe('makeRoom', () => {
  const tile = (id: string, start: number, end: number, y: number): Placed => ({ id, start, end, y, height: TILE_H });
  const range = { start: 10, end: 14 };

  it('moves nothing when the stack is clear', () => {
    const items = [tile('above', 10, 14, 0), tile('before', 0, 9, 200), tile('after', 15, 20, 200)];
    expect(makeRoom(items, range, 100, 100 + TILE_H, new Set()).size).toBe(0);
  });

  it('moves what overlaps the stack, and what is below it in time, together', () => {
    const items = [tile('loop', 10, 14, 100), tile('in', 12, 18, 150), tile('under', 9, 11, 260), tile('far', 30, 40, 150)];
    const bottom = laneY(100, 1) + TILE_H;
    const moves = makeRoom(items, range, 100, bottom, new Set(['loop']));
    const delta = bottom + ROOM_GAP - 150;
    expect(moves.get('in')).toBe(150 + delta);
    expect(moves.get('under')).toBe(260 + delta);
    expect(moves.has('loop')).toBe(false);
    expect(moves.has('far')).toBe(false);
  });

  it('moves along what a moved item would land on, outside the range', () => {
    const items = [tile('in', 12, 20, 100), tile('beside', 18, 25, 200)];
    const moves = makeRoom(items, range, 100, 100 + TILE_H, new Set());
    expect(moves.has('in')).toBe(true);
    expect(moves.has('beside')).toBe(true);
    // Their places relative to each other stay.
    expect(moves.get('beside')! - moves.get('in')!).toBe(100);
  });

  it('leaves what stays clear of the moved items', () => {
    const items = [tile('in', 12, 14, 100), tile('elsewhere', 30, 35, 120)];
    const moves = makeRoom(items, range, 100, 100 + TILE_H, new Set());
    expect([...moves.keys()]).toEqual(['in']);
  });
});

describe('loopCrop', () => {
  it('crops a take to one cycle from the loop start', () => {
    // The take's time 0 sits 2.25 s into the timeline; the loop starts at 3 s and lasts 4 s.
    expect(loopCrop(2250, 6000, 3, 4)).toEqual({ startMs: 750, endMs: 4750 });
  });
  it('stops at the end of a take that is too short', () => {
    expect(loopCrop(3000, 2500, 3, 4)).toEqual({ startMs: 0, endMs: 2500 });
  });
  it('gives nothing for an empty take', () => {
    expect(loopCrop(3000, 20, 3, 4)).toBeNull();
  });
});

describe('cyclePhase', () => {
  it('wraps the playhead into the cycle', () => {
    expect(cyclePhase(5, 4, 2)).toBeCloseTo(0.5);
    expect(cyclePhase(7.5, 4, 2)).toBeCloseTo(0.75);
    expect(cyclePhase(3, 4, 2)).toBeCloseTo(0.5);
    expect(cyclePhase(3, 4, 0)).toBe(0);
  });
});
