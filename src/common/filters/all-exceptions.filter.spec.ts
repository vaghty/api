import { ArgumentsHost, ForbiddenException, HttpStatus } from '@nestjs/common';
import { EntityNotFoundError } from 'typeorm';
import { I18nContext } from 'nestjs-i18n';
import { AllExceptionsFilter } from './all-exceptions.filter';
import { DomainException } from '../exceptions/domain.exception';
import en from '../../i18n/en/errors.json';
import fa from '../../i18n/fa/errors.json';

/** Minimal fake matching only what the filter actually calls on I18nContext. */
function fakeI18nContext(lang: 'en' | 'fa'): I18nContext {
  const catalog = lang === 'en' ? en : fa;
  return {
    lang,
    translate: jest.fn((key: string) => {
      const code = key.replace('errors.', '');
      return (catalog as Record<string, string>)[code] ?? key;
    }),
  } as unknown as I18nContext;
}

function buildHost() {
  const send = jest.fn();
  const status = jest.fn().mockReturnValue({ send });
  const getResponse = jest.fn().mockReturnValue({ status });
  const getRequest = jest.fn().mockReturnValue({ id: 'req-1' });
  const host = { switchToHttp: () => ({ getResponse, getRequest }) };
  return { host: host as unknown as ArgumentsHost, status, send };
}

describe('AllExceptionsFilter', () => {
  let filter: AllExceptionsFilter;

  beforeEach(() => {
    filter = new AllExceptionsFilter();
    jest.restoreAllMocks();
  });

  it('translates a DomainException to Farsi', () => {
    jest.spyOn(I18nContext, 'current').mockReturnValue(fakeI18nContext('fa'));
    const { host, status, send } = buildHost();

    filter.catch(new DomainException('SLOT_UNAVAILABLE'), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(send).toHaveBeenCalledWith({
      error: { code: 'SLOT_UNAVAILABLE', message: fa.SLOT_UNAVAILABLE },
    });
  });

  it('translates the same DomainException to English', () => {
    jest.spyOn(I18nContext, 'current').mockReturnValue(fakeI18nContext('en'));
    const { host, send } = buildHost();

    filter.catch(new DomainException('SLOT_UNAVAILABLE'), host);

    expect(send).toHaveBeenCalledWith({
      error: { code: 'SLOT_UNAVAILABLE', message: en.SLOT_UNAVAILABLE },
    });
  });

  it('maps 23P01 on no_overlapping_reservations to SLOT_UNAVAILABLE (409)', () => {
    jest.spyOn(I18nContext, 'current').mockReturnValue(fakeI18nContext('fa'));
    const { host, status, send } = buildHost();

    filter.catch(
      { code: '23P01', constraint: 'no_overlapping_reservations' },
      host,
    );

    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(send).toHaveBeenCalledWith({
      error: { code: 'SLOT_UNAVAILABLE', message: fa.SLOT_UNAVAILABLE },
    });
  });

  it('maps 23P01 on no_overlapping_working_hours to WORKING_HOURS_OVERLAP (422)', () => {
    jest.spyOn(I18nContext, 'current').mockReturnValue(fakeI18nContext('fa'));
    const { host, status, send } = buildHost();

    filter.catch(
      { code: '23P01', constraint: 'no_overlapping_working_hours' },
      host,
    );

    expect(status).toHaveBeenCalledWith(HttpStatus.UNPROCESSABLE_ENTITY);
    expect(send).toHaveBeenCalledWith({
      error: {
        code: 'WORKING_HOURS_OVERLAP',
        message: fa.WORKING_HOURS_OVERLAP,
      },
    });
  });

  it('maps a 23505 on providers.username to USERNAME_TAKEN (409)', () => {
    jest.spyOn(I18nContext, 'current').mockReturnValue(fakeI18nContext('fa'));
    const { host, status, send } = buildHost();

    filter.catch(
      {
        code: '23505',
        table: 'providers',
        constraint: 'IDX_adfd567f5946d614b08f7ceba6',
        detail: 'Key (username)=(x) already exists.',
      },
      host,
    );

    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(send).toHaveBeenCalledWith({
      error: { code: 'USERNAME_TAKEN', message: fa.USERNAME_TAKEN },
    });
  });

  it('maps any other 23505 to INTERNAL_SERVER_ERROR and logs it', () => {
    jest.spyOn(I18nContext, 'current').mockReturnValue(fakeI18nContext('fa'));
    const { host, status, send } = buildHost();

    filter.catch(
      {
        code: '23505',
        table: 'providers',
        constraint: 'IDX_9252857cdfb0a6c23a0bc38684',
        detail: 'Key (phone)=(x) already exists.',
      },
      host,
    );

    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(send).toHaveBeenCalledWith({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: fa.INTERNAL_SERVER_ERROR,
      },
    });
  });

  it('maps EntityNotFoundError to NOT_FOUND (404), never leaking the raw TypeORM message', () => {
    jest.spyOn(I18nContext, 'current').mockReturnValue(fakeI18nContext('fa'));
    const { host, status, send } = buildHost();

    filter.catch(new EntityNotFoundError('Provider', {}), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.NOT_FOUND);
    expect(send).toHaveBeenCalledWith({
      error: { code: 'NOT_FOUND', message: fa.NOT_FOUND },
    });
  });

  it('maps a bare ForbiddenException (RolesGuard) to FORBIDDEN (403)', () => {
    jest.spyOn(I18nContext, 'current').mockReturnValue(fakeI18nContext('fa'));
    const { host, status, send } = buildHost();

    filter.catch(new ForbiddenException(), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.FORBIDDEN);
    expect(send).toHaveBeenCalledWith({
      error: { code: 'FORBIDDEN', message: fa.FORBIDDEN },
    });
  });

  it('falls back to a logged INTERNAL_SERVER_ERROR for a plain Error', () => {
    jest.spyOn(I18nContext, 'current').mockReturnValue(fakeI18nContext('fa'));
    const { host, status, send } = buildHost();

    filter.catch(new Error('boom'), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(send).toHaveBeenCalledWith({
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: fa.INTERNAL_SERVER_ERROR,
      },
    });
  });
});
