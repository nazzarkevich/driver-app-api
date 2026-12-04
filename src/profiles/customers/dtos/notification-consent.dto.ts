import { Equals, IsString, IsNotEmpty } from 'class-validator';

export class NotificationConsentDto {
  @Equals(true)
  granted: true;

  @IsString()
  @IsNotEmpty()
  noticeVersion: string;

  @IsString()
  @IsNotEmpty()
  noticeText: string;
}
