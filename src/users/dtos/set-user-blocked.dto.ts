import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';

export class SetUserBlockedDto {
  @ApiProperty({ description: 'Requested account blocked status' })
  @IsBoolean()
  isBlocked: boolean;
}
