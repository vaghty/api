import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { ErrorResponse } from '../interfaces/error-response.interface';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: any, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<FastifyReply>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_SERVER_ERROR';
    let message = 'An unexpected error occurred';

    // Handle HTTP exceptions
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'object') {
        const obj = exceptionResponse as any;
        if (obj.message) {
          message = Array.isArray(obj.message)
            ? obj.message[0]
            : obj.message;
        }
        code = obj.code || this.getErrorCodeFromStatus(status);
      }
    }
    // Handle validation errors from class-validator
    else if (exception?.response?.statusCode === 400 && exception?.response?.message?.length > 0) {
      status = HttpStatus.BAD_REQUEST;
      code = 'VALIDATION_ERROR';
      message = exception.response.message[0];
    }
    // Handle Postgres 23P01 (exclusion constraint violation)
    else if (exception?.code === '23P01') {
      status = HttpStatus.CONFLICT;
      code = 'SLOT_UNAVAILABLE';
      message = 'This time slot is no longer available';
    }
    // Handle EntityNotFoundError
    else if (exception?.name === 'EntityNotFoundError') {
      status = HttpStatus.NOT_FOUND;
      code = 'NOT_FOUND';
      message = exception.message;
    }
    // Log unknown errors
    else {
      this.logger.error(
        `Unhandled exception: ${exception?.message || 'unknown'}`,
        exception?.stack,
      );
    }

    const errorResponse: ErrorResponse = {
      error: {
        code,
        message,
      },
    };

    response.status(status).send(errorResponse);
  }

  private getErrorCodeFromStatus(status: number): string {
    const codeMap: { [key: number]: string } = {
      400: 'BAD_REQUEST',
      401: 'UNAUTHORIZED',
      403: 'FORBIDDEN',
      404: 'NOT_FOUND',
      409: 'CONFLICT',
      422: 'UNPROCESSABLE_ENTITY',
      429: 'TOO_MANY_REQUESTS',
      500: 'INTERNAL_SERVER_ERROR',
    };
    return codeMap[status] || 'INTERNAL_SERVER_ERROR';
  }
}
