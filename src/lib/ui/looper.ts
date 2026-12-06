/**
 * The looper's arithmetic, apart from audio and drawing. A looper session is a stack of recordings on the
 * notebook canvas, one lane each, all starting at the same point of the timeline and as long as the first. The
 * notebook's loop range is set to them, so repeat plays them round and round.
 */
import { TILE_H } from './canvasGeometry';

/** Space between the loops' lanes (canvas px). */
export const LANE_GAP = 10;
/** Room left under the stack before anything that had to move out of its way (canvas px). */
export const ROOM_GAP = 24;
/** The first loop is at least this long (s). */
export const MIN_LOOP = 0.5;

/** The top of the k-th loop's lane (0 = the first). */
export function laneY(top: number, k: number): number {
  return top + k * (TILE_H + LANE_GAP);
}

/** Circles in the grid: two columns, at least four, always one empty to record into. */
export function circleCount(filled: number): number {
  const wanted = filled + 1;
  return Math.max(4, wanted + (wanted % 2));
}

export interface Placed {
  id: string;
  /** Its span on the timeline (s). */
  start: number;
  end: number;
  /** Its box on the canvas (px). */
  y: number;
  height: number;
}

/**
 * What has to move down so the stack (lanes from `top` to `bottom`, over `range` of the timeline) has nothing on
 * it: everything over that part of the timeline that reaches down into the stack or sits below it, moved together
 * (so they keep their places relative to each other), and then anything those would now land on. Returns the new
 * `y` of each item that moves.
 */
export function makeRoom(
  items: Placed[],
  range: { start: number; end: number },
  top: number,
  bottom: number,
  keep: ReadonlySet<string> = new Set(),
): Map<string, number> {
  const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end - 1e-3 && a.end > b.start + 1e-3;
  const candidates = items.filter((i) => !keep.has(i.id));
  const moving = new Map<string, Placed>();
  for (const i of candidates) if (overlaps(i, range) && i.y + i.height > top) moving.set(i.id, i);
  if (moving.size === 0) return new Map();
  const highest = Math.min(...[...moving.values()].map((i) => i.y));
  const delta = Math.max(0, bottom + ROOM_GAP - highest);
  if (delta === 0) return new Map();
  // Anything the moved items would now land on moves with them.
  for (let grew = true; grew; ) {
    grew = false;
    for (const i of candidates) {
      if (moving.has(i.id)) continue;
      for (const m of moving.values()) {
        if (overlaps(i, m) && i.y + i.height > m.y + delta && i.y < m.y + m.height + delta) {
          moving.set(i.id, i);
          grew = true;
          break;
        }
      }
    }
  }
  return new Map([...moving.values()].map((i) => [i.id, Math.round(i.y + delta)]));
}

/** Where a loop's recording should be cropped so it is exactly one cycle from `origin` (ms of the recording). */
export function loopCrop(canvasXMs: number, durationMs: number, origin: number, length: number): { startMs: number; endMs: number } | null {
  const startMs = Math.max(0, Math.round(origin * 1000 - canvasXMs));
  const endMs = Math.min(durationMs, Math.round(startMs + length * 1000));
  return endMs - startMs >= 50 ? { startMs, endMs } : null;
}

/** Where in its cycle the playhead is (0–1). */
export function cyclePhase(position: number, origin: number, length: number): number {
  if (!(length > 0)) return 0;
  const p = (position - origin) / length;
  return p - Math.floor(p);
}

/** A loop in the grid. */
export interface LoopCircle {
  id: string;
  title: string;
  muted: boolean;
}

export interface LoopRecording {
  stage: 'starting' | 'counting' | 'recording' | 'saving';
  /** Count-in beat, while counting. */
  beat: number;
  beats: number;
  /** performance.now() at the downbeat, once recording. */
  downbeatAt: number | null;
}
