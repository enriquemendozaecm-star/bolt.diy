/*
 * Minimal translation layer.
 *
 * - Spanish is the default language of the interface.
 * - Components call useI18n() and only reference translation keys, so the
 *   wording lives here instead of being hardcoded in the UI.
 * - The chosen language is persisted in localStorage and reflected in the
 *   <html lang> attribute.
 */
import { useCallback, useEffect, useState } from 'react';
import es, { type EsDictionary } from './es';
import en from './en';

export type Locale = 'es' | 'en';

export type TranslationKey = keyof EsDictionary;

export const LOCALES: { value: Locale; label: string }[] = [
  { value: 'es', label: 'Español' },
  { value: 'en', label: 'English' },
];

export const DEFAULT_LOCALE: Locale = 'es';

export const LOCALE_STORAGE_KEY = 'bolt_locale';

const DICTIONARIES: Record<Locale, Record<TranslationKey, string>> = { es, en };

type Listener = () => void;

const listeners = new Set<Listener>();

let currentLocale: Locale = DEFAULT_LOCALE;

function isLocale(value: unknown): value is Locale {
  return value === 'es' || value === 'en';
}

function readStoredLocale(): Locale {
  if (typeof window === 'undefined') {
    return DEFAULT_LOCALE;
  }

  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);

    return isLocale(stored) ? stored : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

function applyHtmlLang(locale: Locale) {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('lang', locale);
  }
}

if (typeof window !== 'undefined') {
  currentLocale = readStoredLocale();
  applyHtmlLang(currentLocale);
}

/**
 * Translates a key with optional `{placeholder}` interpolation.
 * Falls back to Spanish and finally to the key itself, so a missing entry is
 * visible instead of rendering `undefined`.
 */
export function translate(locale: Locale, key: TranslationKey, vars?: Record<string, string | number>): string {
  const dictionary = DICTIONARIES[locale] ?? DICTIONARIES[DEFAULT_LOCALE];
  let value = dictionary[key] ?? DICTIONARIES[DEFAULT_LOCALE][key] ?? key;

  if (vars) {
    for (const [name, replacement] of Object.entries(vars)) {
      value = value.replaceAll(`{${name}}`, String(replacement));
    }
  }

  return value;
}

export function getLocale(): Locale {
  return currentLocale;
}

/**
 * Imperative translation helper for components that only render text.
 * It reads the active language at call time, so no hook is required.
 */
export function t(key: TranslationKey, vars?: Record<string, string | number>): string {
  return translate(currentLocale, key, vars);
}

export function setLocale(locale: Locale) {
  if (locale === currentLocale) {
    return;
  }

  currentLocale = locale;

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      /* Storage can be unavailable in private mode; the in-memory value still applies. */
    }
  }

  applyHtmlLang(locale);
  listeners.forEach((listener) => listener());
}

export interface UseI18n {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

export function useI18n(): UseI18n {
  const [locale, setLocaleState] = useState<Locale>(currentLocale);

  useEffect(() => {
    const listener: Listener = () => setLocaleState(currentLocale);
    listeners.add(listener);

    // Sync once on mount in case another tab changed the language before hydration.
    listener();

    return () => {
      listeners.delete(listener);
    };
  }, []);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
    [locale],
  );

  return { locale, setLocale, t };
}

export default es;
