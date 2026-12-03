import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { ThemeProvider } from '@mui/material/styles';
import { theme } from './design.jsx';
import { appId } from './intake.js';
import { languages, readLanguage } from './locale.jsx';
import {
  attachDeliveryPreferences, changeDeliveryOption, deliveryOptionLabels, deliveryOptions, deliveryPresets,
  formatDeliveryPreferences, resolveDeliveryPreferences, resolveDeliveryPresetChoices,
} from './delivery-preferences.js';

const presetDetailLabels = {
  defaults: ['默认做法', '標準の設定', 'Default approach'],
  acceptance: ['复验标准', '検証項目', 'Acceptance checks'],
};
const presetSearchLabel = ['搜索预设', 'プリセットを検索', 'Search presets'];
const noPresetMatches = ['没有匹配的预设', '一致するプリセットはありません', 'No matching presets'];

function DeliveryOptions({ draft, language }) {
  const [preferences, setPreferences] = useState(() => draft.values);
  const [query, setQuery] = useState('');
  const languageIndex = languages.findIndex(({ id }) => id === language);
  const terms = query.toLocaleLowerCase(language).trim().split(/\s+/).filter(Boolean);
  const matchingPresets = new Set(deliveryPresets.filter(({ label, useCase }) => {
    const text = `${label[languageIndex]} ${useCase[languageIndex]}`.toLocaleLowerCase(language);
    return terms.every((term) => text.includes(term));
  }).map(({ key }) => key));

  function setValues(values) {
    draft.values = values;
    setPreferences(values);
  }

  function chooseOption(key, value) {
    const next = changeDeliveryOption(draft.explicit, draft.values.presets, key, value);
    draft.explicit = next.explicit;
    setValues(next.values);
  }

  function togglePreset(key, checked) {
    const current = draft.values.presets;
    const selected = checked ? [...current, key] : current.filter((item) => item !== key);
    setValues(resolveDeliveryPresetChoices(draft.explicit, selected));
  }

  return (
    <ThemeProvider theme={theme}>
      <Box component="details" lang={language} sx={{
        boxSizing: 'border-box', my: 1, px: 1.5, py: 0.25, width: 'fit-content',
        maxWidth: 'calc(100vw - 32px)', border: '1px solid', borderColor: 'divider',
        borderRadius: 1, bgcolor: 'background.paper', color: 'text.primary',
      }}>
        <Box component="summary" sx={{
          boxSizing: 'border-box', py: 1, minHeight: 36, lineHeight: '20px',
          cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, fontWeight: 700, color: 'primary.dark',
        }}>
          {['交付预设与高级选项', '納品プリセットと詳細設定', 'Delivery presets and advanced options'][languageIndex]}
        </Box>
        <Box sx={{ pb: 1.5, width: 540, maxWidth: '100%' }}>
          <Box component="fieldset" sx={{ m: 0, p: 0, mb: 2, border: 0, minWidth: 0 }}>
            <Typography component="legend" variant="body2" sx={{ fontWeight: 700, mb: 0.5 }}>
              {['按业务场景选择预设', '業務に合うプリセット', 'Presets by business scenario'][languageIndex]}
            </Typography>
            <Box component="label" sx={{ display: 'grid', gap: 0.5, mb: 1 }}>
              <Typography component="span" variant="body2">{presetSearchLabel[languageIndex]}</Typography>
              <Box
                component="input" type="search" value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault();
                }}
                sx={{
                  boxSizing: 'border-box', width: '100%', minHeight: 40, px: 1,
                  border: '1px solid', borderColor: '#aebbd0', borderRadius: 0.5,
                  bgcolor: 'background.paper', color: 'text.primary', font: 'inherit', fontSize: 14,
                  '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 1 },
                }}
              />
            </Box>
            {!matchingPresets.size && (
              <Typography role="status" variant="body2" color="text.secondary">
                {noPresetMatches[languageIndex]}
              </Typography>
            )}
            {deliveryPresets.filter(({ key }) => matchingPresets.has(key) || preferences.presets.includes(key))
              .map(({ key, label, useCase, defaults, acceptance }) => (
              <Box
                component="label" key={key} sx={{
                  display: 'flex', alignItems: 'flex-start', gap: 1, minHeight: 44, py: 0.5,
                  boxSizing: 'border-box', cursor: 'pointer',
                }}
              >
                <Box
                  component="input" type="checkbox" checked={preferences.presets.includes(key)}
                  onChange={(event) => togglePreset(key, event.target.checked)}
                  aria-labelledby={`steward-intake-preset-${key}-label`}
                  aria-describedby={`steward-intake-preset-${key}-description`}
                  sx={{ flex: 'none', m: '4px 0 0', width: 16, height: 16, accentColor: theme.palette.primary.main }}
                />
                <Box component="span">
                  <Typography
                    component="span" id={`steward-intake-preset-${key}-label`} variant="body2"
                    sx={{ display: 'block', fontWeight: 600 }}
                  >
                    {label[languageIndex]}
                  </Typography>
                  <Typography
                    component="span" id={`steward-intake-preset-${key}-description`} variant="body2"
                    color="text.secondary" sx={{ display: 'block' }}
                  >
                    {useCase[languageIndex]}
                  </Typography>
                  {preferences.presets.includes(key) && (
                    <Box component="span" sx={{ display: 'grid', gap: 0.5, mt: 0.75, mb: 0.5 }}>
                      <Typography component="span" variant="body2">
                        <Box component="strong" sx={{ mr: 0.75 }}>{presetDetailLabels.defaults[languageIndex]}</Box>
                        {defaults[languageIndex]}
                      </Typography>
                      <Typography component="span" variant="body2">
                        <Box component="strong" sx={{ mr: 0.75 }}>{presetDetailLabels.acceptance[languageIndex]}</Box>
                        {acceptance[languageIndex]}
                      </Typography>
                    </Box>
                  )}
                </Box>
              </Box>
            ))}
          </Box>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))', gap: 1.25 }}>
            {deliveryOptions.filter(({ visible }) => !visible || visible(preferences)).map(({ key, label, options, description }) => (
              <Box key={key} sx={{ display: 'grid', gap: 0.5, minWidth: 0, gridColumn: description ? '1 / -1' : undefined }}>
                <Typography component="label" htmlFor={`steward-intake-option-${key}`} variant="body2" sx={{ fontWeight: 700 }}>
                  {label[languageIndex]}
                </Typography>
                {description && (
                  <Typography id={`steward-intake-option-${key}-description`} variant="body2" color="text.secondary">
                    {description[languageIndex]}
                  </Typography>
                )}
                <Box
                  component="select" id={`steward-intake-option-${key}`} value={preferences[key]} onChange={(event) => chooseOption(key, event.target.value)}
                  aria-describedby={description ? `steward-intake-option-${key}-description` : undefined}
                  sx={{
                    boxSizing: 'border-box', width: '100%', minHeight: 40, px: 1,
                    border: '1px solid', borderColor: '#aebbd0', borderRadius: 0.5,
                    bgcolor: 'background.paper', color: 'text.primary', font: 'inherit', fontSize: 14,
                    '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 1 },
                  }}
                >
                  {Object.entries(deliveryOptionLabels(options, preferences))
                    .map(([value, name]) => <option key={value} value={value}>{name[languageIndex]}</option>)}
                </Box>
              </Box>
            ))}
          </Box>
        </Box>
      </Box>
    </ThemeProvider>
  );
}

