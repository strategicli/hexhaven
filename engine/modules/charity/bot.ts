import { pickBot } from '../botkit.ts';

/** The underdog coin is automatic; a free-resource pick takes what we are shortest of. */
export const charityBot = pickBot('charity');
