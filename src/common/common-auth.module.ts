import { Module } from '@nestjs/common';
import { JwtStrategy } from './strategies/jwt.strategy';

/**
 * Registers the passport-jwt strategy exactly once, app-wide. PassportModule
 * and JwtModule are already global (app.module.ts); the only thing missing was
 * a provider that instantiates JwtStrategy so passport learns the 'jwt'
 * strategy the JwtAuthGuard depends on. Kept as its own tiny module (rather
 * than folded into a feature module) so "where auth plumbing lives" has a
 * single obvious home, imported once by AppModule.
 */
@Module({
  providers: [JwtStrategy],
})
export class CommonAuthModule {}
