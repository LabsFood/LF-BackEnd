import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';

export const noMealPlan = () =>
  new NotFoundException({
    code: 'MEAL_PLAN_NOT_FOUND',
    message: 'No menu is being prepared.',
  });

export const planItemNotFound = () =>
  new NotFoundException({
    code: 'MEAL_PLAN_ITEM_NOT_FOUND',
    message: 'This dish is not in the menu any more.',
  });

export const offerNotFound = () =>
  new NotFoundException({ code: 'OFFER_NOT_FOUND', message: 'Offer not found.' });

/** Nothing else of this batch cooker suits the household. */
export const noOtherDish = () =>
  new ConflictException({
    code: 'NO_COMPATIBLE_DISH',
    message: 'No other dish of this batch cooker suits this household.',
  });

export const planFull = (max: number) =>
  new ConflictException({
    code: 'MEAL_PLAN_FULL',
    message: `The offer covers ${max} dishes: replace one instead.`,
    max,
  });

export const dishUnavailable = () =>
  new UnprocessableEntityException({
    code: 'MEAL_UNAVAILABLE',
    message: 'Each dish must be a published dish of this batch cooker.',
  });
