import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Admin } from './entities/admin.entity';
import { AdminRepository } from './repositories/admin.repository';

/**
 * Owns the admins table. Exports AdminRepository so the auth module can
 * gate role='admin' OTP logins against it without re-registering the Admin
 * entity in its own forFeature.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Admin])],
  providers: [AdminRepository],
  exports: [AdminRepository],
})
export class AdminModule {}
