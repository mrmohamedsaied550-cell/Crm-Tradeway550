import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { PrismaService } from '../prisma/prisma.service';
import { tenantContext } from '../tenants/tenant-context';
import { LeadMilestonesService } from './milestones.service';

/**
 * Sprint 25 — milestone deadline scheduler.
 *
 * Runs once a minute and calls `LeadMilestonesService.runDeadlineScan`
 * once per active tenant. The deadline logic itself lives on the
 * service; this class is the boring "tick, iterate tenants, log a
 * summary" wrapper that mirrors `SlaSchedulerService` (Sprint 24-era
 * SLA breach scanner).
 *
 * Operational notes:
 *   - Disabled when `MILESTONE_SCHEDULER_ENABLED=false`. Tests, local
 *     dev, and any pod that opts out leave it off. Defaults to
 *     enabled in production (mirrors SLA scheduler).
 *   - A process-level mutex prevents two ticks overlapping when a
 *     sweep is slow. The next tick skips with a warn log; it'll pick
 *     up the work the tick after.
 *   - Per-tenant failures are isolated — one tenant blowing up does
 *     NOT block the rest. The error name (not message) is logged so
 *     diagnostic detail doesn't leak across tenants.
 */
@Injectable()
export class LeadMilestonesSchedulerService {
  private readonly logger = new Logger(LeadMilestonesSchedulerService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly milestones: LeadMilestonesService,
  ) {}

  /** Returns true when this process should run the scheduler tick. */
  isEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    const raw = env['MILESTONE_SCHEDULER_ENABLED'];
    if (raw === undefined) return env['NODE_ENV'] === 'production';
    return raw === '1' || raw.toLowerCase() === 'true';
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: 'lead-milestones-deadline-scan' })
  async tick(): Promise<void> {
    if (!this.isEnabled()) return;
    if (this.running) {
      this.logger.warn('milestones.tick: previous run still in progress; skipping this tick');
      return;
    }
    this.running = true;
    const startedAt = Date.now();
    try {
      await this.runOnce();
    } finally {
      this.running = false;
      this.logger.log(`milestones.tick: completed in ${Date.now() - startedAt}ms`);
    }
  }

  /**
   * Public entry point — exposed so the deadline scan can be triggered
   * from a test, an admin endpoint, or a one-shot CLI without waiting
   * for the cron tick.
   */
  async runOnce(now: Date = new Date()): Promise<{
    tenantsScanned: number;
    rowsScanned: number;
    failed: number;
    reviewRequired: number;
    failures: number;
  }> {
    const tenants = await this.prisma.tenant.findMany({
      where: { isActive: true },
      select: { id: true, code: true },
    });

    let rowsScanned = 0;
    let failed = 0;
    let reviewRequired = 0;
    let failures = 0;
    for (const tenant of tenants) {
      try {
        await tenantContext.run(
          { tenantId: tenant.id, tenantCode: tenant.code, source: 'system' },
          async () => {
            const summary = await this.milestones.runDeadlineScan(now);
            rowsScanned += summary.scanned;
            failed += summary.failed;
            reviewRequired += summary.reviewRequired;
          },
        );
      } catch (err) {
        failures += 1;
        this.logger.error(
          `milestones.runOnce: tenant ${tenant.code} failed: ${(err as Error).name}`,
        );
      }
    }
    if (rowsScanned > 0 || failures > 0) {
      this.logger.log(
        `milestones.runOnce: tenants=${tenants.length} scanned=${rowsScanned} failed=${failed} reviewRequired=${reviewRequired} failures=${failures}`,
      );
    }
    return {
      tenantsScanned: tenants.length,
      rowsScanned,
      failed,
      reviewRequired,
      failures,
    };
  }
}
