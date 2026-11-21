import type { Prisma } from '../../generated/prisma/client.js';
import type { PrismaService } from '../../core/prisma/prisma.service.js';
import type { WorkspaceContext } from './auth-request.js';

/** null means clinic-wide. An empty list denies every doctor. */
export function doctorScope(
  workspace: WorkspaceContext,
  code = workspace.action,
) {
  return code && Object.hasOwn(workspace.scopes, code)
    ? workspace.scopes[code]
    : [];
}

export function appointmentScopeWhere(
  workspace: WorkspaceContext,
  code = workspace.action,
): Prisma.AppointmentWhereInput {
  const doctors = doctorScope(workspace, code);
  return {
    clinic_id: workspace.clinic_id,
    deleted_at: null,
    ...(doctors === null ? {} : { doctor_membership_id: { in: doctors } }),
  };
}

export async function clientScopeWhere(
  prisma: Pick<PrismaService, 'appointment'>,
  workspace: WorkspaceContext,
): Promise<Prisma.ClientWhereInput> {
  const doctors = doctorScope(workspace);
  const base = { clinic_id: workspace.clinic_id, deleted_at: null };
  if (doctors === null) return base;
  const seen = await prisma.appointment.findMany({
    where: appointmentScopeWhere(workspace),
    select: { client_id: true },
    distinct: ['client_id'],
  });
  return {
    ...base,
    OR: [
      { registration_doctor_id: { in: doctors } },
      { id: { in: seen.map((a) => a.client_id) } },
    ],
  };
}

export function allowsDoctor(workspace: WorkspaceContext, doctorId: string) {
  const doctors = doctorScope(workspace);
  return doctors === null || doctors.includes(doctorId);
}
