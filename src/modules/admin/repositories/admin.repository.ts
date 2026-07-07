import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Admin } from '../entities/admin.entity';

/**
 * The ONLY class allowed to touch TypeORM for the admins table. This table
 * is also the entire admin authorization gate for v1 — there is no separate
 * roles/permissions system, so `findActiveByPhone` returning a row IS what
 * "this phone number is an admin" means to the rest of the app.
 */
@Injectable()
export class AdminRepository {
  constructor(
    @InjectRepository(Admin) private readonly repo: Repository<Admin>,
  ) {}

  /** WHERE phone=$1 AND active=true — the OTP request/verify flow's admin-role gate. */
  findActiveByPhone(phone: string): Promise<Admin | null> {
    return this.repo.findOne({ where: { phone, active: true } });
  }

  findById(id: string): Promise<Admin | null> {
    return this.repo.findOne({ where: { id } });
  }
}
