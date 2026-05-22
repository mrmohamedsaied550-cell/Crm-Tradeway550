/**
 * Sprint 24 — HTTP surface for the milestone foundation.
 *
 * Three groups of endpoints, all behind JWT + capability guards:
 *
 *   GET  /leads/:leadId/milestones                  (lead.read)
 *   POST /leads/:leadId/milestones                  (lead.write)
 *
 *   POST /lead-milestones/:id/complete              (lead.write)
 *   POST /lead-milestones/:id/fail                  (lead.write)
 *   POST /lead-milestones/:id/require-review        (lead.write)
 *   POST /lead-milestones/:id/cancel                (lead.write)
 *
 * Sprint 24 caps stay on `lead.read` / `lead.write` — fine-grained
 * `lead.milestone.*` codes can land in a later sprint if the
 * permission matrix calls for them.
 *
 * Note the two prefixes: lead-scoped routes nest under `/leads/:id/`
 * so the UI can list milestones from the Lead detail; resolution
 * routes use a flat `/lead-milestones/:id/{action}` so a Captain
 * page can resolve a milestone without re-resolving the lead id.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';

import { CurrentUser } from '../identity/current-user.decorator';
import { JwtAuthGuard } from '../identity/jwt-auth.guard';
import type { AccessTokenClaims } from '../identity/jwt.types';
import { CapabilityGuard } from '../rbac/capability.guard';
import { RequireCapability } from '../rbac/require-capability.decorator';
import { LeadMilestonesService } from './milestones.service';
import { ResolveMilestoneSchema, StartMilestoneSchema } from './milestones.dto';

class StartMilestoneDto extends createZodDto(StartMilestoneSchema) {}
class ResolveMilestoneDto extends createZodDto(ResolveMilestoneSchema) {}

@ApiTags('crm')
@Controller()
@UseGuards(JwtAuthGuard, CapabilityGuard)
export class MilestonesController {
  constructor(private readonly svc: LeadMilestonesService) {}

  @Get('leads/:leadId/milestones')
  @RequireCapability('lead.read')
  @ApiOperation({ summary: 'List milestone progress rows for a lead' })
  list(@Param('leadId', new ParseUUIDPipe()) leadId: string) {
    return this.svc.listForLead(leadId);
  }

  @Post('leads/:leadId/milestones')
  @RequireCapability('lead.write')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Start a milestone for the lead' })
  start(
    @Param('leadId', new ParseUUIDPipe()) leadId: string,
    @Body() body: StartMilestoneDto,
    @CurrentUser() user: AccessTokenClaims,
  ) {
    return this.svc.startForLead({
      leadId,
      stageId: body.stageId,
      statusCode: body.statusCode,
      actorUserId: user.sub,
    });
  }

  @Post('lead-milestones/:id/complete')
  @RequireCapability('lead.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a milestone as completed' })
  complete(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ResolveMilestoneDto,
    @CurrentUser() user: AccessTokenClaims,
  ) {
    return this.svc.complete(id, {
      ...(body.note !== undefined && { note: body.note }),
      actorUserId: user.sub,
    });
  }

  @Post('lead-milestones/:id/fail')
  @RequireCapability('lead.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a milestone as failed' })
  fail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ResolveMilestoneDto,
    @CurrentUser() user: AccessTokenClaims,
  ) {
    return this.svc.fail(id, {
      ...(body.note !== undefined && { note: body.note }),
      actorUserId: user.sub,
    });
  }

  @Post('lead-milestones/:id/require-review')
  @RequireCapability('lead.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Flag a milestone as needing manual review' })
  requireReview(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ResolveMilestoneDto,
    @CurrentUser() user: AccessTokenClaims,
  ) {
    return this.svc.requireReview(id, {
      ...(body.note !== undefined && { note: body.note }),
      actorUserId: user.sub,
    });
  }

  @Post('lead-milestones/:id/cancel')
  @RequireCapability('lead.write')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel a milestone (lead moved off the host status)' })
  cancel(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: ResolveMilestoneDto,
    @CurrentUser() user: AccessTokenClaims,
  ) {
    return this.svc.cancel(id, {
      ...(body.note !== undefined && { note: body.note }),
      actorUserId: user.sub,
    });
  }
}
