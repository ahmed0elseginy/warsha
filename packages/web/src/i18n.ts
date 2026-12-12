import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { ar } from './locales/ar.js';
import { en } from './locales/en.js';
import { usePrefs } from './prefs.js';

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, ar: { translation: ar } },
  lng: usePrefs.getState().language,
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
  returnNull: false,
});

usePrefs.subscribe((state) => {
  if (state.language !== i18n.language) void i18n.changeLanguage(state.language);
});

export default i18n;
