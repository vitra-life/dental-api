import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Client, Prisma } from '../../generated/prisma/client.js';
import { audit } from '../../common/audit/audit.js';
import type {
  MembershipContext,
  WorkspaceContext,
} from '../../common/auth/auth-request.js';
import { fieldError } from '../staff/workspaces.service.js';
import { isActiveDoctor } from '../../common/staff/doctors.js';
import {
  allowsDoctor,
  doctorScope,
  appointmentScopeWhere,
  clientScopeWhere,
} from '../../common/auth/access-scope.js';
import { Page, pageArgs } from '../../common/dto/page-query.dto.js';
import {
  formatDateOnly,
  parseDateOnly,
} from '../../common/validators/dates.js';
import { toLatinDigits } from '../../common/validators/transforms.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { ClientDto } from './dto/client.dto.js';
import { CreateClientDto } from './dto/create-client.dto.js';
import { ListClientsQueryDto } from './dto/list-clients-query.dto.js';
import { UpdateClientDto } from './dto/update-client.dto.js';

@Injectable()
export class ClientsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The clients the workspace sees, newest first. */
  async list(
    workspace: WorkspaceContext,
    query: ListClientsQueryDto,
  ): Promise<Page<ClientDto>> {
    const words = toLatinDigits(query.q ?? '')
      .split(/\s+/)
      .filter(Boolean);
    const where: Prisma.ClientWhereInput = {
      AND: [
        await clientScopeWhere(this.prisma, workspace),
        ...words.map((word) => ({
          OR: [
            { first_name: { contains: word } },
            { last_name: { contains: word } },
            { phone: { contains: word } },
            { national_id: { contains: word } },
          ],
        })),
      ],
    };
    const [clients, total] = await this.prisma.$transaction([
      this.prisma.client.findMany({
        where,
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        ...pageArgs(query),
      }),
      this.prisma.client.count({ where }),
    ]);
    return {
      items: await this.withVisits(workspace, clients),
      total,
      page: query.page,
      page_size: query.page_size,
    };
  }

  /** A client, if the workspace sees it; otherwise 404. */
  async get(workspace: WorkspaceContext, id: string): Promise<ClientDto> {
    const [result] = await this.withVisits(workspace, [
      await this.visible(workspace, id),
    ]);
    return result;
  }

  async create(
    member: MembershipContext,
    workspace: WorkspaceContext,
    dto: CreateClientDto,
  ): Promise<ClientDto> {
    await this.assertPhoneFree(member.clinic_id, dto.phone);
    const permitted = doctorScope(workspace);
    const doctor =
      dto.registration_doctor_id ??
      (permitted?.length === 1 ? permitted[0] : null);
    if (
      (permitted && (!doctor || !permitted.includes(doctor))) ||
      (doctor && !(await isActiveDoctor(this.prisma, member.clinic_id, doctor)))
    ) {
      throw fieldError('registration_doctor_id', 'Choose an eligible doctor');
    }
    const client = await this.prisma.client.create({
      data: {
        // The DTO is plain data; losing its prototype is intended.
        // oxlint-disable-next-line typescript/no-misused-spread
        ...dto,
        ...birthDate(dto),
        clinic_id: member.clinic_id,
        created_by_membership_id: member.id,
        created_by_workspace_id:
          workspace.assignments?.find((a) => a.doctor_membership_id === doctor)
            ?.id ?? workspace.id,
        registration_doctor_id: doctor,
      },
    });
    return toClientDto(client, 0, null);
  }

  async update(
    member: MembershipContext,
    workspace: WorkspaceContext,
    id: string,
    dto: UpdateClientDto,
  ): Promise<ClientDto> {
    await this.visible(workspace, id);
    if (dto.phone) await this.assertPhoneFree(member.clinic_id, dto.phone, id);
    await this.prisma.client.update({
      where: { id, clinic_id: member.clinic_id },
      // The DTO is plain data; losing its prototype is intended.
      // oxlint-disable-next-line typescript/no-misused-spread
      data: { ...dto, ...birthDate(dto) },
    });
    await audit(this.prisma, member, {
      action: 'client.updated',
      resource_type: 'client',
      resource_id: id,
      details: { fields: Object.keys(dto) },
    });
    return this.get(workspace, id);
  }

  /**
   * Hides the client everywhere (soft delete) and cancels their upcoming
   * pending and confirmed appointments; past ones stay in the history.
   */
  async remove(
    member: MembershipContext,
    workspace: WorkspaceContext,
    id: string,
  ): Promise<void> {
    await this.visible(workspace, id);
    const owners = doctorScope(workspace);
    await this.prisma.$transaction(async (tx) => {
      if (
        owners !== null &&
        (await tx.appointment.count({
          where: {
            clinic_id: member.clinic_id,
            client_id: id,
            deleted_at: null,
            OR: [
              { doctor_membership_id: null },
              { doctor_membership_id: { notIn: owners } },
            ],
          },
        }))
      )
        throw new ConflictException(
          'Cannot delete a shared patient outside your scope',
        );
      await tx.client.update({
        where: { id, clinic_id: member.clinic_id },
        data: { deleted_at: new Date() },
      });
      const cancelled = await tx.appointment.updateMany({
        where: {
          clinic_id: member.clinic_id,
          client_id: id,
          deleted_at: null,
          status: { in: ['pending', 'confirmed'] },
          start_time: { gte: new Date() },
        },
        data: { status: 'cancelled' },
      });
      await audit(tx, member, {
        action: 'client.deleted',
        resource_type: 'client',
        resource_id: id,
        details: { cancelled_appointments: cancelled.count },
      });
    });
  }

  private async visible(
    workspace: WorkspaceContext,
    id: string,
  ): Promise<Client> {
    const client = await this.prisma.client.findFirst({
      where: { id, ...(await clientScopeWhere(this.prisma, workspace)) },
    });
    if (!client) throw new NotFoundException('Client not found');
    return client;
  }

  /** Phone numbers are unique among the clinic's non-deleted clients. */
  private async assertPhoneFree(
    clinicId: string,
    phone: string,
    exceptId?: string,
  ): Promise<void> {
    const taken = await this.prisma.client.findFirst({
      where: {
        clinic_id: clinicId,
        phone,
        deleted_at: null,
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      select: { id: true },
    });
    if (taken) {
      throw new ConflictException({
        message: 'The clinic already has a client with this phone number',
        details: { reason: 'duplicate_phone' },
      });
    }
  }

  /** Adds each client's appointment count and last completed visit, with two queries for all of them. */
  private async withVisits(
    workspace: WorkspaceContext,
    clients: Client[],
  ): Promise<ClientDto[]> {
    if (clients.length === 0) return [];
    const ids = clients.map((c) => c.id);
    const [counts, visits, links] = await Promise.all([
      this.prisma.appointment.groupBy({
        by: ['client_id'],
        where: {
          ...appointmentScopeWhere(workspace, 'appointment.view'),
          client_id: { in: ids },
          deleted_at: null,
        },
        _count: { _all: true },
      }),
      this.prisma.appointment.groupBy({
        by: ['client_id'],
        where: {
          ...appointmentScopeWhere(workspace, 'appointment.view'),
          client_id: { in: ids },
          deleted_at: null,
          status: 'completed',
        },
        _max: { start_time: true },
      }),
      this.prisma.appointment.findMany({
        where: {
          ...appointmentScopeWhere(workspace, 'client.view'),
          client_id: { in: ids },
        },
        select: { client_id: true, doctor_membership_id: true },
        distinct: ['client_id', 'doctor_membership_id'],
      }),
    ]);
    const count = new Map(counts.map((c) => [c.client_id, c._count._all]));
    const lastVisit = new Map(
      visits.map((v) => [v.client_id, v._max.start_time]),
    );
    return clients.map((client) =>
      toClientDto(
        client,
        count.get(client.id) ?? 0,
        lastVisit.get(client.id) ?? null,
        [
          ...links
            .filter((l) => l.client_id === client.id)
            .flatMap((l) => l.doctor_membership_id ?? []),
          ...(client.registration_doctor_id &&
          allowsDoctor(
            { ...workspace, action: 'client.view' },
            client.registration_doctor_id,
          )
            ? [client.registration_doctor_id]
            : []),
        ],
      ),
    );
  }
}

/** The `birth_date` column value for a request body, if the body has one. */
function birthDate(dto: { birth_date?: string | null }) {
  if (dto.birth_date === undefined) return {};
  return {
    birth_date: dto.birth_date === null ? null : parseDateOnly(dto.birth_date),
  };
}

function toClientDto(
  client: Client,
  appointmentCount: number,
  lastVisit: Date | null,
  doctors: string[] = client.registration_doctor_id
    ? [client.registration_doctor_id]
    : [],
): ClientDto {
  const { registration_doctor_id: _registrationDoctor, ...publicFields } =
    client;
  return {
    ...publicFields,
    doctor_membership_ids: [...new Set(doctors)],
    birth_date: client.birth_date ? formatDateOnly(client.birth_date) : null,
    appointment_count: appointmentCount,
    last_visit: lastVisit,
  };
}
