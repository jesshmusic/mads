// The broker chat tests run on: Pro's when this copy has it, otherwise the Free app's. MADS_TEST_CORE=1 runs
// them on the Free app's broker in a copy that has both. Tests of Pro features are in ../pro.
import fs from 'node:fs';
import { Broker as Core } from '../../src/core.ts';

const pro = new URL('../../src/pro/broker.ts', import.meta.url);
export const Broker: typeof Core = !process.env.MADS_TEST_CORE && fs.existsSync(pro) ? (await import(pro.href)).ProBroker : Core;
export type Broker = Core;

/** Pro's class, for the few chat tests that compare the two apps; undefined where there is no Pro. */
export const ProBroker: any = !process.env.MADS_TEST_CORE && fs.existsSync(pro) ? (await import(pro.href)).ProBroker : undefined;
/** This run tests an app that includes Pro (its Task Board guidance, scheduled turns and so on exist). */
export const hasPro = !!ProBroker;
