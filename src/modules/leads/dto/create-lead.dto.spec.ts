import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { CreateLeadDto } from './create-lead.dto';
import { LeadSource, LeadTopic } from '../../../common/enums';

const VALID = {
  name: 'سارا احمدی',
  phone: '09123456789',
  topic: LeadTopic.INVESTMENT,
};

function failingFields(body: Record<string, unknown>): string[] {
  return validateSync(plainToInstance(CreateLeadDto, body))
    .map((e) => e.property)
    .sort();
}

describe('CreateLeadDto', () => {
  it('accepts the minimal valid body', () => {
    expect(failingFields(VALID)).toEqual([]);
  });

  it('accepts an optional message and source', () => {
    expect(
      failingFields({
        ...VALID,
        message: 'چند خط',
        source: LeadSource.LANDING,
      }),
    ).toEqual([]);
  });

  it.each([
    ['a one-character name', { ...VALID, name: 'ا' }, 'name'],
    ['a 61-character name', { ...VALID, name: 'ا'.repeat(61) }, 'name'],
    ['a missing name', { phone: VALID.phone, topic: VALID.topic }, 'name'],
    ['a missing phone', { name: VALID.name, topic: VALID.topic }, 'phone'],
    ['an empty phone', { ...VALID, phone: '' }, 'phone'],
    ['an unknown topic', { ...VALID, topic: 'acquisition' }, 'topic'],
    ['a missing topic', { name: VALID.name, phone: VALID.phone }, 'topic'],
    ['an unknown source', { ...VALID, source: 'billboard' }, 'source'],
    [
      'a 501-character message',
      { ...VALID, message: 'ب'.repeat(501) },
      'message',
    ],
  ])('rejects %s', (_label, body, field) => {
    expect(failingFields(body as Record<string, unknown>)).toContain(field);
  });

  it('accepts a message at exactly the limit', () => {
    expect(failingFields({ ...VALID, message: 'ب'.repeat(500) })).toEqual([]);
  });

  it.each([
    ['a filled honeypot', 'http://spam.example'],
    ['an empty honeypot', ''],
  ])('passes DTO validation with %s', (_label, website) => {
    // The honeypot is deliberately NOT enforced here. An @IsEmpty() rule named
    // the trap in the response's `details`, which tells a scraper exactly which
    // field to stop filling. LeadsService rejects it with a bare
    // VALIDATION_ERROR instead — see leads.service.spec.ts.
    expect(failingFields({ ...VALID, website })).toEqual([]);
  });

  it('leaves phone shape entirely to the service', () => {
    // normalizeIranPhone() is the one definition of "an Iranian mobile" in this
    // codebase. The DTO must not grow a second, drifting one — so a nonsense
    // string passes HERE and is rejected in LeadsService.
    expect(failingFields({ ...VALID, phone: 'not-a-number' })).toEqual([]);
  });
});
