import { applyDecorators, Type } from '@nestjs/common';
import { ApiExtraModels, ApiOkResponse, getSchemaPath } from '@nestjs/swagger';
import { Paginated } from '../dto/paginated.response';

/**
 * Documents a `Promise<Paginated<T>>` handler's success response with T's
 * concrete schema. The @nestjs/swagger CLI plugin (nest-cli.json) infers
 * simple 2xx response shapes from a handler's TS return type automatically,
 * but its static analysis doesn't reliably unwrap a generic wrapper class's
 * internal array-of-T field (Paginated<T>.items) — the standard Nest fix is
 * this @ApiExtraModels + getSchemaPath + allOf composition, applied once per
 * list endpoint rather than duplicating the { items, total, page, limit }
 * shape by hand at every call site.
 */
export function ApiPaginatedResponse(model: Type<unknown>) {
  return applyDecorators(
    ApiExtraModels(Paginated, model),
    ApiOkResponse({
      schema: {
        allOf: [
          { $ref: getSchemaPath(Paginated) },
          {
            properties: {
              items: {
                type: 'array',
                items: { $ref: getSchemaPath(model) },
              },
            },
          },
        ],
      },
    }),
  );
}
