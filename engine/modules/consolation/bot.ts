import { pickBot } from '../botkit.ts';

/** Take the resource we are shortest of (or nothing if the bank is dry). */
export const consolationBot = pickBot('consolation');
