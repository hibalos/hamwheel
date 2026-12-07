import { defineScheduled } from 'void';
import { createRuntime } from '../lib/runtime.js';

/**
 * Default schedule: 00:05 UTC (5 minutes after the generic 00:00 UTC all-day cutoff).
 * Adjust in your fork to match your local TIMEZONE + DAY_CUTOFF_HOUR
 * (for example, '5 15 * * *' for 00:05 Asia/Tokyo, or '5 3 * * *' for 12:05 Asia/Tokyo).
 */
export const cron = '5 0 * * *';

export default defineScheduled(async (controller) => {
  const { service } = createRuntime();
  await service.runDailyCron({
    nowMs: controller.scheduledTime || Date.now(),
  });
});
