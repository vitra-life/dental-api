import { PartialType, OmitType } from '@nestjs/swagger';
import { CreateClientDto } from './create-client.dto.js';

// skipNullProperties: false, so `null` on a required field is rejected.
export class UpdateClientDto extends PartialType(
  OmitType(CreateClientDto, ['registration_doctor_id'] as const),
  {
    skipNullProperties: false,
  },
) {}
