import type { Track } from '../../types';

/** Must match --timeline-header in index.css. */
export const HEADER_W = 132;
export const LANE_PAD = 16;
export const ZONE_H = 22;

export function rowHeight(track: Track): number {
  return track.kind === 'main' ? 64 : 44;
}

/** x position (px) of timeline time `t` inside a lane. */
export const timeToX = (t: number, pps: number): number => LANE_PAD + t * pps;
