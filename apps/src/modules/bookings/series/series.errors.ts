import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

/** Read by the fronts through `code`; the message is for developers. */
export const seriesNotFound = () =>
  new NotFoundException({ code: 'SERIES_NOT_FOUND', message: 'Series not found.' });

export const seriesDateNotFound = () =>
  new NotFoundException({
    code: 'SERIES_DATE_NOT_FOUND',
    message: 'Date not found in this series.',
  });

/** Already confirmed, passed, freed, or its series is over. */
export const seriesDateClosed = () =>
  new ConflictException({
    code: 'SERIES_DATE_CLOSED',
    message: 'This date can no longer be changed or confirmed.',
  });

export const seriesDisabled = () =>
  new ConflictException({
    code: 'SERIES_DISABLED',
    message: 'Regular sessions are not open yet.',
  });

export const seriesUnpaid = (bookingId: string) =>
  new ConflictException({
    code: 'SERIES_UNPAID',
    message: 'An earlier session of this series is not paid.',
    bookingId,
  });

export const seriesRefused = (code: string, message: string) =>
  new UnprocessableEntityException({ code, message });
