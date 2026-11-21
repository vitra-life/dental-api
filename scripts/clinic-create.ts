/**
 * Creates a clinic (or uses an existing one) and its first admin: a member
 * with a clinic-wide admin workspace, which holds every permission.
 *
 *   npm run clinic:create
 *
 * A new admin account gets a temporary password, printed once; it must be
 * changed at first login. An existing account (same mobile) keeps its password.
 */
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '../src/generated/prisma/client.js';
import {
  hashPassword,
  temporaryPassword,
} from '../src/common/auth/password.js';
import { toLatinDigits } from '../src/common/validators/transforms.js';
import { mariadbConfig } from '../src/core/prisma/database-url.js';
import {
  STAFF_TYPES,
  syncReferenceData,
} from '../src/modules/access/reference-data.js';

if (!process.env['DATABASE_URL'] && existsSync('.env'))
  process.loadEnvFile('.env');
const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) throw new Error('DATABASE_URL is not set');

const prisma = new PrismaClient({
  adapter: new PrismaMariaDb(mariadbConfig(databaseUrl)),
});
async function readInputs() {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const lines = terminal[Symbol.asyncIterator]();
  terminal.on('SIGINT', () => terminal.close());

  async function ask(
    label: string,
    validate: (value: string) => boolean,
    hint: string,
  ) {
    while (true) {
      process.stdout.write(label + ' ');
      const answer = await lines.next();
      if (answer.done) throw new Error('Input cancelled.');
      const value = answer.value.trim();
      if (validate(value)) return value;
      console.error(hint);
    }
  }

  try {
    const mode = await ask(
      'Clinic: [1] Create new  [2] Use existing:',
      (v) => ['1', '2'].includes(toLatinDigits(v)),
      'Enter 1 or 2.',
    );
    let clinicId: string | undefined;
    let clinicName = '';
    if (toLatinDigits(mode) === '2') {
      const clinics = await prisma.clinic.findMany({
        where: { is_active: true },
        select: { id: true, name: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      });
      if (!clinics.length)
        throw new Error('No active clinics. Choose Create new to add one.');
      clinics.forEach((clinic, i) =>
        console.log(`${i + 1}. ${clinic.name} (${clinic.id})`),
      );
      const selection = await ask(
        'Clinic number:',
        (v) => {
          const n = Number(toLatinDigits(v));
          return Number.isInteger(n) && n >= 1 && n <= clinics.length;
        },
        'Choose a number from the list.',
      );
      clinicId = clinics[Number(toLatinDigits(selection)) - 1].id;
    } else {
      clinicName = await ask(
        'New clinic name:',
        (v) => !!v,
        'Enter a clinic name.',
      );
    }
    const mobile = toLatinDigits(
      await ask(
        'Admin mobile:',
        (v) => /^09\d{9}$/.test(toLatinDigits(v)),
        'Enter an Iranian mobile number such as 09121234567.',
      ),
    );
    const adminName = await ask(
      'Admin full name:',
      (v) => !!v,
      'Enter the admin’s full name.',
    );
    const existingTypes = await prisma.staffType.findMany({
      select: { code: true },
    });
    const available = new Set(
      [...STAFF_TYPES, ...existingTypes].map((type) => type.code),
    );
    const splitCodes = (value: string) =>
      value.split(/[,،\s]+/).filter(Boolean);
    const types = await ask(
      `Staff types (${[...available].join(', ')}); separate with commas or press Enter to skip:`,
      (v) => splitCodes(v).every((code) => available.has(code)),
      'Choose staff types from the list.',
    );
    return {
      clinicId,
      clinicName,
      mobile,
      adminName,
      staffTypes: [...new Set(splitCodes(types))],
    };
  } finally {
    terminal.close();
  }
}

async function run() {
  if (process.argv.length > 2)
    throw new Error(
      'Run npm run clinic:create without flags and answer the prompts.',
    );
  const { clinicId, clinicName, mobile, adminName, staffTypes } =
    await readInputs();
  await syncReferenceData(prisma);
  const { clinic, user, membership, password } = await prisma.$transaction(
    async (tx) => {
      const clinic = clinicId
        ? await tx.clinic.findFirstOrThrow({
            where: { id: clinicId, is_active: true },
          })
        : await tx.clinic.create({ data: { name: clinicName } });
      let user = await tx.user.findUnique({ where: { mobile } });
      let password: string | null = null;
      if (!user) {
        password = temporaryPassword();
        user = await tx.user.create({
          data: {
            full_name: adminName,
            mobile,
            password_hash: await hashPassword(password),
            must_change_password: true,
          },
        });
      }

      const membership = await tx.clinicMembership.upsert({
        where: {
          clinic_id_user_id: { clinic_id: clinic.id, user_id: user.id },
        },
        create: { clinic_id: clinic.id, user_id: user.id },
        update: { is_active: true },
      });
      // The admin workspace: clinic-wide, holds every permission.
      const admin = await tx.workspace.findFirst({
        where: {
          clinic_id: clinic.id,
          membership_id: membership.id,
          kind: 'clinic',
          is_admin: true,
        },
      });
      if (admin) {
        await tx.workspace.update({
          where: { id: admin.id },
          data: { is_active: true },
        });
      } else {
        await tx.workspace.create({
          data: {
            clinic_id: clinic.id,
            membership_id: membership.id,
            kind: 'clinic',
            is_admin: true,
          },
        });
      }
      for (const code of staffTypes) {
        const type = await tx.staffType.findUniqueOrThrow({ where: { code } });
        await tx.membershipStaffType.upsert({
          where: {
            membership_id_staff_type_id: {
              membership_id: membership.id,
              staff_type_id: type.id,
            },
          },
          create: {
            clinic_id: clinic.id,
            membership_id: membership.id,
            staff_type_id: type.id,
          },
          update: {},
        });
        // A doctor also gets their own practice workspace (with no permissions yet).
        if (code === 'doctor') {
          const practice = await tx.workspace.findFirst({
            where: {
              clinic_id: clinic.id,
              membership_id: membership.id,
              kind: 'doctor',
            },
          });
          if (!practice) {
            await tx.workspace.create({
              data: {
                clinic_id: clinic.id,
                membership_id: membership.id,
                kind: 'doctor',
                doctor_membership_id: membership.id,
              },
            });
          }
        }
      }

      return { clinic, user, membership, password };
    },
  );
  console.log(`Clinic:      ${clinic.name} (${clinic.id})`);
  console.log(
    `Admin:       ${user.full_name} (${user.mobile}), membership ${membership.id}`,
  );
  console.log(
    password
      ? `Temporary password (shown once; must be changed at first login): ${password}`
      : 'The account already existed and keeps its password.',
  );
}

try {
  await run();
} catch (error) {
  console.error(
    'clinic:create:',
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
