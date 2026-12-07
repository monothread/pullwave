export const LIVE_SOLVER = process.env.PULLWAVE_LIVE_SOLVER ?? '';

export const NEEDS_LIVE_SOLVER = 'set PULLWAVE_LIVE_SOLVER to the address of a FlareSolverr: the source of the anime is behind Cloudflare';

export const LIVE_SOLVER_SETTINGS = { mangaFlaresolverrUrl: LIVE_SOLVER };
