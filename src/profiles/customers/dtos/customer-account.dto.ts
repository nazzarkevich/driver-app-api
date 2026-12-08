import { IsEmail, IsInt, IsPositive, MaxLength } from 'class-validator';
export class PrepareCustomerAccountDto {
  @IsEmail()
  @MaxLength(254)
  email: string;
}
export class LinkCustomerAccountDto {
  @IsInt()
  @IsPositive()
  userId: number;
}
