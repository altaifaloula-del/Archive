// Shared by server and client code. Must NOT be a 'use client' module: values exported
// from a client module are client references on the server, not the actual values.
export type Locale = 'ar' | 'en';
export const LOCALE_COOKIE = 'sp_locale';
export const dirOf = (l: Locale) => (l === 'ar' ? 'rtl' : 'ltr');
