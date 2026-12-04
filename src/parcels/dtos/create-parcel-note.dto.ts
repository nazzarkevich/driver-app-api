import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

export class CreateParcelNoteDto {
  @ApiProperty({
    example: 'Parcel requires special handling',
    description: 'Note content',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @MaxLength(1000)
  @IsString()
  @IsNotEmpty()
  content: string;
}