export function registerDeliveryOptions(kintone) {
  const createEvents = ['app.record.create.show', 'mobile.app.record.create.show'];
  const saveEvents = ['app.record.create.submit', 'mobile.app.record.create.submit'];
  const createRoots = new WeakMap();
  const drafts = new Map();
  let draftId = 0;

  kintone?.events.on(createEvents, (event) => {
    const mobile = event.type === createEvents[1];
    drafts.delete(mobile);
    if (Number(event.appId) !== appId) return event;
    const header = mobile
      ? kintone.mobile?.app?.getHeaderSpaceElement?.()
      : kintone.app?.record?.getHeaderMenuSpaceElement?.();
    if (!header) return event;

    let root = createRoots.get(header);
    if (event.reuse || event.record?.business_request?.type !== 'MULTI_LINE_TEXT') {
      root?.render(null);
      return event;
    }
    if (!root) {
      const mount = document.createElement('div');
      mount.className = 'steward-intake-delivery-options';
      header.append(mount);
      root = createRoot(mount);
      createRoots.set(header, root);
    }
    const draft = { explicit: {}, values: resolveDeliveryPreferences(), previousSection: '' };
    drafts.set(mobile, draft);
    root.render(<DeliveryOptions key={++draftId} draft={draft} language={readLanguage()} />);
    return event;
  });

  kintone?.events.on(saveEvents, (event) => {
    if (Number(event.appId) !== appId) return event;
    const draft = drafts.get(event.type === saveEvents[1]);
    const field = event.record?.business_request;
    if (!draft || field?.type !== 'MULTI_LINE_TEXT') return event;

    const section = formatDeliveryPreferences(draft.values);
    field.value = attachDeliveryPreferences(field.value, section, draft.previousSection);
    draft.previousSection = section;
    return event;
  });
}
