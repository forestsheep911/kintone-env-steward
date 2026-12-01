import React, { useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { useLocale } from './locale.jsx';
import { feedbackKinds, feedbackTarget, mayAddRecords, submitFeedback } from './intake.js';

const kindHints = {
  缺陷: 'defectHint',
  新增需求: 'newScopeHint',
};

export function Feedback({ root, kintone, mobile, container, onClose, onCreated, onCheck }) {
  const { t, valueLabel } = useLocale();
  const [kind, setKind] = useState(feedbackKinds[0]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [criteria, setCriteria] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const submitting = useRef(false);
  const target = feedbackTarget(root);

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting.current || uncertain || !title.trim() || !description.trim()) return;

    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      if (!await mayAddRecords(kintone, mobile)) {
        setError('cannotAdd');
        return;
      }
      const id = await submitFeedback(kintone, root, { kind, title, description, criteria });
      onCreated(id);
    } catch {
      setUncertain(true);
      setError('submitUncertain');
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      aria-labelledby="intake-feedback-title"
      onClose={() => { if (!submitting.current) onClose(); }}
      container={container}
      fullWidth
      maxWidth="sm"
      slotProps={{ paper: { sx: { m: { xs: 1.5, sm: 3 }, width: { xs: 'calc(100% - 24px)', sm: 'calc(100% - 48px)' } } } }}
    >
      <Box component="form" onSubmit={handleSubmit} sx={{ minWidth: 0 }} aria-busy={saving}>
        <DialogTitle id="intake-feedback-title" sx={{ fontWeight: 800, pb: 1 }}>{t('submitFeedback')}</DialogTitle>
        <DialogContent sx={{ pt: '6px !important' }}>
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {t('linkedRoot', { id: root.id })} · {root.title || t('untitled')}
            </Typography>
            {target && (
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {t('feedbackTarget')} · <Box component="a" href={target} target="_blank" rel="noopener noreferrer">{target}</Box>
              </Typography>
            )}
            <RadioGroup name="feedback-kind" aria-label={t('feedbackType')} value={kind} onChange={(event) => setKind(event.target.value)}>
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}>
                {feedbackKinds.map((item) => (
                  <FormControlLabel
                    key={item}
                    value={item}
                    control={<Radio size="small" />}
                    label={<Box sx={{ py: 1 }}>
                      <Typography variant="body2" sx={{ fontWeight: 700 }}>{valueLabel(item)}</Typography>
                      <Typography variant="caption" color="text.secondary">{t(kindHints[item])}</Typography>
                    </Box>}
                    disabled={saving}
                    sx={{ m: 0, border: '1px solid', borderColor: kind === item ? 'primary.main' : 'divider', borderRadius: 2 }}
                  />
                ))}
              </Box>
            </RadioGroup>
            <TextField label={t('feedbackTitle')} required fullWidth disabled={saving} value={title} onChange={(event) => setTitle(event.target.value)} />
            <TextField label={t('feedbackDescription')} required fullWidth multiline minRows={3} maxRows={8} disabled={saving} value={description} onChange={(event) => setDescription(event.target.value)} />
            <TextField label={t('acceptanceCriteria')} fullWidth multiline minRows={2} maxRows={5} disabled={saving}
              helperText={t('feedbackAcceptanceHelp')}
              value={criteria} onChange={(event) => setCriteria(event.target.value)} />
            {error && <Alert severity="error">{t(error)}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={uncertain ? onCheck : onClose} disabled={saving}>{t(uncertain ? 'closeAndRefresh' : 'cancel')}</Button>
          <Button type="submit" variant="contained" loading={saving} disabled={uncertain || !title.trim() || !description.trim()}>{t('submitFeedback')}</Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
