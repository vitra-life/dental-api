import type { PrismaService } from '../../core/prisma/prisma.service.js';
import { CATALOG_CODES } from './permission-catalog.js';

/** null grants clinic-wide access for this code. Missing codes grant nothing. */
export async function resolveScopes(
  prisma: PrismaService,
  assignments: readonly {
    id: string;
    is_admin: boolean;
    doctor_membership_id: string | null;
  }[],
): Promise<Record<string, string[] | null>> {
  if (assignments.some((a) => a.is_admin && a.doctor_membership_id === null)) {
    return Object.fromEntries(CATALOG_CODES.map((code) => [code, null]));
  }
  const grants = await prisma.workspacePermission.findMany({
    where: { workspace_id: { in: assignments.map((a) => a.id) } },
    select: { workspace_id: true, permission_id: true },
  });
  const items = await prisma.permission.findMany({
    where: {
      id: { in: grants.map((g) => g.permission_id) },
      is_assignable: true,
    },
    select: { id: true, code: true },
  });
  const codeById = new Map(items.map((p) => [p.id, p.code]));
  const doctorByAssignment = new Map(
    assignments.map((a) => [a.id, a.doctor_membership_id]),
  );
  const scopes: Record<string, string[] | null> = {};
  for (const grant of grants) {
    const code = codeById.get(grant.permission_id);
    const doctor = doctorByAssignment.get(grant.workspace_id);
    if (!code || doctor === undefined) continue;
    if (doctor === null) scopes[code] = null;
    else if (scopes[code] !== null) {
      const doctors = (scopes[code] ??= []);
      if (!doctors.includes(doctor)) doctors.push(doctor);
    }
  }
  return scopes;
}
