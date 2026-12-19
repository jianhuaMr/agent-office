/**
 * Pure helpers of scripts/soak.mjs (unit-tested in tests/unit/scripts/soakStats.test.ts):
 * which memory number a process is judged by, and over which samples the growth is measured.
 * See docs/SOAK.md for why.
 */

/**
 * Private (not shared, not file-backed) memory of one process in KB, or null where the platform
 * has no cheap way to read it from outside the process.
 *   - linux: `RssAnon` of /proc/<pid>/status (anonymous resident pages: heaps, caches)
 *   - win32: `privateBytes` of app.getAppMetrics() (KB, like workingSetSize)
 *   - darwin and others: null (the working set is used instead)
 * @param {string} platform
 * @param {{ privateBytes?: number }} memory  app.getAppMetrics()[i].memory
 * @param {string | null} procStatus  contents of /proc/<pid>/status (linux), null when unreadable
 * @returns {number | null}
 */
export function privateKB(platform, memory, procStatus) {
  if (platform === 'linux') {
    const m = procStatus ? /^RssAnon:\s+(\d+)\s*kB/m.exec(procStatus) : null;
    return m ? Number(m[1]) : null;
  }
  if (platform === 'win32') return typeof memory.privateBytes === 'number' ? memory.privateBytes : null;
  return null;
}

/** least squares slope (y per x unit) @param {[number, number][]} pts */
export function slope(pts) {
  const n = pts.length;
  if (n < 2) return 0;
  const mx = pts.reduce((a, p) => a + p[0], 0) / n;
  const my = pts.reduce((a, p) => a + p[1], 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (const [x, y] of pts) {
    sxy += (x - mx) * (y - my);
    sxx += (x - mx) ** 2;
  }
  return sxx > 0 ? sxy / sxx : 0;
}

/**
 * Start (seconds into the run) of the window the growth is measured over: the later half of the
 * run, and never before the warm-up. Chromium's renderer heaps (the DOM's garbage-collected heap,
 * malloc partitions) grow with the allocation history until the collectors' heuristics settle;
 * that takes tens of minutes of activity and then flattens. A leak grows at the same rate in the
 * later half as in the first, so it is still caught.
 * @param {number} runS  length of the run (s)
 * @param {number} warmupS  warm-up (s)
 */
export function steadyFrom(runS, warmupS) {
  return Math.max(warmupS, runS / 2);
}

/**
 * Memory growth in MB per hour over the steady window, judged on private memory when every
 * sample in the window has it, else on the working set.
 * @param {{ t: number, rssMB: number, privMB: number | null }[]} samples
 * @param {number} warmupS
 * @returns {{ basis: 'private' | 'working set', fromS: number, samples: number, slopeMBh: number, wsSlopeMBh: number }}
 */
export function growth(samples, warmupS) {
  const last = samples[samples.length - 1];
  const first = samples[0];
  const runS = last && first ? last.t - first.t : 0;
  const fromS = (first?.t ?? 0) + steadyFrom(runS, warmupS);
  const win = samples.filter((s) => s.t >= fromS);
  const usePriv = win.length > 0 && win.every((s) => typeof s.privMB === 'number');
  const r = (/** @type {number} */ x) => Math.round(x * 3600 * 10) / 10;
  return {
    basis: usePriv ? 'private' : 'working set',
    fromS,
    samples: win.length,
    slopeMBh: r(slope(win.map((s) => [s.t, usePriv ? /** @type {number} */ (s.privMB) : s.rssMB]))),
    wsSlopeMBh: r(slope(win.map((s) => [s.t, s.rssMB])))
  };
}
