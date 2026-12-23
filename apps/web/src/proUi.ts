// Pro's screens, or undefined in the Free app. `#pro` is pro/index.tsx when this app includes Pro and noPro.ts otherwise
// (vite.config.ts, tsconfig.json). No other file outside pro/ may import from pro/.
import { pro as found } from '#pro';

export const pro: any = found;
/** Tells open screens that a project's tasks, schedules or runs changed. */
export const boardChanged = (projectId?: string) => window.dispatchEvent(new CustomEvent('mads-board', { detail: projectId }));
