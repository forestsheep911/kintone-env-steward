import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { ThemeProvider } from '@mui/material/styles';
import { theme } from './design.jsx';
import { appId } from './intake.js';
import { attachDeliveryPreferences, deliveryOptions, formatDeliveryPreferences, resolveDeliveryPreferences } from './delivery-preferences.js';

function DeliveryOptions({ draft }) {
  const [preferences, setPreferences] = useState(() => draft.values);

  function choose(key, value) {
    const values = resolveDeliveryPreferences({ ...draft.values, [key]: value });
    draft.values = values;
    setPreferences(values);
  }

  return (
    <ThemeProvider theme={theme}>
      <Box component="details" sx={{
        boxSizing: 'border-box', my: 1, px: 1.5, py: 0.25, width: 'fit-content',
        maxWidth: 'calc(100vw - 32px)', border: '1px solid', borderColor: 'divider',
        borderRadius: 1, bgcolor: 'background.paper', color: 'text.primary',
      }}>
        <Box component="summary" sx={{
          boxSizing: 'border-box', py: 1, minHeight: 36, lineHeight: '20px',
          cursor: 'pointer', fontFamily: 'inherit', fontSize: 14, fontWeight: 700, color: 'primary.dark',
        }}>
          高级选项（可选）
        </Box>
        <Box sx={{ pb: 1.5, width: 540, maxWidth: '100%' }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            按需填写交付偏好和授权。
          </Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))', gap: 1.25 }}>
            {deliveryOptions.filter(({ visible }) => !visible || visible(preferences)).map(({ key, label, options, description }) => (
              <Box key={key} sx={{ display: 'grid', gap: 0.5, minWidth: 0, gridColumn: description ? '1 / -1' : undefined }}>
                <Typography component="label" htmlFor={`steward-intake-option-${key}`} variant="body2" sx={{ fontWeight: 700 }}>{label}</Typography>
                {description && (
                  <Typography id={`steward-intake-option-${key}-description`} variant="body2" color="text.secondary">
                    {description}
                  </Typography>
                )}
                <Box
                  component="select" id={`steward-intake-option-${key}`} value={preferences[key]} onChange={(event) => choose(key, event.target.value)}
                  aria-describedby={description ? `steward-intake-option-${key}-description` : undefined}
                  sx={{
                    boxSizing: 'border-box', width: '100%', minHeight: 40, px: 1,
                    border: '1px solid', borderColor: '#aebbd0', borderRadius: 0.5,
                    bgcolor: 'background.paper', color: 'text.primary', font: 'inherit', fontSize: 14,
                    '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 1 },
                  }}
                >
                  {Object.entries(options).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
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
    const draft = { values: resolveDeliveryPreferences(), previousSection: '' };
    drafts.set(mobile, draft);
    root.render(<DeliveryOptions key={++draftId} draft={draft} />);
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
