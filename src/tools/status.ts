import { z } from 'zod';
import { londonIso } from '../fuel/time.js';
import { jsonResult, READ_ONLY, runTool } from './result.js';
import { ATTRIBUTION, REPORT_DISCREPANCY_URL } from './shared.js';
import type { ToolModule } from './types.js';

export const statusTools: ToolModule = {
  name: 'status',
  register(server, context) {
    server.registerTool(
      'get_data_status',
      {
        title: 'Data freshness',
        description:
          'How fresh the fuel price data is: when it was last refreshed from Fuel Finder, how ' +
          'many forecourts and prices it holds, and whether the last refresh worked. Use it when ' +
          'prices look wrong or out of date. Calls nothing upstream.',
        inputSchema: z.object({}),
        annotations: READ_ONLY,
      },
      () =>
        runTool(context, 'get_data_status', () => {
          const status = context.fuel.status();
          let counts = {};
          if (status.loaded) {
            const data = context.fuel.data();
            counts = {
              stationCount: data.stations.length,
              pricedStationCount: data.stations.filter(
                (s) => Object.keys(data.pricesFor(s.id)).length > 0,
              ).length,
            };
          }
          const collector = status.collector;
          return Promise.resolve(
            jsonResult({
              loaded: status.loaded,
              ...(status.loaded ? {} : { warming: true }),
              asOf: londonIso(status.generatedAt),
              lastFullResync: londonIso(status.lastFullAt),
              lastCheckedStorage: londonIso(status.lastCheckAt),
              ...counts,
              ...(status.lastError === undefined ? {} : { storageError: true }),
              ...(collector === undefined
                ? {}
                : {
                    collector: {
                      lastRun: londonIso(collector.at),
                      ok: collector.ok,
                      ...(collector.error === undefined ? {} : { error: collector.error }),
                      ...(collector.mode === undefined ? {} : { mode: collector.mode }),
                      ...(collector.changes === undefined
                        ? {}
                        : { priceChanges: collector.changes }),
                      ...(collector.rejectedPrices === undefined
                        ? {}
                        : { rejectedPrices: collector.rejectedPrices }),
                    },
                  }),
              refreshEveryMinutes: 5,
              attribution: ATTRIBUTION,
              reportDiscrepancyUrl: REPORT_DISCREPANCY_URL,
            }),
          );
        }),
    );
  },
};
