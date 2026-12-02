import React, { createContext, useContext, useMemo, useState } from 'react';
import { messages, values } from './translations.js';

export const languages = [
  { id: 'zh-CN', label: '中文' },
  { id: 'ja-JP', label: '日本語' },
  { id: 'en', label: 'English' },
];

const storageKey = 'steward-intake-locale';
const LocaleContext = createContext(null);
const statusLabels = new Map(Object.entries(values));
const staticMessages = new Map(Object.values(messages).map((labels) => [labels[0], labels]));

export function readLanguage() {
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (languages.some(({ id }) => id === saved)) return saved;
  } catch {
    // Private sessions can deny access to storage.
  }
  return languages[0].id;
}

export function workbenchLinkCopy() {
  const lang = readLanguage();
  const index = languages.findIndex(({ id }) => id === lang);
  return { lang, label: messages.openWorkbench[index] };
}

export function LocaleProvider({ children }) {
  const [language, setLanguage] = useState(readLanguage);
  const locale = useMemo(() => {
    const index = languages.findIndex(({ id }) => id === language);
    return {
      language,
      chooseLanguage(id) {
        setLanguage(id);
        try {
          window.localStorage.setItem(storageKey, id);
        } catch {
          // The selection still applies to this workbench.
        }
      },
      t(key, params) {
        const text = messages[key][index];
        return params ? text.replace(/\{(\w+)\}/g, (_, name) => String(params[name])) : text;
      },
      valueLabel(value) {
        return (statusLabels.get(value) ?? staticMessages.get(value))?.[index] ?? value;
      },
      dateTime: new Intl.DateTimeFormat(language, {
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }),
      peopleList: new Intl.ListFormat(language, { type: 'unit' }),
    };
  }, [language]);
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export function useLocale() {
  return useContext(LocaleContext);
}
