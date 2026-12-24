import { UnprocessableEntityException } from '@nestjs/common';

/** What the screens word in French. Only `CODE_NOT_VALID` counts as an attempt. */
export type CodeProblem =
  | 'CODE_FORMAT'
  | 'CODE_NOT_VALID'
  | 'CODE_IS_YOURS'
  | 'CODE_MIN_ORDER'
  | 'CODE_NEW_CLIENTS_ONLY'
  | 'CODE_NOT_HERE'
  | 'CODE_OWN_CLIENT';

const MESSAGES: Record<CodeProblem, string> = {
  CODE_FORMAT: 'This is not the shape of a code.',
  // One answer for unknown, stopped, over and used up: it says nothing to who guesses.
  CODE_NOT_VALID: 'This code is not valid.',
  CODE_IS_YOURS: 'This is your own referral code: share it.',
  CODE_MIN_ORDER: 'The booking is below the minimum of this code.',
  CODE_NEW_CLIENTS_ONLY: 'This code is for a first booking.',
  CODE_NOT_HERE: 'This code is not for this batch cooker or this town.',
  CODE_OWN_CLIENT:
    'This batch cooker already offers you their own terms: no code applies.',
};

export const codeRefused = (code: CodeProblem, extra: Record<string, unknown> = {}) =>
  new UnprocessableEntityException({ code, message: MESSAGES[code], ...extra });

export const isInvalidCode = (error: unknown): boolean =>
  error instanceof UnprocessableEntityException &&
  (error.getResponse() as { code?: string }).code === 'CODE_NOT_VALID';
