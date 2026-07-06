import { SetMetadata } from '@nestjs/common';

export const Roles = (...roles: Array<'client' | 'provider' | 'admin'>) =>
  SetMetadata('roles', roles);
