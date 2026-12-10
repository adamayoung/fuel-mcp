import { historyTools } from './history.js';
import { pricesTools } from './prices.js';
import { stationTools } from './station.js';
import { statusTools } from './status.js';
import type { ToolModule } from './types.js';

/** Every tool module, in README order (test/readme.test.ts checks it). */
export const defaultToolModules: readonly ToolModule[] = [
  pricesTools,
  stationTools,
  historyTools,
  statusTools,
];

export type { ToolModule } from './types.js';
