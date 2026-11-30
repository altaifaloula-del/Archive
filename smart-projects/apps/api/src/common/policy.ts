import { z } from 'zod';

/** At least 10 characters with a letter (Latin or Arabic) and a digit. */
export const PasswordPolicy = z.string().min(10, 'min 10 characters').max(200)
  .regex(/[A-Za-z؀-ۿ]/, 'must contain a letter').regex(/\d/, 'must contain a digit');
