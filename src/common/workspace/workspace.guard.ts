import {
  CanActivate,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { resolveScopes } from '../auth/workspace-permissions.js';
import type { AuthRequest } from '../auth/auth-request.js';

/** Revalidate the selected membership and resolve the grants of its active assignments. */
@Injectable()
export class WorkspaceGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const auth = request.auth;
    if (!auth) throw new UnauthorizedException('Sign in first');
    if (!auth.membership_id) {
      throw new ConflictException({
        message: 'Choose a workspace first',
        details: { reason: 'workspace_required' },
      });
    }

    const membership = await this.prisma.clinicMembership.findUnique({
      where: { id: auth.membership_id },
    });
    if (!membership?.is_active || membership.user_id !== auth.user_id)
      throw new ForbiddenException('Membership inactive');
    const assignments = await this.prisma.workspace.findMany({
      where: {
        membership_id: membership.id,
        clinic_id: membership.clinic_id,
        is_active: true,
      },
      orderBy: [{ is_admin: 'desc' }, { created_at: 'asc' }],
    });
    const workspace = assignments[0];
    if (!workspace)
      throw new ForbiddenException({
        message: 'No active assignments',
        details: { reason: 'workspace_inactive' },
      });
    const clinic = await this.prisma.clinic.findUnique({
      where: { id: workspace.clinic_id },
      select: { is_active: true },
    });
    if (!clinic?.is_active)
      throw new ForbiddenException('The clinic is not active');

    request.clinic_id = workspace.clinic_id;
    request.membership = {
      id: membership.id,
      clinic_id: workspace.clinic_id,
      user_id: auth.user_id,
    };
    request.workspace = {
      id: workspace.id,
      clinic_id: workspace.clinic_id,
      membership_id: workspace.membership_id,
      assignments,
      scopes: await resolveScopes(this.prisma, assignments),
      is_admin: workspace.is_admin,
    };
    return true;
  }
}
